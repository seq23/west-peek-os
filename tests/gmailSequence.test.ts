import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { approvedFor, fileDraft } from "../src/worker/services/learningClub";
import { executeExternalEffect } from "../src/worker/effects/executor";
import type { Actor } from "../src/worker/services/authorize";
import type { Env } from "../src/worker/env";
import type { ThreadFinder } from "../src/worker/services/tlcBrandThread";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));

let t: TestDb;
let env: Env;
const sent: Array<{ threadId?: string; raw: string }> = [];
let eventNumber = 0;
const actor: Actor = { type: "HUMAN", firmUserId: "fu_thread_fixture", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] };
const serviceAccount = JSON.stringify({ client_email: "sender@fixture.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const header = (raw: string, name: string) => new RegExp(`^${name}: (.*)$`, "m").exec(raw)?.[1]?.trim();

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "fixture-key", WP_OS_EMAIL_FROM: "sender@example.test", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: serviceAccount });
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "fixture-token" });
    if (String(url) === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
      const body = JSON.parse(String(init?.body)) as { raw: string; threadId?: string };
      sent.push({ ...body, raw: Buffer.from(body.raw, "base64url").toString() });
      return Response.json({ id: `gmail-${sent.length}`, threadId: body.threadId ?? `thread-${sent.length}` });
    }
    throw new Error("unexpected transport in threading test");
  });
  await t.db.prepare("INSERT INTO firm_user (id, email, full_name, status) VALUES ('fu_thread_fixture', 'partner@example.test', 'Fixture Partner', 'ACTIVE')").run();
  await t.db.prepare("INSERT INTO firm_user_role (firm_user_id, role_id) VALUES ('fu_thread_fixture', 'role_managing_partner')").run();
  // A brand email needs HER approval of it (owner ruling, 4 Nov 2026): the receipt fixture is decided by her.
  await t.db.prepare("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', 'sequoia@westpeek.ventures', 'Sequoia Taylor', 'ACTIVE')").run();
  await t.db.prepare("INSERT OR IGNORE INTO firm_user_role (firm_user_id, role_id) VALUES ('fu_sequoia_taylor', 'role_managing_partner')").run();
  // The send door refuses while the switch is not on (24 Dec 2026), so this fixture turns it on.
  await t.db.prepare("INSERT OR REPLACE INTO tlc_setting (key, value, set_by, set_at) VALUES ('brand_send', 'on', 'test', '2026-12-14T00:00:00Z')").run();
});
afterEach(() => { sent.length = 0; });
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

async function deal(id: string, email = "jordan@fixture.example") {
  const month = `2028-${String(++eventNumber).padStart(2, "0")}`;
  await t.db.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, status) VALUES (?1, ?2, ?3, 'EVENING', 'Fixture Workshop', 'TOPIC_READY')").bind(id, month, `${month}-12`).run();
  await t.db.prepare("INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, firm_scope) VALUES (?1, ?1, 'Fixture Co', ?2, 'https://fixture.example/contact', 'west-peek')").bind(id, email).run();
  return { id, brand: "Fixture Co", contact_email: email, drip_step: 0 };
}

/** File the draft card for this deal's current step, as Wynn does. Returns what it would send. */
async function file(d: Awaited<ReturnType<typeof deal>>, subject: string, finder?: ThreadFinder) {
  const card = await fileDraft(env, d, { subject, text: "Fixture message." }, "west-peek", null, [], finder);
  const request = (await t.db.prepare("SELECT r.id, r.payload_json FROM approval_card a JOIN external_effect_request r ON r.id = a.object_id WHERE a.id = ?1").bind(card).first<{ id: string; payload_json: string }>())!;
  return { card, request: request.id, payload: JSON.parse(request.payload_json) as Record<string, unknown> };
}

async function approveAndSend(filed: { card: string; request: string }, email: string) {
  // Local receipt fixture only. No approval API or live transport is called.
  await t.db.prepare("UPDATE approval_card SET state = 'approved', decided_by = 'fu_sequoia_taylor', decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1").bind(filed.card).run();
  const result = await executeExternalEffect(approvedFor(env, filed.card, email), actor, filed.request, filed.card);
  await t.db.prepare("UPDATE tlc_drip_message SET state = 'SENT' WHERE effect_request_id = ?1").bind(filed.request).run();
  return result;
}

