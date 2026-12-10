import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import type { Actor } from "../src/worker/services/authorize";
import { LP_API_LANE, lpSeatsSpent, runAi, type RunAiInput } from "../src/worker/ai/runAi";
import { markSeatExhausted, recordHeartbeat } from "../src/worker/ai/subscriptionSeats";

/*
 * LP WORK WITH ITS SEATS SPENT RUNS ON WEST PEEK'S OWN CLAUDE API KEY (coordinator ruling 9 Dec 2026; wc_1d6a2b09 waited
 * 36 hours at Free only because the LP row's seats were out). Only when a seat of the row is OUT OF USAGE (a Mac asleep
 * still waits, at $0), only on Anthropic direct with West Peek's key (never seq.taylor's), and only inside the caps.
 */
let t: TestDb;
const ACTOR: Actor = { type: "HUMAN", firmUserId: "fu_scooter_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] };
const env = (extra: Partial<Env> = {}): Env => makeTestEnv(t.db, { WP_ANTHROPIC_API_KEY: "wp-key", WP_ANTHROPIC_API_KEY_SEQ: "seq-key", ...extra } as Partial<Env>);

async function lever(spend: "FREE_ONLY" | "MODERATE" | "OPEN", perRunCap = 0.75, dailyCap = 2.5): Promise<void> {
  await t.db
    .prepare(
      `INSERT INTO budget_policy (id, firm_scope, cost_mode, privacy_mode, daily_cap_usd, per_run_cap_usd, honours_pins, prefers_frontier, spend_lever, defer_non_critical, set_by)
       VALUES (?1, 'west-peek', 'NORMAL', 'FRONTIER', ?3, ?4, 1, 0, ?2, 0, 'fu_sequoia_taylor')`,
    )
    .bind(`bp_lpapi_${crypto.randomUUID()}`, spend, dailyCap, perRunCap)
    .run();
}

/** Anthropic answers on West Peek's key, or refuses it for credit; seq.taylor's key would answer (it must never be sent). */
function anthropic(wp: "answers" | "no credit") {
  const keys: string[] = [];
  const hosts: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    hosts.push(new URL(url).host);
    if (new URL(url).host !== "api.anthropic.com") return new Response("{}", { status: 429 });
    const key = new Headers(init?.headers).get("x-api-key") ?? "";
    keys.push(key);
    const answer = (text: string) => new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text }], usage: { input_tokens: 100, output_tokens: 50 }, stop_reason: "end_turn" }), { status: 200 });
    if (key === "seq-key") return answer("answered on seq.taylor's key");
    if (wp === "answers") return answer("the side letter draft, on West Peek's key");
    return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }), { status: 400 });
  }) as unknown as typeof fetch;
  return { fetchImpl, keys, hosts };
}

const lpCall = (): RunAiInput => ({
  purpose: "Preston working the Fund I first-close readiness card (step 1)",
  actor: ACTOR,
  inputs: ["Draft the side letter. Their commitment amount is 2m."],
  sensitivity: "INTERNAL" as never,
  budgetContext: { judgement: true, important: true, confidential: true, expectedOutputTokens: 200 },
  routing: { category: "OPERATIONS" as const, taskClass: "employee-work" },
});

async function seats(state: "claude spent, codex asleep" | "both asleep" | "both spent"): Promise<void> {
  await t.db.prepare("DELETE FROM subscription_seat_device").run();
  if (state === "both asleep") return;
  await recordHeartbeat(env(), { seat: "claude_code", deviceId: "mac-jobs", hostname: "jobs" });
  await markSeatExhausted(env(), { seat: "claude_code", deviceId: "mac-jobs", reason: "usage limit reached", retryAfterSeconds: 3 * 86_400 });
  if (state === "both spent") {
    await recordHeartbeat(env(), { seat: "codex", deviceId: "mac-jobs", hostname: "jobs" });
    await markSeatExhausted(env(), { seat: "codex", deviceId: "mac-jobs", reason: "usage limit reached", retryAfterSeconds: 86_400 });
  }
}

beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await disposeTestDb(t); });
beforeEach(async () => { await lever("FREE_ONLY"); });

