/**
 * F5 and D1 (her words 25 Dec 2026): Wren is Walker's boss and both full agents send, publish and write
 * without a per-act Scooter yes. The one stop that stays: money, lock-ins and the fund deck need BOTH
 * partners, at every outbound Google effect, and no model answer refuses.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { handleRequest } from "../src/worker/index";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { parkRun } from "../src/worker/ai/subscriptionSeats";
import { blockCard } from "../src/worker/services/blocks";
import { PARTNERS } from "../src/shared/registry/partners";
import { setBothReader } from "../src/worker/services/bothPartners";
import { DEVELOPER_ALARM_TO } from "../src/shared/work/stuckAlarm";
import { chiefReply, chiefRsvp } from "../src/worker/services/chiefReplies";
import { ringChiefs } from "../src/worker/services/workSweep";
import type { Env } from "../src/worker/env";

vi.mock("../src/worker/services/chiefAccounts", async (original) => ({
  ...(await original<typeof import("../src/worker/services/chiefAccounts")>()),
  chiefAccountGate: async () => ({ principalId: "fixture", ref: "fixture" }),
  chiefGoogleAccess: async () => ({ access: "fixture-access", refresh: "fixture-refresh" }),
}));

const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!;

let db: TestDb;
let env: Env;
let writes: { method: string; url: string }[] = [];
let sends: string[] = [];
let patches: string[] = [];
let notices: { to?: string | string[]; subject?: string; text?: string }[] = [];
let read: string[] = [];
let n = 0;

/** Stands in for the model that reads the content: it says yes only for the three fixtures it is given. */
const NEEDS = [/wire 50,000 dollars/i, /two-year commitment/i, /Fund I deck/i];
const fakeReader = async (_env: Env, words: string) => {
  read.push(words);
  return NEEDS.some((r) => r.test(words));
};
const RISKY = [
  ["money", "Please wire 50,000 dollars on Friday."],
  ["a lock-in", "We agree to a two-year commitment."],
  ["the fund deck", "Attached is the Fund I deck."],
] as const;
const ORDINARY = "Thursday works for me.";

beforeAll(async () => {
  db = await createTestDb();
  env = makeTestEnv(db.db, {
    WP_OS_SECRET_HANDOFF_KEY: btoa("x".repeat(32)),
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_fixture",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Partial<Env>);
  await db.db.prepare("UPDATE ai_employee SET status='ACTIVE' WHERE id IN ('aie_wren','aie_walker')").run();
});
afterAll(async () => {
  await disposeTestDb(db);
});

beforeEach(async () => {
  writes = [];
  sends = [];
  patches = [];
  notices = [];
  read = [];
  for (const table of ["chief_reply", "chief_action_approval", "chief_setting"]) {
    await db.db.prepare(`DELETE FROM ${table} WHERE chief_id='aie_wren'`).run();
  }
  setBothReader(fakeReader);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (url.hostname === "api.resend.com") {
      notices.push(JSON.parse(String(init?.body)));
      return ok({ id: `resend-${++n}` });
    }
    if (url.pathname.endsWith("/messages/send")) {
      sends.push(url.href);
      return ok({ id: "gmail-sent", threadId: "fixture-thread" });
    }
    // Calendar is shared inside the firm only, which the calendar write checks before it files anything.
    if (url.pathname.endsWith("/acl")) return ok({ items: [{ role: "owner", scope: { type: "user", value: owner.email } }] });
    // A Drive upload is only true when Drive answers with the file and the size it received.
    if (url.pathname.startsWith("/upload/drive/")) {
      writes.push({ method, url: url.href });
      return ok({ id: "file123", name: "Agenda.pdf", size: String("%PDF-1.4 fixture".length) });
    }
    if (method !== "GET" && url.hostname.endsWith("googleapis.com")) {
      writes.push({ method, url: url.href });
      if (method === "PATCH" && url.pathname.includes("/events/")) patches.push(url.href);
      return ok({ id: "event123" });
    }
    if (url.pathname.endsWith("/messages")) return ok({ messages: [{ id: "previous" }] });
    if (url.pathname.includes("/messages/")) {
      return ok({
        threadId: "fixture-thread",
        payload: {
          headers: [
            { name: "From", value: '"x" <contact@example.test>' },
            { name: "Subject", value: "Will Thursday work?" },
            { name: "Message-ID", value: "<previous@example.test>" },
          ],
        },
      });
    }
    if (url.pathname.startsWith("/drive/v3/files/")) return ok({ ownedByMe: true, permissions: [{ type: "user", emailAddress: owner.email }] });
    return ok({
      etag: '"version"',
      summary: "Fixture meeting",
      organizer: { email: "organizer@example.test" },
      attendees: [{ email: owner.email, self: true }, { email: "guest@example.test" }],
    });
  });
});
afterEach(() => {
  setBothReader(null);
  vi.unstubAllGlobals();
});

