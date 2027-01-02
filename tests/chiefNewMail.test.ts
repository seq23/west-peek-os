/** A chief's NEW email (not a reply) goes through the outgoing gate. Nothing leaves this file: the email host and the reader are stubs. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => ({ verdict: null as Record<string, unknown> | null }));
vi.mock("../src/worker/services/partnerUnderstood", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/worker/services/partnerUnderstood")>(),
  FIRST_READERS: [{ name: "FIXTURE", read: async () => read.verdict
    ? { ok: true, text: JSON.stringify(read.verdict) } : { ok: false, text: "" } }],
}));

import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { parkRun } from "../src/worker/ai/subscriptionSeats";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { chiefCorrespondence } from "../src/worker/services/chiefCorrespondence";
import { sendTodaysSentNotes, setChiefSwitch } from "../src/worker/services/chiefReplies";
import { claimOutsideOnce, wordsKey } from "../src/worker/services/outsideOnce";
import { PREVIEW_ENV_KEY } from "../src/worker/effects/emailTransport";
import { PARTNERS } from "../src/shared/registry/partners";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { heldForOwner } from "./helpers/ownerPage";
import { asksUsToStop, handleOutsideLeave, hasAskedToStop, STOP_LINE } from "../src/worker/services/outsideStop";
import { footerAtSend, outsideBody } from "../src/worker/services/outsideFooter";
import { brandMailRefusal } from "../src/worker/services/tlcSendGuard";
import { unsubscribeLine } from "../src/shared/email/unsubscribe";
import { BRAND_MAILING_ADDRESS } from "../src/shared/tlc/brandFooter";
import { INTAKE_MAILBOX } from "../src/shared/intake/emailTriggers";

const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const other = PARTNERS.find((p) => p.firstName === "Scooter")!;
const WREN = "aie_wren";
const CLEAN = { quality_ok: true, buyer_ok: true, legal_ok: true, kind: "meeting_scheduling", money_or_lock_in: false,
  fund_deck: false, lp_or_brokerage: false, why: "plain scheduling" };
const MONEY = { ...CLEAN, money_or_lock_in: true, why: "names a sponsorship fee" };

let db: TestDb;
let env: Env;
let notices: Array<{ to: string | string[]; subject: string; text: string }> = [];
let n = 0;

beforeAll(async () => {
  db = await createTestDb();
  env = makeTestEnv(db.db, { WP_OS_SECRET_HANDOFF_KEY: btoa("x".repeat(32)), WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_fixture", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status='ACTIVE' WHERE id IN ('aie_wren','aie_walker')").run();
  await env.WP_OS_DB.prepare("UPDATE outside_email_mode SET mode='ONLY_ALLOWED' WHERE id=1").run();
  await env.WP_OS_DB.prepare("UPDATE outside_email_allow SET allowed = 1 WHERE item_id = 'info_inbox'").run();
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(db); });
beforeEach(async () => {
  read.verdict = CLEAN;
  notices = [];
  for (const sql of ["DELETE FROM chief_correspondence", "DELETE FROM chief_gate", "DELETE FROM chief_action_approval WHERE chief_id='aie_wren'",
    "DELETE FROM chief_setting WHERE chief_id='aie_wren'", "DELETE FROM outside_email_once"]) await env.WP_OS_DB.prepare(sql).run();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host !== "api.resend.com") throw new Error(`unexpected fetch ${url.host}`);
    notices.push(JSON.parse(String(init?.body)));
    return Response.json({ id: `notice-${++n}` });
  });
});

const post = (path: string, user: string, body: BodyInit, type = "application/json") => handleRequest(
  new Request(`https://fixture.example${path}`, { method: "POST", headers: { "x-wpos-dev-user": user, "content-type": type }, body }), env);

async function card(): Promise<string> {
  const res = await post(`/api/workforce/employees/${WREN}/messages`, owner.email, JSON.stringify({ message: `Email the sponsor contact ${++n}.` }));
  return ((await res.json()) as { id: string }).id;
}
type Result = { ok: boolean; id?: string; state?: string; sent?: boolean; approval_required?: boolean; code?: string };
async function prepare(cardId: string, to: string, text = "Would Tuesday at 10 work for a short call?"): Promise<Result> {
  return await chiefCorrespondence(env, WREN, cardId, { op: "prepare", to, subject: "Tuesday", text }) as Result;
}
const send = async (cardId: string, id: string) => await chiefCorrespondence(env, WREN, cardId, { op: "send", id }) as Result;
const sentTo = (to: string) => notices.filter((m) => [m.to].flat().includes(to));
const askFor = (partner: string) => sentTo(partner).map((m) => m.text.match(/\/api\/chief-approve\/([^\s]+)/)?.[1]).filter(Boolean).at(-1)!;
const tap = (partner: string, token: string, action: "APPROVE" | "DECLINE") =>
  post(`/api/chief-approve/${token}/decide`, partner, new URLSearchParams({ action }).toString(), "application/x-www-form-urlencoded");
const row = async (id: string) => await env.WP_OS_DB.prepare("SELECT state, needs_yes, approval_id, failure FROM chief_correspondence WHERE id = ?1")
  .bind(id).first<{ state: string; needs_yes: number | string | null; approval_id: string | null; failure: string | null }>();

describe("money talk and an unread draft wait for both partners", () => {
  it("asks both, and one partner's yes, even twice, sends nothing", async () => {
    read.verdict = MONEY;
    const c = await card();
    const to = "money@brand.example";
    const draft = await prepare(c, to, "The sponsorship is $5,000. Shall we lock it in?");
    expect(draft).toMatchObject({ ok: true, sent: false, approval_required: true });
    expect(askFor(owner.email)).toBeTruthy();
    expect(askFor(other.email)).toBeTruthy();
    const mine = askFor(owner.email);
    await tap(owner.email, mine, "APPROVE");
    await tap(owner.email, mine, "APPROVE");
    expect(await send(c, draft.id!)).toMatchObject({ ok: false, code: "APPROVAL_REQUIRED" });
    expect(sentTo(to)).toHaveLength(0);
    await tap(other.email, askFor(other.email), "APPROVE");
    expect((await row(draft.id!))?.state).toBe("SENT");
    expect(sentTo(to)).toHaveLength(1);
  });

  it("refuses one partner's link in the other's hands, and a used link pressed again sends nothing more", async () => {
    read.verdict = MONEY;
    const c = await card();
    const to = "swap@brand.example";
    const draft = await prepare(c, to, "The sponsorship is $5,000. Shall we lock it in?");
    const mine = askFor(owner.email);
    const theirs = askFor(other.email);
    expect(mine).not.toBe(theirs);
    expect((await tap(other.email, mine, "APPROVE")).status).toBe(404);
    expect((await tap(owner.email, theirs, "APPROVE")).status).toBe(404);
    expect(await env.WP_OS_DB.prepare("SELECT COUNT(*) AS waiting FROM chief_action_approval WHERE chief_id = 'aie_wren' AND status = 'PENDING'").first<number>("waiting")).toBe(2);
    expect((await row(draft.id!))?.state).toBe("PREPARED");
    expect(sentTo(to)).toHaveLength(0);
    await tap(owner.email, mine, "APPROVE");
    await tap(other.email, theirs, "APPROVE");
    expect(sentTo(to)).toHaveLength(1);
    for (const [who, token] of [[owner.email, mine], [other.email, theirs]] as const) {
      const again = await tap(who, token, "APPROVE");
      expect(again.status).toBe(409);
      expect(await again.text()).toContain("Nothing to do");
    }
    expect(sentTo(to)).toHaveLength(1);
  });

  it("says Send unconfirmed when the mail service's answer is lost, never that nothing went, and nothing goes again", async () => {
    read.verdict = MONEY;
    const c = await card();
    const to = "lost@brand.example";
    const draft = await prepare(c, to, "The sponsorship is $5,000. Shall we lock it in?");
    await tap(owner.email, askFor(owner.email), "APPROVE");
    // The mail service takes the brand's email and its answer never comes back.
    const answering = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const out = await answering(input, init);
      if ([JSON.parse(String(init?.body)).to].flat().includes(to)) throw new TypeError("network connection lost");
      return out;
    });
    const theirs = askFor(other.email);
    const page = await tap(other.email, theirs, "APPROVE");
    const words = await page.text();
    expect(page.status).toBe(502);
    expect(words).toContain("Send unconfirmed");
    expect(words).not.toMatch(/nothing went out|not sent/i);
    expect((await tap(other.email, theirs, "APPROVE")).status).toBe(409);
    expect((await send(c, draft.id!)).ok).toBe(false);
    expect(sentTo(to)).toHaveLength(1);
  });

  it("holds for both when no model could read it", async () => {
    read.verdict = null;
    const c = await card();
    const to = "unread@brand.example";
    const draft = await prepare(c, to);
    expect(draft).toMatchObject({ ok: true, sent: false, approval_required: true });
    expect(askFor(owner.email)).toBeTruthy();
    expect(askFor(other.email)).toBeTruthy();
    expect(sentTo(to)).toHaveLength(0);
  });

  it("never sends after a decline", async () => {
    read.verdict = MONEY;
    const c = await card();
    const to = "declined@brand.example";
    const draft = await prepare(c, to);
    await tap(other.email, askFor(other.email), "DECLINE");
    await tap(owner.email, askFor(owner.email), "APPROVE");
    expect(await send(c, draft.id!)).toMatchObject({ ok: false });
    expect(sentTo(to)).toHaveLength(0);
  });

  it("voids an earlier yes when the words change", async () => {
    read.verdict = MONEY;
    const c = await card();
    const to = "replaced@brand.example";
    await prepare(c, to, "The fee is $5,000.");
    const old = askFor(owner.email);
    await tap(owner.email, old, "APPROVE");
    const second = await prepare(c, to, "The fee is $9,000.");
    await tap(other.email, askFor(other.email), "APPROVE");
    expect(await send(c, second.id!)).toMatchObject({ ok: false, code: "APPROVAL_REQUIRED" });
    expect(sentTo(to)).toHaveLength(0);
  });
});

describe("LP or brokerage mail waits for Sequoia", () => {
  it("asks her alone, and nothing goes until she says yes", async () => {
    read.verdict = CLEAN;
    const to = "lp@brand.example";
    const c = await card();
    const draft = await prepare(c, to, "A note on the secondaries in our brokerage book.");
    expect((await row(draft.id!))?.needs_yes).toBe(JSON.stringify([owner.email.toLowerCase()]));
    expect(sentTo(to)).toHaveLength(0);
    expect(await send(c, draft.id!)).toMatchObject({ ok: false, code: "APPROVAL_REQUIRED" });
    await tap(owner.email, askFor(owner.email), "APPROVE");
    expect(sentTo(to)).toHaveLength(1);
  });
});

describe("a letter signed as Scooter asks him, and is never lost", () => {
  const SIGNED = "Would Tuesday at 10 work for a short call?\n\nBest,\nScooter";
  const sendAs = (on: 0 | 1) => env.WP_OS_DB.prepare("INSERT OR REPLACE INTO partner_send_as (firm_user_id, enabled, changed_by) VALUES (?1, ?2, ?1)").bind(other.firmUserId, on).run();
  const yesOnCard = async (id: string) => post(`/api/approvals/${(await row(id))!.approval_id!}/decide`, owner.email, JSON.stringify({ decision: "approved" }));

  it("asks him alone, and his yes sends it once", async () => {
    read.verdict = CLEAN;
    const to = "signed@brand.example";
    const draft = await prepare(await card(), to, SIGNED);
    expect((await row(draft.id!))?.needs_yes).toBe(JSON.stringify([other.email.toLowerCase()]));
    expect(askFor(owner.email)).toBeUndefined();
    expect(sentTo(to)).toHaveLength(0);
    await tap(other.email, askFor(other.email), "APPROVE");
    expect((await row(draft.id!))?.state).toBe("SENT");
    expect(sentTo(to)).toHaveLength(1);
  });

  it("LP mail signed as him keeps her yes and needs his", async () => {
    read.verdict = CLEAN;
    const to = "signed-lp@brand.example";
    const draft = await prepare(await card(), to, `A note on the secondaries in our brokerage book.\n\nBest,\nScooter`);
    await tap(other.email, askFor(other.email), "APPROVE");
    expect(sentTo(to)).toHaveLength(0);
    await tap(owner.email, askFor(owner.email), "APPROVE");
    expect((await row(draft.id!))?.state).toBe("SENT");
    expect(sentTo(to)).toHaveLength(1);
  });

  it("held after her yes, it says why, stays ready, and goes once when it may", async () => {
    read.verdict = CLEAN;
    const to = "held@brand.example";
    await sendAs(1);
    const c = await card();
    const draft = await prepare(c, to, SIGNED);
    await sendAs(0);
    await yesOnCard(draft.id!);
    expect(sentTo(to)).toHaveLength(0);
    expect(await row(draft.id!)).toMatchObject({ state: "PREPARED", failure: expect.stringMatching(/^DELIVERY_REFUSED.*signed as Scooter/) });
    await sendAs(1);
    const down = { ...env, WP_OS_DB: new Proxy(env.WP_OS_DB, { get(o, p) {
      if (p === "prepare") return (sql: string) => { if (sql.includes("partner_send_as")) throw new Error("down"); return o.prepare(sql); };
      const v = Reflect.get(o, p); return typeof v === "function" ? v.bind(o) : v;
    } }) } as Env;
    expect(await chiefCorrespondence(down, WREN, c, { op: "send", id: draft.id! })).toMatchObject({ ok: false, code: "DELIVERY_REFUSED" });
    expect(await send(c, draft.id!)).toMatchObject({ ok: true, sent: true });
    await send(c, draft.id!);
    expect(sentTo(to)).toHaveLength(1);
    await env.WP_OS_DB.prepare("DELETE FROM partner_send_as").run();
  });
});

describe("the first of a kind waits for a tap, then it goes and is logged", () => {
  it("asks on one card while auto-send is off", async () => {
    const c = await card();
    const to = "first@brand.example";
    const draft = await prepare(c, to);
    expect(draft).toMatchObject({ ok: true, sent: false, approval_required: true });
    expect((await row(draft.id!))?.approval_id).toBeTruthy();
    expect(sentTo(to)).toHaveLength(0);
  });

  it("still asks with auto-send on when no person has approved this kind", async () => {
    await setChiefSwitch(env, WREN, "auto_send", true, owner.firmUserId);
    const to = "nokind@brand.example";
    const draft = await prepare(await card(), to);
    expect(draft).toMatchObject({ ok: true, sent: false, approval_required: true });
    expect(sentTo(to)).toHaveLength(0);
    // The gate was read and passed: only the missing first yes of this kind holds it, on a card.
    expect((await row(draft.id!))?.approval_id).toBeTruthy();
    expect(await env.WP_OS_DB.prepare("SELECT passed, both FROM chief_gate WHERE id = ?1 AND surface = 'new'").bind(draft.id!).first()).toEqual({ passed: 1, both: 0 });
  });

  it("sends the next one itself, names the chief, tells the partner and lists it that evening", async () => {
    await setChiefSwitch(env, WREN, "auto_send", true, owner.firmUserId);
    const c1 = await card();
    const first = await prepare(c1, "tapped@brand.example");
    const approval = (await row(first.id!))!.approval_id!;
    await post(`/api/approvals/${approval}/decide`, owner.email, JSON.stringify({ decision: "approved" }));
    await send(c1, first.id!);
    expect((await row(first.id!))?.state).toBe("SENT");
    notices = [];
    const to = "auto@brand.example";
    const second = await prepare(await card(), to);
    expect(second).toMatchObject({ ok: true, sent: true });
    expect(sentTo(to)).toHaveLength(1);
    expect(sentTo(to)[0]!.text).toContain("Wren, an AI");
    expect(sentTo(to)[0]!.text).toContain(`sent this for ${owner.firstName}.`);
    // "I sent this" and the evening list are on her OS page, not in her inbox (26 Dec 2026).
    expect(sentTo(owner.email).filter((m) => m.text.includes(to))).toHaveLength(0);
    const note = (await heldForOwner(env)).find((h) => h.body.includes(to));
    expect(note?.body).toContain("https://os.joinwestpeek.com");
    notices = [];
    await sendTodaysSentNotes(env, new Date());
    expect(sentTo(owner.email).some((m) => m.text.includes(`To ${to}: Tuesday (auto-sent)`))).toBe(false);
    expect((await heldForOwner(env)).some((h) => h.body.includes(`To ${to}: Tuesday (auto-sent)`))).toBe(true);
  });
});

describe("the same words to the same person about one card go once", () => {
  const WORDS = "Would Tuesday at 10 work for a short call?";
  /** A new email waiting for a partner. Their yes sends it in the same request. */
  async function waiting(to: string) {
    const c = await card();
    const draft = await prepare(c, to, WORDS);
    const approval = (await row(draft.id!))!.approval_id!;
    return { c, id: draft.id!,
      approve: () => post(`/api/approvals/${approval}/decide`, owner.email, JSON.stringify({ decision: "approved" })) };
  }
  const walkerClaims = async (cardId: string, to: string) =>
    claimOutsideOnce(env, { chiefId: "aie_walker", cardId, rowId: "walker-row", recipients: [to], wordsKey: await wordsKey(WORDS) });

  it("sends nothing when the other chief already sent those words", async () => {
    const to = "twice@brand.example";
    const { c, id, approve } = await waiting(to);
    expect(await walkerClaims(c, to)).toBe("CLAIMED");
    await approve();
    expect(await send(c, id)).toMatchObject({ ok: false, code: "ALREADY_SENT" });
    expect(sentTo(to)).toHaveLength(0);
    expect((await row(id))?.state).toBe("PREPARED");
  });

  it("sends nothing when the list of what already went cannot be read", async () => {
    const to = "blind@brand.example";
    const { c, id, approve } = await waiting(to);
    await env.WP_OS_DB.prepare("ALTER TABLE outside_email_once RENAME TO outside_email_once_gone").run();
    try {
      await approve();
      expect(await send(c, id)).toMatchObject({ ok: false, code: "SENT_LIST_UNREADABLE" });
      expect(sentTo(to)).toHaveLength(0);
      expect((await row(id))?.state).toBe("PREPARED");
    } finally {
      await env.WP_OS_DB.prepare("ALTER TABLE outside_email_once_gone RENAME TO outside_email_once").run();
    }
  });

  it("gives the words back when it certainly did not leave, and keeps them once it has", async () => {
    const to = "back@brand.example";
    const { c, id, approve } = await waiting(to);
    // Approve while the words are held elsewhere, so the yes is recorded and nothing has gone yet.
    await walkerClaims(c, to);
    await approve();
    await env.WP_OS_DB.prepare("DELETE FROM outside_email_once").run();
    const preview = { ...env, [PREVIEW_ENV_KEY]: { id: "p1", what: "fixture", requestedByEmail: owner.email } } as Env;
    expect(await chiefCorrespondence(preview, WREN, c, { op: "send", id })).toMatchObject({ ok: false, code: "DELIVERY_REFUSED" });
    expect(sentTo(to)).toHaveLength(0);
    // Given back: nothing is held, so either chief may still send them.
    expect(await env.WP_OS_DB.prepare("SELECT COUNT(*) AS held FROM outside_email_once").first<number>("held")).toBe(0);
    expect(await send(c, id)).toMatchObject({ ok: true, sent: true });
    expect(sentTo(to)).toHaveLength(1);
    expect(await walkerClaims(c, to)).toBe("ALREADY_SENT");
  });

  it("counts one chief's signature or another's as the same words, and never keys mail to a partner", async () => {
    expect(await wordsKey("Hello.\nI am Wren, an AI member of the West Peek team."))
      .toBe(await wordsKey("Hello.  I am Walker, an AI member of the West Peek team."));
    expect(await wordsKey("Would Tuesday\nat 10   work?")).toBe(await wordsKey("Would Tuesday at 10 work?"));
    const c = await card();
    const toPartner = async (rowId: string) =>
      claimOutsideOnce(env, { chiefId: WREN, cardId: c, rowId, recipients: [owner.email], wordsKey: await wordsKey(WORDS) });
    expect(await toPartner("a")).toBe("CLAIMED");
    expect(await toPartner("b")).toBe("CLAIMED");
  });

  it("lets the same send claim again, and gives back only what a refused send itself took", async () => {
    const c = await card();
    const claim = async (rowId: string, recipients: string[]) =>
      claimOutsideOnce(env, { chiefId: WREN, cardId: c, rowId, recipients, wordsKey: await wordsKey(WORDS) });
    expect(await claim("first", ["held@brand.example"])).toBe("CLAIMED");
    expect(await claim("first", ["held@brand.example"])).toBe("CLAIMED");
    expect(await claim("second", ["free@brand.example", "Held@brand.example"])).toBe("ALREADY_SENT");
    expect(await claim("third", ["free@brand.example"])).toBe("CLAIMED");
  });

  it("matches a draft made before the hash was kept on the words inside it", async () => {
    const to = "older@brand.example";
    const { c, id, approve } = await waiting(to);
    await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET words_key = NULL WHERE id = ?1").bind(id).run();
    expect(await walkerClaims(c, to)).toBe("CLAIMED");
    await approve();
    expect(await send(c, id)).toMatchObject({ ok: false, code: "ALREADY_SENT" });
    expect(sentTo(to)).toHaveLength(0);
  });
});

