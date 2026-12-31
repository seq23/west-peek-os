import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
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
async function mail(from: string, to: string, cc: string, words: string, extra: Record<string, string>): Promise<void> {
  const headers = new Headers({
    from: `<${from}>`,
    to,
    ...(cc ? { cc } : {}),
    subject: "Re: Porter: Preview ready",
    "message-id": `<m${++n}@mail.gmail.com>`,
    "authentication-results": `mx.cloudflare.net; spf=pass smtp.mailfrom=${from}; dkim=pass header.d=westpeek.ventures; dmarc=pass`,
    ...extra,
  });
  const raw = [...headers].map(([k, v]) => `${k}: ${v}`).join("\r\n") + `\r\nContent-Type: text/plain\r\n\r\n${words}\r\n`;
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
});
