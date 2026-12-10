import { describe, expect, it } from "vitest";
import { adapterFor } from "../src/worker/ai/routing";
import { claudePoolFrom } from "../src/worker/ai/providers/claudePool";
import { createAnthropicAdapter } from "../src/worker/ai/providers/anthropic";
import { isProviderOutage, outageKind, shouldBackOff } from "../src/shared/ai/providerFailure";
import type { Env } from "../src/worker/env";
import { fakeLedger, ledgerEnv, POOL_YES, type FakeLedger } from "./helpers/claudePool";

/*
 * THE BOSS OS CLAUDE API POOL, ASKED BEFORE EVERY DIRECT CLAUDE CALL (Open Loops row x8dfeg, 10 Dec 2026). Proved
 * through the real `adapterFor` path the router uses: the pool's no (or no answer at all) means nothing reaches
 * Anthropic; each billed call posts exactly one spend row, on the key that really answered, with scope west-peek.
 */
const candidate = { providerId: "prov_anthropic", providerKey: "anthropic", model: "claude-sonnet-5-5", estimatedCostUsd: 0.001, baseUrl: "https://api.anthropic.test" };
const req = { purpose: "test", inputs: ["hello"], model: null };
const ok = () => new Response(JSON.stringify({ model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: "hi" }], usage: { input_tokens: 30, output_tokens: 7 } }), { status: 200 });
const CREDIT = () => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }), { status: 400 });
const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status });
const poolSays = (data: Record<string, unknown>) => json(200, { ok: true, data: { ...POOL_YES, ...data } });

function anthropic(answers: Record<string, () => Response>) {
  const keys: string[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const key = (init.headers as Record<string, string>)["x-api-key"]!;
    keys.push(key);
    return answers[key]!();
  }) as unknown as typeof fetch;
  return { keys, fetchImpl };
}
const BOTH = { WP_ANTHROPIC_API_KEY: "wp", WP_ANTHROPIC_API_KEY_SEQ: "seq" };
function build(ledger: FakeLedger | null, keys: Record<string, string>, a: ReturnType<typeof anthropic>, opts: { westPeekKeyOnly?: boolean } = {}, extra: Partial<Env> = {}) {
  const env = { ...(ledger ? ledgerEnv(ledger) : {}), ...keys, ...extra } as unknown as Env;
  return adapterFor(env, candidate, a.fetchImpl, opts).adapter;
}

describe("the pool is asked first, and its no is final", () => {
  it("asks GET ?scope=west-peek with the ledger Bearer before the call", async () => {
    const ledger = fakeLedger();
    const a = anthropic({ wp: ok });
    expect((await build(ledger, BOTH, a).complete(req)).text).toBe("hi");
    expect(ledger.reads).toHaveLength(1);
    expect(new URL(ledger.reads[0]!.url).pathname).toBe("/api/boss/model-ledger/claude-api");
    expect(new URL(ledger.reads[0]!.url).searchParams.get("scope")).toBe("west-peek");
    expect(ledger.reads[0]!.auth).toBe(`Bearer ${ledgerEnv().WP_OS_BOSS_LEDGER_TOKEN}`);
  });

  for (const [why, answer] of [
    ["the pool's cap stop", poolSays({ allow: false, stop: "CLAUDE_API_CAP", line: "at cap" })],
    ["the West Peek day ceiling (keys open, scope closed)", poolSays({ allow: false, stop: "MACHINE_DAY_CEILING", line: "$30 used" })],
  ] as const) {
    it(`${why}: no call is made, the refusal is named`, async () => {
      const ledger = fakeLedger({ answer });
      const a = anthropic({ wp: ok, seq: ok });
      const err = await build(ledger, BOTH, a).complete(req).catch((e: Error) => e);
      expect(String(err)).toMatch(/claude_pool_refused:(CLAUDE_API_CAP|MACHINE_DAY_CEILING)/);
      expect(a.keys).toEqual([]);
      expect(ledger.posts).toEqual([]);
    });
  }

  for (const [why, ledger, extra] of [
    ["the pool answers 500", fakeLedger({ answer: json(500, { ok: false }) }), {}],
    ["the pool answers 403 (wrong scope token)", fakeLedger({ answer: json(403, { ok: false, error: "pinned" }) }), {}],
    ["the pool's network fails", fakeLedger({ answer: () => { throw new TypeError("network down"); } }), {}],
    ["the pool answers garbage", fakeLedger({ answer: () => new Response("<html>", { status: 200 }) }), {}],
    ["the pool answers for another scope", fakeLedger({ answer: poolSays({ scope: "network-os" }) }), {}],
    ["the pool answers allow as a string", fakeLedger({ answer: poolSays({ allow: "true" }) }), {}],
    ["no ledger binding here", null, {}],
    ["no ledger token here", fakeLedger(), { WP_OS_BOSS_LEDGER_TOKEN: "" }],
  ] as const) {
    it(`fail closed when ${why}: refused, nothing sent to Anthropic`, async () => {
      const a = anthropic({ wp: ok, seq: ok });
      const err = await build(ledger, BOTH, a, {}, extra as Partial<Env>).complete(req).catch((e: Error) => e);
      expect(String(err)).toMatch(/claude_pool_refused:CLAUDE_POOL_(UNREAD|NO)\b/);
      expect(a.keys).toEqual([]);
    });
  }

  it("a pool refusal chains to the next lane like a missing key, and never arms a back-off", () => {
    const reason = "claude_pool_refused:CLAUDE_POOL_UNREAD: pool answered HTTP 500; Claude calls wait";
    expect(isProviderOutage(reason)).toBe(true);
    expect(shouldBackOff(reason)).toBe(false);
    expect(outageKind(reason)).toBe("CLAUDE_POOL_REFUSED");
  });
});

