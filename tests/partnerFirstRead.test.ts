import { firstRead } from "./helpers/aiShapes";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { FIRST_READERS, FIRST_READ_WAIT_MINUTES, UNDERSTOOD_OUTPUT, maskedFreeRead, confidentialSeatRead, sendUnderstoodReplies, understand, type Reader } from "../src/worker/services/partnerUnderstood";
import { jsonSchemaOf } from "../src/worker/ai/structuredOutput";
import { NO_MODEL_READER } from "../src/shared/intake/inboundRead";
import { PARTNERS } from "../src/shared/registry/partners";
import { claimNextCard } from "../src/worker/services/workSweep";
import { practicesForCard } from "../src/worker/services/partnerConstraints";
import { handOffUnreadableMail } from "../src/worker/effects/inboundEmail";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { systemIdentity } from "../src/worker/services/dealIntake";
import { claimRun, recordHeartbeat, reportRun } from "../src/worker/ai/subscriptionSeats";
import { runAi } from "../src/worker/ai/runAi";

/**
 * EVERY PARTNER EMAIL GETS A FIRST READ (15 Nov 2026, west-peek-ventures brain: "Every partner email to os@ gets a
 * first read by Claude…", "How a partner email is handled", "Out of Claude usage never stops partner mail").
 *
 *   · the brief (every ask in his words, his holds, his files and what each is for) lands on the card before the
 *     employee starts, and the employee's own input carries the same brief;
 *   · the employee waits for it (up to ten minutes) while a reader that was there failed, and starts at ten minutes;
 *   · with every reader out, nobody waits: the Got it and the work come from the OS's own read at once;
 *   · through the real router: Workers AI reads it when Claude and Codex are out, and an email carrying a deal term
 *     never reaches the free Gemini lane (a route that trains);
 *   · the Mac fallback with its plan's usage spent goes straight to Sequoia's desk.
 *
 * Every word of the fixture is made up; it is shaped like a dashboard email (9 numbered changes, a questions
 * paragraph, a praise line), which is exactly ten asks.
 */

let t: TestDb;
let env: Env;
const store = new Map<string, Uint8Array>();
const sent: Array<{ to: string; subject: string; text: string }> = [];
const geminiCalls: string[] = [];
/** What the stubbed Gemini answers, given the request body it was sent; the default echoes one fixed ask. */
/** Free Gemini spent (429) for the cases that need the READING chain to move past it. */
let geminiDown = false;
const SCOOTER = "scooter@westpeek.ventures";

const HOLDS = "Preview first, nothing live until I say so. No client names on it without my written OK.";
const DASHBOARD = [
  "Hey Porter!",
  "",
  "The pipeline home is in good shape. Nice work on the layout.",
  "",
  "Changes:",
  "",
  "1. Keep this pipeline studio-only.",
  "2. Rename \"New inquiries\" to \"Form submissions\".",
  "3. Start Discovery with a service picker.",
  "4. Rename \"Who is buying\" to \"Client\".",
  "5. Give me space to type answers on each Discovery step.",
  "6. Carry the selected services into the Quote, one line each.",
  "7. Let me choose flat or per-day pricing per service.",
  "8. Hide the venue fields for a livestream.",
  "9. Remove \"Source\" from the deal card.",
  "",
  "Before building the rest, let's clarify a Lead versus a Deal. Is a Lead anything that came in?",
  "",
  HOLDS,
].join("\n");
const FILES = ["wireframe.png", "pricing.xlsx"];

function readerSaying(name: string, text: string): Reader {
  return { name, read: async () => ({ ok: true, text, detail: "ok", reader: name }) };
}
const failing: Reader = { name: "CLAUDE", read: async () => ({ ok: false, text: "", detail: "the seat run timed out" }) };
const allOut: Reader[] = ["CLAUDE", "WORKERS_AI", "GEMINI"].map((name) => ({ name, read: async () => ({ ok: false, text: "", detail: "usage spent", out: true }) }));
const GOOD = firstRead({
  holds: ["Preview first, nothing live until I say so.", "No client names on it without my written OK."],
  files: [
    { filename: "wireframe.png", purpose: "the layout to follow for Discovery" },
    { filename: "pricing.xlsx", purpose: "the per-service prices for the Quote" },
  ],
  next: "Porter builds the nine changes on preview.",
});

let seq = 0;
async function partnerEmail(label: string, minutesAgo = 0, words = DASHBOARD): Promise<{ cardId: string; inm: string }> {
  seq += 1;
  const card = await createWorkCardInternal(env, systemIdentity(), { title: `Porter: dashboard ${label}`, description: "x", owner_type: "AI", owner_id: "aie_porter", priority: "NORMAL", firm_scope: "west-peek", next_action: "x" });
  await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = ?2 WHERE id = ?1").bind(card.id, SCOOTER).run();
  const key = `inbound-email/2026-11-15/first-read-${label}.eml`;
  store.set(key, new TextEncoder().encode([`From: Scooter Taylor <${SCOOTER}>`, "Subject: Re: Porter: dashboard", "", words].join("\r\n")));
  const inm = `inm_first_read_${label}`;
  const at = new Date(Date.now() - minutesAgo * 60_000 - 1_000).toISOString();
  await env.WP_OS_DB.prepare(
    `INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, mail_authority_json, firm_scope, work_card_id)
     VALUES (?1, ?2, ?3, ?4, 'os@joinwestpeek.com', 'Re: Porter: dashboard', ?5, 100, ?6, 'west-peek', ?7)`,
  ).bind(inm, `first-read-${label}-${seq}@mail.test`, key, `Scooter Taylor <${SCOOTER}>`, at, JSON.stringify({ passed: true, partner: SCOOTER }), card.id).run();
  for (const f of FILES) {
    await env.WP_OS_DB.prepare("INSERT INTO request_attachment (id, work_card_id, filename, media_type, bytes, eml_key) VALUES (?1, ?2, ?3, 'application/octet-stream', 10, ?4)").bind(`ra_${label}_${f}`, card.id, f, key).run();
  }
  return { cardId: card.id, inm };
}

/** Only this card is in reach of the sweep's claim: every other card is leased far away. */
async function claimable(cardId: string): Promise<boolean> {
  await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = '2999-01-01T00:00:00.000Z' WHERE id <> ?1").bind(cardId).run();
  await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(cardId).run();
  const card = await claimNextCard(env, new Date());
  if (card) await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL, work_attempts = 0, state = 'OPEN' WHERE id = ?1").bind(card.id).run();
  return card?.id === cardId;
}

const understoodRow = (inm: string) => env.WP_OS_DB.prepare("SELECT state, via, reader, brief_json, detail FROM partner_understood WHERE inbound_message_id = ?1").bind(inm).first<{ state: string; via: string | null; reader: string | null; brief_json: string | null; detail: string | null }>();
const gotIts = (from: number) => sent.slice(from).filter((m) => m.to === SCOOTER && /got it/i.test(m.subject));