type Session = { run_id: string; device_id: string; attempt_count: number; cardId: string };

/** A claimed partner-session turn of one chief, the lease every chief tool call carries. */
async function turn(chief: "aie_wren" | "aie_walker", source: "PAGE" | "SCHEDULE" | "HANDOFF", partner = owner): Promise<Session> {
  const cardId = `wc_turn_${++n}`;
  const at = new Date().toISOString();
  await db.db
    .prepare(
      `INSERT INTO work_card (id, firm_scope, title, kind, state, owner_id, created_by, requested_by_email, created_at, updated_at)
       VALUES (?1,'west-peek','Fixture turn','PARTNER_SESSION','IN_PROGRESS',?2,?3,?3,?4,?4)`,
    )
    .bind(cardId, chief, partner.email, at)
    .run();
  const runId = await parkRun(env, {
    seat: "claude_code",
    purpose: "partner-session test",
    prompt: "test",
    modelAccess: "PRIVATE_MODEL_ONLY",
    workCardId: cardId,
    aiEmployeeId: chief,
    taskClass: "partner-session",
    firmScope: "west-peek",
    runKind: "LOCAL_JOB",
    maxSeconds: 3600,
  });
  const id = typeof runId === "string" ? runId : (runId as unknown as { id: string }).id;
  await db.db.prepare("UPDATE subscription_seat_run SET status='CLAIMED', claimed_by='mac-chief-cards', claimed_at=?2, attempt_count=1 WHERE id=?1").bind(id, at).run();
  await db.db
    .prepare("INSERT INTO partner_session (work_card_id, firm_scope, requested_by, request_text, current_run_id, source, created_at, updated_at) VALUES (?1,'west-peek',?2,'Fixture request.',?3,?4,?5,?5)")
    .bind(cardId, chief === "aie_wren" ? owner.email : scooter.email, id, source === "HANDOFF" ? "PAGE" : source, at)
    .run();
  if (source === "HANDOFF") {
    // A hand-off turn is a page turn whose card carries the chief.handoff mark (partnerSession.ts).
    await db.db
      .prepare("INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, payload_json) VALUES (?1,'chief.handoff','ai_employee','aie_walker','work_card',?2,'west-peek','{}')")
      .bind(`evt_${crypto.randomUUID()}`, cardId)
      .run();
  }
  return { run_id: id, device_id: "mac-chief-cards", attempt_count: 1, cardId };
}