describe("the pool's per-key answer decides which key may be sent", () => {
  it("West Peek's key stopped, hers open: the call goes straight to seq and is recorded as the failover", async () => {
    const ledger = fakeLedger({ answer: poolSays({ key: "seq", keys: { westpeek: { allow: false, stop: "CLAUDE_API_CAP" }, seq: { allow: true, stop: null } } }) });
    const a = anthropic({ wp: ok, seq: ok });
    const res = await build(ledger, BOTH, a).complete(req);
    expect(a.keys).toEqual(["seq"]);
    expect(res.keyFailover?.reason).toMatch(/CLAUDE_API_CAP/);
    expect(ledger.posts[0]!.body.rows![0]!.key).toBe("seq");
  });

  it("West Peek's key stopped on a chief's run (westPeekKeyOnly): refused, her key is never sent", async () => {
    const ledger = fakeLedger({ answer: poolSays({ keys: { westpeek: { allow: false, stop: "CLAUDE_API_CAP" }, seq: { allow: true, stop: null } } }) });
    const a = anthropic({ wp: ok, seq: ok });
    const err = await build(ledger, BOTH, a, { westPeekKeyOnly: true }).complete(req).catch((e: Error) => e);
    expect(String(err)).toMatch(/claude_pool_refused:CLAUDE_API_CAP/);
    expect(a.keys).toEqual([]);
  });

  it("the adapter itself, even if handed her key beside westPeekKeyOnly, never moves a chief's run onto it at the pool's westpeek stop", async () => {
    const ledger = fakeLedger({ answer: poolSays({ keys: { westpeek: { allow: false, stop: "CLAUDE_API_CAP" }, seq: { allow: true, stop: null } } }) });
    const a = anthropic({ wp: ok, seq: ok });
    const adapter = createAnthropicAdapter({ baseUrl: "https://api.anthropic.test", model: "claude-sonnet-5-5", apiKey: "wp", backupApiKey: "seq", westPeekKeyOnly: true, pool: claudePoolFrom(ledgerEnv(ledger)), fetchImpl: a.fetchImpl });
    await expect(adapter.complete(req)).rejects.toThrow(/claude_pool_refused:CLAUDE_API_CAP/);
    expect(a.keys).toEqual([]);
  });

  it("West Peek's key refused for credit and the pool has her key stopped: her key is never sent", async () => {
    const ledger = fakeLedger({ answer: poolSays({ keys: { westpeek: { allow: true, stop: null }, seq: { allow: false, stop: "CLAUDE_API_CAP" } } }) });
    const a = anthropic({ wp: CREDIT, seq: ok });
    const err = await build(ledger, BOTH, a).complete(req).catch((e: Error) => e);
    expect(String(err)).toMatch(/provider_http_400/);
    expect(a.keys).toEqual(["wp"]);
    expect(ledger.posts).toEqual([]);
  });
});