beforeAll(async () => {
  t = await createTestDb();
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url instanceof Request ? url.url : url);
    if (u.includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    if (u.includes("generativelanguage.googleapis.com")) {
      geminiCalls.push(String(init?.body ?? ""));
      if (geminiDown) return new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429 });
      const said = firstRead({ asks: ["Keep this pipeline studio-only."] });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: said }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${u}`);
  });
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
    WP_OS_DOCUMENTS: {
      put: async (key: string, body: Uint8Array | string) => { store.set(key, typeof body === "string" ? new TextEncoder().encode(body) : body); return { key }; },
      get: async (key: string) => { const b = store.get(key); return b ? { text: async () => new TextDecoder().decode(b), arrayBuffer: async () => b.slice().buffer } : null; },
    } as never,
  } as Partial<Env>);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

describe("the brief comes first, and the employee waits for it", () => {
  it("a reader that failed holds the card; a reader that answers writes every ask, the holds and the files, then the card starts from them", async () => {
    const { cardId, inm } = await partnerEmail("waits");
    expect(await claimable(cardId), "nobody starts before the first read").toBe(false);

    const before = sent.length;
    await sendUnderstoodReplies(env, new Date(), [failing, ...allOut.slice(1)]);
    expect(gotIts(before), "no Got it before a real read").toHaveLength(0);
    expect((await understoodRow(inm))!.detail).toMatch(/^WAITING_FOR_READER/);
    expect(await claimable(cardId), "the employee keeps waiting while the reader is retried").toBe(false);

    await sendUnderstoodReplies(env, new Date(), [readerSaying("CLAUDE", GOOD)]);
    const asks = (await env.WP_OS_DB.prepare("SELECT words FROM partner_ask WHERE inbound_message_id = ?1 ORDER BY seq").bind(inm).all<{ words: string }>()).results!.map((a) => a.words);
    expect(asks, "nine numbered changes plus one questions item; the praise line and the holds are not asks").toHaveLength(10);
    expect(asks[0]).toBe("Keep this pipeline studio-only.");
    expect(asks[8]).toBe('Remove "Source" from the deal card.');
    const row = (await understoodRow(inm))!;
    expect(row.state).toBe("SENT");
    expect(row.reader).toBe("CLAUDE");
    const brief = JSON.parse(row.brief_json!) as { holds: string[]; files: Array<{ filename: string; purpose: string | null }> };
    expect(brief.holds).toEqual(["Preview first, nothing live until I say so.", "No client names on it without my written OK."]);
    expect(brief.files).toEqual([{ filename: "wireframe.png", purpose: "the layout to follow for Discovery" }, { filename: "pricing.xlsx", purpose: "the per-service prices for the Quote" }]);

    const got = gotIts(before);
    expect(got).toHaveLength(1);
    expect(got[0]!.text).toMatch(/\b10\b\** things you asked/);
    expect(got[0]!.text).toContain('"No client names on it without my written OK."');

    // The employee's own input is the same brief the Got it told him.
    const practices = await practicesForCard(env, cardId);
    for (const a of asks) expect(practices).toContain(a);
    expect(practices).toContain("No client names on it without my written OK.");
    expect(practices).toContain("pricing.xlsx: the per-service prices for the Quote");
    expect(practices).toContain("read by CLAUDE");
    expect(await claimable(cardId), "the brief is on the card, so the employee starts").toBe(true);
  });

  it(`past ${FIRST_READ_WAIT_MINUTES} minutes with no read nothing is acted on (her ruling 10 Dec 2026): no Got it, no brief, the card not started; the first model read then sends the one Got it and the card starts`, async () => {
    const { cardId, inm } = await partnerEmail("ten", FIRST_READ_WAIT_MINUTES + 1);
    expect(await claimable(cardId), "not before the first-read step has reached it").toBe(false);
    const before = sent.length;
    await sendUnderstoodReplies(env, new Date(), [failing]);
    expect(gotIts(before), "no Got it from the word lists, however long it has waited").toHaveLength(0);
    const held = (await understoodRow(inm))!;
    expect(held.detail, "held, read again on a later tick").toMatch(/^WAITING_FOR_READER/);
    expect(held.brief_json, "no brief saved without a read").toBeNull();
    expect(await claimable(cardId), "past ten minutes the employee still waits for a model read").toBe(false);

    // A model reads it on a later tick: one Got it, the holds from the read, and the card starts.
    await sendUnderstoodReplies(env, new Date(), [readerSaying("CLAUDE", GOOD)]);
    expect(gotIts(before)).toHaveLength(1);
    const row = (await understoodRow(inm))!;
    expect([row.state, row.reader]).toEqual(["SENT", "CLAUDE"]);
    expect((JSON.parse(row.brief_json!) as { holds: string[] }).holds, "the model's read finds his holds").toEqual(HOLDS.split(/(?<=\.) /));
    expect(await claimable(cardId)).toBe(true);
  });

  it("with every reader out, nothing is acted on: no Got it, no brief, the employee does not start; the email is read again and the first model read sends the one Got it", async () => {
    const { cardId, inm } = await partnerEmail("allout");
    const before = sent.length;
    await sendUnderstoodReplies(env, new Date(), allOut);
    expect(gotIts(before), "no Got it without a model read").toHaveLength(0);
    const held = (await understoodRow(inm))!;
    expect(held.detail).toMatch(/^WAITING_FOR_READER/);
    expect(held.brief_json).toBeNull();
    expect(await claimable(cardId), "the employee does not start on a guessed brief").toBe(false);

    await sendUnderstoodReplies(env, new Date(), [readerSaying("CLAUDE", GOOD)]);
    expect(gotIts(before)).toHaveLength(1);
    expect(gotIts(before)[0]!.text).toMatch(/\b10\b\** things you asked/);
    const row = (await understoodRow(inm))!;
    expect([row.state, row.reader]).toEqual(["SENT", "CLAUDE"]);
    expect(await claimable(cardId)).toBe(true);
  });
});

describe("the reader ladder, through the real router", () => {
  beforeAll(async () => {
    await t.db
      .prepare(
        `INSERT INTO budget_policy (id, firm_scope, cost_mode, privacy_mode, daily_cap_usd, per_run_cap_usd, honours_pins, prefers_frontier, spend_lever, defer_non_critical, set_by)
         VALUES ('bp_first_read', 'west-peek', 'NORMAL', 'FRONTIER', 500, 500, 1, 0, 'FREE_ONLY', 0, 'fu_sequoia_taylor')`,
      )
      .run();
    // Claude and Codex are awake and out of usage.
    for (const seat of ["claude_code", "codex"] as const) await recordHeartbeat(env, { seat, deviceId: "mac-test", hostname: "test-mac", capabilities: [] });
    await t.db.prepare("UPDATE subscription_seat_device SET exhausted_until = '2999-01-01T00:00:00.000Z', exhausted_reason = 'usage limit reached'").run();
  });

  const routed = (extra: Partial<Env>): Env => makeTestEnv(t.db, { GEMINI_API_KEY: "g", ...extra } as Partial<Env>);

  /*
   * THE FIRST READ IS CLAUDE'S, AS THE CHIEF (her rulings 9 Dec 2026: "stupid models shouldnt get the first read when we
   * are sending things" and "walker for scooter and wren for me"). Rewritten from "free Gemini first" (#657, 4 Dec), at
   * least as strictly: every free lane is a spy that must never be called, for any sender or any text.
   */
  const claude = (said: () => string) => {
    const bodies: string[] = [];
    const prev = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url instanceof Request ? url.url : url);
      if (u.includes("api.anthropic.com")) {
        bodies.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ model: "claude-sonnet-5", content: [{ type: "text", text: said() }], usage: { input_tokens: 10, output_tokens: 10 }, stop_reason: "end_turn" }), { status: 200 });
      }
      return prev(url, init);
    });
    return { bodies, restore: () => vi.stubGlobal("fetch", prev) };
  };
  const freeSpy = () => ({ run: vi.fn(async () => ({ response: firstRead({ asks: ["a free model answered"] }) })) });
  // Production's lever is FREE_ONLY (budget_policy, set 29 Sep 2026, read 10 Dec); there no paid step runs, so the paid-step cases set MODERATE.
  let levers = 0;
  const lever = (to: string) => t.db.prepare(
    `INSERT INTO budget_policy (id, firm_scope, cost_mode, privacy_mode, daily_cap_usd, per_run_cap_usd, honours_pins, prefers_frontier, spend_lever, defer_non_critical, set_by)
     VALUES (?1, 'west-peek', 'NORMAL', 'FRONTIER', 500, 500, 1, 0, ?2, 0, 'fu_sequoia_taylor')`).bind(`bp_first_read_${++levers}`, to).run();
  const withClaude = (extra: Partial<Env> = {}) => routed({ WP_ANTHROPIC_API_KEY: "ant-key", WP_GEMINI_API_KEY: "g", OPENROUTER_API_KEY: "or", ...extra });
  const runRow = (id: string) => t.db.prepare("SELECT r.ai_employee_id AS chief, p.provider_key AS lane, g.explanation FROM ai_run r JOIN provider_registry p ON p.id = r.provider_id LEFT JOIN ai_run_routing g ON g.ai_run_id = r.id WHERE r.id = ?1").bind(id).first<{ chief: string | null; lane: string; explanation: string | null }>();

  it("with the seats out, Claude API reads it on the first_read kind as Wren, and no free lane (Gemini, Workers AI, OpenRouter) is ever asked", async () => {
    await lever("MODERATE");
    onTestFinished(async () => { await lever("FREE_ONLY"); });
    const ai = freeSpy();
    const api = claude(() => firstRead({ asks: ["Hide the venue fields for a livestream."], holds: ["Preview first, nothing live until I say so."], next: "On it." }));
    const before = geminiCalls.length;
    try {
      const out = await understand(withClaude({ AI: ai as unknown as Env["AI"] }), { subject: "venue", written: "Hide the venue fields for a livestream. Preview first, nothing live until I say so.", read: FIRST_READERS, employeeId: null, firmScope: "west-peek", from: "Sequoia <sequoia@westpeek.ventures>" });
      expect(out.asks).toEqual(["Hide the venue fields for a livestream."]);
      expect(out.brief.holds).toEqual(["Preview first, nothing live until I say so."]);
      expect(api.bodies.length, "Claude API read it").toBe(1);
      expect(api.bodies[0], "read with Wren's own role").toMatch(/You are Wren/);
      const row = (await runRow(out.runIds[0]!))!;
      expect([row.chief, row.lane]).toEqual(["aie_wren", "anthropic"]);
      expect(row.explanation ?? "").toContain("model_plan_kind=FIRST_READ");
    } finally { api.restore(); }
    expect(geminiCalls.length, "free Gemini was never asked").toBe(before);
    expect(ai.run, "Workers AI was never asked").not.toHaveBeenCalled();
  });

  it("Scooter's mail is read as Walker, who may read and route and does what he asks without a second yes", async () => {
    await lever("MODERATE");
    onTestFinished(async () => { await lever("FREE_ONLY"); });
    const api = claude(() => firstRead({ asks: ["Book the Top Barz room."] }));
    try {
      const out = await understand(withClaude(), { subject: "room", written: "Book the Top Barz room.", read: FIRST_READERS, employeeId: null, firmScope: "west-peek", from: SCOOTER });
      expect((await runRow(out.runIds[0]!))!.chief).toBe("aie_walker");
      expect(api.bodies[0]).toMatch(/You are Walker/);
      expect(api.bodies[0]).toMatch(/without asking him for a second yes/);
    } finally { api.restore(); }
  });

  it("a chief who is off, or whose read is unreadable, falls back to a plain Claude first read, never a free model, with CHIEF_READ_FELL_BACK and the reason", async () => {
    await lever("MODERATE");
    onTestFinished(async () => { await lever("FREE_ONLY"); });
    const ai = freeSpy();
    const before = geminiCalls.length;
    const fellBack = async () => (await t.db.prepare("SELECT payload_json FROM event_record WHERE event_type = 'CHIEF_READ_FELL_BACK' ORDER BY rowid DESC LIMIT 1").first<{ payload_json: string }>())?.payload_json ?? "";
    await t.db.prepare("UPDATE ai_employee SET status = 'PAUSED' WHERE id = 'aie_wren'").run();
    let api = claude(() => firstRead({ asks: ["Send the deck."] }));
    try {
      const out = await understand(withClaude({ AI: ai as unknown as Env["AI"] }), { subject: "deck", written: "Send the deck.", read: FIRST_READERS, employeeId: null, firmScope: "west-peek", from: "sequoia@westpeek.ventures" });
      expect(out.asks).toEqual(["Send the deck."]);
      expect(api.bodies[0], "the fallback has no chief persona").not.toMatch(/You are Wren/);
      expect((await runRow(out.runIds.at(-1)!))!.lane).toBe("anthropic");
      expect(await fellBack()).toMatch(/CHIEF_OFF/);
    } finally { api.restore(); await t.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_wren'").run(); }
    // Bad output from the chief twice (the read and its one repair): the same mail is read again, plainly.
    let n = 0;
    api = claude(() => (n++ < 2 ? "Sure! I will handle it." : firstRead({ asks: ["Send the deck."] })));
    try {
      const out = await understand(withClaude({ AI: ai as unknown as Env["AI"] }), { subject: "deck", written: "Send the deck.", read: FIRST_READERS, employeeId: null, firmScope: "west-peek", from: "sequoia@westpeek.ventures" });
      expect(out.asks).toEqual(["Send the deck."]);
      expect(api.bodies.length).toBeGreaterThanOrEqual(2);
      expect(await fellBack()).toMatch(/unreadable|shape|schema|parse/i);
    } finally { api.restore(); }
    expect(geminiCalls.length).toBe(before);
    expect(ai.run).not.toHaveBeenCalled();
  });

  it("a chief's answer in the wrong shape is asked for once more, so the chief still reads it", async () => {
    await lever("MODERATE");
    onTestFinished(async () => { await lever("FREE_ONLY"); });
    const events = async () => (await t.db.prepare("SELECT COUNT(*) AS c FROM event_record WHERE event_type = 'CHIEF_READ_FELL_BACK'").first<{ c: number }>())!.c;
    const before = await events();
    let n = 0;
    const api = claude(() => (n++ === 0 ? "Sure! I will handle it." : firstRead({ asks: ["Send the deck."] })));
    try {
      const out = await understand(withClaude(), { subject: "deck", written: "Send the deck.", read: FIRST_READERS, employeeId: null, firmScope: "west-peek", from: PARTNERS[0]!.email });
      expect(out.asks).toEqual(["Send the deck."]);
      expect(api.bodies.length).toBe(2);
      expect(api.bodies[1], "told what was wrong, still as the chief").toMatch(/last answer was refused/);
      expect(api.bodies[1]).toMatch(/You are Wren/);
      expect(await events()).toBe(before);
    } finally { api.restore(); }
  });

  it("a plain first read (no chief) whose West Peek key is out of credit never sends seq.taylor's key", async () => {
    await lever("MODERATE");
    onTestFinished(async () => { await lever("FREE_ONLY"); });
    await t.db.prepare("UPDATE ai_employee SET status = 'PAUSED' WHERE id = 'aie_wren'").run();
    const keys: string[] = [];
    const prev = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url instanceof Request ? url.url : url);
      if (!u.includes("api.anthropic.com")) return prev(url, init);
      const key = new Headers(init?.headers).get("x-api-key") ?? "";
      keys.push(key);
      if (key === "seq-key") return new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: firstRead({ asks: ["Send the deck."] }) }], usage: { input_tokens: 10, output_tokens: 10 }, stop_reason: "end_turn" }), { status: 200 });
      return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }), { status: 400 });
    });
    try {
      await understand(withClaude({ WP_ANTHROPIC_API_KEY_SEQ: "seq-key" } as Partial<Env>), { subject: "deck", written: "Send the deck.", read: FIRST_READERS, employeeId: null, firmScope: "west-peek", from: "sequoia@westpeek.ventures" });
      expect(keys.length, "West Peek's key was asked").toBeGreaterThan(0);
      expect(keys).not.toContain("seq-key");
    } finally { vi.stubGlobal("fetch", prev); await t.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_wren'").run(); }
  });

  it("with every Claude lane out the first read ends with no model read (the OS's own), never a free model", async () => {
    await lever("MODERATE");
    onTestFinished(async () => { await lever("FREE_ONLY"); });
    const ai = freeSpy();
    const before = geminiCalls.length;
    const out = await understand(routed({ AI: ai as unknown as Env["AI"], WP_GEMINI_API_KEY: "g", OPENROUTER_API_KEY: "or" }), { subject: "pipeline", written: "Keep this pipeline studio-only.", read: FIRST_READERS, employeeId: null, firmScope: "west-peek", from: SCOOTER });
    expect(out.via).not.toBe("MODEL");
    expect(out.brief.reader).toBeNull();
    expect(geminiCalls.length).toBe(before);
    expect(ai.run).not.toHaveBeenCalled();
  });

  /*
   * A MODEL THE VENDOR RETIRED IS TRIED ONCE, NEVER AGAIN (partner tail, 2 Dec 2026, TLC-4Z98SV). Cloudflare retired
   * qwen3-30b on 20 Nov; it stayed ACTIVE, and the read of the owner's "Approve all" stopped on its last rung with
   * "5028: … was deprecated on 2026-11-20". The other two Workers AI models answer badly here so the chain reaches it.
   */
  it("a Workers AI model Cloudflare says is deprecated leaves the catalogue, and the next read never asks it", async () => {
    const QWEN = "@cf/qwen/qwen3-30b-a3b-fp8";
    // Free Gemini leads READING (draft 3); it is spent here so the chain reaches Workers AI's models. READING is no
    // longer the first read's kind (9 Dec 2026), so this reads on READING itself, on the account's own binding.
    const workersAiReader: Reader = {
      name: "WORKERS_AI",
      read: async (e, input) => {
        const { run } = await runAi(e, { purpose: input.purpose, actor: { type: "AI", roles: [], firmScopes: [input.firmScope] } as never, inputs: [input.prompt], ...(input.output ? { output: input.output } : {}), sensitivity: "INTERNAL" as never, budgetContext: { judgement: true, neverPaid: true, kind: "READING", ownBinding: true, providerKey: "workers_ai" }, routing: { category: "OPERATIONS" } });
        return { ok: run.status === "COMPLETED", text: run.output_text ?? "", detail: run.failure_reason ?? run.status, runId: run.id };
      },
    };
    onTestFinished(() => { geminiDown = false; });
    geminiDown = true;
    await t.db.prepare("UPDATE provider_model SET status = 'ACTIVE' WHERE model = ?1").bind(QWEN).run();
    await t.db.prepare("DELETE FROM provider_lane_health").run();
    const seen: string[] = [];
    const ai = {
      run: async (model: string) => {
        seen.push(model);
        if (model === QWEN) throw new Error(`5028: ${QWEN} was deprecated on 2026-11-20. See the model catalog for alternatives: https://developers.cloudflare.com/workers-ai/models/`);
        return {};
      },
    };
    const reads = (): Promise<unknown> =>
      understand(routed({ AI: ai as unknown as Env["AI"] }), { subject: "venue", written: "Hide the venue fields for a livestream.", read: [workersAiReader], employeeId: null, firmScope: "west-peek" });
    await reads();
    expect(seen, "the chain reached the retired model").toContain(QWEN);
    const row = await t.db.prepare("SELECT status FROM provider_model WHERE model = ?1").bind(QWEN).first<{ status: string }>();
    expect(row?.status).toBe("DEPRECATED");
    const ev = await t.db
      .prepare("SELECT payload_json FROM event_record WHERE event_type = 'provider_model.retired_by_vendor' AND object_id = ?1")
      .bind(`prov_workers_ai:${QWEN}`)
      .all<{ payload_json: string }>();
    expect(ev.results).toHaveLength(1);
    // The two models that merely answered badly are not retired: only the vendor's own "deprecated" retires.
    const others = await t.db
      .prepare("SELECT status FROM provider_model WHERE provider_id = 'prov_workers_ai' AND model <> ?1")
      .bind(QWEN)
      .all<{ status: string }>();
    expect(others.results.map((r) => r.status)).toEqual(["ACTIVE", "ACTIVE"]);
    seen.length = 0;
    await reads();
    expect(seen.length, "Workers AI was still asked on the second read").toBeGreaterThan(0);
    expect(seen).not.toContain(QWEN);
    geminiDown = false;
  });

  it("routes ordinary chief text unchanged on Workers AI and masks a committed LP's name (names only)", async () => {
    await t.db.prepare("INSERT INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lpr_chief_masked', 'Larkspur Lantern Holdings', 'FAMILY_OFFICE', 'COMMITTED', 'test')").run();
    let answer = "Tickets grouped by section.";
    const ai = { run: vi.fn(async () => ({ response: answer })) };
    const read = (prompt: string) => maskedFreeRead(routed({ AI: ai as unknown as Env["AI"], WP_OS_CHIEF_WORKERS_AI_FREE_ONLY: "true" }), { prompt, firmScope: "west-peek", employeeId: null, purpose: "Chief session draft after seat outage" }, "workers_ai");
    try {
      const everyday = "Group the $25 community event tickets by section.";
      expect(await read(everyday)).toMatchObject({ ok: true, reader: "WORKERS_AI" });
      expect(JSON.stringify(ai.run.mock.calls.at(-1))).toContain(everyday);
      const before = ai.run.mock.calls.length;
      answer = "Draft for [Investor A].";
      expect(await read("Draft a thank-you to Larkspur Lantern Holdings for hosting the dinner.")).toMatchObject({ ok: true, text: "Draft for Larkspur Lantern Holdings." });
      expect(ai.run.mock.calls.length).toBe(before + 1);
      expect(JSON.stringify(ai.run.mock.calls.at(-1))).toContain("[Investor A]");
      expect(JSON.stringify(ai.run.mock.calls.at(-1))).not.toMatch(/Larkspur/i);
    } finally {
      await t.db.prepare("DELETE FROM lp_record WHERE id = 'lpr_chief_masked'").run();
    }
  });

  it("skips the free lane before dispatch if the LP records could not be read", async () => {
    const ai = { run: vi.fn(async () => ({ response: "x" })) };
    const unreadable = routed({ AI: ai as unknown as Env["AI"], WP_OS_CHIEF_WORKERS_AI_FREE_ONLY: "true" });
    unreadable.WP_OS_DB = new Proxy(unreadable.WP_OS_DB, {
      get(target, key) {
        if (key === "prepare") return (sql: string) => {
          if (sql.includes("FROM lp_record r")) throw new Error("fixture DB read outage");
          return target.prepare(sql);
        };
        return Reflect.get(target, key);
      },
    });
    const result = await maskedFreeRead(unreadable, { prompt: "Summarize the notes.", firmScope: "west-peek", employeeId: null, purpose: "Chief session draft after seat outage" }, "workers_ai");
    expect(result).toMatchObject({ ok: false, out: true, detail: expect.stringContaining("unreadable") });
    expect(ai.run).not.toHaveBeenCalled();
  });

  it("requires a verified free-only Workers AI binding for chief fallback drafts", async () => {
    const ai = { run: vi.fn(async () => ({ response: "This binding would bill." })) };
    const input = { prompt: "Draft the event schedule.", firmScope: "west-peek", employeeId: null, purpose: "Chief session draft after seat outage" };
    const out = await maskedFreeRead(routed({ AI: ai as unknown as Env["AI"] }), input, "workers_ai");
    expect(out.ok).toBe(false);
    expect(ai.run).not.toHaveBeenCalled();
    const capped = await maskedFreeRead(routed({ AI: ai as unknown as Env["AI"], WP_OS_CHIEF_WORKERS_AI_FREE_ONLY: "true" }), input, "workers_ai");
    expect(capped).toMatchObject({ ok: true, reader: "WORKERS_AI" });
    expect(ai.run).toHaveBeenCalledTimes(1);
    ai.run.mockRejectedValue(new Error("Workers Free quota exhausted"));
    const quota = await maskedFreeRead(routed({ AI: ai as unknown as Env["AI"], WP_OS_CHIEF_WORKERS_AI_FREE_ONLY: "true" }), input, "workers_ai");
    expect(quota.ok).toBe(false);
  });

  it("a Scooter email with names reaches each free lane of the chiefs' order, with every name masked", async () => {
    const bodies: string[] = [];
    const ai = { run: vi.fn(async (_model: string, input: unknown) => { bodies.push(JSON.stringify(input)); return { response: "Thanks noted." }; }) };
    const live = routed({ AI: ai as unknown as Env["AI"], WP_OS_CHIEF_WORKERS_AI_FREE_ONLY: "true", OPENROUTER_API_KEY: "fixture-key" });
    const prompt = "From: Scooter <scooter@example.com>\nPlease thank Marisol Vantongeren <marisol@example.com> for hosting. The management fee is 1.75%.\nScooter";
    const { chiefDraftLanes } = await import("../src/worker/services/partnerSession");
    expect(chiefDraftLanes()).toEqual(["workers_ai", "google_free", "openrouter_free"]);
    const prev = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url instanceof Request ? url.url : url);
      bodies.push(String(init?.body ?? ""));
      const usage = { promptTokenCount: 1, candidatesTokenCount: 1 };
      if (u.includes("generativelanguage.googleapis.com")) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Thanks noted." }] }, finishReason: "STOP" }], usageMetadata: usage }), { status: 200 });
      return new Response(JSON.stringify({ choices: [{ message: { content: "Thanks noted." }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
    });
    try {
      for (const lane of chiefDraftLanes()) {
        bodies.length = 0;
        const out = await maskedFreeRead(live, { prompt, firmScope: "west-peek", employeeId: null, purpose: "Chief session draft after seat outage" }, lane);
        expect(out, lane).toMatchObject({ ok: true });
        const wire = bodies.join("\n");
        expect(wire, `${lane} was asked`).toContain("The management fee is 1.75%");
        expect(wire, lane).not.toMatch(/Scooter|Marisol|Vantongeren|@example\.com/i);
      }
    } finally {
      vi.stubGlobal("fetch", prev);
    }
  });

  it("the asks-at-done read asks her plan seats first: while a seat answers, no free lane sees partner mail", async () => {
    await t.db.prepare("UPDATE subscription_seat_device SET exhausted_until = NULL, exhausted_reason = NULL").run();
    for (const seat of ["claude_code", "codex"] as const) await recordHeartbeat(env, { seat, deviceId: "mac-test", hostname: "test-mac", capabilities: [] });
    const spy = freeSpy();
    const live = routed({ AI: spy as unknown as Env["AI"], WP_OS_CHIEF_WORKERS_AI_FREE_ONLY: "true", OPENROUTER_API_KEY: "fixture-key" });
    const fetched: string[] = [];
    const prev = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL | Request) => { fetched.push(String(url instanceof Request ? url.url : url)); return new Response("{}", { status: 500 }); });
    let waiting = true;
    const mac = (async () => {
      while (waiting) {
        const run = await claimRun(live, "mac-test", ["claude_code", "codex"], new Date(), ["ANSWER"]);
        if (run) await reportRun(live, { runId: run.id, deviceId: "mac-test", outputText: "the seat answered" });
        else await new Promise((r) => setTimeout(r, 20));
      }
    })();
    try {
      const out = await confidentialSeatRead(live, { prompt: "Ask: thank the host. Report: done.", firmScope: "west-peek", employeeId: null, purpose: "Mark each ask against the done report" });
      expect(out).toMatchObject({ ok: true, text: "the seat answered" });
      expect(spy.run, "no free lane was asked").not.toHaveBeenCalled();
      expect(fetched.filter((u) => /googleapis|openrouter/.test(u))).toEqual([]);
    } finally {
      waiting = false;
      await mac;
      vi.stubGlobal("fetch", prev);
      await t.db.prepare("UPDATE subscription_seat_device SET exhausted_until = '2999-01-01T00:00:00.000Z', exhausted_reason = 'usage limit reached'").run();
    }
  });

  it("a confidential asks-at-done read with the seats out reaches no free lane", async () => {
    const spy = freeSpy();
    const live = routed({ AI: spy as unknown as Env["AI"], WP_OS_CHIEF_WORKERS_AI_FREE_ONLY: "true" });
    const out = await confidentialSeatRead(live, { prompt: "Ask: send the note. Report: done.", firmScope: "west-peek", employeeId: null, purpose: "Mark each ask against the done report", confidential: true });
    expect(out.ok).toBe(false);
    expect(spy.run).not.toHaveBeenCalled();
  });

  it("the asks-at-done read sends a Scooter email with names to the free lanes with every name masked", async () => {
    const bodies: string[] = [];
    const ai = { run: vi.fn(async (_model: string, input: unknown) => { bodies.push(JSON.stringify(input)); return { response: "Thanks noted." }; }) };
    const live = routed({ AI: ai as unknown as Env["AI"], WP_OS_CHIEF_WORKERS_AI_FREE_ONLY: "true", OPENROUTER_API_KEY: "fixture-key" });
    const prompt = "From: Scooter <scooter@example.com>\nAsk: thank Marisol Vantongeren <marisol@example.com> for hosting. The hosting fee is 1.75%.\nReport: done.";
    const prev = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url instanceof Request ? url.url : url);
      bodies.push(String(init?.body ?? ""));
      const usage = { promptTokenCount: 1, candidatesTokenCount: 1 };
      if (u.includes("generativelanguage.googleapis.com")) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Thanks noted." }] }, finishReason: "STOP" }], usageMetadata: usage }), { status: 200 });
      return new Response(JSON.stringify({ choices: [{ message: { content: "Thanks noted." }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
    });
    try {
      const out = await confidentialSeatRead(live, { prompt, firmScope: "west-peek", employeeId: null, purpose: "Mark each ask against the done report" });
      expect(out).toMatchObject({ ok: true });
      expect(bodies.length, "a free lane was asked").toBeGreaterThan(0);
      const wire = bodies.join("\n");
      expect(wire).toContain("The hosting fee is 1.75%");
      expect(wire).not.toMatch(/Scooter|Marisol|Vantongeren|@example\.com/i);
    } finally {
      vi.stubGlobal("fetch", prev);
    }
  });
});

