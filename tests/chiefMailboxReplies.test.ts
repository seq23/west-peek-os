import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { PARTNERS } from "../src/shared/registry/partners";
import { chiefReply, chiefRsvp, setChiefSwitch, sweepChiefWatches } from "../src/worker/services/chiefReplies";
import type { Env } from "../src/worker/env";
import { readChiefReminderReply } from "../src/worker/services/chiefReminderRequests";
import { startThread } from "../src/worker/services/emailThread";
import { threadReference } from "../src/shared/email/thread";
import { handleRequest } from "../src/worker/index";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

vi.mock("../src/worker/services/chiefAccounts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/worker/services/chiefAccounts")>(),
  chiefAccountGate: async () => ({ principalId: "fixture", ref: "fixture" }),
  chiefGoogleAccess: async () => ({ access: "fixture-access", refresh: "fixture-refresh" }),
}));

const wren = "aie_wren";
const owner = PARTNERS.find((person) => person.firstName === "Sequoia")!;
const scooter = PARTNERS.find((person) => person.firstName === "Scooter")!;
const reply = { account: owner.email, message_id: "message1", body: "Thursday works for me.", about_lp_or_brokerage: false };
let db: TestDb;
let env: Env;
let known: boolean;
let patches: unknown[];
let sends: { raw: string; threadId: string }[];
let notices: { text: string; to: string[]; subject: string }[];

beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(db); });
beforeEach(async () => {
  await db.db.batch([
    db.db.prepare("DELETE FROM chief_reply"),
    db.db.prepare("DELETE FROM chief_action_approval"),
    db.db.prepare("DELETE FROM chief_setting WHERE chief_id = 'aie_wren'"),
  ]);
  env = makeTestEnv(db.db, { WP_OS_SECRET_HANDOFF_KEY: btoa("x".repeat(32)), WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_fixture", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  known = true;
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
    if (url.pathname.endsWith("/messages")) return Response.json({ messages: known ? [{ id: "previous" }] : [] });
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
});

it("auto-sends only an eligible reply, keeping first-contact and protected replies behind a tap", async () => {
  await setChiefSwitch(env, wren, "auto_send", true, owner.firmUserId);
  expect(await chiefReply(env, wren, "auto", reply)).toMatchObject({ sent: true });
  known = false;
  expect(await chiefReply(env, wren, "new", reply)).toMatchObject({ sent: false, why: [expect.stringContaining("first email")] });
  known = true;
  expect(await chiefReply(env, "aie_walker", "protected", { ...reply, account: scooter.email, about_lp_or_brokerage: true })).toMatchObject({ sent: false });
  expect(notices.at(-1)?.to).toEqual([owner.email]);
  expect(sends).toHaveLength(1);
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
