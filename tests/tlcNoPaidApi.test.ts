import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import type { Actor } from "../src/worker/services/authorize";
import { runAi, type RunAiInput } from "../src/worker/ai/runAi";
import { markSeatExhausted, parkRun, recordHeartbeat } from "../src/worker/ai/subscriptionSeats";
import { chiefFirstRead } from "../src/worker/services/partnerUnderstood";
import { handleRequest } from "../src/worker/index";
import { PARTNERS } from "../src/shared/registry/partners";
import { cardPaidApiBarred, modelRow, paidApiBarred } from "../src/shared/ai/seatOrder";
import ORDER from "../src/shared/ai/modelOrder.json";
// The order file carries $comment strings beside its lanes, which the helper's type does not name.
const TABLE = ORDER as unknown as Parameters<typeof chiefSeats>[0];
import { chiefSeats, macLanes } from "../scripts/lib/model-roles.mjs";

/*
 * LEARNING CLUB WORK NEVER SPENDS WEST PEEK'S CLAUDE API CREDIT (owner, 1 Jan 2027: "TLC work isnt important os yes it
 * can wait api id prefer for important things like emails from scooter or me and etc...and repo work can be done on
 * codex antigravity"). Made-up text throughout; no real vendor is called.
 */
let t: TestDb;
const ACTOR: Actor = { type: "HUMAN", firmUserId: "fu_scooter_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] };
const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!;
const env = (): Env => makeTestEnv(t.db, { WP_ANTHROPIC_API_KEY: "wp-key" } as Partial<Env>);

/** Every vendor call is recorded; Anthropic's API answers, everything else is busy. */
function vendors() {
  const hosts: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    hosts.push(new URL(url).host);
    if (new URL(url).host !== "api.anthropic.com") return new Response("{}", { status: 429 });
    return new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: "a made-up answer" }], usage: { input_tokens: 100, output_tokens: 50 }, stop_reason: "end_turn" }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, hosts, api: () => hosts.filter((h) => h === "api.anthropic.com").length };
}

const call = (over: Partial<RunAiInput> = {}): RunAiInput => ({
  purpose: "The Learning Club: redraft a brand email",
  actor: ACTOR,
  inputs: ["Draft a short friendly note to Fixture Brand about an evening."],
  sensitivity: "PUBLIC" as never,
  budgetContext: { expectedOutputTokens: 200 },
  routing: { category: "OPERATIONS" as const },
  ...over,
});

beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await disposeTestDb(t); });
beforeEach(async () => {
  await t.db
    .prepare(
      `INSERT INTO budget_policy (id, firm_scope, cost_mode, privacy_mode, daily_cap_usd, per_run_cap_usd, honours_pins, prefers_frontier, spend_lever, defer_non_critical, set_by)
       VALUES (?1, 'west-peek', 'NORMAL', 'FRONTIER', 5, 1, 1, 0, 'MODERATE', 0, 'fu_sequoia_taylor')`,
    )
    .bind(`bp_tlc_${crypto.randomUUID()}`)
    .run();
  // Both plan seats are out of usage.
  await t.db.prepare("DELETE FROM subscription_seat_device").run();
  for (const seat of ["claude_code", "codex"] as const) {
    await recordHeartbeat(env(), { seat, deviceId: "mac-jobs", hostname: "jobs" });
    await markSeatExhausted(env(), { seat, deviceId: "mac-jobs", reason: "usage limit reached", retryAfterSeconds: 3 * 86_400 });
  }
});