async function send(d: Awaited<ReturnType<typeof deal>>, subject: string, finder?: ThreadFinder) {
  return approveAndSend(await file(d, subject, finder), d.contact_email);
}

const bareId = (id: string | undefined) => (id ?? "").replace(/^<|>$/g, "");

describe("Gmail sequence threading", () => {
  it("stores Gmail ids and the exact RFC Message-ID of the first send", async () => {
    const result = await send(await deal("thread-first"), "Fixture invitation");
    const stored = await t.db.prepare("SELECT gmail_message_id, gmail_thread_id, rfc_message_id FROM external_effect_request WHERE id = ?1").bind(result.request.id).first();
    expect(header(sent[0]!.raw, "Message-ID")).toMatch(/^<[^<>\s]+@[^<>\s]+>$/);
    expect(stored).toEqual({ gmail_message_id: "gmail-1", gmail_thread_id: "thread-1", rfc_message_id: header(sent[0]!.raw, "Message-ID") });
    expect(sent[0]!.threadId).toBeUndefined();
    expect(header(sent[0]!.raw, "In-Reply-To")).toBeUndefined();
  });

  // Follow-ups are retired (24 Dec 2026): one can still be filed (a redraft of an old card), always on its thread,
  // and the send door refuses it even when a partner approves it.
  it("a follow-up is filed on the first email's thread with its subject, and the send door refuses it", async () => {
    const d = await deal("thread-follow");
    await send(d, "Fixture invitation");
    const filed = await file({ ...d, drip_step: 1 }, "A different draft subject");
    expect(filed.payload).toMatchObject({ gmail_thread_id: "thread-1", in_reply_to: bareId(header(sent[0]!.raw, "Message-ID")), subject: "Re: Fixture invitation" });
    const draft = await t.db.prepare("SELECT subject FROM tlc_drip_message WHERE deal_id = ?1 AND step = 1").bind(d.id).first<{ subject: string }>();
    expect(draft?.subject).toBe("Re: Fixture invitation");
    await expect(approveAndSend(filed, d.contact_email)).rejects.toThrow("follow-ups are off");
    expect(sent).toHaveLength(1);
  });

  it("an approved answer goes out on its thread, answering the brand's Message-ID with the chain before it", async () => {
    const d = await deal("thread-answer");
    const filed = await file(d, "Re: A room for Fixture Co");
    // An answer is not a drip message: its conversation is in the payload, which is what she approves.
    await t.db.prepare("DELETE FROM tlc_drip_message WHERE effect_request_id = ?1").bind(filed.request).run();
    await t.db.prepare("UPDATE external_effect_request SET payload_json = ?2 WHERE id = ?1")
      .bind(filed.request, JSON.stringify({ ...filed.payload, gmail_thread_id: "thread-9", in_reply_to: "CAreal@mail.gmail.example", references: ["CAolder@mail.gmail.example"] })).run();
    await approveAndSend(filed, d.contact_email);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.threadId).toBe("thread-9");
    expect(header(sent[0]!.raw, "In-Reply-To")).toBe("<CAreal@mail.gmail.example>");
    expect(header(sent[0]!.raw, "References")).toBe("<CAolder@mail.gmail.example> <CAreal@mail.gmail.example>");
    expect(header(sent[0]!.raw, "Subject")).toBe("Re: A room for Fixture Co");
  });

  /*
   * WYNN NEVER DROPS THE THREAD (owner, 13 Nov 2026: "the pinecone latest email did not go in the thread it should
   * have … never drop the thread!!!"). A follow-up is a reply on its first email's conversation or it is not sent.
   * In these tests her mailbox cannot be read (the transport stub refuses every read) unless a finder is passed.
   */
  const stopped = async (d: Awaited<ReturnType<typeof deal>>, subject: string) => {
    await expect(send(d, subject)).rejects.toThrow("NAMED STOP [TLC_BRAND_THREAD_NOT_FOUND]: nothing sent");
    expect(await t.db.prepare("SELECT COUNT(*) AS n FROM tlc_drip_message WHERE deal_id = ?1 AND step = ?2").bind(d.id, d.drip_step).first<{ n: number }>()).toEqual({ n: 0 });
  };

  it("an older sequence with no thread data and nothing in her mailbox: the follow-up is NOT sent, and the stop is recorded", async () => {
    const d = await deal("thread-legacy");
    await t.db.prepare("INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state) VALUES ('legacy-message', ?1, 0, 'Old invitation', 'Fixture', 'SENT')").bind(d.id).run();
    await stopped({ ...d, drip_step: 1 }, "Today's subject");
    expect(sent).toHaveLength(0);
    const event = await t.db.prepare("SELECT payload_json FROM event_record WHERE event_type = 'tlc.drip_thread_not_found' AND object_id = ?1").bind(d.id).first<{ payload_json: string }>();
    expect(JSON.parse(event?.payload_json ?? "{}")).toEqual({ step: 1, reason: "no_conversation_to_reply_on" });
  });

  it("never borrows a thread from another sequence or a different recipient: neither follow-up is sent", async () => {
    const d = await deal("thread-recipient");
    await send(d, "Fixture invitation");
    await stopped({ ...d, drip_step: 1, contact_email: "other@fixture.example" }, "Different recipient");
    await stopped({ ...await deal("thread-other-sequence"), drip_step: 1 }, "Different sequence");
    expect(sent).toHaveLength(1);
  });

  it.each(["gmail_thread_id", "rfc_message_id"])("the previous send is missing %s and her mailbox cannot be read: the follow-up is NOT sent", async (column) => {
    const d = await deal(`thread-missing-${column}`);
    const first = await send(d, "Fixture invitation");
    // Only local fixture rows are changed. The column name is one of the two literals above.
    await t.db.prepare(`UPDATE external_effect_request SET ${column} = NULL WHERE id = ?1`).bind(first.request.id).run();
    await stopped({ ...d, drip_step: 1 }, "Fallback invitation");
    expect(sent).toHaveLength(1);
  });

  it("a follow-up answers the Message-ID Gmail really gave the first email (Gmail replaces ours), on its thread, with the chain it references", async () => {
    const d = await deal("thread-real-id");
    await send(d, "Fixture invitation");
    const asked: unknown[] = [];
    const finder: ThreadFinder = async (_env, where) => { asked.push(where); return { threadId: "thread-1", messageId: "CAreal123@mail.gmail.example", references: ["CAolder@mail.gmail.example"], subject: "Fixture invitation" }; };
    const filed = await file({ ...d, drip_step: 1 }, "A different draft subject", finder);
    expect(asked).toEqual([{ id: "gmail-1" }]);
    expect(filed.payload).toMatchObject({ gmail_thread_id: "thread-1", in_reply_to: "CAreal123@mail.gmail.example", references: ["CAolder@mail.gmail.example"], subject: "Re: Fixture invitation" });
  });

  it("a first email she wrote herself (no send of ours on record): the follow-up is filed on her own email's thread, found in her Sent mail to that address", async () => {
    const d = await deal("thread-her-own", "pat@herown.example");
    const asked: unknown[] = [];
    const finder: ThreadFinder = async (_env, where) => { asked.push(where); return "query" in where && where.query === "in:sent to:pat@herown.example" ? { threadId: "herthread9", messageId: "CAhers@mail.gmail.example", references: [], subject: "A room for Fixture Co" } : null; };
    const filed = await file({ ...d, drip_step: 1 }, "Wynn's follow-up subject", finder);
    expect(asked).toEqual([{ query: "in:sent to:pat@herown.example" }]);
    expect(filed.payload).toMatchObject({ gmail_thread_id: "herthread9", in_reply_to: "CAhers@mail.gmail.example", subject: "Re: A room for Fixture Co" });
    // Negative proof: the same follow-up with nothing in her Sent mail is not filed.
    await expect(file({ ...await deal("thread-her-own-none", "sam@none.example"), drip_step: 1 }, "Follow-up", finder)).rejects.toThrow("TLC_BRAND_THREAD_NOT_FOUND");
    expect(sent).toHaveLength(0);
  });
});
