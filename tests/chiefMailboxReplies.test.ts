import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { PARTNERS } from "../src/shared/registry/partners";
import { chiefReply, chiefRsvp, sendReply, setChiefSwitch, sweepChiefWatches } from "../src/worker/services/chiefReplies";
import type { Env } from "../src/worker/env";
import { readChiefReminderReply } from "../src/worker/services/chiefReminderRequests";
import { startThread } from "../src/worker/services/emailThread";
import { threadReference } from "../src/shared/email/thread";
import { handleRequest } from "../src/worker/index";
import { setBothReader } from "../src/worker/services/bothPartners";
import { claimOutsideOnce, wordsKey } from "../src/worker/services/outsideOnce";
import { PREVIEW_ENV_KEY } from "../src/worker/effects/emailTransport";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { STOP_LINE } from "../src/worker/services/outsideStop";
import { BRAND_MAILING_ADDRESS } from "../src/shared/tlc/brandFooter";
import { seeHeld } from "./helpers/ownerPage";

vi.mock("../src/worker/services/chiefAccounts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/worker/services/chiefAccounts")>(),
  chiefAccountGate: async () => ({ principalId: "fixture", ref: "fixture" }),
  chiefGoogleAccess: async () => ({ access: "fixture-access", refresh: "fixture-refresh" }),
}));

// The model that reads an outgoing email, as a test double: null means no model could answer.
const read = vi.hoisted(() => ({ verdict: null as Record<string, unknown> | null }));
vi.mock("../src/worker/services/partnerUnderstood", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/worker/services/partnerUnderstood")>(),
  FIRST_READERS: [{ name: "FIXTURE", read: async () => read.verdict
    ? { ok: true, text: JSON.stringify(read.verdict) } : { ok: false, text: "" } }],
}));
const CLEAN = { quality_ok: true, buyer_ok: true, legal_ok: true, kind: "meeting_scheduling", money_or_lock_in: false,
  fund_deck: false, lp_or_brokerage: false, why: "plain scheduling" };

const wren = "aie_wren";
const owner = PARTNERS.find((person) => person.firstName === "Sequoia")!;
const scooter = PARTNERS.find((person) => person.firstName === "Scooter")!;
const reply = { account: owner.email, message_id: "message1", body: "Thursday works for me.", about_lp_or_brokerage: false };
let db: TestDb;
let env: Env;
let patches: unknown[];
let sends: { raw: string; threadId: string }[];
let notices: { text: string; to: string[]; subject: string }[];
seeHeld((n) => notices.push({ to: [n.to], subject: n.subject, text: n.text }));

beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { setBothReader(null); vi.unstubAllGlobals(); await disposeTestDb(db); });
beforeEach(async () => {
  setBothReader(async () => false); // ordinary content: no money, lock-in or fund deck
  await db.db.batch([
    db.db.prepare("DELETE FROM chief_reply"),
    db.db.prepare("DELETE FROM chief_gate"),
    db.db.prepare("DELETE FROM chief_action_approval"),
    db.db.prepare("DELETE FROM chief_setting WHERE chief_id = 'aie_wren'"),
    db.db.prepare("DELETE FROM outside_email_once"), // card ids repeat from test to test
  ]);
  env = makeTestEnv(db.db, { WP_OS_SECRET_HANDOFF_KEY: btoa("x".repeat(32)), WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_fixture", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  read.verdict = { ...CLEAN };
  patches = [];
  sends = [];
  notices = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.host === "api.resend.com") {
      notices.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "notice-" + notices.length });
    }
    if (url.pathname.endsWith("/messages/send")) {
      sends.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "gmail-sent", threadId: "fixture-thread" });
    }
    if (url.pathname.includes("/messages/")) return Response.json({ threadId: "fixture-thread", payload: { headers: [
      { name: "From", value: '"do-not-send@example.test" <contact@example.test>' },
      { name: "Subject", value: "Will Thursday work?" },
      { name: "Message-ID", value: "<previous@example.test>" },
    ] } });
    if (url.host === "www.googleapis.com" && init?.method === "PATCH") {
      expect(new Headers(init.headers).get("if-match")).toBe('"version"');
      patches.push(JSON.parse(String(init.body)));
      return Response.json({ id: "event123" });
    }
    if (url.host === "www.googleapis.com") return Response.json({ etag: '"version"', summary: "Fixture meeting",
      organizer: { email: "organizer@example.test" }, attendees: [{ email: owner.email, self: true }, { email: "guest@example.test" }] });
    throw new Error(`Unexpected fixture URL: ${url.host}${url.pathname}`);
  });
});

