import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import type { Actor } from "../src/worker/services/authorize";
import { LP_MAIL_CLAUDE_ONLY, runAi, wireDoorRefusal, type RunAiInput } from "../src/worker/ai/runAi";
import { claimRun, markSeatExhausted, recordHeartbeat, reportRun, type Seat } from "../src/worker/ai/subscriptionSeats";
import { LP_SEAT_WAIT, NOT_CLAUDE_FOR_LP_MAIL, orderSeats } from "../src/shared/ai/seatOrder";
import { FIRST_READERS, understand } from "../src/worker/services/partnerUnderstood";
import { runHealthChecks } from "../src/worker/services/health";

/*
 * LP OR DEAL TEXT IN MAIL IS READ BY CLAUDE ALONE (coordinator's decision 10 Dec 2026, under her ask "Claude reads every
 * email first"). A first read carrying a committed LP's name or a deal term runs only on a Claude seat or West Peek's own
 * Claude API key inside the caps: never the Codex seat, never Gemini, never Workers AI or OpenRouter, masked or not, at
 * every lever position. With no Claude lane free the run is refused by name and nothing is sent. A first read with no LP text keeps its whole row
 * (Codex included), so the rule is shown to be about the text, not the kind.
 */
let t: TestDb;
const ACTOR: Actor = { type: "HUMAN", firmUserId: "fu_scooter_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] };
const LP_NAME = "Quillfeather Harbor Partners";
const KEYS = { WP_ANTHROPIC_API_KEY: "wp-key", WP_ANTHROPIC_API_KEY_SEQ: "seq-key", GOOGLE_AI_API_KEY: "g", GEMINI_API_KEY: "g", WP_GEMINI_API_KEY: "g", OPENROUTER_API_KEY: "or", OPENAI_API_KEY: "o" };
const workersAi = { run: vi.fn(async () => ({ response: "a Workers AI read" })) };
const env = (extra: Partial<Env> = {}): Env => makeTestEnv(t.db, { ...KEYS, AI: workersAi as unknown as Env["AI"], ...extra } as Partial<Env>);

const LEVERS = ["FREE_ONLY", "MODERATE", "OPEN"] as const;
async function lever(spend: (typeof LEVERS)[number]): Promise<void> {
  await t.db
    .prepare(
      `INSERT INTO budget_policy (id, firm_scope, cost_mode, privacy_mode, daily_cap_usd, per_run_cap_usd, honours_pins, prefers_frontier, spend_lever, defer_non_critical, set_by)
       VALUES (?1, 'west-peek', 'NORMAL', 'FRONTIER', 2.5, 0.75, 1, 0, ?2, 0, 'fu_sequoia_taylor')`,
    )
    .bind(`bp_lpmail_${crypto.randomUUID()}`, spend)
    .run();
}

/** Every vendor answers; the test then reads which hosts were asked and with which Anthropic key. */
function vendors() {
  const keys: string[] = [];
  const hosts: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    const host = new URL(url).host;
    hosts.push(host);
    if (host !== "api.anthropic.com") {
      return new Response(JSON.stringify({ choices: [{ message: { content: "another vendor's read" }, finish_reason: "stop" }], candidates: [{ content: { parts: [{ text: "another vendor's read" }] } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200 });
    }
    keys.push(new Headers(init?.headers).get("x-api-key") ?? "");
    return new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: "CLAUDE API READ" }], usage: { input_tokens: 100, output_tokens: 50 }, stop_reason: "end_turn" }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, keys, hosts };
}

/** A Mac claimer for the given seats: every run it claims is answered and recorded. */
function claimer(seats: Seat[]) {
  let live = true;
  const claimed: string[] = [];
  const loop = (async () => {
    while (live) {
      const run = await claimRun(env(), "mac-test", seats, new Date(), ["ANSWER"], false);
      if (!run) { await new Promise((r) => setTimeout(r, 20)); continue; }
      claimed.push(run.seat);
      await reportRun(env(), { runId: run.id, deviceId: "mac-test", outputText: `SEAT ANSWER (${run.seat})` });
    }
  })();
  return { claimed, stop: async () => { live = false; await loop; } };
}

