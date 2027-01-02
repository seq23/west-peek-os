import { COPIED_LINE } from "../src/worker/services/infoYesNotice";
import { sendOrPreview } from "../src/worker/services/previewApproval";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { tokenForPacket } from "../src/worker/services/packetReplyDecision";
import { tagFor } from "../src/shared/events/packetDecisionToken";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { joinCopiedReply, standingSteer } from "../src/worker/services/emailThread";
import { unansweredReplies } from "../src/worker/services/productions";
import { trailFor } from "../src/worker/services/handOff";
import { firstReadOf } from "../src/worker/services/firstReadDecides";
import { stripLateThreadPrefix } from "../src/shared/work/approvalReply";
import { sendUnderstoodReplies, type SeatRead } from "../src/worker/services/partnerUnderstood";
import { firstRead } from "./helpers/aiShapes";
import { heldForOwner } from "./helpers/ownerPage";

/*
 * A STAND-IN for the one inbound read, for a copied note only: `down` is no model answering. It reads these invented
 * fixtures as a careful model would, and only when it is told the system was only copied.
 */
const copiedRead = vi.hoisted(() => ({ down: false, calls: 0 }));
vi.mock("../src/worker/ai/runAi", async (orig) => {
  const site = (await import("./helpers/siteStandIn")).withSiteRead(await orig());
  return {
    ...site,
    runAi: (async (env, input) => {
      const prompt = (input as { inputs?: string[] }).inputs?.join("\n") ?? "";
      if (!prompt.includes("only copied. Count in asks and we_owe ONLY work")) return site.runAi(env, input);
      copiedRead.calls += 1;
      if (copiedRead.down) return { run: { id: "run_copied_down", status: "FAILED", output_text: null, failure_reason: "no model in this test" } } as never;
      const asks = [...prompt.matchAll(/Please build[^\n]*|make it blue|Porter, please[^\n]*|please send[^\n]*/g)].map((m) => m[0]);
      const output = { sender_kind: "person", asks, redirect_to: null, redirect_kind: "none", inbox_unread: false, wants_stop: false, declines: false, we_owe: asks.length ? "do what they ask" : "none", summary: "a copied note", nothing_owed: asks.length ? "owed" : "no_ask", intent: "none", answer: "not_an_answer", items: [], all_items: "none", deadline: null };
      return { run: { id: "run_copied_read", status: "COMPLETED", output_text: JSON.stringify(output), failure_reason: null } } as never;
    }) as typeof site.runAi,
  };
});

/*
 * A PARTNER ANSWERS THE OTHER ON A JOB'S THREAD, WITH THE SYSTEM ONLY COPIED (31 Dec 2026). The thread began as the
 * "Preview ready" email to Scooter, who replied "changes: …"; Sequoia then wrote to Scooter with os@ on cc. No note on
 * that thread was ever sent to her, so no matcher found it and a second card opened for her chief.
 */
