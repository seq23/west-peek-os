import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { startThread, steerFromReply } from "../src/worker/services/emailThread";
import { openReplySession } from "../src/worker/services/partnerSession";
import { threadRootFor } from "../src/worker/services/requestReply";
import { threadReference } from "../src/shared/email/thread";
import { INTAKE_MAILBOX } from "../src/shared/intake/emailTriggers";
import { chiefSessionFor } from "../src/shared/work/chiefOfStaff";
import { PARTNERS, type Partner } from "../src/shared/registry/partners";
import type { ReplyIntent } from "../src/worker/services/replyIntent";
import { answerQuestionForCard } from "../src/worker/services/questionRouting";

const prompts: string[] = [];
vi.mock("../src/worker/ai/runAi", async (original) => ({
  ...(await original<typeof import("../src/worker/ai/runAi")>()),
  runAi: async (_env: unknown, request: { inputs: string[] }) => {
    prompts.push(...request.inputs);
    return { run: { id: "air_test", status: "FAILED", output_text: null, failure_reason: "test" } };
  },
}));

/**
 * A REPLY ON A CHIEF'S FINISHED NOTE BECOMES THAT CHIEF'S WORK (27 Dec 2026). The incident: a partner replied to a DONE
 * daily note with a list of instructions. The reply was read as a question, the chief never saw it, and the partner got
 * an email saying the card was with a person.
 */

const WREN = chiefSessionFor("aie_wren")!;
const OWN: Partner = WREN.principal;
const OTHER: Partner = PARTNERS.find((p) => p.email !== OWN.email)!;

let t: TestDb;
let env: Env;
const sent: Array<{ to: string; subject: string; text: string }> = [];

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes("api.resend.com")) throw new Error(`unexpected fetch in test: ${String(url)}`);
    const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
    sent.push({ to: body.to[0]!, subject: body.subject, text: body.text });
    return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
  });
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')").run();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

let made = 0;
/** A daily session card as the schedule leaves it: no requester on the card, the chief's own partner on the session. */
async function note(state: "DONE" | "CANCELLED" | "OPEN", title = "Wren daily session"): Promise<{ card: string; token: string }> {
  const card = `wc_note_${++made}`;
  await env.WP_OS_DB.prepare(
    `INSERT INTO work_card (id, title, description, kind, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by)
     VALUES (?1, ?2, 'x', 'PARTNER_SESSION', 'AI', 'aie_wren', ?3, 'NORMAL', 'INTERNAL', 'west-peek', 'test')`,
  ).bind(card, title, state).run();
  await env.WP_OS_DB.prepare("INSERT INTO partner_session (work_card_id, firm_scope, requested_by, request_text, source) VALUES (?1, 'west-peek', ?2, 'the day', 'SCHEDULE')")
    .bind(card, OWN.email).run();
  const { token } = await startThread(env, { objectType: "work_card", objectId: card, cardKind: "PARTNER_SESSION", employee: "Wren", to: OWN.email, subject: title, firmScope: "west-peek" });
  return { card, token };
}

const read = (over: Partial<ReplyIntent> = {}): ReplyIntent => ({
  kind: "CONTINUE", changes: "x", question: null, reading: { kind: "ANSWERS", text: "x" }, approves: false, source: "MODEL", reason: "test reader", aiRunId: null, door: null, seat: null, nothing: false, ...over,
});

function reply(token: string, written: string, o: { from?: Partner; messageId?: string; intent?: ReplyIntent; authed?: boolean; emlKey?: string } = {}) {
  const from = o.from ?? OWN;
  const domain = from.email.split("@")[1]!;
  const raw = [`From: ${from.email}`, `To: ${INTAKE_MAILBOX}`, "Subject: Re: Wren daily session", "", written, "", "On Sun, Wren wrote:", "> the note"].join("\n");
  return steerFromReply(env, {
    fromHeader: `<${from.email}>`,
    authenticationResults: o.authed === false ? "mx.cloudflare.net; spf=fail; dkim=fail; dmarc=fail" : `mx.cloudflare.net; spf=pass smtp.mailfrom=${from.email}; dkim=pass header.d=${domain}; dmarc=pass`,
    subject: "Re: Wren daily session",
    raw,
    inReplyTo: threadReference(token),
    references: threadReference(token),
    emlKey: o.emlKey ?? null,
    messageId: o.messageId ?? `<m-${token}@test>`,
  }, { readWords: async () => o.intent ?? read() });
}