async function call(session: Session, tool: string, args: Record<string, unknown>) {
  const res = await handleRequest(
    new Request("https://os.joinwestpeek.com/api/subscription-seats/chief-tool", {
      method: "POST",
      headers: { "content-type": "application/json", "x-wpos-dev-user": SUBSCRIPTION_CLAIMER_EMAIL },
      body: JSON.stringify({ run_id: session.run_id, device_id: session.device_id, attempt_count: session.attempt_count, tool, args }),
    }),
    env,
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const calendarEvent = (words: string) => ({
  service: "calendar",
  account: owner.email,
  method: "POST",
  path: "calendars/primary/events",
  body: { summary: words, start: { dateTime: "2027-01-07T15:00:00Z" }, end: { dateTime: "2027-01-07T15:30:00Z" } },
});
const docEdit = (words: string) => ({ service: "docs", account: owner.email, method: "POST", path: "doc1:batchUpdate", body: { requests: [{ insertText: { location: { index: 1 }, text: words } }] } });
const sheetWrite = (words: string) => ({ service: "sheets", account: owner.email, method: "PUT", path: "sheet1/values/A1", query: { valueInputOption: "RAW" }, body: { values: [[words]] } });
const driveCreate = (words: string) => ({ service: "drive", account: owner.email, method: "POST", path: "files", body: { name: words, mimeType: "application/vnd.google-apps.document" } });
const gmailDraft = (words: string) => ({
  service: "gmail",
  account: owner.email,
  method: "POST",
  path: "drafts",
  body: { message: { raw: b64(`To: contact@example.test\r\nSubject: Note\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${words}\r\n`).replace(/\+/g, "-").replace(/\//g, "_") } },
});

describe("money, lock-ins and the fund deck need both partners at every Google write", () => {
  const writers = [
    ["a calendar invite", calendarEvent],
    ["a document edit", docEdit],
    ["a sheet write", sheetWrite],
    ["a new Drive file", driveCreate],
    ["a Gmail draft", gmailDraft],
  ] as const;

  it.each(writers)("write_workspace refuses %s with any of the three, and allows ordinary content", async (_label, make) => {
    const session = await turn("aie_wren", "PAGE");
    for (const [, words] of RISKY) {
      const refused = await call(session, "write_workspace", make(words));
      expect(refused.body).toMatchObject({ ok: false, code: "NEEDS_BOTH_PARTNERS" });
      expect(refused.status).toBe(403);
    }
    expect(writes).toEqual([]);
    const done = await call(session, "write_workspace", make(ORDINARY));
    expect(done.body).toMatchObject({ ok: true });
    expect(writes).toHaveLength(1);
    expect(read.some((w) => w.includes(ORDINARY))).toBe(true);
  });

  it("no model answer refuses, and the reader reads a draft's decoded words rather than its base64", async () => {
    const session = await turn("aie_wren", "PAGE");
    setBothReader(async () => null);
    expect((await call(session, "write_workspace", docEdit(ORDINARY))).body.code).toBe("NEEDS_BOTH_PARTNERS");
    setBothReader(async () => {
      throw new Error("model down");
    });
    expect((await call(session, "write_workspace", docEdit(ORDINARY))).body.code).toBe("NEEDS_BOTH_PARTNERS");
    setBothReader(null); // the real reader, in an env with no model
    expect((await call(session, "write_workspace", docEdit(ORDINARY))).body.code).toBe("NEEDS_BOTH_PARTNERS");
    expect(writes).toEqual([]);
    setBothReader(fakeReader);
    await call(session, "write_workspace", gmailDraft(ORDINARY));
    expect(read.at(-1)).toContain(ORDINARY);
  });

  it("upload_file is refused when the file is money, a lock-in or the fund deck, and allowed when ordinary", async () => {
    const session = await turn("aie_wren", "PAGE");
    const upload = (name: string) => ({ account: owner.email, parent: "folder1", name, mime_type: "application/pdf", content_base64: b64("%PDF-1.4 fixture") });
    for (const [, words] of RISKY) {
      const refused = await call(session, "upload_file", upload(`${words}.pdf`));
      expect(refused.body).toMatchObject({ ok: false, code: "NEEDS_BOTH_PARTNERS" });
    }
    expect(writes).toEqual([]);
    expect((await call(session, "upload_file", upload("Agenda.pdf"))).body).toMatchObject({ ok: true });
    expect(writes.length).toBeGreaterThan(0);
  });

  async function decide(email: string) {
    const token = notices.at(-1)!.text!.match(/\/api\/chief-approve\/([^\s]+)/)![1];
    return handleRequest(
      new Request(`https://fixture.example/api/chief-approve/${token}/decide`, { method: "POST", headers: { "x-wpos-dev-user": email }, body: new URLSearchParams({ action: "APPROVE" }) }),
      env,
    );
  }

  it("a calendar answer is read before it goes out: refused with a risky note, sent when ordinary", async () => {
    for (const [, words] of RISKY) {
      notices = [];
      await db.db.prepare("DELETE FROM chief_action_approval WHERE chief_id='aie_wren'").run();
      const asked = await chiefRsvp(env, "aie_wren", { account: owner.email, event_id: "event123", response: "accepted", note: words });
      if ("waiting_for_tap" in (asked as object)) await decide(owner.email);
      else expect(asked).toMatchObject({ ok: false, code: "NEEDS_BOTH_PARTNERS" });
      expect(patches).toEqual([]);
    }
    notices = [];
    await db.db.prepare("DELETE FROM chief_action_approval WHERE chief_id='aie_wren'").run();
    expect(await chiefRsvp(env, "aie_wren", { account: owner.email, event_id: "event123", response: "declined" })).toMatchObject({ waiting_for_tap: true });
    expect(patches).toEqual([]);
    await decide(owner.email);
    expect(patches).toHaveLength(1);
  });

  // Replies are read by the outgoing gate (chiefMailboxReplies.test.ts covers money, lock-in and fund-deck verdicts); here
  // no model can read the mail at all, which must count as money.
  it("an email reply no model can read is never sent on one partner's say", async () => {
    const held = await chiefReply(env, "aie_wren", "card1", { account: owner.email, message_id: "message1", body: ORDINARY, about_lp_or_brokerage: false });
    expect(held).toMatchObject({ sent: false });
    // Besides the two approval mails, a gate that could not read tells the developer it is stuck.
    const asks = notices.filter((n) => n.text?.includes("/api/chief-approve/"));
    const alarms = notices.filter((n) => !asks.includes(n));
    expect(alarms.map((n) => ({ to: [n.to].flat(), stuck: n.subject?.includes("STUCK") }))).toEqual([{ to: DEVELOPER_ALARM_TO, stuck: true }]);
    const taps = asks.map((n) => ({ to: String([n.to].flat()[0]).toLowerCase(), token: n.text!.match(/\/api\/chief-approve\/([^\s]+)/)![1]! }));
    expect(taps.map((t) => t.to).sort()).toEqual([owner.email, scooter.email].map((e) => e.toLowerCase()).sort());
    const approve = (t: { to: string; token: string }) => handleRequest(
      new Request(`https://fixture.example/api/chief-approve/${t.token}/decide`, { method: "POST", headers: { "x-wpos-dev-user": t.to }, body: new URLSearchParams({ action: "APPROVE" }) }),
      env,
    );
    await approve(taps[0]!);
    expect(sends).toEqual([]);
    await approve(taps[1]!);
    expect(sends).toHaveLength(1);
  });
});

/** A stuck job card, blocked the way the sweep leaves one. */
async function stuck(reason: string, who: "SEQUOIA" | "SCOOTER" | "ENGINEER", partner = owner) {
  const id = `wc_stuck_${++n}`;
  const at = new Date().toISOString();
  await db.db
    .prepare(
      `INSERT INTO work_card (id, firm_scope, title, kind, state, owner_id, created_by, requested_by_email, created_at, updated_at)
       VALUES (?1,'west-peek','Fixture job','WORK','OPEN','aie_porter',?2,?2,?3,?3)`,
    )
    .bind(id, partner.email, at)
    .run();
  await blockCard(env, { id, title: "Fixture job", firm_scope: "west-peek", owner_id: "aie_porter" } as never, {
    reason,
    trying: "finish the fixture job",
    employee: "Porter",
    who,
    question: "Which colour is the button?",
    page: "https://example.com/page",
  } as never);
  return id;
}

const events = async (objectId: string, type: string) =>
  (await db.db.prepare("SELECT actor_type, actor_id, payload_json FROM event_record WHERE object_id=?1 AND event_type=?2").bind(objectId, type).all<{ actor_type: string; actor_id: string; payload_json: string }>()).results;
const state = (id: string) => db.db.prepare("SELECT state FROM work_card WHERE id=?1").bind(id).first<string>("state");

describe("Wren acts on Scooter's cards without his yes", () => {
  it.each([["his own", scooter], ["the owner's", owner]] as const)("Wren moves Scooter's stuck card on %s turn", async (_label, partner) => {
    const id = await stuck("stopped_part_way", "SCOOTER", scooter);
    const out = await call(await turn("aie_wren", "PAGE", partner), "retry_card", { card_id: id, what_changed: "The missing file has been added since." });
    expect(out.status).toBe(200);
    expect(await state(id)).toBe("OPEN");
    const [ev] = await events(id, "chief.card_retried");
    expect(ev!.actor_id).toBe("aie_wren");
    expect(JSON.parse(ev!.payload_json)).toMatchObject({ cleared_by: "aie_wren" });
  });

  it("on Scooter's turn Wren does not move the owner's card, so nothing of hers is read into it", async () => {
    const id = await stuck("stopped_part_way", "SEQUOIA", owner);
    const out = await call(await turn("aie_wren", "PAGE", scooter), "retry_card", { card_id: id, what_changed: "The missing file has been added since." });
    expect(out.body).toMatchObject({ ok: false, code: "OTHER_PARTNERS_TURN" });
    expect(await state(id)).toBe("BLOCKED");
  });

  it.each(["SCHEDULE", "HANDOFF"] as const)("Wren moves Scooter's stuck card on a %s turn", async (source) => {
    const id = await stuck("stopped_part_way", "SEQUOIA", scooter);
    const out = await call(await turn("aie_wren", source), "retry_card", { card_id: id, what_changed: "The missing file has been added since." });
    expect(out.status).toBe(200);
    expect(await state(id)).toBe("OPEN");
  });

  it.each([["a hand-off", "HANDOFF", owner], ["Scooter's own", "PAGE", scooter]] as const)("Wren files a repair for Scooter's stuck card on %s turn", async (_label, source, partner) => {
    const id = await stuck("stopped_part_way", "SCOOTER", scooter);
    const out = await call(await turn("aie_wren", source, partner), "file_repair", {
      card_id: id,
      component: "src/worker/services/workSweep.ts",
      observed: "The card stops at the same step on every retry.",
      expected: "The card finishes once the missing file is there.",
      proof: "Card events show two retries and the same stop.",
    });
    expect(out.body).toMatchObject({ ok: true, card_id: id });
  });

  it("Walker still cannot move the other partner's card", async () => {
    const id = await stuck("stopped_part_way", "SEQUOIA", owner);
    const out = await call(await turn("aie_walker", "PAGE", scooter), "retry_card", { card_id: id, what_changed: "The missing file has been added since." });
    expect(out.body.ok).toBe(false);
    expect(await state(id)).toBe("BLOCKED");
  });
});

describe("D1 replay: the stuck-card shapes of 8 to 25 Dec", () => {
  const SHAPES = [
    ["a_question_for_you", "SCOOTER"],
    ["tried_and_could_not_finish", "SEQUOIA"],
    ["stopped_part_way", "SEQUOIA"],
    ["a_question_for_you", "SEQUOIA"],
    ["nothing_good_enough_to_send", "SEQUOIA"],
    ["the_brief_is_missing", "SEQUOIA"],
    ["asked_for_something_this_work_cannot_do", "SCOOTER"],
  ] as const;

  it("each one Wren clears is recorded as hers; each fault of ours gets a Porter repair id in one cycle; nothing is deleted", async () => {
    const cards: { id: string; reason: string; who: string }[] = [];
    for (const [reason, who] of SHAPES) cards.push({ id: await stuck(reason, who, who === "SCOOTER" ? scooter : owner), reason, who });
    const before = await db.db.prepare("SELECT COUNT(*) AS c FROM work_card").first<number>("c");

    await ringChiefs(env, new Date(), 100);

    const rows: { reason: string; who: string; handed: boolean; repair: boolean; cleared: string }[] = [];
    for (const card of cards) {
      const handed = (await events(card.id, "work_card.stuck_chief_handed")).map((e) => JSON.parse(e.payload_json) as { repair_id?: string | null });
      const retried = await call(await turn("aie_wren", "PAGE"), "retry_card", { card_id: card.id, what_changed: "The missing file has been added since." });
      let cleared = "";
      if (retried.status === 200) {
        const [ev] = await events(card.id, "chief.card_retried");
        cleared = (JSON.parse(ev!.payload_json) as { cleared_by: string }).cleared_by;
        expect(ev!.actor_id).toBe("aie_wren");
      }
      rows.push({ reason: card.reason, who: card.who, handed: handed.length === 1, repair: Boolean(handed[0]?.repair_id), cleared });
    }

    // Every shape reaches a chief inside the one cycle: no parked session.
    expect(rows.filter((r) => !r.handed)).toEqual([]);
    for (const r of rows) {
      if (r.reason === "a_question_for_you" || r.who === "SCOOTER") {
        // A question (a who=SCOOTER stop is one: "say how you want that part handled") waits for the partner: Wren never
        // answers it or retries it away, and it is not a fault of ours, so it gets no repair id either.
        expect(r.repair).toBe(false);
        expect(r.cleared).toBe("");
      } else {
        expect(r.cleared === "aie_wren" || r.repair, JSON.stringify(rows)).toBe(true);
      }
    }
    expect(rows.filter((r) => r.cleared === "aie_wren").length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.repair).length).toBeGreaterThan(0);
    expect(await db.db.prepare("SELECT COUNT(*) AS c FROM work_card WHERE id LIKE 'wc_stuck_%'").first<number>("c")).toBeGreaterThanOrEqual(SHAPES.length);
    expect(await db.db.prepare("SELECT COUNT(*) AS c FROM work_card").first<number>("c")).toBeGreaterThanOrEqual(before!);
  });
});
