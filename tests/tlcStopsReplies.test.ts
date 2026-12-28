import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub, type FakeMessage } from "./helpers/gmailMailbox";
import type { Env } from "../src/worker/env";
import { contentHashes, recordBrandMail, recordBrandReplyText } from "../src/worker/services/learningClub";
import { applyBrandReplyApproval, resendUnanswered, retryApprovedSends, RESEND_SETTING_PREFIX, type ReplyDrafter, type ResendOrder } from "../src/worker/services/tlcBrandReply";
import { stopBrandEverywhere } from "../src/worker/services/tlcVolume";
import { cancelEvent, lockEvent, TlcStateError } from "../src/worker/services/tlcState";
import { THREE_THINGS_OFFER } from "../src/shared/tlc/brandReply";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));
// Her plain "approved" / "skip" / "make it shorter" is read by the stand-in model (production reads it by a model, and
// with no model decides nothing); the no-model test passes `read: []`.
vi.mock("../src/worker/services/inboundRead", async (orig) => (await import("./helpers/standInModel")).withStandIn(await orig()));

/**
 * STOPS THAT STICK, FOR ANSWERS TO BRANDS (TLC fix 4 of 5, 15 Dec 2026). The switch and a spam pause hold every answer,
 * follow-up and retry (kept approved, sent once sending is back on); an unsubscribe or a cancelled club skips what was
 * waiting and cancels armed follow-ups; Lock never brings back a dropped club. Fake brands only.
 */
let t: TestDb;
let env: Env;
let SEQUOIA = "";
const toBrand: Array<{ threadId: string | undefined; to: string; cc: string; subject: string; inReplyTo: string; references: string; raw: string }> = [];
const toUs: Array<{ to: string; subject: string; text: string }> = [];
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const auth = (address: string) => `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=${address.split("@")[1]} header.s=s1; spf=pass smtp.mailfrom=${address}; dmarc=pass header.from=${address.split("@")[1]}`;
const SENT_AT = new Date("2026-11-10T15:00:00.000Z");
const days = (n: number) => new Date(SENT_AT.getTime() + n * 86_400_000);
const drafter: ReplyDrafter = async (_e, _a, i) => ({ ok: true, body: `Hi,\n\nThanks for asking about ${i.topic}. ${THREE_THINGS_OFFER}`, detail: "ok" });
// What her mailbox holds beyond each brand message itself: nothing, unless a test says so.
let notInMailbox = new Set<string>();
let search: (query: string) => FakeMessage | null = () => null;
const mailbox = gmailReadStub({ search: (q) => search(q), missing: (mid) => notInMailbox.has(mid) });
const row = (dealId: string) => env.WP_OS_DB.prepare("SELECT id, state, notice_ref, sent_at, held_reason, effect_request_id FROM tlc_brand_reply WHERE deal_id = ?1 ORDER BY received_at DESC").bind(dealId).first<{ id: string; state: string; notice_ref: string; sent_at: string | null; held_reason: string | null; effect_request_id: string | null }>();
/** The follow-up order for an answer, as its `tlc_setting` row holds it now. */
const order = async (replyId: string) => JSON.parse((await env.WP_OS_DB.prepare("SELECT value FROM tlc_setting WHERE key = ?1").bind(`${RESEND_SETTING_PREFIX}${replyId}`).first<{ value: string }>())!.value) as ResendOrder;