describe("any turn, not only one a partner typed", () => {
  it("drafts from a scheduled turn through the chief tool, and the gate still holds it", async () => {
    const c = await card();
    const runId = await parkRun(env, { seat: "claude_code", runKind: "LOCAL_JOB", taskClass: "partner-session", purpose: "scheduled turn",
      prompt: "Scheduled turn.", modelAccess: "PUBLIC_MODEL_APPROVED", aiEmployeeId: WREN, workCardId: c, firmScope: "west-peek", maxSeconds: 600 });
    await env.WP_OS_DB.batch([
      env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status='CLAIMED', claimed_by='mac-fixture', claimed_at=?2, attempt_count=1 WHERE id=?1").bind(runId, new Date().toISOString()),
      env.WP_OS_DB.prepare("UPDATE partner_session SET current_run_id=?2, source='SCHEDULE' WHERE work_card_id=?1").bind(c, runId),
      env.WP_OS_DB.prepare("UPDATE work_card SET state='IN_PROGRESS' WHERE id=?1").bind(c),
    ]);
    const res = await post("/api/subscription-seats/chief-tool", SUBSCRIPTION_CLAIMER_EMAIL, JSON.stringify({ run_id: runId, attempt_count: 1,
      device_id: "mac-fixture", tool: "correspondence", args: { op: "prepare", to: "scheduled@brand.example", subject: "Hello", text: "Hello from a scheduled turn." } }));
    expect(await res.json()).toMatchObject({ ok: true, sent: false, approval_required: true });
    expect(sentTo("scheduled@brand.example")).toHaveLength(0);
    // A reply from the same turn reaches the reply gates too (409: no mailbox here), not the old 403 for the turn's source.
    const reply = await post("/api/subscription-seats/chief-tool", SUBSCRIPTION_CLAIMER_EMAIL, JSON.stringify({ run_id: runId, attempt_count: 1,
      device_id: "mac-fixture", tool: "send_reply", args: { account: owner.email, message_id: "m-missing", body: "Hello.", about_lp_or_brokerage: false } }));
    expect({ status: reply.status, body: await reply.json() }).toMatchObject({ status: 409, body: { ok: false } });
  });
});