/** Claude's seat is spent (or awake); Codex is awake and answering. */
async function seats(claude: "spent" | "awake"): Promise<void> {
  await t.db.prepare("DELETE FROM subscription_seat_device").run();
  await t.db.prepare("DELETE FROM subscription_seat_run").run();
  await recordHeartbeat(env(), { seat: "claude_code", deviceId: "mac-test", hostname: "her-mac", capabilities: [] });
  if (claude === "spent") await markSeatExhausted(env(), { seat: "claude_code", deviceId: "mac-test", reason: "usage limit reached", retryAfterSeconds: 86_400 });
  await recordHeartbeat(env(), { seat: "codex", deviceId: "mac-test", hostname: "her-mac", capabilities: [] });
}
const explanation = async (runId: string) => (await t.db.prepare("SELECT explanation FROM ai_run_routing WHERE ai_run_id = ?1").bind(runId).first<{ explanation: string }>())?.explanation ?? "";
const codexRuns = async () => (await t.db.prepare("SELECT COUNT(*) AS n FROM subscription_seat_run WHERE seat = 'codex'").first<{ n: number }>())!.n;

const firstRead = (words: string, confidential = false): RunAiInput => ({
  purpose: "the read of an inbound email: who sent it, what they ask, what we owe",
  actor: ACTOR,
  inputs: [words],
  sensitivity: "INTERNAL" as never,
  budgetContext: { judgement: true, kind: "FIRST_READ", neverPaid: false, expectedOutputTokens: 700, ...(confidential ? { confidential: true } : {}) } as never,
  routing: { category: "OPERATIONS" as const, taskClass: "first-read" },
});
const LP_TEXTS: ReadonlyArray<[string, RunAiInput]> = [
  ["deal terms", firstRead("Their commitment amount is $2,000,000 under the side letter.")],
  ["a committed LP's name", firstRead(`${LP_NAME} asked to move Tuesday's call.`)],
  ["a committed LP's mail (declared confidential)", firstRead("Can we move Tuesday's call?", true)],
];

beforeAll(async () => {
  t = await createTestDb();
  await t.db.prepare("INSERT INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lpr_lpmail', ?1, 'FAMILY_OFFICE', 'COMMITTED', 'test')").bind(LP_NAME).run();
});
afterAll(async () => { await disposeTestDb(t); });
beforeEach(() => { workersAi.run.mockClear(); });

describe("a first read of LP or deal text, with Claude's seat spent and Codex awake", () => {
  for (const at of LEVERS) {
    for (const [what, call] of LP_TEXTS) {
      it(`${at}, ${what}: West Peek's own Claude API key reads it; Codex, Gemini, Workers AI and OpenRouter are never asked`, async () => {
        await lever(at);
        await seats("spent");
        const c = claimer(["codex"]);
        const v = vendors();
        try {
          const { run } = await runAi(env(), call, { fetchImpl: v.fetchImpl });
          expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
          expect(run.provider_id).toBe("prov_anthropic");
          expect(run.output_text).toBe("CLAUDE API READ");
          // The mark the production audit reads.
          expect(await explanation(run.id)).toContain(`${LP_MAIL_CLAUDE_ONLY}=1`);
        } finally { await c.stop(); }
        expect(c.claimed, "the Codex seat was never given it").toEqual([]);
        expect(await codexRuns()).toBe(0);
        expect(v.hosts.every((h) => h === "api.anthropic.com"), `only Anthropic direct: ${v.hosts.join(", ")}`).toBe(true);
        expect(v.keys, "West Peek's key only").toEqual(["wp-key"]);
        expect(workersAi.run).not.toHaveBeenCalled();
      }, 60_000);
    }
  }
});