/** A brand asks; Wynn drafts; she approves; the answer goes. Returns what went to the brand. */
async function answered(dealId: string, brand: string, email: string, read?: [] ) {
  await env.WP_OS_DB.prepare(
    "INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, why_fit, stage, drip_step, first_sent_at, last_sent_at, next_send_at, firm_scope) VALUES (?1, 'tlc_2027-03', ?2, ?3, 'https://example.test', 'fit', 'PITCHED', 1, '2026-11-09T15:00:00.000Z', '2026-11-09T15:00:00.000Z', NULL, 'west-peek')",
  ).bind(dealId, brand, email).run();
  await recordBrandMail(env, { from: `Pat <${email}>`, subject: `Re: ${brand} + a small room in New York`, now: SENT_AT });
  await recordBrandReplyText(env, { from: `Pat <${email}>`, subject: `Re: ${brand} + a small room in New York`, text: "Hi,\n\nWhat do you have in mind?", messageId: `<${dealId}@brand.example>`, now: SENT_AT });
  // The old template's six-evening line is refused at the send door (tlcSendGuard), with its own tests. These tests are
  // about the switches and the stops, so the draft they approve carries no such line.
  const draft = (await env.WP_OS_DB.prepare("SELECT draft_body FROM tlc_brand_reply WHERE deal_id = ?1").bind(dealId).first<{ draft_body: string }>())!.draft_body;
  await env.WP_OS_DB.prepare("UPDATE tlc_brand_reply SET draft_body = ?2 WHERE deal_id = ?1").bind(dealId, draft.split("\n").filter((l) => !/series/i.test(l)).join("\n")).run();
  const ref = (await row(dealId))!.notice_ref;
  const out = await applyBrandReplyApproval(env, { fromHeader: `Her <${SEQUOIA}>`, authenticationResults: auth(SEQUOIA), subject: `Re: ${brand} Reply · v1 · ready for your OK · ${ref}`, body: "approved" }, { now: SENT_AT, drafter, ...(read ? { read } : {}) });
  return out.detail;
}

/** The answer that went, made a pricing email with a copy and its PDF (fixture rows only), and armed on her word. */
async function armed(dealId: string, brand: string, email: string, due = days(7)) {
  expect(await answered(dealId, brand, email)).toContain("sent from");
  const r = (await row(dealId))!;
  const sentRequest = (await env.WP_OS_DB.prepare("SELECT payload_json FROM external_effect_request WHERE id = ?1").bind(r.effect_request_id).first<{ payload_json: string }>())!;
  const payload = { ...JSON.parse(sentRequest.payload_json), cc: [`lee@${email.split("@")[1]}`], attachments: [{ filename: "partner levels.pdf", content: btoa("%PDF-1.4 the sheet that went"), contentType: "application/pdf" }] };
  await env.WP_OS_DB.prepare("UPDATE external_effect_request SET payload_json = ?2 WHERE id = ?1").bind(r.effect_request_id, JSON.stringify(payload)).run();
  await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value, set_by) VALUES (?1, ?2, 'test')").bind(`${RESEND_SETTING_PREFIX}${r.id}`, JSON.stringify({ state: "ARMED", due: due.toISOString(), note: "Her words, 13 Nov: follow up on the actual thread with the exact same pricing email if no response in 7 days" })).run();
  toBrand.length = 0; toUs.length = 0;
  return { id: r.id, payload: payload as { subject: string; text: string } };
}

beforeAll(async () => {
  t = await createTestDb();
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled" } as Partial<Env>), RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT } as Env;
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string; text: string };
      toUs.push({ to: Array.isArray(b.to) ? b.to.join(",") : b.to, subject: b.subject, text: b.text });
      return new Response(JSON.stringify({ id: `re_${toUs.length}` }), { status: 200 });
    }
    if (String(url) === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
    if (String(url) === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
      const body = JSON.parse(String(init?.body)) as { raw: string; threadId?: string };
      const raw = Buffer.from(body.raw, "base64url").toString();
      const h = (name: string) => new RegExp(`^${name}: (.*)$`, "m").exec(raw)?.[1] ?? "";
      toBrand.push({ threadId: body.threadId, to: h("To"), cc: h("Cc"), subject: h("Subject"), inReplyTo: h("In-Reply-To"), references: h("References"), raw });
      return new Response(JSON.stringify({ id: `gm_${toBrand.length}`, threadId: body.threadId ?? `newthread_${toBrand.length}` }), { status: 200 });
    }
    const read = mailbox(String(url));
    if (read) return read;
    throw new Error(`unexpected fetch ${String(url)}`);
  });
  SEQUOIA = (await env.WP_OS_DB.prepare("SELECT email FROM firm_user WHERE id = 'fu_sequoia_taylor'").first<{ email: string }>())!.email;
  await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', 'Build Your Own AI Agent', 'A hands-on evening.', 'TOPIC_READY', '[]', ?1)").bind("e".repeat(32)).run();
  const h = await contentHashes(env);
  await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2), ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(h.pitch, h.playbook).run();
  await env.WP_OS_DB.prepare("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
});
afterEach(() => { toBrand.length = 0; toUs.length = 0; notInMailbox = new Set(); search = () => null; });
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