describe("LP work whose seats are spent, at Free only", () => {
  for (const state of ["claude spent, codex asleep", "both spent"] as const) {
    it(`${state}: runs on West Peek's own Claude API key, says so, and never sends seq.taylor's key`, async () => {
      await seats(state);
      const v = anthropic("answers");
      const { run } = await runAi(env(), lpCall(), { fetchImpl: v.fetchImpl });
      expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
      expect(run.provider_id).toBe("prov_anthropic");
      expect(run.model).toBe("claude-sonnet-5-5");
      expect(v.keys).toEqual(["wp-key"]);
      expect(v.hosts.every((h) => h === "api.anthropic.com"), `only Anthropic direct: ${v.hosts.join(", ")}`).toBe(true);
      const routing = await t.db.prepare("SELECT explanation FROM ai_run_routing WHERE ai_run_id = ?1").bind(run.id).first<{ explanation: string }>();
      expect(routing!.explanation).toContain(LP_API_LANE);
    });
  }

  it("a Mac asleep is not a spent plan: the LP card still waits for its seat at $0 and no vendor is asked", async () => {
    await seats("both asleep");
    const v = anthropic("answers");
    const { run } = await runAi(env(), lpCall(), { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("PREFLIGHT_BLOCKED");
    expect(run.failure_reason ?? "").toMatch(/^seat_wait_important_work:/);
    expect(v.hosts).toEqual([]);
  });

  it("West Peek's key out of credit: the run does not complete, the refusal is named, and seq.taylor's key is never sent", async () => {
    await seats("both spent");
    const v = anthropic("no credit");
    const { run } = await runAi(env(), lpCall(), { fetchImpl: v.fetchImpl });
    expect(run.status).not.toBe("COMPLETED");
    expect(v.keys).not.toContain("seq-key");
    const named = await t.db.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'WEST_PEEK_KEY_REFUSED' AND object_id = ?1").bind(run.id).first<{ n: number }>();
    expect(named!.n).toBe(1);
  });

  it("inside the caps: a run over the per-run cap is BUDGET_BLOCKED before any vendor is asked", async () => {
    await lever("FREE_ONLY", 0.000001);
    await seats("both spent");
    const v = anthropic("answers");
    const { run } = await runAi(env(), lpCall(), { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("BUDGET_BLOCKED");
    expect(run.failure_reason ?? "").toMatch(/^per_run_cap_exceeded:/);
    expect(v.hosts).toEqual([]);
  });

  it("no West Peek key configured: it waits for a seat as before, never another account's key", async () => {
    await seats("both spent");
    const v = anthropic("answers");
    const { run } = await runAi(makeTestEnv(t.db, { WP_ANTHROPIC_API_KEY_SEQ: "seq-key" } as Partial<Env>), lpCall(), { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("PREFLIGHT_BLOCKED");
    expect(run.failure_reason ?? "").toMatch(/^seat_wait_important_work:/);
    expect(v.keys).toEqual([]);
  });
});

describe("LP text never reaches seq.taylor's key, at every spend setting", () => {
  for (const spend of ["FREE_ONLY", "MODERATE", "OPEN"] as const) {
    it(`${spend}: a non-chief's LP run whose West Peek key is out of credit never sends seq.taylor's key`, async () => {
      await lever(spend);
      await seats("both spent");
      const v = anthropic("no credit");
      const { run } = await runAi(env(), lpCall(), { fetchImpl: v.fetchImpl });
      expect(run.status).not.toBe("COMPLETED");
      expect(v.keys.length, "West Peek's key was asked").toBeGreaterThan(0);
      expect(v.keys).not.toContain("seq-key");
    });
  }
});

describe("lpSeatsSpent", () => {
  it("is true only when no seat is free and one is out of usage", () => {
    expect(lpSeatsSpent([])).toBe(false);
    expect(lpSeatsSpent([{ available: false }, { available: false }])).toBe(false);
    expect(lpSeatsSpent([{ available: false, exhausted: true }, { available: false }])).toBe(true);
    expect(lpSeatsSpent([{ available: false, exhausted: true }, { available: true }])).toBe(false);
  });
});