describe("a first read of LP or deal text with no Claude lane free (no West Peek key, Claude's seat spent, Codex awake)", () => {
  for (const at of LEVERS) {
    it(`${at}: nothing is sent to any model, Codex is never given it, and the run names the LP wait`, async () => {
      await lever(at);
      await seats("spent");
      const c = claimer(["codex"]);
      const v = vendors();
      let reason = "";
      try {
        const { run } = await runAi(env({ WP_ANTHROPIC_API_KEY: undefined, WP_ANTHROPIC_API_KEY_SEQ: undefined } as Partial<Env>), LP_TEXTS[0]![1], { fetchImpl: v.fetchImpl });
        expect(run.status).not.toBe("COMPLETED");
        reason = run.failure_reason ?? "";
      } finally { await c.stop(); }
      expect(c.claimed).toEqual([]);
      expect(await codexRuns()).toBe(0);
      expect(v.hosts, "no vendor of any kind was asked").toEqual([]);
      expect(workersAi.run).not.toHaveBeenCalled();
      // The wait is named on the run, never a silent end.
      expect(reason).not.toBe("");
      if (at === "FREE_ONLY") {
        expect(reason.startsWith(LP_SEAT_WAIT)).toBe(true);
        // The named LP wait never offers the LP row's masked free pass or the Codex seat.
        expect(reason).not.toMatch(/masked|codex/i);
      }
    }, 60_000);
  }
});

describe("Claude's seat awake", () => {
  it("LP text at Free only is read on the Claude seat, at $0, and Codex is never given it", async () => {
    await lever("FREE_ONLY");
    await seats("awake");
    const c = claimer(["claude_code", "codex"]);
    const v = vendors();
    try {
      const { run } = await runAi(env(), LP_TEXTS[0]![1], { fetchImpl: v.fetchImpl });
      expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
      expect(run.output_text).toBe("SEAT ANSWER (claude_code)");
    } finally { await c.stop(); }
    expect(c.claimed).toEqual(["claude_code"]);
    expect(v.hosts).toEqual([]);
  }, 60_000);
});

describe("the rule is about the text: a first read with no LP text keeps its whole row", () => {
  it("with Claude's seat spent at Free only, the awake Codex seat reads it", async () => {
    await lever("FREE_ONLY");
    await seats("spent");
    const c = claimer(["codex"]);
    const v = vendors();
    try {
      const { run } = await runAi(env(), firstRead("Can we meet Tuesday about the venue?"), { fetchImpl: v.fetchImpl });
      expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
      expect(run.output_text).toBe("SEAT ANSWER (codex)");
      expect(await explanation(run.id)).not.toContain(LP_MAIL_CLAUDE_ONLY);
    } finally { await c.stop(); }
    expect(c.claimed).toEqual(["codex"]);
  }, 60_000);
});

describe("through the real first read (FIRST_READERS), at Moderate", () => {
  it("a partner email carrying deal terms is read by Claude only, never Codex or a free model", async () => {
    await lever("MODERATE");
    await seats("spent");
    const c = claimer(["codex"]);
    const v = vendors();
    const answer = JSON.stringify({ none: false, asks: ["Send the side letter."], noted: [], next: "On it.", holds: [], questions: [], unclear: [], decision: null });
    const prev = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(url instanceof Request ? url.url : url));
      v.hosts.push(u.host);
      if (u.host !== "api.anthropic.com") return new Response(JSON.stringify({ choices: [{ message: { content: answer } }], candidates: [{ content: { parts: [{ text: answer }] } }] }), { status: 200 });
      v.keys.push(new Headers(init?.headers).get("x-api-key") ?? "");
      return new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: answer }], usage: { input_tokens: 10, output_tokens: 10 }, stop_reason: "end_turn" }), { status: 200 });
    });
    try {
      await understand(env(), { subject: "side letter", written: "Send the side letter. Their commitment amount is $2,000,000.", read: FIRST_READERS, employeeId: null, firmScope: "west-peek" });
    } finally { vi.stubGlobal("fetch", prev); await c.stop(); }
    expect(v.hosts.length, "a model was asked").toBeGreaterThan(0);
    expect(v.hosts.every((h) => h === "api.anthropic.com"), v.hosts.join(", ")).toBe(true);
    expect(v.keys.every((k) => k === "wp-key")).toBe(true);
    expect(c.claimed).toEqual([]);
    expect(await codexRuns()).toBe(0);
    expect(workersAi.run).not.toHaveBeenCalled();
  }, 60_000);
});