const switchTo = (v: "on" | "off") => env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES ('brand_send', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(v).run();
const reply = (dealId: string) => env.WP_OS_DB.prepare("SELECT id, state, send_retry_due, send_tries, held_reason FROM tlc_brand_reply WHERE deal_id = ?1 ORDER BY received_at DESC").bind(dealId).first<{ id: string; state: string; send_retry_due: string | null; send_tries: number | null; held_reason: string | null }>();
const waitingAnswer = (id: string, dealId: string, state = "NOTIFIED") => env.WP_OS_DB.prepare(
  "INSERT INTO tlc_brand_reply (id, deal_id, brand_message_id, their_subject, their_text, received_at, intent, draft_subject, draft_body, state, firm_scope) VALUES (?1, ?2, ?3, 'Re: hello', 'What does it cost?', ?4, 'QUESTION', 'Re: hello', 'Hi,\n\nHere is how it works.', ?5, 'west-peek')",
).bind(id, dealId, `${id}@brand.example`, days(2).toISOString(), state).run();
afterEach(async () => { await switchTo("on"); await env.WP_OS_DB.prepare("DELETE FROM tlc_setting WHERE key = 'brand_send_spam_pause'").run(); });

describe("the switch and the spam pause hold every answer to a brand", () => {
  it("an answer she approves with sending off does not go; it stays approved, spends no try, and goes on the first pass after sending is on", async () => {
    await switchTo("off");
    const detail = await answered("tld_off", "Off Co", "pat@offco.example");
    expect(detail).toContain("not sent yet: brand sending is off");
    expect(toBrand).toHaveLength(0);
    const r = (await reply("tld_off"))!;
    expect(r).toMatchObject({ state: "FAILED", send_tries: 0 });
    expect(r.held_reason).toContain("NAMED STOP [TLC_SENDING_OFF]");
    expect(r.send_retry_due).not.toBeNull();
    // Still off on the next passes: nothing is claimed, made or sent.
    expect(await retryApprovedSends(env, days(1))).toEqual([]);
    expect((await reply("tld_off"))!.state).toBe("FAILED");
    expect(toBrand).toHaveLength(0);
    await switchTo("on");
    const lines = await retryApprovedSends(env, days(1));
    expect(lines.join(" ")).toContain("Off Co: sent");
    expect(toBrand).toHaveLength(1);
    expect((await reply("tld_off"))!.state).toBe("SENT");
  });

  it("a spam pause holds an armed follow-up that is due; it stays armed and goes once she turns sending back on", async () => {
    const a = await armed("tld_pause", "Pause Co", "pat@pauseco.example");
    await switchTo("off");
    await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES ('brand_send_spam_pause', ?1)").bind(JSON.stringify({ at: days(6).toISOString(), brands: ["Other Co"] })).run();
    expect(await resendUnanswered(env, days(7), "west-peek", true)).toBe("pricing follow-ups: OUTPUT 0 resend_sent (1 armed and waiting, 0 cancelled by a reply)");
    expect(toBrand).toHaveLength(0);
    expect((await order(a.id)).state).toBe("ARMED");
    // She turns sending back on: the switch decides, as it does for the drip.
    await switchTo("on");
    expect(await resendUnanswered(env, days(7.1), "west-peek", true)).toContain("OUTPUT 1 resend_sent");
    expect(toBrand).toHaveLength(1);
  });
});

describe("an unsubscribe or a cancelled club takes everything waiting with it", () => {
  it("an unsubscribe skips the brand's answers waiting for approval and cancels its armed follow-up, on the deal that said it too", async () => {
    const a = await armed("tld_unsub", "Unsub Co", "pat@unsubco.example");
    await waitingAnswer("tbr_unsub_wait", "tld_unsub");
    await waitingAnswer("tbr_unsub_retry", "tld_unsub", "FAILED");
    // The deal that said "unsubscribe" is marked first (tlcBrandReply.ts), then the whole brand is stopped.
    await env.WP_OS_DB.prepare("UPDATE tlc_deal SET stop_reason = 'UNSUBSCRIBED', stage = 'STOPPED' WHERE id = 'tld_unsub'").run();
    await stopBrandEverywhere(env, { brand: "Unsub Co", emails: ["pat@unsubco.example"], reason: "UNSUBSCRIBED", now: days(3) });
    const states = (await env.WP_OS_DB.prepare("SELECT id, state FROM tlc_brand_reply WHERE deal_id = 'tld_unsub' ORDER BY id").all<{ id: string; state: string }>()).results;
    expect(states.find((s) => s.id === "tbr_unsub_wait")!.state).toBe("SKIPPED");
    expect(states.find((s) => s.id === "tbr_unsub_retry")!.state).toBe("SKIPPED");
    expect(states.find((s) => s.id === a.id)!.state).toBe("SENT");
    expect(await order(a.id)).toMatchObject({ state: "CANCELLED", reason: expect.stringContaining("asked us to stop") });
    expect(await resendUnanswered(env, days(30), "west-peek", true)).toContain("OUTPUT 0 resend_sent (0 armed and waiting");
    expect(toBrand).toHaveLength(0);
  });

  it("an answer approved after the brand asked us to stop is refused at the last look, and nothing goes", async () => {
    expect(await answered("tld_late", "Late Co", "pat@lateco.example", [])).toContain("nothing was sent");
    const r = (await env.WP_OS_DB.prepare("SELECT notice_ref FROM tlc_brand_reply WHERE deal_id = 'tld_late'").first<{ notice_ref: string }>())!;
    await env.WP_OS_DB.prepare("UPDATE tlc_deal SET stop_reason = 'UNSUBSCRIBED', stage = 'STOPPED' WHERE id = 'tld_late'").run();
    const out = await applyBrandReplyApproval(env, { fromHeader: `Her <${SEQUOIA}>`, authenticationResults: auth(SEQUOIA), subject: `Re: Late Co Reply · v1 · ready for your OK · ${r.notice_ref}`, body: "approved" }, { now: days(1), drafter });
    expect(out.detail).toContain("TLC_BRAND_UNSUBSCRIBED");
    expect(toBrand).toHaveLength(0);
  });

  it("cancelling a club skips its brands' waiting answers and cancels their armed follow-ups", async () => {
    await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_2027-05', '2027-05', '2027-05-13', 'EVENING', 'Make a Short Film with AI', 'A hands-on evening.', 'TOPIC_READY', '[]', ?1)").bind("f".repeat(32)).run();
    const a = await armed("tld_may", "May Co", "pat@mayco.example");
    await env.WP_OS_DB.prepare("UPDATE tlc_deal SET event_id = 'tlc_2027-05', stage = 'AGREED' WHERE id = 'tld_may'").run();
    await waitingAnswer("tbr_may_wait", "tld_may");
    const out = await cancelEvent(env.WP_OS_DB, "tlc_2027-05", "Venue fell through", days(3));
    expect(out.voidedReplies).toBe(1);
    expect((await env.WP_OS_DB.prepare("SELECT state FROM tlc_brand_reply WHERE id = 'tbr_may_wait'").first<{ state: string }>())!.state).toBe("SKIPPED");
    expect(await order(a.id)).toMatchObject({ state: "CANCELLED", reason: expect.stringContaining("EVENT_CANCELLED") });
    // And Lock does not bring it back.
    await expect(lockEvent(env.WP_OS_DB, "tlc_2027-05", { venue_name: "Room", venue_address: "1 Main St, New York, NY", confirmed_date: "2027-05-13T18:00:00-04:00", rsvp_url: "https://example.test/rsvp" })).rejects.toThrow(TlcStateError);
  });

  it("Lock refuses a club the go-ahead check dropped, even with a stage Lock would accept", async () => {
    await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, stage, dropped_at, sponsor_categories_json, pitch_token) VALUES ('tlc_2027-06', '2027-06', '2027-06-10', 'EVENING', 'Topic', 'Angle.', 'CANCELLED', 'IDEA', ?1, '[]', ?2)").bind(days(1).toISOString(), "g".repeat(32)).run();
    await expect(lockEvent(env.WP_OS_DB, "tlc_2027-06", { venue_name: "Room", venue_address: "1 Main St, New York, NY", confirmed_date: "2027-06-10T18:00:00-04:00", rsvp_url: "https://example.test/rsvp" })).rejects.toMatchObject({ code: "EVENT_DROPPED" });
    expect((await env.WP_OS_DB.prepare("SELECT status, stage FROM tlc_event WHERE id = 'tlc_2027-06'").first())).toEqual({ status: "CANCELLED", stage: "IDEA" });
  });
});
