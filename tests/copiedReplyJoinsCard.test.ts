import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { joinCopiedReply } from "../src/worker/services/emailThread";
import { stripLateThreadPrefix } from "../src/shared/work/approvalReply";

vi.mock("../src/worker/ai/runAi", async (orig) => (await import("./helpers/siteStandIn")).withSiteRead(await orig()));

/*
 * A PARTNER ANSWERS THE OTHER ON A JOB'S THREAD, WITH THE SYSTEM ONLY COPIED (31 Dec 2026). The thread began as the
 * "Preview ready" email to Scooter, who replied "changes: …"; Sequoia then wrote to Scooter with os@ on cc. No note on
 * that thread was ever sent to her, so no matcher found it and a second card opened for her chief.
 */
const SCOOTER = "scooter@westpeek.ventures";
const SEQUOIA = "sequoia@westpeek.ventures";
const OS = "os@joinwestpeek.com";
const CARD = "wc_original";
const SES = "010001a1ec56567f-f66e119a-748b-4b99-82d0-ccb468b56b38-000000@email.amazonses.com";
const HIS_CHANGES = "CAchanges0001@mail.gmail.com";

let t: TestDb;
let env: Env;

afterEach(async () => {
  await disposeTestDb(t);
});
beforeEach(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  const kept = new Map<string, unknown>();
  (env as unknown as { WP_OS_DOCUMENTS: unknown }).WP_OS_DOCUMENTS = { put: async (k: string, v: unknown) => (kept.set(k, v), { key: k }), get: async () => null };
  await env.WP_OS_DB.prepare(
    "INSERT OR IGNORE INTO work_card (id, title, kind, state, owner_id, requested_by_email, firm_scope, created_by) VALUES (?1, 'NYE site', 'WEB_PROPERTY_CHANGE', 'OPEN', 'aie_porter', ?2, 'west-peek', 'test')",
  ).bind(CARD, SCOOTER).run();
  await env.WP_OS_DB.prepare(
    "UPDATE work_card SET state = 'BLOCKED', block_answer = NULL, block_reason = 'a_question_for_you', block_trying = 'the preview', block_stopped = 'waiting for a word', block_needed = 'PREVIEW READY. Look at it.', block_who = 'SCOOTER', block_actions_json = '[{\"key\":\"ANSWER\"}]' WHERE id = ?1",
  ).bind(CARD).run();
  await env.WP_OS_DB.prepare(
    "INSERT INTO email_thread (token, object_type, object_id, card_kind, employee, to_address, subject, provider_message_id, provider, firm_scope) VALUES ('wpt_577ad733d8aa49c981d6029a987613ed', 'work_card', ?1, 'WEB_PROPERTY_CHANGE', 'Porter', ?2, 'Porter: Preview ready', '01a1ec56-5565-70b9-a6e0-4a2dbde4af5b', 'resend', 'west-peek')",
  ).bind(CARD, SCOOTER).run();
});

let n = 0;
type Part = { name: string; type: string; body: string };
async function mail(from: string, to: string, cc: string, words: string, extra: Record<string, string>, parts: Part[] = []): Promise<void> {
  const headers = new Headers({
    from: `<${from}>`,
    to,
    ...(cc ? { cc } : {}),
    subject: "Re: Porter: Preview ready",
    "message-id": `<m${++n}@mail.gmail.com>`,
    "authentication-results": `mx.cloudflare.net; spf=pass smtp.mailfrom=${from}; dkim=pass header.d=westpeek.ventures; dmarc=pass`,
    ...extra,
  });
  const body = parts.length === 0
    ? `Content-Type: text/plain\r\n\r\n${words}\r\n`
    : [
        'Content-Type: multipart/mixed; boundary="b1"', "",
        "--b1", "Content-Type: text/plain; charset=UTF-8", "", words,
        ...parts.flatMap((f) => ["--b1", `Content-Type: ${f.type}; name="${f.name}"`, `Content-Disposition: attachment; filename="${f.name}"`, "Content-Transfer-Encoding: base64", "", f.body]),
        "--b1--", "",
      ].join("\r\n");
  const raw = [...headers].map(([k, v]) => `${k}: ${v}`).join("\r\n") + `\r\n${body}`;
  const bytes = new TextEncoder().encode(raw);
  await handleInboundEmail({ from, to: OS, headers, raw: new Blob([bytes]).stream(), rawSize: bytes.byteLength }, env);
}

const all = async <T>(sql: string) => (await env.WP_OS_DB.prepare(sql).all<T>()).results ?? [];
const cards = () => all<{ id: string; state: string; block_answer: string | null }>("SELECT id, state, block_answer FROM work_card");
const notes = () => all<{ work_card_id: string; body: string }>("SELECT work_card_id, body FROM work_card_note");