describe("one spend row per billed call, on the key that answered", () => {
  it("a healthy call posts one row {id, at, model, inTokens, outTokens, key: westpeek} with scope west-peek and the Bearer", async () => {
    const ledger = fakeLedger();
    const a = anthropic({ wp: ok });
    const before = Date.now();
    const res = await build(ledger, BOTH, a).complete(req);
    expect(ledger.posts).toHaveLength(1);
    const post = ledger.posts[0]!;
    expect(new URL(post.url).pathname).toBe("/api/boss/model-ledger/claude-api/spend");
    expect(post.auth).toBe(`Bearer ${ledgerEnv().WP_OS_BOSS_LEDGER_TOKEN}`);
    expect(post.body.scope).toBe("west-peek");
    expect(post.body.rows).toHaveLength(1);
    const row = post.body.rows![0]!;
    expect(row).toMatchObject({ model: "claude-sonnet-5-5", inTokens: 30, outTokens: 7, key: "westpeek" });
    expect(String(row.id)).toMatch(/^[A-Za-z0-9_.:-]{8,100}$/);
    expect(row.at as number).toBeGreaterThanOrEqual(before);
    expect(Object.keys(row).sort(), "counts, model and key name only: no prompt or reply text").toEqual(["at", "id", "inTokens", "key", "model", "outTokens"]);
    expect(res.poolSpend).toMatchObject({ recorded: true, key: "westpeek" });
  });

  it("a credit failover posts ONE row, on seq (the refused first call billed nothing)", async () => {
    const ledger = fakeLedger();
    const a = anthropic({ wp: CREDIT, seq: ok });
    await build(ledger, BOTH, a).complete(req);
    expect(ledger.posts.map((p) => p.body.rows![0]!.key)).toEqual(["seq"]);
  });

  it("a 503 on the spend post is retried once with the SAME id (never counted twice)", async () => {
    let n = 0;
    const ledger = fakeLedger({ spend: () => (++n === 1 ? new Response("down", { status: 503 }) : new Response("{}", { status: 201 })) });
    const res = await build(ledger, BOTH, anthropic({ wp: ok })).complete(req);
    expect(ledger.posts).toHaveLength(2);
    expect(ledger.posts[0]!.body.rows![0]!.id).toBe(ledger.posts[1]!.body.rows![0]!.id);
    expect(res.poolSpend?.recorded).toBe(true);
  });

  it("a 429 (day ceiling) on the spend post is not retried and comes back unrecorded, never as recorded", async () => {
    const ledger = fakeLedger({ spend: () => new Response("{}", { status: 429 }) });
    const res = await build(ledger, BOTH, anthropic({ wp: ok })).complete(req);
    expect(ledger.posts).toHaveLength(1);
    expect(res.poolSpend).toMatchObject({ recorded: false, why: "HTTP 429" });
  });

  it("a billed 200 with no text still posts its spend row before failing", async () => {
    const ledger = fakeLedger({ spend: () => new Response("{}", { status: 500 }) });
    const empty = () => new Response(JSON.stringify({ content: [], usage: { input_tokens: 12, output_tokens: 0 } }), { status: 200 });
    const err = await build(ledger, BOTH, anthropic({ wp: empty })).complete(req).catch((e: Error) => e);
    expect(String(err)).toMatch(/provider_malformed_response \[CLAUDE_SPEND_UNRECORDED: westpeek HTTP 500\]/);
    expect(isProviderOutage((err as Error).message)).toBe(true);
    expect(ledger.posts[0]!.body.rows![0]).toMatchObject({ inTokens: 12, key: "westpeek" });
  });

  it("a ledger with no token never posts and says so", async () => {
    const pool = claudePoolFrom({ WP_OS_BOSS_LEDGER: fakeLedger().binding as unknown as Fetcher });
    expect(await pool.spend({ model: "claude-sonnet-5-5", inTokens: 1, outTokens: 1, key: "westpeek" })).toMatchObject({ recorded: false });
  });
});