describe("a Learning Club call with the seats out", () => {
  it("control: the same call for other work does reach the API, so the cases below can fail", async () => {
    const v = vendors();
    await runAi(env(), call({ purpose: "Fixture weekly note" }), { fetchImpl: v.fetchImpl });
    expect(v.api()).toBe(1);
  });

  it("a plain TLC call makes no API call", async () => {
    const v = vendors();
    const { run } = await runAi(env(), call(), { fetchImpl: v.fetchImpl });
    expect(v.api()).toBe(0);
    expect(run.provider_id).not.toBe("prov_anthropic");
  });

  it("a plain TLC call with no seat and no free lane is a seat wait, the kind the sweep holds and resumes", async () => {
    const v = vendors();
    const { run } = await runAi(env(), call(), { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("PREFLIGHT_BLOCKED");
    expect(run.failure_reason ?? "").toMatch(/^seat_wait_important_work:/);
    expect(v.api()).toBe(0);
  });

  it("a brand draft (important) holds for a seat and makes no API call", async () => {
    const v = vendors();
    const { run } = await runAi(env(), call({ budgetContext: { important: true, expectedOutputTokens: 200 } }), { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("PREFLIGHT_BLOCKED");
    expect(run.failure_reason ?? "").toMatch(/^seat_wait_important_work:/);
    expect(run.failure_reason ?? "").not.toMatch(/anthropic/i);
    expect(v.api()).toBe(0);
  });

  it("private Wynn work with both plans spent does not take the LP row's API lane", async () => {
    const v = vendors();
    const { run } = await runAi(env(), call({ purpose: "Fixture follow-up", aiEmployeeId: "aie_wynn", budgetContext: { important: true, confidential: true, expectedOutputTokens: 200 } }), { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("PREFLIGHT_BLOCKED");
    expect(v.api()).toBe(0);
  });

  it("a partner's own mail about the Learning Club still reaches the API, read by Wynn or not", async () => {
    const v = vendors();
    vi.stubGlobal("fetch", v.fetchImpl);
    const out = await chiefFirstRead(env(), { prompt: "Scooter asks how the fixture evening is going.", firmScope: "west-peek", employeeId: "aie_wynn", purpose: "The Learning Club: a partner's question", from: scooter.email });
    vi.unstubAllGlobals();
    expect(v.api(), "the read was answered by the API").toBeGreaterThan(0);
  });
});

describe("the rule itself, and repo work", () => {
  it("names TLC calls and Wynn, and never a partner's mail", () => {
    expect(paidApiBarred({ purpose: "The Learning Club: redraft a brand email" })).toBe(true);
    expect(paidApiBarred({ purpose: "Fixture", employeeId: "aie_wynn" })).toBe(true);
    expect(paidApiBarred({ purpose: "The Learning Club: her angle", employeeId: "aie_wynn", partnerMail: true })).toBe(false);
    expect(paidApiBarred({ purpose: "Fixture weekly note", employeeId: "aie_walker" })).toBe(false);
    expect(cardPaidApiBarred({ kind: "TLC_TREND_STORY", owner_id: "aie_wynn", partnerAsked: true })).toBe(true);
    expect(cardPaidApiBarred({ kind: "GENERAL", owner_id: "aie_wynn", partnerAsked: false })).toBe(true);
    expect(cardPaidApiBarred({ kind: "GENERAL", owner_id: "aie_wynn", partnerAsked: true })).toBe(false);
    expect(cardPaidApiBarred({ kind: "GENERAL", owner_id: "aie_walker", partnerAsked: false })).toBe(false);
  });

  it("a session job barred from the API is offered no API seat", () => {
    expect(chiefSeats(TABLE, true, false)).toContain("claude_api");
    const barred = chiefSeats(TABLE, true, true);
    expect(barred).not.toContain("claude_api");
    expect(barred.length).toBeGreaterThan(0);
  });

  it("repo work: the Claude seat, then Codex, then Antigravity, the API last, on the Worker and on the Mac", () => {
    expect(modelRow("HARD_INTERNAL", true).seats).toEqual(["claude_code", "codex"]);
    expect(macLanes("HARD_INTERNAL", undefined, true).order).toEqual(["claude", "codex", "agy:claude-sonnet-5-5-high", "agy:gemini-4-neon-high"]);
  });

  it("repo work with the Claude seat out reaches Codex before the API", async () => {
    await t.db.prepare("UPDATE owner_operating_control SET backup_lanes = 1 WHERE id = 1").run();
    await t.db.prepare("DELETE FROM subscription_seat_device WHERE seat = 'codex'").run();
    await recordHeartbeat(env(), { seat: "codex", deviceId: "mac-jobs", hostname: "jobs" });
    const v = vendors();
    // No machine answers the parked Codex turn, so the walk moves on after a short deadline and shows what comes next.
    const { run } = await runAi(env(), call({ purpose: "Fixture repo review", budgetContext: { kind: "HARD_INTERNAL", judgement: true, expectedOutputTokens: 200 } }), { fetchImpl: v.fetchImpl, attemptDeadlineMsForTests: 200 });
    const routing = await t.db.prepare("SELECT attempts_json FROM ai_run_routing WHERE ai_run_id = ?1").bind(run.id).first<{ attempts_json: string }>();
    const order = (JSON.parse(routing!.attempts_json) as { provider_key: string }[]).map((a) => a.provider_key);
    expect(order).toContain("codex");
    expect(order.indexOf("anthropic") === -1 || order.indexOf("codex") < order.indexOf("anthropic")).toBe(true);
    await t.db.prepare("UPDATE owner_operating_control SET backup_lanes = 0 WHERE id = 1").run();
  });
});

describe("the claim tells the Mac a Learning Club session may not use the API", () => {
  it("flags a TLC card's job and leaves another card's job alone", async () => {
    const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
    const claimFor = async (cardId: string, kind: string, employee: string) => {
      await t.db.prepare("INSERT INTO work_card (id, title, kind, owner_type, owner_id, state, firm_scope, created_by) VALUES (?1, 'Fixture card', ?2, 'AI', ?3, 'IN_PROGRESS', 'west-peek', 'system')").bind(cardId, kind, employee).run();
      await parkRun(env(), { seat: "claude_code", purpose: `Fixture job ${cardId}`, prompt: "Fixture", modelAccess: "PUBLIC_MODEL_APPROVED", runKind: "LOCAL_JOB", jobJson: JSON.stringify({ phase: "SESSION" }), workCardId: cardId });
      const res = await handleRequest(new Request("https://fixture.example/api/subscription-seats/claim", {
        method: "POST", headers: { "x-wpos-dev-user": owner.email, "content-type": "application/json" },
        body: JSON.stringify({ device_id: "mac-jobs", seats: ["claude_code"], kinds: ["LOCAL_JOB"] }),
      }), env());
      return ((await res.json()) as { run: { job: { no_paid_api?: boolean } } }).run.job;
    };
    await t.db.prepare("DELETE FROM subscription_seat_device").run();
    await t.db.prepare("DELETE FROM subscription_seat_run").run();
    expect((await claimFor("wc_fixture_tlc", "TLC_TREND_STORY", "aie_wynn")).no_paid_api).toBe(true);
    expect((await claimFor("wc_fixture_other", "GENERAL", "aie_walker")).no_paid_api).toBeUndefined();
  });
});