describe("a partner's reply to the other partner, with os@ copied, joins the thread's card", () => {
  it("by the SES id of the email sent to the other partner: no second card, the block untouched", async () => {
    await mail(SEQUOIA, SCOOTER, OS, "approved", { "in-reply-to": `<${HIS_CHANGES}>`, references: `<${SES}> <${HIS_CHANGES}>` });
    expect(await cards()).toEqual([{ id: CARD, state: "BLOCKED", block_answer: null }]);
    const [note] = await notes();
    expect(note?.work_card_id).toBe(CARD);
    expect(stripLateThreadPrefix(note!.body)).toEqual({ late: true, copied: true, text: "approved" });
    expect(await all("SELECT work_card_id FROM inbound_message")).toEqual([{ work_card_id: CARD }]);
    // The card was not woken, so the approver's own one word still answers its preview.
    await mail(SCOOTER, SEQUOIA, OS, "approved", { "in-reply-to": "<m1@mail.gmail.com>", references: `<${SES}> <${HIS_CHANGES}> <m1@mail.gmail.com>` });
    expect(await cards()).toEqual([{ id: CARD, state: "OPEN", block_answer: "approved" }]);
  });

  it("by the Message-ID of the other partner's reply already filed on the card", async () => {
    await env.WP_OS_DB.prepare("DELETE FROM email_thread").run();
    await env.WP_OS_DB.prepare(
      "INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, mail_authority_json, work_card_id, firm_scope) VALUES ('inm_changes', ?1, 'k', 'scooter@westpeek.ventures', 'os@joinwestpeek.com', 'Re', '2026-12-31T00:00:00Z', 1, '{}', ?2, 'west-peek')",
    ).bind(HIS_CHANGES, CARD).run();
    await mail(SEQUOIA, SCOOTER, OS, "Agreed with him, the lights look right now.", { "in-reply-to": `<${HIS_CHANGES}>`, references: `<${HIS_CHANGES}>` });
    expect((await cards()).map((c) => c.id)).toEqual([CARD]);
    expect((await notes()).map((x) => x.work_card_id)).toEqual([CARD]);
  });

  it("the partner who was sent the preview still approves it by replying to all", async () => {
    await mail(SCOOTER, SEQUOIA, OS, "approved", { "in-reply-to": "<hers@mail.gmail.com>", references: `<${SES}> <${HIS_CHANGES}> <hers@mail.gmail.com>` });
    expect(await cards()).toEqual([{ id: CARD, state: "OPEN", block_answer: "approved" }]);
  });

  const copied = (words: string, parts: Part[] = [], extra: Record<string, string> = {}) =>
    mail(SEQUOIA, SCOOTER, OS, words, { "in-reply-to": `<${HIS_CHANGES}>`, references: `<${SES}> <${HIS_CHANGES}>`, ...extra }, parts);
  const description = async () => (await all<{ description: string | null }>("SELECT description FROM work_card"))[0]!.description ?? "";
  const steers = () => all<{ body: string; message_id: string | null; from_card_id: string }>("SELECT body, message_id, from_card_id FROM work_steer");

  it("keeps a long reply whole, on the note and on the steer a hand-back matches it by", async () => {
    const long = `${"Move the pricing under the case studies. ".repeat(125)}LAST WORDS`;
    await copied(long);
    const [note] = await notes();
    expect(stripLateThreadPrefix(note!.body).text).toBe(long);
    expect(long.length).toBeGreaterThan(5000);
    expect(await steers()).toEqual([{ body: long, message_id: `m${n}@mail.gmail.com`, from_card_id: CARD }]);
  });

  it("says where it stopped when a reply is longer than what is kept", async () => {
    await copied("word ".repeat(1800));
    const [note] = await notes();
    expect(note!.body).toContain("cut here at 8,000 of 8,999 characters");
    expect(note!.body).toContain("the rest is in the stored email");
  });

  it("names a voice note that could not be transcribed, never files it as words", async () => {
    env = { ...env, AI: undefined } as Env;
    await copied("Recording attached.", [{ name: "memo.m4a", type: "audio/mp4", body: btoa("bytes a phone attached") }]);
    expect(await description()).toContain("could NOT be transcribed");
    expect(await description()).toContain("memo.m4a");
    expect((await all("SELECT id FROM event_record WHERE event_type = 'work_card.files_not_opened'")).length).toBe(1);
  });

  it("joins a voice note's words to what was typed", async () => {
    const AI = { run: async () => ({ results: { channels: [{ alternatives: [{ transcript: "Make the hero say welcome home." }] }] } }) };
    env = { ...env, AI } as unknown as Env;
    await copied("Recording attached.", [{ name: "memo.m4a", type: "audio/mp4", body: btoa("bytes a phone attached") }]);
    expect(stripLateThreadPrefix((await notes())[0]!.body).text).toContain("Make the hero say welcome home.");
  });

  it("names a file it could not keep", async () => {
    await copied("Logo attached.", [{ name: "logo.png", type: "image/png", body: "" }]);
    expect(await description()).toContain("Could NOT keep a reply's attachment: logo.png (it was empty).");
  });

  it("hears a second identical stop from a second email, and files one email once", async () => {
    const first = `m${n + 1}@mail.gmail.com`;
    await copied("stop");
    await copied("stop");
    expect((await notes()).length).toBe(2);
    const replay = { fromHeader: `<${SEQUOIA}>`, subject: "Re: Porter: Preview ready", inReplyTo: `<${HIS_CHANGES}>`, references: `<${SES}>`, messageId: first, raw: "Content-Type: text/plain\r\n\r\nstop\r\n", emlKey: null };
    const { mailOf } = await import("../src/worker/effects/mail");
    expect(await joinCopiedReply(env, { ...replay, mail: await mailOf(replay.raw) }, SEQUOIA)).toBe(CARD);
    expect((await notes()).length).toBe(2);
  });

  it("says on a waiting card that the words are there and answered nothing", async () => {
    await copied("Use the orange.");
    expect(await description()).toContain("Sequoia wrote to someone else on this job's thread");
    expect(await description()).toContain("still waits for the answer it asked for");
  });
});