const opened = async (from: string) =>
  (await env.WP_OS_DB.prepare(
    `SELECT c.id, c.title, c.state, c.owner_id, c.kind, c.requested_by_email, s.requested_by, s.request_text, s.source
       FROM event_record e JOIN work_card c ON c.id = e.object_id JOIN partner_session s ON s.work_card_id = c.id
      WHERE e.event_type = 'partner_session.reply_opened' AND json_extract(e.payload_json, '$.from_card') = ?1`,
  ).bind(from).all<{ id: string; title: string; state: string; owner_id: string; kind: string; requested_by_email: string; requested_by: string; request_text: string; source: string }>()).results ?? [];

const events = async (objectId: string, type: string) =>
  Number((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type = ?2").bind(objectId, type).first<{ n: number }>())!.n);

// A list longer than the 2,000 characters where the old read cut it, with the last instruction at the very end.
const LIST = `${Array.from({ length: 8 }, (_, i) => `${i + 1}. ${"restart the stopped card and close its duplicate. ".repeat(6)}`).join("\n")}\nLAST: close the twelfth card`;

describe("a partner's reply on a finished chief note", () => {
  it("opens one new session for that chief with every word, on the same thread, and sends no question-after-done email", async () => {
    const n = await note("DONE");
    sent.length = 0;
    expect(LIST.length).toBeGreaterThan(2_000);
    const out = await reply(n.token, LIST);
    const rows = await opened(n.card);
    expect(rows).toHaveLength(1);
    const s = rows[0]!;
    expect(s).toMatchObject({ state: "OPEN", owner_id: "aie_wren", kind: "PARTNER_SESSION", requested_by: OWN.email.toLowerCase(), requested_by_email: OWN.email.toLowerCase(), source: "EMAIL" });
    expect(s.request_text).toContain("LAST: close the twelfth card");
    expect(s.request_text).toContain(n.card);
    expect(s.title.endsWith(" daily session")).toBe(false);
    expect(out.linkTo).toBe(s.id);
    expect(await threadRootFor(env, s.id)).toBe(n.token);
    expect(await events(s.id, "chief.handoff")).toBe(0);
    expect(await events(n.card, "work_card.question_after_done_escalated")).toBe(0);
    // Nothing but the "started" note may go out: nothing saying the work sits with a person. The new run is marked started.
    expect(sent.filter((m) => !/started$/.test(m.subject))).toEqual([]);
    expect(await events(s.id, "work_card.partner_told_started")).toBe(1);
  });

  it("opens from a cancelled note too, and when the read says build: the chief gets the whole list", async () => {
    const n = await note("CANCELLED");
    await reply(n.token, "Add a button to the site and then restart the stopped cards?", { intent: read({ door: "BUILD" }) });
    expect(await opened(n.card)).toHaveLength(1);
    expect(await events(n.card, "work.reply_opened_build")).toBe(0);
  });

  it("takes the message and its attachment to the new card", async () => {
    const n = await note("DONE");
    await env.WP_OS_DB.prepare("INSERT INTO inbound_message (id, message_id, r2_key, from_address, received_at, work_card_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
      .bind("im_1", "<att@test>", "eml/att", OWN.email, "2026-12-27T21:24:00Z", n.card).run();
    await env.WP_OS_DB.prepare("INSERT INTO request_attachment (id, work_card_id, filename, media_type, eml_key) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind("ra_1", n.card, "list.pdf", "application/pdf", "eml/att").run();
    await reply(n.token, "work through the attached list", { messageId: "<att@test>", emlKey: "eml/att" });
    const [s] = await opened(n.card);
    for (const [table, id] of [["inbound_message", "im_1"], ["request_attachment", "ra_1"]]) {
      expect(await env.WP_OS_DB.prepare(`SELECT work_card_id FROM ${table} WHERE id = ?1`).bind(id).first()).toEqual({ work_card_id: s!.id });
    }
  });

  it("opens one session per message, however often it is read", async () => {
    const n = await note("DONE");
    await reply(n.token, "restart them all", { messageId: "<same@test>" });
    await reply(n.token, "restart them all", { messageId: "<same@test>" });
    const again = await openReplySession(env, { from: { id: n.card, title: "Wren daily session", firm_scope: "west-peek", owner_id: "aie_wren" }, words: "restart them all", partner: OWN, thread: n.token, messageKey: "<same@test>" });
    expect(await opened(n.card)).toHaveLength(1);
    expect(again).toEqual({ card: (await opened(n.card))[0]!.id, joined: true });
  });

  it("opens nothing for thanks or a stop, and sends nothing", async () => {
    for (const intent of [read({ nothing: true }), read({ kind: "STOP" })]) {
      const n = await note("DONE");
      sent.length = 0;
      await reply(n.token, "thanks, great week, what a team?", { intent });
      expect(await opened(n.card)).toHaveLength(0);
      expect(await events(n.card, "work_card.question_after_done_escalated")).toBe(0);
      expect(sent).toHaveLength(0);
    }
  });

  it("acts when no model could read it, whatever the word lists said", async () => {
    for (const intent of [read({ source: "FALLBACK" }), read({ source: "KEYWORD", kind: "STOP" })]) {
      const n = await note("DONE");
      await reply(n.token, "stop the duplicates and restart the rest", { intent });
      expect(await opened(n.card)).toHaveLength(1);
    }
  });

  it("answers the other partner with no change power: a hand-off mark, and his address on the card", async () => {
    const n = await note("DONE");
    await reply(n.token, "can you redo the deck numbers", { from: OTHER });
    const [s] = await opened(n.card);
    expect(s).toMatchObject({ requested_by: OWN.email.toLowerCase(), requested_by_email: OTHER.email.toLowerCase() });
    expect(await events(s!.id, "chief.handoff")).toBe(1);
  });

  it("opens nothing for a sender that does not authenticate", async () => {
    const n = await note("DONE");
    await reply(n.token, "restart everything", { authed: false });
    expect(await opened(n.card)).toHaveLength(0);
  });

  it("keeps the words and tells both partners when the chief is off", async () => {
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'PAUSED' WHERE id = 'aie_wren'").run();
    const n = await note("DONE");
    await reply(n.token, "restart the stopped cards");
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_wren'").run();
    expect(await opened(n.card)).toHaveLength(0);
    const kept = await env.WP_OS_DB.prepare("SELECT body FROM work_card_note WHERE work_card_id = ?1").bind(n.card).first<{ body: string }>();
    expect(kept!.body).toContain("restart the stopped cards");
    const told = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM notification WHERE object_id = ?1").bind(n.card).first<{ n: number }>();
    expect(Number(told!.n)).toBeGreaterThan(0);
  });

  it("steers a daily session that is still running, though its card names no requester", async () => {
    const n = await note("OPEN");
    await reply(n.token, "also restart the stopped cards");
    const row = await env.WP_OS_DB.prepare("SELECT corrections_json FROM partner_session WHERE work_card_id = ?1").bind(n.card).first<{ corrections_json: string }>();
    expect(row!.corrections_json).toContain("also restart the stopped cards");
  });
});

describe("the question answerer reads the whole of what a partner wrote", () => {
  it("is not cut at 2,000 characters", async () => {
    const asked = `${"please look at this carefully. ".repeat(80)}LAST: and what about the twelfth card?`;
    expect(asked.length).toBeGreaterThan(2_000);
    prompts.length = 0;
    await answerQuestionForCard(env, { cardId: "wc_q", cardTitle: "t", kind: null, firmScope: "west-peek", question: asked, partnerName: OWN.fullName });
    expect(prompts.join("\n")).toContain("LAST: and what about the twelfth card?");
  });
});