vi.mock("../src/worker/services/previewApproval", async (orig) => {
  const real = await orig<typeof import("../src/worker/services/previewApproval")>();
  return { ...real, sendOrPreview: vi.fn(real.sendOrPreview) };
});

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
  Object.assign(copiedRead, { down: false, calls: 0 });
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
  // The one stored fact a copied email may land on: who this job's preview was sent to.
  await env.WP_OS_DB.prepare(
    "INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, sent, firm_scope) VALUES ('wcn_preview', ?1, 'PREVIEW', 'preview', ?2, 1, 'west-peek')",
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

/*
 * THE NEXT TICK READS THE STORED EMAIL TOO (1 Jan 2027, review of #967). The door filed the words as a note; the first
 * read then took them as her own reply: "Put just the hero live now", written to Scooter, opened a landing job already
 * approved in her name, and "The pricing page is approved" answered her other waiting card.
 */
describe("copied words are a note to the first read too", () => {
  const OTHER = "wc_other";
  const OUR_TOKEN = "wpt_577ad733d8aa49c981d6029a987613ed@westpeek.ventures";
  const FORMS = [
    ["the SES id", `<${SES}> <${HIS_CHANGES}>`],
    ["our thread token", `<${OUR_TOKEN}> <${HIS_CHANGES}>`],
  ] as const;

  const live = async () => {
    const kept = new Map<string, unknown>();
    const text = (v: unknown) => (typeof v === "string" ? v : new TextDecoder().decode(v as ArrayBuffer));
    env = {
      ...env, WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures",
      WP_OS_DOCUMENTS: { put: async (k: string, v: unknown) => (kept.set(k, v), { key: k }), get: async (k: string) => (kept.has(k) ? { text: async () => text(kept.get(k)) } : null) },
    } as unknown as Env;
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_card (id, title, kind, state, owner_id, requested_by_email, firm_scope, created_by, block_reason, block_trying, block_stopped, block_needed, block_who, block_actions_json) VALUES (?1, 'Pricing page', 'WEB_PROPERTY_CHANGE', 'BLOCKED', 'aie_porter', ?2, 'west-peek', 'test', 'a_question_for_you', 'the preview', 'waiting for a word', 'PREVIEW READY. Look at it.', 'SEQUOIA', '[{\"key\":\"ANSWER\"}]')",
    ).bind(OTHER, SEQUOIA).run();
  };
  const state = async () => ({
    cards: await all<{ id: string; state: string; block_answer: string | null }>("SELECT id, state, block_answer FROM work_card ORDER BY id"),
    filedOn: await all<{ work_card_id: string }>("SELECT work_card_id FROM inbound_message"),
    landNow: await all("SELECT message_key FROM work_card_land_now"),
    asks: await all("SELECT * FROM partner_ask"),
    brief: await all("SELECT brief_json FROM partner_understood WHERE brief_json IS NOT NULL"),
  });
  const UNTOUCHED = {
    cards: [{ id: CARD, state: "BLOCKED", block_answer: null }, { id: OTHER, state: "BLOCKED", block_answer: null }],
    filedOn: [{ work_card_id: CARD }],
    landNow: [],
    asks: [],
    brief: [],
  };
  const tick = async (read: SeatRead) => sendUnderstoodReplies(env, new Date(Date.now() + 1000), read);
  const reads = (words: string, decision: Record<string, unknown>) => {
    const prompts: string[] = [];
    const read: SeatRead = async (_e, input) => (prompts.push(input.prompt), { ok: true, detail: "ok", text: firstRead({ asks: [words], decision: decision as never }) });
    return { prompts, read };
  };
  const notice = async () => (await heldForOwner(env)).filter((h) => h.body.includes("did not count as an approval"));

  for (const [form, references] of FORMS) {
    const write = (words: string) => mail(SEQUOIA, SCOOTER, OS, words, { "in-reply-to": `<${HIS_CHANGES}>`, references });

    it(`by ${form}: "put just the hero live now", written to him, opens no landing job and approves nothing`, async () => {
      await live();
      const words = "Put just the hero live now.";
      await write(words);
      const { prompts, read } = reads(words, { kind: "approve", landNow: { part: "the hero" } });
      await tick(read);
      expect(prompts[0]).toContain(`WHO THIS WAS WRITTEN TO: ${SCOOTER}`);
      expect(await state()).toEqual(UNTOUCHED);
      expect((await notice()).length).toBe(1);
    });

    it(`by ${form}: "the pricing page is approved" answers no other card and moves no email`, async () => {
      await live();
      const words = "The pricing page is approved.";
      await write(words);
      const { prompts, read } = reads(words, { kind: "approve", elsewhere: [{ card: OTHER, words }], aboutThisCard: false });
      await tick(read);
      expect(prompts.length).toBe(1);
      expect(await state()).toEqual(UNTOUCHED);
      expect((await notice()).length).toBe(1);
    });
  }

  it("opens nothing from the word list either, when no model can read it", async () => {
    await live();
    await mail(SEQUOIA, SCOOTER, OS, "Land it now", { "in-reply-to": `<${HIS_CHANGES}>`, references: FORMS[0][1] });
    let tried = 0;
    await tick(async () => (tried++, { ok: false, text: "", detail: "no model is up" }));
    expect(tried).toBe(1);
    expect((await state()).landNow).toEqual([]);
  });

  it("is no instruction to a hand-off, a hire search or a productions search, and no reply to the card", async () => {
    await live();
    const words = "Only agencies in Austin from now on.";
    await mail(SEQUOIA, SCOOTER, OS, words, { "in-reply-to": `<${HIS_CHANGES}>`, references: FORMS[0][1] });
    const steer = await env.WP_OS_DB.prepare("SELECT card_kind, body FROM work_steer WHERE from_card_id = ?1").bind(CARD).first<{ card_kind: string; body: string }>();
    expect(steer!.body).toContain(words);
    expect(await standingSteer(env, steer!.card_kind)).toEqual([]);
    expect((await unansweredReplies(env, CARD)).words).toEqual([]);
    const trail = await trailFor(env, { id: CARD, created_at: "2026-01-01T00:00:00.000Z", title: "t" }, { email: SEQUOIA, firstName: "Sequoia", firmUserId: "fu_sequoia_taylor" } as never, "job");
    expect(trail.map((e) => e.said)).not.toContain(`"${words}"`);
    expect(await firstReadOf(env, CARD)).toEqual({ state: "ABSENT", messageId: null });
  });
  it("stays quiet on a copied thank-you", async () => {
    await live();
    await mail(SEQUOIA, SCOOTER, OS, "Thank you, this is lovely.", { "in-reply-to": `<${HIS_CHANGES}>`, references: FORMS[0][1] });
    await tick(async () => ({ ok: true, detail: "ok", text: firstRead({ none: true, decision: { kind: "nothing" } as never }) }));
    // Read and settled, not crashed part-way: the row says so.
    expect(await all("SELECT state FROM partner_understood WHERE state != 'CLAIMED'")).toHaveLength(1);
    expect(await heldForOwner(env)).toEqual([]);
  });
});