async function decide(who: string) {
  const token = notices.at(-1)?.text.match(/\/api\/chief-approve\/([^\s]+)/)?.[1];
  expect(token).toBeTruthy();
  return handleRequest(new Request(`https://fixture.example/api/chief-approve/${token}/decide`, {
    method: "POST", headers: { "x-wpos-dev-user": who }, body: new URLSearchParams({ action: "APPROVE" }),
  }), env);
}

it("requires the mailbox owner's tap by default and sends the approved message on its Gmail thread exactly once", async () => {
  expect(await chiefReply(env, wren, "card1", reply)).toMatchObject({ ok: true, sent: false });
  expect(notices[0]).toMatchObject({ subject: expect.stringMatching(/^\[ACTION: WILL SEND EXTERNAL EMAIL\]/), text: expect.stringContaining(reply.body) });
  expect((await decide(scooter.email)).status).toBe(404);
  expect(sends).toHaveLength(0);
  expect((await decide(owner.email)).status).toBe(200);
  expect((await decide(owner.email)).status).toBe(409);
  expect(sends).toHaveLength(1);
  expect(sends[0]!.threadId).toBe("fixture-thread");
  const raw = Buffer.from(sends[0]!.raw, "base64url").toString();
  expect(raw).toContain("To: contact@example.test\r\n");
  expect(raw).toContain("In-Reply-To: <previous@example.test>");
  expect(raw).toContain("References: <previous@example.test>");
  expect(raw).toContain(reply.body);
  // A reply carries what new mail does: the AI line once, the way to stop, and the one-click headers.
  expect(raw).toContain("I am Wren, an AI member of the West Peek team.");
  expect(raw.match(/\ban AI\b/g)).toHaveLength(1);
  expect(raw).toContain("/api/tlc-pitch/leave/");
  expect(raw).toMatch(/\r\nList-Unsubscribe: <https:\/\/[^>]+\/api\/tlc-pitch\/leave\/[0-9a-f]{32}>\r\n/);
  expect(raw).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
});

it("adds the footer when an answer drafted before the footer shipped goes out", async () => {
  await chiefReply(env, wren, "card1", reply);
  // A draft as it was stored before the footer: the words alone, no stop line, link or address.
  await db.db.prepare("UPDATE chief_reply SET body = ?1 WHERE state = 'WAITING'").bind(reply.body).run();
  expect((await decide(owner.email)).status).toBe(200);
  const raw = Buffer.from(sends[0]!.raw, "base64url").toString();
  expect(raw).toContain(reply.body);
  expect(raw).toContain(STOP_LINE);
  expect(raw).toContain(BRAND_MAILING_ADDRESS);
  expect(raw).toMatch(/\r\nList-Unsubscribe: <https:\/\/[^>]+\/api\/tlc-pitch\/leave\/[0-9a-f]{32}>\r\n/);
  expect(raw).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
});

it("auto-sends an eligible reply, keeping the first of a kind, held and protected replies behind a tap", async () => {
  await setChiefSwitch(env, wren, "auto_send", true, owner.firmUserId);
  // The first of a kind waits for a yes; the tapped one carries no AI line.
  expect(await chiefReply(env, wren, "first", reply)).toMatchObject({ sent: false, why: [expect.stringContaining("first")] });
  expect((await decide(owner.email)).status).toBe(200);
  expect(Buffer.from(sends[0]!.raw, "base64url").toString()).not.toContain("an AI assistant, sent this");
  expect(await chiefReply(env, wren, "auto", reply)).toMatchObject({ sent: true });
  expect(Buffer.from(sends[1]!.raw, "base64url").toString()).toContain("Wren, an AI assistant, sent this for Sequoia.");
  // A kind already approved is still held when the legal check fails.
  read.verdict = { ...CLEAN, legal_ok: false };
  expect(await chiefReply(env, wren, "held", reply)).toMatchObject({ sent: false, why: [expect.stringContaining("held it")] });
  read.verdict = { ...CLEAN };
  expect(await chiefReply(env, "aie_walker", "protected", { ...reply, account: scooter.email, about_lp_or_brokerage: true })).toMatchObject({ sent: false });
  // LP mail from his mailbox keeps her yes and needs his.
  expect(notices.slice(-2).map((n) => n.to)).toEqual([[owner.email], [scooter.email]]);
  expect(sends).toHaveLength(2);
});

