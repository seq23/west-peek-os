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
import { defaultDrafter, researchBrand } from "../src/worker/services/tlcBrandReply";
import { FIRST_READERS } from "../src/worker/services/partnerUnderstood";
import { talksMoneyOrLockIn } from "../src/worker/services/tlcTermsRead";
import { buildSamples, renderPlannedSamples, reviseSamples, wordsProblems } from "../src/worker/services/tlcSamples";
import { fallbackWords } from "../src/shared/tlc/samples";
import { defaultRedraft } from "../src/worker/services/tlcDraftNotice";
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
  /** The model each OpenRouter request named, so a paid one can be told from a free one. */
  const routed: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    hosts.push(new URL(url).host);
    if (new URL(url).host === "openrouter.ai") routed.push(String((JSON.parse(String(init?.body ?? "{}")) as { model?: string }).model ?? ""));
    if (new URL(url).host !== "api.anthropic.com") return new Response("{}", { status: 429 });
    return new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: "a made-up answer" }], usage: { input_tokens: 100, output_tokens: 50 }, stop_reason: "end_turn" }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, hosts, routed, api: () => hosts.filter((h) => h === "api.anthropic.com").length };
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

  it("her own note on a draft is her mail: the rewrite reaches the API; Wynn's own first draft still does not", async () => {
    const v = vendors();
    vi.stubGlobal("fetch", v.fetchImpl);
    const first = { brand: "Fixture Co", contactName: "Sam Rivers", topic: "a fixture topic", month: "2027-03", intent: "YES", theirText: "Tell me more?", rules: [], noMoney: true, note: null, previous: null };
    await defaultDrafter(env(), ACTOR, first as never);
    expect(v.api(), "a first draft waits for a seat").toBe(0);
    await defaultDrafter(env(), ACTOR, { ...first, note: "shorter please", previous: "Hi Sam, a made-up draft." } as never);
    vi.unstubAllGlobals();
    expect(v.api(), "the redraft on her note was answered by the API").toBe(1);
  });

  it("reading a sponsor's email is reading mail: the money-or-lock-in read may still use the API, as the docs say", async () => {
    const v = vendors();
    vi.stubGlobal("fetch", v.fetchImpl);
    await talksMoneyOrLockIn(env(), { firm_scope: "west-peek", their_subject: "Fixture evening", their_text: "What would it cost?", draft_subject: "Re: Fixture evening", draft_body: "Thank you for asking." } as never, 1000, FIRST_READERS);
    vi.unstubAllGlobals();
    expect(v.api()).toBeGreaterThan(0);
  });

  it("her note on the samples, her ask to research a brand, and her old digest redraft reach the paid lanes too", async () => {
    const v = vendors();
    vi.stubGlobal("fetch", v.fetchImpl);
    const e = (): Env => makeTestEnv(t.db, { WP_ANTHROPIC_API_KEY: "wp-key", OPENROUTER_API_KEY: "or-key" } as Partial<Env>);
    const DB = t.db;
    await DB.prepare("INSERT OR IGNORE INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_np', '2027-04', '2027-04-18', 'EVENING', 'A fixture topic', 'A hands-on evening.', 'TOPIC_READY', '[]', 'np')").run();
    await DB.prepare("INSERT OR IGNORE INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, why_fit, stage, drip_step, firm_scope) VALUES ('tld_np', 'tlc_np', 'Fixture Co', 'sam@fixture.example', 'https://example.test', 'made up', 'PITCHED', 1, 'west-peek')").run();
    await DB.prepare("INSERT OR IGNORE INTO tlc_samples (id, deal_id, input_json, state) VALUES ('tls_np', 'tld_np', '{}', 'PLANNED')").run();
    const deal = (await DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_np'").first<never>())!;
    const ev = (await DB.prepare("SELECT * FROM tlc_event WHERE id = 'tlc_np'").first<never>())!;

    await reviseSamples(e(), deal, ev, "shorter series titles", {});
    const afterSamples = v.api();
    expect(afterSamples, "the samples rewrite on her note was answered by the API").toBeGreaterThan(0);

    const routedBefore = v.routed.length;
    const found = await researchBrand(e(), deal, ev, "Tell me more?", "research them first", {});
    expect(found.ok).toBe(false);
    const asked = v.routed.slice(routedBefore);
    expect(asked.some((m) => m !== "" && !m.endsWith(":free")), `the search she asked for reached a paid model (asked: ${asked.join(", ")})`).toBe(true);

    const before = v.api();
    await defaultRedraft(e(), ACTOR, { subject: "A fixture evening", body: "Hi Sam.", note: "warmer", brand: "Fixture Co" });
    vi.unstubAllGlobals();
    expect(v.api()).toBe(before + 1);
  });
});