describe("the wire door and the seat order hold the rule on their own", () => {
  const fence = { lpRow: true, claudeOnly: true, names: [LP_NAME], surnames: [], readable: true };
  const req = { system: "first read", messages: [{ role: "user", content: `${LP_NAME}: commitment amount $2,000,000` }] } as never;
  it("a request carrying LP mail is refused at the door for any lane that is not Claude", () => {
    for (const key of ["codex", "google_free", "workers_ai", "openrouter_free", "openrouter", "openai"]) expect(wireDoorRefusal(req, key, fence), key).toMatch(/^lp_mail_claude_only:/);
    for (const key of ["claude_code", "anthropic"]) expect(wireDoorRefusal(req, key, fence), key).toBeNull();
  });
  it("Codex takes no part in an LP mail read, and says why; a plain first read keeps it", () => {
    const verdicts = [{ seat: "codex", available: true, reason: "" }, { seat: "claude_code", available: true, reason: "" }];
    const lp = orderSeats(verdicts, "FIRST_READ", { claudeOnly: true });
    expect(lp.map((v) => [v.seat, v.available])).toEqual([["claude_code", true], ["codex", false]]);
    expect(lp[1]!.reason).toBe(NOT_CLAUDE_FOR_LP_MAIL);
    expect(orderSeats(verdicts, "FIRST_READ").every((v) => v.available)).toBe(true);
  });
});

describe("the health page says whether LP mail stayed on Claude (diagnostics sweep)", () => {
  const check = async (e: Env = env()) => (await runHealthChecks(e)).find((c) => c.key === "lp_mail_off_claude");
  it("OK while every marked read is on Claude; DOWN, naming the run, once one is on another lane; DEGRADED when it cannot be read", async () => {
    expect((await check())?.state).toBe("OK");
    const id = `air_lpmail_${crypto.randomUUID()}`;
    await t.db.prepare("INSERT INTO ai_run (id, purpose, actor_type, actor_id, capability_requirement, sensitivity, privacy_mode, cost_mode, provider_id, model, status, cost_estimate_json, input_hash, trace_id, firm_scope, created_at) VALUES (?1, 'TEST read', 'SYSTEM', 'test', 'TEXT', 'INTERNAL', 'FRONTIER', 'NORMAL', 'prov_google_free', 'gemini', 'COMPLETED', '{}', 'h', 'trc_test', 'west-peek', ?2)").bind(id, new Date().toISOString()).run();
    await t.db.prepare("INSERT INTO ai_run_routing (ai_run_id, task_class, selected_provider_key, selected_model, attempts_json, fallback_used, explanation, created_at) VALUES (?1, 'first-read', 'google_free', 'gemini', '[]', 0, ?2, ?3)").bind(id, ` model_plan_kind=FIRST_READ. ${LP_MAIL_CLAUDE_ONLY}=1: test.`, new Date().toISOString()).run();
    const down = await check();
    expect(down?.state).toBe("DOWN");
    expect(down?.reading).toContain(id);
    await t.db.prepare("DELETE FROM ai_run_routing WHERE ai_run_id = ?1").bind(id).run();
    await t.db.prepare("DELETE FROM ai_run WHERE id = ?1").bind(id).run();
    const broken = new Proxy(t.db, { get: (db, k) => (k === "prepare" ? (sql: string) => { if (sql.includes("ai_run_routing g")) throw new Error("D1 down"); return db.prepare(sql); } : Reflect.get(db, k)) });
    expect((await check(makeTestEnv(broken as never, KEYS as Partial<Env>)))?.state).toBe("DEGRADED");
  });
});