it("uses the exact event approval and patches only the responding attendee", async () => {
  expect(await chiefRsvp(env, wren, { account: scooter.email, event_id: "event123", response: "accepted" })).toMatchObject({ ok: false });
  expect(await chiefRsvp(env, wren, { account: owner.email, event_id: "event123", response: "declined" })).toMatchObject({ waiting_for_tap: true });
  expect(patches).toHaveLength(0);
  expect((await decide(owner.email)).status).toBe(200);
  expect(patches).toEqual([{ attendeesOmitted: true, attendees: [{ email: owner.email, responseStatus: "declined" }] }]);
});

it("starts Walker with reminders off and only opens a daytime watch after opt-in", async () => {
  expect(await db.db.prepare("SELECT value FROM chief_setting WHERE chief_id = 'aie_walker' AND key = 'reminders_off'").first("value")).toBe("1");
  const now = new Date("2026-12-17T18:02:00.000Z");
  expect(await sweepChiefWatches(env, now)).toEqual([]);
  await setChiefSwitch(env, wren, "watch", true, owner.firmUserId);
  await db.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = ?1").bind(wren).run();
  const outcomes = (await Promise.all([sweepChiefWatches(env, now), sweepChiefWatches(env, now)])).flat();
  expect(outcomes.filter((out) => out.did.startsWith("opened"))).toHaveLength(1);
});

it("a partner can stop reminders immediately by messaging their chief's page", async () => {
  const response = await handleRequest(new Request("https://fixture.example/api/workforce/employees/aie_wren/messages", {
    method: "POST", headers: { "x-wpos-dev-user": owner.email, "content-type": "application/json" },
    body: JSON.stringify({ message: "Please stop reminders." }),
  }), env);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ detail: "Wren turned off reminders." });
  expect(await db.db.prepare("SELECT value FROM chief_setting WHERE chief_id = 'aie_wren' AND key = 'reminders_off'").first("value")).toBe("1");
});

it("only a permitted partner can stop reminders by answering a chief's email", async () => {
  const thread = await startThread(env, {
    objectType: "chief_sent_today", objectId: "fixture-note", to: owner.email, employee: "Wren", subject: "Fixture note", firmScope: "west-peek",
  });
  const words = {
    subject: "Re: Fixture note", fromHeader: owner.email, inReplyTo: threadReference(thread.token), references: null,
    messageId: "<stop@example.test>", words: "Please turn these off for me.",
  };
  expect(await readChiefReminderReply(env, { ...words, partnerAddress: scooter.email }, [])).toBeNull();
  expect(await readChiefReminderReply(env, { ...words, partnerAddress: owner.email }, [])).toMatchObject({
    detail: "Wren turned off reminders.", confirmed: true,
  });
  expect(notices).toHaveLength(1);
  expect(notices[0]?.to).toEqual([owner.email]);
});

const tokenFor = (email: string) => notices.filter((n) => n.to.includes(email)).at(-1)!.text.match(/\/api\/chief-approve\/([^\s]+)/)![1];
const tap = (email: string, action = "APPROVE") => handleRequest(new Request(`https://fixture.example/api/chief-approve/${tokenFor(email)}/decide`, {
  method: "POST", headers: { "x-wpos-dev-user": email }, body: new URLSearchParams({ action }),
}), env);

async function approveOneOfKind() {
  await setChiefSwitch(env, wren, "auto_send", true, owner.firmUserId);
  await chiefReply(env, wren, "seed", reply);
  await tap(owner.email);
  sends.length = 0;
}

const askedToStop = () => db.db.prepare("INSERT INTO outside_email_stop (address, message_id) VALUES ('contact@example.test', 'fixture-stop')").run();
const forgetStop = () => db.db.prepare("DELETE FROM outside_email_stop WHERE address = 'contact@example.test'").run();

it("drafts no reply to a person who asked us to stop", async () => {
  await askedToStop();
  try {
    expect(await chiefReply(env, wren, "card1", reply)).toMatchObject({ ok: false, code: "RECIPIENT_ASKED_TO_STOP" });
    expect(notices).toHaveLength(0);
    expect(sends).toHaveLength(0);
  } finally {
    await forgetStop();
  }
});

it("sends no approved reply to a person who asked to stop after it was drafted", async () => {
  expect(await chiefReply(env, wren, "card1", reply)).toMatchObject({ ok: true, sent: false });
  await askedToStop();
  try {
    expect((await decide(owner.email)).status).toBe(502); // the tap page says it did not go
    expect(sends).toHaveLength(0);
    expect(await db.db.prepare("SELECT state, failure FROM chief_reply").first()).toMatchObject({ state: "FAILED", failure: "RECIPIENT_ASKED_TO_STOP" });
  } finally {
    await forgetStop();
  }
});