describe("the Mac fallback with usage out", () => {
  it("goes straight to Sequoia's desk with the reason, and opens no session nobody can start", async () => {
    const { inm } = await partnerEmail("mac");
    const msg = (await env.WP_OS_DB.prepare("SELECT message_id FROM inbound_message WHERE id = ?1").bind(inm).first<{ message_id: string }>())!.message_id;
    const cardsBefore = Number((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card").first<{ n: number }>())!.n);
    const card = await handOffUnreadableMail(env, { messageId: msg, sender: SCOOTER, subject: "Re: Porter: dashboard", headers: new Headers({ from: SCOOTER }) });
    expect(card).toBeNull();
    expect(Number((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card").first<{ n: number }>())!.n)).toBe(cardsBefore);
    const desk = await env.WP_OS_DB.prepare("SELECT title, body FROM notification WHERE firm_user_id = 'fu_sequoia_taylor' AND dedupe_key = ?1").bind(`inbound_email_hand_off_usage_out:${msg}`).first<{ title: string; body: string }>();
    expect(desk!.title).toMatch(/out of usage/);
    expect(desk!.body).toContain("usage is spent");
  });
});

describe("holds are constraints; his open questions are a list of their own", () => {
  it("the reader decides holds and questions; the word lists decide only when no model answered", async () => {
    const written = [
      "Don't delete or change those tracker rows.",
      "Whether to keep a separate livestream rate card is still open.",
      "I'm also questioning whether we need the Scale field.",
      "Is a Lead anything that came in?",
    ].join("\n");
    const open = ["Whether to keep a separate livestream rate card is still open.", "I'm also questioning whether we need the Scale field.", "Is a Lead anything that came in?"];
    // The reader is told what a hold and a question are (the shape's field descriptions), so the rule is the model's.
    const shape = JSON.stringify(jsonSchemaOf(UNDERSTOOD_OUTPUT));
    expect(shape).toContain("never a question or something he leaves open");
    expect(shape).toContain("including lines with no question mark");
    // A model read lands as the model said; a line it put in both lists lands once, as a question.
    const said = firstRead({ asks: ["Don't delete or change those tracker rows."], holds: ["Don't delete or change those tracker rows.", "Is a Lead anything that came in?"], questions: open });
    const read = await understand(env, { subject: "q", written, read: [readerSaying("CLAUDE", said)], employeeId: null, firmScope: "west-peek" });
    expect(read.brief.holds).toEqual(["Don't delete or change those tracker rows."]);
    expect(read.brief.questions).toEqual(open);
    // No regex is merged into a model read: what the model left out stays out.
    const fewer = await understand(env, { subject: "q", written, read: [readerSaying("CLAUDE", firstRead({ asks: ["Don't delete or change those tracker rows."], holds: ["Don't delete or change those tracker rows."], questions: ["Is a Lead anything that came in?"] }))], employeeId: null, firmScope: "west-peek" });
    expect(fewer.brief.questions).toEqual(["Is a Lead anything that came in?"]);
    // No model answered: the word lists read his sentences, a question is never a hold, and the log says so.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const os = await understand(env, { subject: "q", written, read: allOut, employeeId: null, firmScope: "west-peek" });
    expect(warn.mock.calls.some(([m]) => String(m).includes(NO_MODEL_READER))).toBe(true);
    warn.mockRestore();
    for (const q of open) expect(os.brief.holds, "the word lists' read: no question is a hold").not.toContain(q);
    expect(os.brief.questions).toEqual(open);
  });
});

describe("what the reader could not pin down", () => {
  it("an UNCLEAR line reaches the brief and the employee's input, which says to ask every item, numbered, and build the rest", async () => {
    const words = "Swap the hero photo for the new one. Move the pricing below the case studies.";
    const said = firstRead({ asks: ["Swap the hero photo for the new one.", "Move the pricing below the case studies."], unclear: [{ words: "Swap the hero photo for the new one", missing: "two new photos are attached and he does not say which" }, { words: "words he never wrote", missing: "dropped" }] });
    const { cardId, inm } = await partnerEmail("unclear", 0, words);
    await sendUnderstoodReplies(env, new Date(), [readerSaying("CLAUDE", said)]);
    const brief = JSON.parse((await understoodRow(inm))!.brief_json!) as { unclear: Array<{ words: string; missing: string }> };
    expect(brief.unclear).toEqual([{ words: "Swap the hero photo for the new one", missing: "two new photos are attached and he does not say which" }]);
    const practices = await practicesForCard(env, cardId);
    expect(practices).toContain("Before asking, try to resolve each one from the brain");
    expect(practices).toContain("numbered, in one email; never merge, drop or guess");
    expect(practices).toContain("say in your result how each one was resolved");
    expect(practices).toContain('"Swap the hero photo for the new one": two new photos are attached and he does not say which');
  });
});

describe("nothing he said is dropped", () => {
  it("twelve questions all reach the brief and the employee's input", async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `Should item ${i + 1} stay on the page?`);
    const { cardId, inm } = await partnerEmail("twelve", 0, ["Tidy the page.", ...twelve].join("\n"));
    await sendUnderstoodReplies(env, new Date(), [readerSaying("CLAUDE", firstRead({ asks: ["Tidy the page."], questions: twelve }))]);
    const brief = JSON.parse((await understoodRow(inm))!.brief_json!) as { questions: string[] };
    expect(brief.questions).toEqual(twelve);
    const practices = await practicesForCard(env, cardId);
    for (const q of twelve) expect(practices).toContain(q);
  });
});

describe("his questions are steady", () => {
  it("with no model the dashboard email gives the same questions every read; a model read's questions are only his words", async () => {
    const os = await understand(env, { subject: "d", written: DASHBOARD, read: allOut, employeeId: null, firmScope: "west-peek" });
    const again = await understand(env, { subject: "d", written: DASHBOARD, read: allOut, employeeId: null, firmScope: "west-peek" });
    expect(os.brief.questions.length).toBeGreaterThan(0);
    expect(again.brief.questions).toEqual(os.brief.questions);
    const model = await understand(env, { subject: "d", written: DASHBOARD, read: [readerSaying("CLAUDE", firstRead({ asks: ["The pipeline home is in good shape."], questions: ["Is a Lead anything that came in?", "Should the chart show every month since 2019?"] }))], employeeId: null, firmScope: "west-peek" });
    const asked = model.brief.questions.filter((q) => q.startsWith("Did you mean this as a hold? "));
    expect(model.brief.questions.filter((q) => !asked.includes(q)), "a question he never wrote is dropped").toEqual(["Is a Lead anything that came in?"]);
    // The holds he typed that this reader left out are asked, never lost (review of #574), each quoting his own line.
    expect(asked).toEqual(['Did you mean this as a hold? "Preview first, nothing live until I say so."', 'Did you mean this as a hold? "No client names on it without my written OK."']);
    for (const q of asked) expect(DASHBOARD).toContain(/"(.*)"$/.exec(q)![1]!);
  });
});

describe("what the firm already knows is never asked", () => {
  it("an unclear item a settled fact answers never reaches the brief, the employee's input or a question", async () => {
    // What the OS holds about him: his two businesses are separate, each with its own site.
    await env.WP_OS_DB.prepare("INSERT OR REPLACE INTO partner_profile (partner_email, firm_scope, who) VALUES (?1, 'west-peek', ?2)")
      .bind(SCOOTER, "Runs West Peek Productions (its own site) and, separately, the Top Barz contest site.").run();
    let sawFacts = false;
    const reader: Reader = {
      name: "CLAUDE",
      read: async (_e, input) => {
        sawFacts = input.prompt.includes("separately, the Top Barz contest site");
        // A reader that sees the email alone cannot tell the two apart; one that sees the settled facts can.
        return { ok: true, detail: "ok", reader: "CLAUDE", text: sawFacts ? firstRead({ asks: ["Keep this pipeline studio-only."] }) : firstRead({ asks: ["Keep this pipeline studio-only."], unclear: [{ words: "Keep this pipeline studio-only", missing: "is Top Barz part of the studio?" }] }) };
      },
    };
    const { cardId, inm } = await partnerEmail("settled", 0, "Keep this pipeline studio-only. Leave the Top Barz rows out.");
    await sendUnderstoodReplies(env, new Date(), [reader]);
    expect(sawFacts, "the reader's prompt carries what the firm already knows").toBe(true);
    expect((JSON.parse((await understoodRow(inm))!.brief_json!) as { unclear: unknown[] }).unclear).toEqual([]);
    expect(await practicesForCard(env, cardId)).not.toContain("Unclear.");
  });
});

/*
 * #974, 1 Jan 2027: three rounds of code that split his sentences each lost words in a new way. So every builder gets
 * his email word for word beside the asks, and the reader's asks are used as it gave them. Every row below is one a
 * review found lost.
 */
describe("his words reach the builder whole, and no ask is cut down by code", () => {
  const LIST = ["1. Rename the first button.", "2. Move the calendar up."];
  let n = 0;
  // `listed` only where the reader's ask stands under his heading, which is put in front of it (27 Dec 2026).
  const ROWS: Array<{ name: string; under: string[]; asks: string[]; listed?: string[] }> = [
    { name: "two bullets, one quoted", under: ["- Make the logo bigger and bolder", "- Swap the hero photo for the new one"], asks: ["Make the logo bigger and bolder"] },
    { name: "two asks in one sentence", under: ["Please make the logo bigger on every page and take down the old schedule page."], asks: ["make the logo bigger on every page", "take down the old schedule page"] },
    { name: "a condition before the quote", under: ["If the sponsor signs off, add their logo to the top banner."], asks: ["If the sponsor signs off, add their logo to the top banner"] },
    { name: "a limit after the quote", under: ["Swap the hero photo for the new one but only on the Memphis page."], asks: ["Swap the hero photo for the new one but only on the Memphis page"] },
    { name: "a long lead-in", under: ["I would really like you to make the logo bigger."], asks: ["make the logo bigger"] },
    { name: "a second lead-in", under: ["We also need to swap the hero photo for the new one."], asks: ["swap the hero photo for the new one"] },
    { name: "a two-word sentence", under: ["Add captions."], asks: ["Add captions."] },
    { name: "a polite word inside the ask", under: ["Please add a thank you note to the sponsor page."], asks: ["add a thank you note to the sponsor page"] },
    { name: "a line ending in a comma", under: ["Make the logo bigger on every page,"], asks: ["Make the logo bigger on every page,"] },
    { name: "a line ending in a dash", under: ["Swap the hero photo -"], asks: ["Swap the hero photo -"] },
    { name: "a lead line the reader put into each ask", under: ["Take these off the Memphis page:", "- the old flyer", "- the sponsor strip"], asks: ["take the old flyer off the Memphis page", "take the sponsor strip off the Memphis page"] },
    { name: "a lead line over bare bullet quotes", under: ["Take these off the Memphis page:", "- the old flyer", "- the sponsor strip"], asks: ["the old flyer", "the sponsor strip"] },
    { name: "a lead line with a bullet skipped", under: ["Only on the Memphis page, please change these:", "- the header color", "- the footer link"], asks: ["the header color"] },
    { name: "a bullet skipped under Remove", under: ["Remove:", "- Old flyer", "- Sponsor strip"], asks: ["Old flyer"], listed: ["Remove: Old flyer"] },
  ];

  async function readEmail(under: string[], asks: string[]) {
    const written = [...LIST, "", ...under].join("\n");
    // Each row opens a card of its own: age the earlier ones, so the 20-an-hour loop stop stays out of the way.
    await env.WP_OS_DB.prepare("UPDATE work_card SET created_at = '2026-01-01T00:00:00.000Z' WHERE owner_id = 'aie_porter'").run();
    const { cardId, inm } = await partnerEmail(`whole-${++n}`, 0, written);
    await sendUnderstoodReplies(env, new Date(), [readerSaying("CLAUDE", firstRead({ asks }))]);
    const brief = JSON.parse((await understoodRow(inm))!.brief_json!) as { questions: string[] };
    const stored = (await env.WP_OS_DB.prepare("SELECT words FROM partner_ask WHERE work_card_id = ?1 ORDER BY seq").bind(cardId).all<{ words: string }>()).results.map((r) => r.words);
    return { brief, asks: stored, block: await practicesForCard(env, cardId), written };
  }

  it.each(ROWS)("$name", async ({ under, asks, listed }) => {
    const { asks: stored, block, written } = await readEmail(under, asks);
    expect(block, "the builder reads every line he wrote").toContain(written);
    expect(block).toContain("His email, word for word");
    expect(stored).toEqual([...LIST.map((l) => l.replace(/^\d\. /, "")), ...(listed ?? asks)]);
  });

  it("the reader is told that a line above a list applies to every item under it", async () => {
    const prompts: string[] = [];
    const { inm } = await partnerEmail(`whole-${++n}`, 0, "Take these off the Memphis page:\n- the old flyer");
    await sendUnderstoodReplies(env, new Date(), [{ name: "CLAUDE", read: async (_e, i) => { prompts.push(i.prompt); return { ok: true, text: firstRead({ asks: ["take the old flyer off the Memphis page"] }), detail: "ok", reader: "CLAUDE" }; } }]);
    expect(await understoodRow(inm)).toBeTruthy();
    expect(prompts.join("\n")).toContain("A line above a list applies to every item in it");
  });

  it("an ask with words that are not his is asked about, never built as written", async () => {
    const { brief, asks, block } = await readEmail(["Take the old flyer down."], ["Take the old flyer down.", "delete the whole archive"]);
    expect(asks).not.toContain("delete the whole archive");
    expect(brief.questions.join(" ")).toContain('not in your words: "delete the whole archive"');
    expect(block).toContain("delete the whole archive");
  });

  it("a \"not\" the reader added is not his, so that ask is asked about", async () => {
    const { brief, asks } = await readEmail(["Take the old flyer down."], ["do not take the old flyer down"]);
    expect(asks).not.toContain("do not take the old flyer down");
    expect(brief.questions.join(" ")).toContain("do not take the old flyer down");
  });

  it("a lead line over bullets is not listed again as a note, and a short or one-word bullet the reader skipped is noted", async () => {
    const out = await understand(env, { subject: "d", written: [...LIST, "", "A couple more from today:", "- Make the logo bigger and bolder", "- Add captions", "- Favicon"].join("\n"), read: [readerSaying("CLAUDE", firstRead({ asks: ["Make the logo bigger and bolder"] }))], employeeId: null, firmScope: "west-peek" });
    expect(out.asks.slice(2)).toEqual(["A couple more from today: Make the logo bigger and bolder"]);
    expect(out.noted).toEqual(["Add captions", "Favicon"]);
  });

  it.each([
    ["praise beside an instruction", "The new page looks great but take the map off it.", null],
    ["praise beside an instruction, read but skipped", "The new page looks great but take the map off it.", []],
    ["a thank-you page to build", "- Add a thank you page after signup", null],
  ] as const)("%s is noted, never dropped as praise", async (_name, line, asks) => {
    const out = await understand(env, { subject: "d", written: [...LIST, "", line].join("\n"), read: asks ? [readerSaying("CLAUDE", firstRead({ asks: ["Rename the first button."] }))] : allOut, employeeId: null, firmScope: "west-peek" });
    expect(out.noted.join(" ")).toContain(line.replace(/^- /, ""));
  });

  it("plain praise and a greeting are still not asks or notes", async () => {
    const out = await understand(env, { subject: "d", written: ["Hi Wren,", "", ...LIST, "", "The new page looks great.", "", "Thanks so much for this!"].join("\n"), read: allOut, employeeId: null, firmScope: "west-peek" });
    expect(out.noted).toEqual([]);
  });

  it("with no numbered list, a short sentence the reader read as an ask is kept", async () => {
    const out = await understand(env, { subject: "d", written: "Add captions.", read: [readerSaying("CLAUDE", firstRead({ asks: ["Add captions."] }))], employeeId: null, firmScope: "west-peek" });
    expect(out.asks).toEqual(["Add captions."]);
  });
});
