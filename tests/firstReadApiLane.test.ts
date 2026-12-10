import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import type { Actor } from "../src/worker/services/authorize";
import { FIRST_READ_API_LANE, runAi, type RunAiInput } from "../src/worker/ai/runAi";

/*
 * THE FIRST READ MAY USE WEST PEEK'S OWN CLAUDE API KEY AT FREE ONLY (coordinator's call 10 Dec 2026, under her ask
 * "Wren and Walker turned on with West Peek's own Claude usage"). Production's lever is FREE_ONLY. With no Claude seat
 * free, a first read runs on Anthropic direct with West Peek's key (never seq.taylor's), inside the per-run and daily
 * caps; a free model never gets a first read, even after the seat wait that lets other important work fall to one.
 */
let t: TestDb;
const ACTOR: Actor = { type: "HUMAN", firmUserId: "fu_scooter_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] };
const env = (extra: Partial<Env> = {}): Env =>
  makeTestEnv(t.db, { WP_ANTHROPIC_API_KEY: "wp-key", WP_ANTHROPIC_API_KEY_SEQ: "seq-key", GOOGLE_AI_API_KEY: "free-key", OPENROUTER_API_KEY: "or-key", ...extra } as Partial<Env>);

async function lever(spend: "FREE_ONLY" | "MODERATE", perRunCap = 0.75, dailyCap = 2.5): Promise<void> {
  await t.db
    .prepare(
      `INSERT INTO budget_policy (id, firm_scope, cost_mode, privacy_mode, daily_cap_usd, per_run_cap_usd, honours_pins, prefers_frontier, spend_lever, defer_non_critical, set_by)
       VALUES (?1, 'west-peek', 'NORMAL', 'FRONTIER', ?3, ?4, 1, 0, ?2, 0, 'fu_sequoia_taylor')`,
    )
    .bind(`bp_frapi_${crypto.randomUUID()}`, spend, dailyCap, perRunCap)
    .run();
}

/** Every vendor answers; the test then checks which one was asked and with which key. */
function vendors() {
  const keys: string[] = [];
  const hosts: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    const host = new URL(url).host;
    hosts.push(host);
    if (host !== "api.anthropic.com") {
      return new Response(JSON.stringify({ choices: [{ message: { content: "a free model's read" } }], candidates: [{ content: { parts: [{ text: "a free model's read" }] } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200 });
    }
    keys.push(new Headers(init?.headers).get("x-api-key") ?? "");
    return new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: "the first read" }], usage: { input_tokens: 100, output_tokens: 50 }, stop_reason: "end_turn" }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, keys, hosts };
}

const firstRead = (words = "Can we meet Tuesday about the Q1 update?"): RunAiInput => ({
  purpose: "First read of an inbound email to os@",
  actor: ACTOR,
  inputs: [words],
  sensitivity: "INTERNAL" as never,
  budgetContext: { judgement: true, kind: "FIRST_READ", neverPaid: false, expectedOutputTokens: 700 } as never,
  routing: { category: "OPERATIONS" as const, taskClass: "first-read" },
});

beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await disposeTestDb(t); });
beforeEach(async () => {
  await t.db.prepare("DELETE FROM subscription_seat_device").run();
  await lever("FREE_ONLY");
});

describe("a first read with no Claude seat free, at Free only", () => {
  it("runs on West Peek's own Claude API key, priced, says so, and never sends seq.taylor's key", async () => {
    const v = vendors();
    const { run } = await runAi(env(), firstRead(), { fetchImpl: v.fetchImpl });
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
    expect(run.provider_id).toBe("prov_anthropic");
    expect(v.keys).toEqual(["wp-key"]);
    expect(v.hosts.every((h) => h === "api.anthropic.com"), `only Anthropic direct: ${v.hosts.join(", ")}`).toBe(true);
    const routing = await t.db.prepare("SELECT explanation FROM ai_run_routing WHERE ai_run_id = ?1").bind(run.id).first<{ explanation: string }>();
    expect(routing!.explanation).toContain(FIRST_READ_API_LANE);
  });

  it("an email carrying deal terms is read the same way: West Peek's key, never a free lane, never seq.taylor's", async () => {
    const v = vendors();
    const { run } = await runAi(env(), firstRead("Their commitment amount is $2,000,000 under the side letter."), { fetchImpl: v.fetchImpl });
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
    expect(run.provider_id, String(run.model)).toBe("prov_anthropic");
    expect(v.keys).toEqual(["wp-key"]);
    expect(v.hosts.every((h) => h === "api.anthropic.com")).toBe(true);
  });

  it("over the per-run cap: BUDGET_BLOCKED before any vendor is asked", async () => {
    await lever("FREE_ONLY", 0.000001);
    const v = vendors();
    const { run } = await runAi(env(), firstRead(), { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("BUDGET_BLOCKED");
    expect(run.failure_reason ?? "").toMatch(/^per_run_cap_exceeded:/);
    expect(v.hosts).toEqual([]);
  });

  it("over the daily cap: BUDGET_BLOCKED before any vendor is asked", async () => {
    await lever("FREE_ONLY", 0.75, 0.000001);
    const v = vendors();
    const { run } = await runAi(env(), firstRead(), { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("BUDGET_BLOCKED");
    expect(run.failure_reason ?? "").toMatch(/^daily_cap_exceeded:/);
    expect(v.hosts).toEqual([]);
  });

  it("no West Peek key: it waits for a seat, never another account's key and never a free model, even past the seat wait", async () => {
    // A floor with no wait is what lets other important work fall to a free model at once.
    await t.db
      .prepare("INSERT INTO task_quality_floor (id, task_key, min_free_tier, max_wait_minutes, set_by) VALUES (?1, 'first-read', 'UNMEASURED', 0, 'test')")
      .bind(`tqf_${crypto.randomUUID()}`)
      .run();
    const v = vendors();
    const { run } = await runAi(makeTestEnv(t.db, { WP_ANTHROPIC_API_KEY_SEQ: "seq-key", GOOGLE_AI_API_KEY: "free-key", OPENROUTER_API_KEY: "or-key" } as Partial<Env>), firstRead(), { fetchImpl: v.fetchImpl });
    expect(run.status).not.toBe("COMPLETED");
    expect(v.hosts).toEqual([]);
    expect(v.keys).toEqual([]);
  });
});