/*
 * THE ALLOWLIST (1 Jan 2027, #967). A copied email lands something for one reason only: its sender is recorded as the
 * person this job's preview was sent to. Every shape below is the real preview thread, answered or passed on with os@
 * only copied; each one must be filed and nothing more.
 */
describe("a copied email lands nothing unless its sender was sent the preview", () => {
  const TOKEN = "<wpt_577ad733d8aa49c981d6029a987613ed@westpeek.ventures>";
  const EVIDENCE: Array<[string, Record<string, string>]> = [
    ["our thread token", { "in-reply-to": TOKEN, references: TOKEN }],
    ["only the SES id", { "in-reply-to": `<${SES}>`, references: `<${SES}>` }],
    ["the subject alone", {}],
  ];
  const SHAPES: Array<[string, string, string]> = [
    ["forward", "Fwd: Porter: Preview ready", "approved\n\n---------- Forwarded message ---------\nFrom: Porter\nSubject: Porter: Preview ready\n\n> Reply approved to publish."],
    ["reply", "Re: Porter: Preview ready", "approved"],
    ["reply-all", "Re: Porter: Preview ready", "approved\n\nOn Thu, Porter wrote:\n> Reply approved to publish."],
    ["forwarded notice", "Fwd: filed as a note - Porter: Preview ready", "approved\n\n---------- Forwarded message ---------\nSubject: filed as a note\n\n> It did not count as an approval."],
  ];
  const landed = async () => ({
    card: (await cards()).find((c) => c.id === CARD),
    cards: (await cards()).length,
    landNow: await all("SELECT message_key FROM work_card_land_now"),
  });
  const NOTHING = { card: { id: CARD, state: "BLOCKED", block_answer: null }, cards: 1, landNow: [] };

  for (const [shape, subject, words] of SHAPES) {
    for (const [evidence, headers] of EVIDENCE) {
      it(`${shape} by ${evidence}, written by someone the preview was never sent to`, async () => {
        await mail(SEQUOIA, SCOOTER, OS, words, { subject, ...headers });
        expect(await landed()).toEqual(NOTHING);
        expect(await all("SELECT json_extract(mail_authority_json, '$.copied_to') AS to_whom FROM inbound_message")).toEqual([{ to_whom: SCOOTER }]);
      });
    }
  }

  it("a forward of the real preview by someone it was not sent to, even one who has their own thread on the job", async () => {
    await env.WP_OS_DB.prepare(
      "INSERT INTO email_thread (token, object_type, object_id, card_kind, employee, to_address, subject, firm_scope) VALUES ('wpt_11111111111111111111111111111111', 'work_card', ?1, 'WEB_PROPERTY_CHANGE', 'aie_porter', ?2, 'Porter: Preview ready', 'west-peek')",
    ).bind(CARD, SEQUOIA).run();
    const own = "<wpt_11111111111111111111111111111111@westpeek.ventures>";
    await mail(SEQUOIA, SCOOTER, OS, "approved", { subject: "Fwd: Porter: Preview ready", "in-reply-to": own, references: own });
    expect(await landed()).toEqual(NOTHING);
    expect((await notes()).map((x) => x.work_card_id)).toEqual([CARD]);
  });

  it("the same words land nothing by a blind copy, or with only a chief copied on the job's thread", async () => {
    await mail(SEQUOIA, SCOOTER, "", "approved", { "in-reply-to": TOKEN, references: TOKEN });
    await mail(SEQUOIA, SCOOTER, "wren@joinwestpeek.com", "approved", { "in-reply-to": TOKEN, references: TOKEN });
    expect(await landed()).toEqual(NOTHING);
  });

  it("the person who was sent the preview approves by replying to all, by subject alone too", async () => {
    await mail(SCOOTER, SEQUOIA, OS, "approved", {});
    expect((await landed()).card).toEqual({ id: CARD, state: "OPEN", block_answer: "approved" });
  });

  it("a preview that never left is no permission", async () => {
    await env.WP_OS_DB.prepare("UPDATE work_card_notice SET sent = 0").run();
    await mail(SCOOTER, SEQUOIA, OS, "approved", { "in-reply-to": TOKEN, references: TOKEN });
    expect(await landed()).toEqual(NOTHING);
  });

  for (const to of [OS, "os@westpeek.ventures", "porter@joinwestpeek.com"]) {
    it(`written to ${to} itself, a reply still answers as before`, async () => {
      await mail(SCOOTER, to, "", "approved", { "in-reply-to": TOKEN, references: TOKEN });
      expect((await landed()).card).toEqual({ id: CARD, state: "OPEN", block_answer: "approved" });
    });
  }

  it("a packet code sent with only a chief copied decides nothing, and the same words written to os@ do", async () => {
    await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', ?1, 'Sequoia Taylor', 'ACTIVE')").bind(SEQUOIA).run();
    const month = new Date().toISOString().slice(0, 7);
    await env.WP_OS_DB.prepare(
      "INSERT INTO evt_room_packet (id, title, theme, status, proposed_for_month, format, target_min, target_max, firm_scope, origin, kind, created_by) VALUES ('rpk_copy', 'Supper', 'Community', 'PROPOSED', ?1, 'WORKSHOP', 20, 60, 'west-peek', 'PARKER', 'WORKSHOP', 'aie_parker')",
    ).bind(month).run();
    const { token } = await tokenForPacket(env, { id: "rpk_copy", proposed_for_month: month, firm_scope: "west-peek" });
    const status = async () => (await all<{ status: string }>("SELECT status FROM evt_room_packet WHERE id = 'rpk_copy'"))[0]!.status;
    await mail(SEQUOIA, SCOOTER, "wren@joinwestpeek.com", `${tagFor("NO", token)} not for this month`, { subject: "Re: Parker: your Workshop" });
    expect(await status()).toBe("PROPOSED");
    await mail(SEQUOIA, OS, "", `${tagFor("NO", token)} not for this month`, { subject: "Re: Parker: your Workshop" });
    expect(await status()).toBe("DECLINED");
  });

  it("a copy about no job at all opens no card and says so on the desk", async () => {
    await env.WP_OS_DB.prepare("DELETE FROM email_thread").run();
    await mail(SEQUOIA, SCOOTER, OS, "Please build a signup page for the spring dinner.", { subject: "Spring dinner" });
    expect((await cards()).length).toBe(1);
    const desk = await all<{ title: string }>("SELECT title FROM notification");
    expect(desk.map((d) => d.title)).toContain("A copied email was filed as a note, with no job to put it on");
  });

  const toldOnce = () => vi.mocked(sendOrPreview).mock.calls.map((c) => c[1]).filter((m) => m.email.tldr === COPIED_LINE).map((m) => m.to);

  it("the partner who only copied os@ is told once per thread, and gets no card", async () => {
    await env.WP_OS_DB.prepare("DELETE FROM email_thread").run();
    vi.mocked(sendOrPreview).mockClear();
    await mail(SEQUOIA, SCOOTER, OS, "Please build a signup page for the spring dinner.", { subject: "Spring dinner", "message-id": "<first@mail.gmail.com>" });
    await mail(SEQUOIA, SCOOTER, OS, "And make it blue.", { subject: "Re: Spring dinner", "in-reply-to": "<first@mail.gmail.com>", references: "<first@mail.gmail.com>" });
    expect(toldOnce()).toEqual([SEQUOIA]);
    expect((await cards()).length).toBe(1);
    // The later copy on an answered thread spends no model read.
    expect(copiedRead.calls).toBe(1);
  });

  const noted = async () => (await all<{ title: string }>("SELECT title FROM notification")).map((d) => d.title);

  it("a plain update or a hello to somebody else gets no line, and is still filed", async () => {
    await env.WP_OS_DB.prepare("DELETE FROM email_thread").run();
    vi.mocked(sendOrPreview).mockClear();
    await mail(SEQUOIA, SCOOTER, OS, "Here is where the sample event site stands. Nothing is needed from anyone.", { subject: "Sample event site" });
    await mail(SEQUOIA, "guest@example.com", OS, "Great to meet you, see you Friday.", { subject: "Friday" });
    expect(copiedRead.calls).toBe(2);
    expect(toldOnce()).toEqual([]);
    expect(await noted()).toContain("A copied email was filed as a note, with no job to put it on");
  });

  it("with no model answering, nothing is sent and the note is still filed", async () => {
    await env.WP_OS_DB.prepare("DELETE FROM email_thread").run();
    vi.mocked(sendOrPreview).mockClear();
    copiedRead.down = true;
    await mail(SEQUOIA, SCOOTER, OS, "Please build a signup page for the spring dinner.", { subject: "Spring dinner" });
    expect(copiedRead.calls).toBeGreaterThan(0);
    expect(toldOnce()).toEqual([]);
    expect(await noted()).toContain("A copied email was filed as a note, with no job to put it on");
  });

  it("two partners on one thread are each told: one partner's line never uses up the other's", async () => {
    await env.WP_OS_DB.prepare("DELETE FROM email_thread").run();
    vi.mocked(sendOrPreview).mockClear();
    const first = "<shared@mail.gmail.com>";
    await mail(SEQUOIA, SCOOTER, OS, "Please build a signup page for the spring dinner.", { subject: "Spring dinner", "message-id": first });
    await mail(SCOOTER, SEQUOIA, OS, "Porter, please build the RSVP page today.", { subject: "Re: Spring dinner", "in-reply-to": first, references: first });
    expect(toldOnce()).toEqual([SEQUOIA, SCOOTER]);
  });

  it("mail written to the info mailbox is written to us: never told it only copied os@", async () => {
    env = { ...env, WP_OS_INFO_MAILBOX: "front@westpeek.ventures" } as Env;
    await env.WP_OS_DB.prepare("DELETE FROM email_thread").run();
    vi.mocked(sendOrPreview).mockClear();
    await mail(SCOOTER, "front@westpeek.ventures", OS, "Wren, please send the sample list today.", { subject: "Sample list" });
    expect(toldOnce()).toEqual([]);
    expect(copiedRead.calls).toBe(0);
  });

  it("nobody else is told: a machine, an outsider, mail written to os@, or a copy that joins a job", async () => {
    vi.mocked(sendOrPreview).mockClear();
    await mail(SCOOTER, SEQUOIA, OS, "approved", { "in-reply-to": TOKEN, references: TOKEN });
    await env.WP_OS_DB.prepare("DELETE FROM email_thread").run();
    await mail(SEQUOIA, SCOOTER, OS, "I am away.", { subject: "Away", "auto-submitted": "auto-replied" });
    await mail(SEQUOIA, SCOOTER, OS, "Weekly list.", { subject: "List", precedence: "bulk" });
    await mail("stranger@example.com", SCOOTER, OS, "Please build me a page.", { subject: "Page" });
    await mail(SEQUOIA, OS, "", "Please build a signup page.", { subject: "Direct" });
    expect(toldOnce()).toEqual([]);
  });
});