describe("sample words written while no seat could run are written again when one can", () => {
  it("rewrites the untouched ones and asks her again; one she noted or approved stays as it is", async () => {
    const DB = t.db;
    await DB.prepare("INSERT OR IGNORE INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_fb', '2027-05', '2027-05-18', 'EVENING', 'A fixture topic', 'A hands-on evening.', 'TOPIC_READY', '[]', 'fb')").run();
    const ev = (await DB.prepare("SELECT * FROM tlc_event WHERE id = 'tlc_fb'").first<never>())!;
    const deps = { writer: async () => ({ ok: false, text: "" }) };
    const plain = fallbackWords("Fixture Co", "A fixture topic").segmentTitle;
    const ids: Record<string, string> = {};
    for (const k of ["untouched", "asked", "noted", "approved", "unmarked", "legacy", "herown"]) {
      await DB.prepare("INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, why_fit, stage, drip_step, firm_scope) VALUES (?1, 'tlc_fb', 'Fixture Co', ?2, 'https://example.test', 'made up', 'PITCHED', 1, 'west-peek')").bind(`tld_${k}`, `${k}@fixture.example`).run();
      const deal = (await DB.prepare("SELECT * FROM tlc_deal WHERE id = ?1").bind(`tld_${k}`).first<never>())!;
      const built = await buildSamples(env(), deal, ev, {}, deps);
      if (!built.ok) throw new Error(built.detail);
      ids[k] = built.row.id;
    }
    const reply = async (k: string, state: string, note: string | null, approved: string | null): Promise<void> => {
      await DB.prepare("INSERT INTO tlc_brand_reply (id, deal_id, brand_message_id, their_subject, their_text, received_at, intent, draft_subject, draft_body, state, notice_ref, change_note, approved_by_json, samples_id) VALUES (?1, ?2, ?1, 'Re: samples', 'Sure, send it.', '2027-01-01', 'YES', 'Re: samples', ?3, ?4, 'ref-1', ?5, ?6, ?7)")
        .bind(`tbr_${k}`, `tld_${k}`, `Hi Sam, your segment is "${plain}".`, state, note, approved, ids[k]).run();
    };
    await reply("asked", "NOTIFIED", null, null);
    // Stored before the mark: the fallback as it was saved, the older three-phrase shape, and words that are not the fallback.
    const stored = (k: string, json: string) => DB.prepare("UPDATE tlc_samples SET input_json = ?2 WHERE id = ?1").bind(ids[k], json).run();
    await stored("unmarked", JSON.stringify(fallbackWords("Fixture Co", "A fixture topic")));
    await stored("legacy", JSON.stringify({ reach: "founders" }));
    await stored("herown", JSON.stringify({ ...fallbackWords("Fixture Co", "A fixture topic"), segmentTitle: "Her own title" }));
    await reply("legacy", "NOTIFIED", null, null);
    await reply("noted", "DRAFTED", "shorter please", null);
    await reply("approved", "NOTIFIED", null, null);
    // A yes as the approval path records it (tests/tlcHeldWords.test.ts takes it through the real one).
    await DB.prepare("UPDATE tlc_brand_reply SET inputs_json = ?1 WHERE id = 'tbr_approved'").bind(JSON.stringify({ fu_sequoia_taylor: { approved: true, note: null } })).run();

    const segment = async (k: string): Promise<string> => JSON.parse((await DB.prepare("SELECT input_json FROM tlc_samples WHERE id = ?1").bind(ids[k]).first<{ input_json: string }>())!.input_json).segmentTitle as string;
    // Still no seat: nothing changes.
    await renderPlannedSamples(env(), "west-peek", deps);
    expect(await segment("untouched")).toBe(plain);

    const words = { ...fallbackWords("Fixture Co", "A fixture topic"), segmentTitle: "Wiring the fixture in" };
    await renderPlannedSamples(env(), "west-peek", { writer: async () => ({ ok: true, text: JSON.stringify(words) }) });
    expect(await segment("untouched")).toBe("Wiring the fixture in");
    expect(await segment("asked")).toBe("Wiring the fixture in");
    expect(await segment("noted")).toBe(plain);
    expect(await segment("approved")).toBe(plain);
    expect(await segment("unmarked"), "a plain row stored before the mark is found by what it says").toBe("Wiring the fixture in");
    expect(await segment("legacy")).toBe("Wiring the fixture in");
    expect(await segment("herown"), "words that are not the fallback are never replaced").toBe("Her own title");
    const row = (id: string) => DB.prepare("SELECT state, notice_ref, draft_body FROM tlc_brand_reply WHERE id = ?1").bind(id).first<{ state: string; notice_ref: string | null; draft_body: string }>();
    expect(await row("tbr_asked"), "she is asked again, about the words she will now see").toEqual({ state: "DRAFTED", notice_ref: null, draft_body: 'Hi Sam, your segment is "Wiring the fixture in".' });
    expect((await row("tbr_approved"))!.state).toBe("NOTIFIED");
    expect((await row("tbr_legacy"))!.draft_body, "an older row's draft is rewritten, never emptied").toBe('Hi Sam, your segment is "Wiring the fixture in".');
  });

  it("an answer that breaks the words' rules is never recorded as words written for the brand", async () => {
    const DB = t.db;
    await DB.prepare("INSERT OR IGNORE INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_fb2', '2027-06', '2027-06-15', 'EVENING', 'A fixture topic', 'A hands-on evening.', 'TOPIC_READY', '[]', 'fb2')").run();
    await DB.prepare("INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, why_fit, stage, drip_step, firm_scope) VALUES ('tld_junk', 'tlc_fb2', 'Fixture Co', 'junk@fixture.example', 'https://example.test', 'made up', 'PITCHED', 1, 'west-peek')").run();
    const ev = (await DB.prepare("SELECT * FROM tlc_event WHERE id = 'tlc_fb2'").first<never>())!;
    const deal = (await DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_junk'").first<never>())!;
    const built = await buildSamples(env(), deal, ev, {}, { writer: async () => ({ ok: false, text: "" }) });
    if (!built.ok) throw new Error(built.detail);
    // Stored before the mark: it is asked once too, and then marked so the next pass leaves it.
    await DB.prepare("UPDATE tlc_samples SET input_json = json_remove(input_json, '$.plain') WHERE id = ?1").bind(built.row.id).run();
    let asked = 0;
    const junk = { writer: async () => { asked += 1; return { ok: true, text: "no words here" }; } };
    await renderPlannedSamples(env(), "west-peek", junk);
    const once = asked;
    await renderPlannedSamples(env(), "west-peek", junk);
    const kept = (await DB.prepare("SELECT input_json FROM tlc_samples WHERE id = ?1").bind(built.row.id).first<{ input_json: string }>())!.input_json;
    expect(kept).toContain('"plain":false');
    expect(asked, "one answer is its go: it is not asked again every pass").toBe(once);
    const notes = await DB.prepare("SELECT COUNT(*) AS n FROM tlc_samples_revision WHERE samples_id = ?1 AND what_changed LIKE 'Words written for the brand%'").bind(built.row.id).first<{ n: number }>();
    expect(notes!.n).toBe(0);
  });

  it("words the page's rules refuse are asked for once, and the plain ones stand", async () => {
    const DB = t.db;
    await DB.prepare("INSERT OR IGNORE INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_fb3', '2027-07', '2027-07-20', 'EVENING', 'A fixture topic', 'A hands-on evening.', 'TOPIC_READY', '[]', 'fb3')").run();
    await DB.prepare("INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, why_fit, stage, drip_step, firm_scope) VALUES ('tld_euro', 'tlc_fb3', 'Fixture Co', 'euro@fixture.example', 'https://example.test', 'made up', 'PITCHED', 1, 'west-peek')").run();
    const ev = (await DB.prepare("SELECT * FROM tlc_event WHERE id = 'tlc_fb3'").first<never>())!;
    const deal = (await DB.prepare("SELECT * FROM tlc_deal WHERE id = 'tld_euro'").first<never>())!;
    const built = await buildSamples(env(), deal, ev, {}, { writer: async () => ({ ok: false, text: "" }) });
    if (!built.ok) throw new Error(built.detail);
    // Passes the words' own check (it reads dollars), and the page's check refuses it.
    const words = { ...fallbackWords("Fixture Co", "A fixture topic"), segmentDoes: "every table spends \u20ac5 of made-up credit" };
    expect(wordsProblems(words)).toEqual([]);
    let asked = 0;
    const deps = { writer: async () => { asked += 1; return { ok: true, text: JSON.stringify(words) }; } };
    await renderPlannedSamples(env(), "west-peek", deps);
    const once = asked;
    await renderPlannedSamples(env(), "west-peek", deps);
    const kept = (await DB.prepare("SELECT input_json FROM tlc_samples WHERE id = ?1").bind(built.row.id).first<{ input_json: string }>())!.input_json;
    expect(once).toBeGreaterThan(0);
    expect(asked, "one answer is its go: it is not asked again every pass").toBe(once);
    expect(kept).not.toContain("made-up credit");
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
