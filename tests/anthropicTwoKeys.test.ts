import { describe, expect, it } from "vitest";
import { adapterFor } from "../src/worker/ai/routing";
import { isCreditError } from "../src/worker/ai/providers/anthropic";
import type { Env } from "../src/worker/env";
import { ledgerEnv } from "./helpers/claudePool";

/*
 * TWO KEYS ON THE DIRECT CLAUDE LANE (her words 9 Dec 2026: "the direct claude api lane can be one for seq.taylor's $200
 * monthly api and info@westpeek's free monthly credits"). info@westpeek's key answers first; seq.taylor's only when the
 * first is refused for credit or a usage limit. Proved through the real `adapterFor` path the router uses.
 */
const candidate = { providerId: "prov_anthropic", providerKey: "anthropic", model: "claude-haiku-4-5", estimatedCostUsd: 0.001, baseUrl: "https://api.anthropic.test" };
const req = { purpose: "test", inputs: ["hello"], model: null };
const ok = () => new Response(JSON.stringify({ model: "claude-haiku-4-5", stop_reason: "end_turn", content: [{ type: "text", text: "hi" }], usage: { input_tokens: 3, output_tokens: 1 } }), { status: 200 });
const refused = (status: number, message: string, type = "invalid_request_error") => new Response(JSON.stringify({ type: "error", error: { type, message } }), { status });

function recording(answers: Record<string, () => Response>) {
  const keys: string[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const key = (init.headers as Record<string, string>)["x-api-key"]!;
    keys.push(key);
    const answer = answers[key];
    if (!answer) throw new Error(`unexpected key ${key}`);
    return answer();
  }) as unknown as typeof fetch;
  return { keys, fetchImpl };
}

const env = (e: Partial<Env>) => ({ ...ledgerEnv(), ...e }) as unknown as Env;
const CREDIT = "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.";
const LIMIT = "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.";

describe("the direct Claude lane: info@westpeek first, seq.taylor only on a credit refusal", () => {
  it("a healthy West Peek key answers alone; seq.taylor's key is never sent", async () => {
    const r = recording({ wp: ok, seq: ok });
    const { adapter } = adapterFor(env({ WP_ANTHROPIC_API_KEY: "wp", WP_ANTHROPIC_API_KEY_SEQ: "seq" }), candidate, r.fetchImpl);
    expect((await adapter.complete(req)).text).toBe("hi");
    expect(r.keys).toEqual(["wp"]);
  });

  for (const [why, refusal] of [["credit balance too low (400)", () => refused(400, CREDIT)], ["usage limit reached (400)", () => refused(400, LIMIT)]] as const) {
    it(`${why} on the West Peek key: the same call goes to seq.taylor's key once`, async () => {
      const r = recording({ wp: refusal, seq: ok });
      const { adapter } = adapterFor(env({ WP_ANTHROPIC_API_KEY: "wp", WP_ANTHROPIC_API_KEY_SEQ: "seq" }), candidate, r.fetchImpl);
      expect((await adapter.complete(req)).text).toBe("hi");
      expect(r.keys).toEqual(["wp", "seq"]);
    });
  }

  it("a rate limit, an outage or a bad request on the West Peek key never moves to seq.taylor's key", async () => {
    for (const refusal of [() => refused(429, "Number of request tokens has exceeded your per-minute rate limit", "rate_limit_error"), () => refused(529, "Overloaded", "overloaded_error"), () => refused(400, "messages: field required")]) {
      const r = recording({ wp: refusal, seq: ok });
      const { adapter } = adapterFor(env({ WP_ANTHROPIC_API_KEY: "wp", WP_ANTHROPIC_API_KEY_SEQ: "seq" }), candidate, r.fetchImpl);
      await expect(adapter.complete(req)).rejects.toThrow(/provider_http_/);
      expect(r.keys).toEqual(["wp"]);
    }
  });

  it("no West Peek key: credential_missing, nothing sent, seq.taylor's key is never the first key", async () => {
    const r = recording({ seq: ok });
    const { adapter, credentialConfigured } = adapterFor(env({ WP_ANTHROPIC_API_KEY_SEQ: "seq" }), candidate, r.fetchImpl);
    expect(credentialConfigured).toBe(false);
    await expect(adapter.complete(req)).rejects.toThrow("credential_missing:anthropic");
    expect(r.keys).toEqual([]);
  });

  it("both keys out of credit: the call fails (never a free or done answer), naming both refusals", async () => {
    const r = recording({ wp: () => refused(400, CREDIT), seq: () => refused(400, CREDIT) });
    const { adapter } = adapterFor(env({ WP_ANTHROPIC_API_KEY: "wp", WP_ANTHROPIC_API_KEY_SEQ: "seq" }), candidate, r.fetchImpl);
    await expect(adapter.complete(req)).rejects.toThrow(/credit balance.*after WP_ANTHROPIC_API_KEY was refused/s);
    expect(r.keys).toEqual(["wp", "seq"]);
  });

  it("no backup key: a credit refusal is the failure, as before", async () => {
    const r = recording({ wp: () => refused(400, CREDIT) });
    const { adapter } = adapterFor(env({ WP_ANTHROPIC_API_KEY: "wp" }), candidate, r.fetchImpl);
    await expect(adapter.complete(req)).rejects.toThrow(/credit balance/);
    expect(r.keys).toEqual(["wp"]);
  });

  it("a chief's run or a first read (westPeekKeyOnly): a credit refusal is WEST_PEEK_KEY_REFUSED and seq.taylor's key is never sent", async () => {
    for (const refusal of [() => refused(400, CREDIT), () => refused(400, LIMIT)]) {
      const r = recording({ wp: refusal, seq: ok });
      const { adapter } = adapterFor(env({ WP_ANTHROPIC_API_KEY: "wp", WP_ANTHROPIC_API_KEY_SEQ: "seq" }), candidate, r.fetchImpl, { westPeekKeyOnly: true });
      await expect(adapter.complete(req)).rejects.toThrow(/^provider_http_400.*WEST_PEEK_KEY_REFUSED/s);
      expect(r.keys).toEqual(["wp"]);
    }
  });

  it("isCreditError reads the vendor's refusal, not any word anywhere", () => {
    expect(isCreditError(new Error(`provider_http_400:${CREDIT}`))).toBe(true);
    expect(isCreditError(new Error("provider_http_429:Number of request tokens has exceeded your per-minute rate limit rate_limit_error"))).toBe(false);
    expect(isCreditError(new Error("provider_http_500:billing service unavailable"))).toBe(false);
    expect(isCreditError(new Error("credential_missing:anthropic"))).toBe(false);
  });
});