it("holds a reply no model could read, or one the check failed, whatever the switch says", async () => {
  await approveOneOfKind();
  read.verdict = null;
  expect(await chiefReply(env, wren, "unread", reply)).toMatchObject({ sent: false, why: [expect.stringContaining("could not read it, so Sequoia says yes")] });
  // It sits in her mailbox, so a check that did not answer never shows it to Scooter.
  expect(notices.map((n) => n.to)).not.toContainEqual([scooter.email]);
  read.verdict = { ...CLEAN, legal_ok: false, why: "it promises a return" };
  expect(await chiefReply(env, wren, "failed", reply)).toMatchObject({ sent: false, why: [expect.stringContaining("promises a return")] });
  expect(sends).toHaveLength(0);
});

it("holds a reply that passes every gate once auto-send is switched off again", async () => {
  await approveOneOfKind();
  await setChiefSwitch(env, wren, "auto_send", false, owner.firmUserId);
  expect(await chiefReply(env, wren, "switched-off", reply)).toMatchObject({ sent: false, why: ["auto-send is off"] });
  expect(sends).toHaveLength(0);
});

const breaks = (table: string) => db.db.prepare(`CREATE TRIGGER test_break BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'write refused'); END`).run();
const mends = () => db.db.prepare("DROP TRIGGER test_break").run();
const count = async (table: string) => (await db.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

it("never leaves a reply without its gate: a gate that cannot be written leaves neither, and the words can be asked again", async () => {
  await breaks("chief_gate");
  await expect(chiefReply(env, wren, "card1", reply)).rejects.toThrow(/write refused/);
  await mends();
  expect(await count("chief_reply")).toBe(0);
  expect(await chiefReply(env, wren, "card1", reply)).toMatchObject({ ok: true, sent: false });
});

it("asks again for the same words after asking failed, never 'already prepared'", async () => {
  await breaks("chief_action_approval");
  expect(await chiefReply(env, wren, "card1", reply)).toMatchObject({ ok: false, code: "APPROVAL_COULD_NOT_ASK" });
  await mends();
  expect(await chiefReply(env, wren, "card1", reply)).toMatchObject({ ok: true, sent: false });
  expect([await count("chief_reply"), notices.length, sends.length]).toEqual([1, 1, 0]);
  expect((await decide(owner.email)).status).toBe(200);
  expect(sends).toHaveLength(1);
  expect(await chiefReply(env, wren, "card1", reply)).toMatchObject({ ok: false, code: "REPLY_ALREADY_PREPARED" });
});

it("sends money, a lock-in or the fund deck only on BOTH partners' yes", async () => {
  await approveOneOfKind();
  read.verdict = { ...CLEAN, money_or_lock_in: true };
  const held = await chiefReply(env, wren, "money", reply) as { id: string; sent: boolean };
  expect(held.sent).toBe(false);
  const first = await tap(owner.email);
  expect(await first.text()).toContain("needs both partners");
  expect(await sendReply(env, held.id)).toMatchObject({ sent: false });
  expect(sends).toHaveLength(0);
  await db.db.prepare("UPDATE chief_reply SET state = 'WAITING', failure = NULL WHERE id = ?1").bind(held.id).run();
  expect((await tap(scooter.email)).status).toBe(200);
  expect(sends).toHaveLength(1);
});

it("a decline from either partner ends a two-partner reply", async () => {
  read.verdict = { ...CLEAN, fund_deck: true };
  const held = await chiefReply(env, wren, "deck", reply) as { id: string };
  await tap(scooter.email, "DECLINE");
  await tap(owner.email);
  expect(sends).toHaveLength(0);
  expect(await db.db.prepare("SELECT state FROM chief_reply WHERE id = ?1").bind(held.id).first("state")).toBe("DECLINED");
});

it("after one partner declined, the other is told so, not that the send is unconfirmed", async () => {
  read.verdict = { ...CLEAN, money_or_lock_in: true };
  const held = await chiefReply(env, wren, "declined", reply) as { id: string };
  await tap(scooter.email, "DECLINE");
  expect(await db.db.prepare("SELECT status, refused_reason FROM chief_action_approval WHERE status <> 'DECLINED'").first())
    .toEqual({ status: "REFUSED", refused_reason: "OTHER_PARTNER_DECLINED" });
  const late = await tap(owner.email);
  expect(late.status).toBe(409);
  expect(await late.text()).toContain("already declined");
  // A tap that raced the decline, its own request still open, is told the same.
  await db.db.prepare("UPDATE chief_action_approval SET status = 'PENDING', refused_reason = NULL WHERE refused_reason = 'OTHER_PARTNER_DECLINED'").run();
  const raced = await tap(owner.email);
  expect([raced.status, await raced.text()]).toEqual([409, expect.stringContaining("Already declined")]);
  expect(await db.db.prepare("SELECT state FROM chief_reply WHERE id = ?1").bind(held.id).first("state")).toBe("DECLINED");
  expect(sends).toHaveLength(0);
});

it("a claim that fails part way gives back what it took, so the same words can still go", async () => {
  await db.db.prepare(`CREATE TRIGGER second_claim_fails BEFORE INSERT ON outside_email_once
    WHEN (SELECT COUNT(*) FROM outside_email_once) >= 1 BEGIN SELECT RAISE(FAIL, 'disk'); END`).run();
  const two = { chiefId: wren, cardId: "card1", rowId: "row-1", recipients: ["a@example.test", "b@example.test"], wordsKey: await wordsKey("Hello") };
  try {
    expect(await claimOutsideOnce(env, two)).toBe("UNREADABLE");
  } finally {
    await db.db.prepare("DROP TRIGGER second_claim_fails").run();
  }
  expect(await keysHeld()).toBe(0);
  expect(await claimOutsideOnce(env, { ...two, rowId: "row-2" })).toBe("CLAIMED");
});

const keysHeld = async () => Number(await db.db.prepare("SELECT COUNT(*) AS n FROM outside_email_once").first("n"));
type Sent = { ok: boolean; id: string; sent: boolean; code?: string };

it("sends one person the same words about one card once, from either chief and either send path", async () => {
  await approveOneOfKind();
  expect(await chiefReply(env, wren, "card1", reply)).toMatchObject({ ok: true, sent: true });
  // Wren again, on another message of the same thread.
  expect(await chiefReply(env, wren, "card1", { ...reply, message_id: "message2" })).toMatchObject({ ok: false, sent: false, code: "ALREADY_SENT" });
  // Walker, same card, same words, a yes from his partner: still nothing goes.
  const walker = await chiefReply(env, "aie_walker", "card1", { ...reply, account: scooter.email }) as Sent;
  expect(walker.sent).toBe(false);
  await tap(scooter.email);
  expect(await db.db.prepare("SELECT state, failure FROM chief_reply WHERE id = ?1").bind(walker.id).first())
    .toEqual({ state: "FAILED", failure: "ALREADY_SENT" });
  expect(sends).toHaveLength(1);
  // The new-email path computes the same key, so it is refused the same way.
  expect(await claimOutsideOnce(env, { chiefId: wren, cardId: "card1", rowId: "new-mail-row", recipients: ["Contact@Example.test"],
    wordsKey: await wordsKey(` ${reply.body}\n`) })).toBe("ALREADY_SENT");
  // Other words on the card, and the same words on another card, are other emails.
  expect(await chiefReply(env, wren, "card1", { ...reply, message_id: "message3", body: "Friday works too." })).toMatchObject({ sent: true });
  expect(await chiefReply(env, wren, "card2", { ...reply, message_id: "message4" })).toMatchObject({ sent: true });
  expect(sends).toHaveLength(3);
});

it("gives the words back when a reply certainly did not leave, so it can go later", async () => {
  const held = await chiefReply(env, wren, "card1", reply) as Sent;
  const preview = { ...env, [PREVIEW_ENV_KEY]: { id: "p1", what: "fixture", requestedByEmail: owner.email } } as Env;
  expect(await sendReply(preview, held.id)).toMatchObject({ sent: false, code: "DELIVERY_REFUSED" });
  expect(sends).toHaveLength(0);
  expect(await keysHeld()).toBe(0);
  expect(await chiefReply(env, wren, "card1", { ...reply, message_id: "message2" })).toMatchObject({ ok: true, sent: false });
  await tap(owner.email);
  expect(sends).toHaveLength(1);
  expect(await keysHeld()).toBe(1);
});

it("sends nothing when the list of what already went cannot be read", async () => {
  await approveOneOfKind();
  await db.db.prepare("ALTER TABLE outside_email_once RENAME TO outside_email_once_gone").run();
  try {
    expect(await chiefReply(env, wren, "card1", reply)).toMatchObject({ ok: false, sent: false, code: "SENT_LIST_UNREADABLE" });
    expect(sends).toHaveLength(0);
  } finally {
    await db.db.prepare("ALTER TABLE outside_email_once_gone RENAME TO outside_email_once").run();
  }
});