describe("what every outside email carries: who wrote it, how to stop, and where we are", () => {
  const LINK = /Unsubscribe: https:\/\/[^\s/]+(\/api\/tlc-pitch\/leave\/([0-9a-f]{32}))/g;
  const drafted = async (id: string) => (JSON.parse((await env.WP_OS_DB.prepare(`SELECT e.payload_json AS p FROM chief_correspondence c
    JOIN external_effect_request e ON e.id=c.effect_id WHERE c.id=?1`).bind(id).first<{ p: string }>())!.p) as { text: string }).text;
  const leave = (token: string, method: "GET" | "POST") => handleRequest(new Request(`https://fixture.example/api/tlc-pitch/leave/${token}`, { method }), env);
  const approveIt = async (id: string, who: string) => post(`/api/approvals/${(await row(id))!.approval_id!}/decide`, who, JSON.stringify({ decision: "approved" }));
  /** The same database, except that one table cannot be read or written. */
  const without = (table: string): Env => ({ ...env, WP_OS_DB: { batch: (s: D1PreparedStatement[]) => env.WP_OS_DB.batch(s),
    prepare: (sql: string) => { if (sql.includes(table)) throw new Error("down"); return env.WP_OS_DB.prepare(sql); } } as unknown as D1Database });

  it("sends new mail with one AI line, the stop line, the address, one link and the one-click headers", async () => {
    const c = await card();
    const to = "footer@brand.example";
    const p = await prepare(c, to);
    await approveIt(p.id!, owner.email);
    expect(await send(c, p.id!)).toMatchObject({ ok: true });
    const mail = sentTo(to)[0] as unknown as { text: string; headers?: Record<string, string> };
    expect(mail.text).toContain("I am Wren, an AI member of the West Peek team.");
    expect(mail.text.match(/\ban AI\b/g)).toHaveLength(1);
    expect(mail.text).toContain(STOP_LINE);
    expect(mail.text.endsWith(`${BRAND_MAILING_ADDRESS}\n\nI am Wren, an AI member of the West Peek team.`)).toBe(true);
    const links = [...mail.text.matchAll(LINK)];
    expect(links).toHaveLength(1);
    expect(mail.headers).toEqual({ "List-Unsubscribe": `<${links[0]![0].slice("Unsubscribe: ".length)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  });

  it("puts one AI line, not two, on mail no partner saw, and the footer on Walker's too", async () => {
    await setChiefSwitch(env, WREN, "auto_send", true, owner.firmUserId);
    const c1 = await card();
    const first = await prepare(c1, "first-of-kind@brand.example");
    await approveIt(first.id!, owner.email);
    await send(c1, first.id!);
    notices = [];
    expect(await prepare(await card(), "no-tap@brand.example")).toMatchObject({ sent: true });
    const text = sentTo("no-tap@brand.example")[0]!.text;
    expect(text).toContain("Wren, an AI assistant, sent this for");
    expect(text.match(/\ban AI\b/g)).toHaveLength(1);
    expect(text).toContain("/api/tlc-pitch/leave/");

    const walkerCard = ((await (await post("/api/workforce/employees/aie_walker/messages", other.email, JSON.stringify({ message: "Email the venue." }))).json()) as { id: string }).id;
    const w = await chiefCorrespondence(env, "aie_walker", walkerCard, { op: "prepare", to: "venue@brand.example", subject: "Hall", text: "Is the hall free on Friday?" }) as Result;
    const body = await drafted(w.id!);
    expect(body).toContain("I am Walker, an AI member of the West Peek team.");
    expect(body).toContain(STOP_LINE);
    expect([...body.matchAll(LINK)]).toHaveLength(1);
    expect(body.endsWith(`${BRAND_MAILING_ADDRESS}\n\nI am Walker, an AI member of the West Peek team.`)).toBe(true);
  });

  it("leaves the partners and the firm's intake box without a footer", async () => {
    const to = [`Scooter <${other.email}>`, owner.email, INTAKE_MAILBOX];
    expect(await outsideBody(env, { words: "Notes attached.", to, said: "I am Wren.", unapproved: null })).toBe("Notes attached.\n\nI am Wren.");
    expect(await outsideBody(env, { words: "Notes attached.", to: [...to, "cc@brand.example"], said: null, unapproved: null })).toContain("/api/tlc-pitch/leave/");
  });

  it("changes nothing when the link is only opened, and stops a waiting email once it is pressed, even on a later yes", async () => {
    const c = await card();
    const to = "leaving@brand.example";
    const p = await prepare(c, to);
    const token = [...(await drafted(p.id!)).matchAll(LINK)][0]![2]!;
    const ask = await leave(token, "GET");
    expect(ask.status).toBe(200);
    expect(await ask.text()).toContain("<p>Stop getting these emails from West Peek?</p>");
    expect(await hasAskedToStop(env, to)).toBe(false);
    const done = await leave(token, "POST");
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("<p>Done. You are off this list and will get no more of these emails.</p>");
    expect(await hasAskedToStop(env, to)).toBe(true);
    await approveIt(p.id!, owner.email);
    expect(await send(c, p.id!)).toMatchObject({ ok: false, code: "RECIPIENT_ASKED_TO_STOP" });
    expect(sentTo(to)).toHaveLength(0);
    expect(await prepare(await card(), to)).toMatchObject({ ok: false, code: "RECIPIENT_ASKED_TO_STOP" });
    // Wynn's brand mail is held by the same stop where it leaves, and waits when the list cannot be read.
    const brand = { id: "eer_leaving", destination: to, payload_json: "{}" };
    expect(await brandMailRefusal(env, brand)).toMatchObject({ code: "tlc_unsubscribed" });
    expect(await brandMailRefusal(without("outside_email_stop"), brand)).toMatchObject({ code: "tlc_sending_held" });
    // Copied in is mailed too: an address that asked us to stop gets no brand mail from the Cc line either.
    const copied = { ...brand, destination: "other@brand.example", payload_json: JSON.stringify({ cc: [to] }) };
    expect(await brandMailRefusal(env, copied)).toMatchObject({ code: "tlc_unsubscribed" });
  });

  it("adds the footer when a draft written before it shipped goes out, once, and sends nothing without the link", async () => {
    const old = "Would Tuesday work?\n\nWren";
    const to = ["early@brand.example"];
    const sent = await footerAtSend(env, { words: old, to, brand: false });
    expect(sent.startsWith(old)).toBe(true);
    expect(sent).toContain(STOP_LINE);
    expect([...sent.matchAll(LINK)]).toHaveLength(1);
    expect(sent).toContain(BRAND_MAILING_ADDRESS);
    // A draft that already has it comes out as it went in: one stop line, one link, one address.
    expect(await footerAtSend(env, { words: sent, to, brand: false })).toBe(sent);
    // Brand mail keeps its soft P.S.: the link and the address, no "reply unsubscribe" line.
    const brand = await footerAtSend(env, { words: old, to, brand: true });
    expect([...brand.matchAll(LINK)]).toHaveLength(1);
    expect(brand).toContain(BRAND_MAILING_ADDRESS);
    expect(brand).not.toContain(STOP_LINE);
    await expect(footerAtSend(without("outside_email_unsubscribe"), { words: old, to, brand: false }))
      .rejects.toThrow("UNSUBSCRIBE_LINK_UNAVAILABLE");
  });

  it("says so when a link is not ours or the stop cannot be saved, and reads our own link as no request to stop", async () => {
    expect((await leave("f".repeat(32), "POST")).status).toBe(404);
    const broken = await handleOutsideLeave({ request: new Request("https://fixture.example/x", { method: "POST" }),
      env: without("outside_email_unsubscribe"), params: { token: "a".repeat(32) } } as unknown as Parameters<typeof handleOutsideLeave>[0]);
    expect(broken.status).toBe(503);
    expect(asksUsToStop(`Tuesday works for me.\n\n> ${unsubscribeLine("a".repeat(32))}`)).toBe(false);
  });

  it("drafts nothing when the link cannot be made", async () => {
    const c = await card();
    expect(await chiefCorrespondence(without("outside_email_unsubscribe"), WREN, c,
      { op: "prepare", to: "nolink@brand.example", subject: "Tuesday", text: "Would Tuesday work?" })).toMatchObject({ ok: false, code: "UNSUBSCRIBE_LINK_UNAVAILABLE" });
    expect(await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM chief_correspondence").first<number>("n")).toBe(0);
  });
});
