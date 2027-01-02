import { chiefOfStaffFor } from "../../shared/work/chiefOfStaff";
import { developerDirector, isWorkInstruction } from "./developerDirection";
import type { Env } from "../env";
import { appendEvent } from "../events";
import { mintThreadToken, threadForSesIds, threadHeaders, threadTokensIn, type EmailThreadRow } from "../../shared/email/thread";
import { fenceQuoted, partnerTyped, partnersOwnWords, writtenAndQuoted } from "../../shared/intake/replyBody";
import { containsGenuineQuestion } from "../../shared/intake/genuineQuestion";
import { addressIn, mailAuthority } from "../../shared/intake/partnerAuthority";
import { PARTNER_SESSION_KIND, WEB_PROPERTY_CHANGE_KIND } from "../../shared/work/localJobs";
import { answerClarification, siteCardDecision, survivorOf, type Candidate, type RouteAs } from "./emailRouting";
import { partnerByEmail, PARTNERS, PREVIEW_PARTNER, type Partner } from "../../shared/registry/partners";
import type { InstructionPiece } from "../../shared/work/instruction";
import { answerBlock } from "./blocks";
import { statedCut } from "./partnerWords";
import { sha256Hex } from "../../shared/tlc/sponsorSheet";
import { blockReplyDoor, PARTNER_ANSWER_MAX } from "../../shared/work/blocks";
import { COPIED_REPLY_NOTE_PREFIX, EARLIER_PREVIEW_NOTE_PREFIX, LATE_THREAD_NOTE_PREFIX, NEW_EMAIL_NOTE_PREFIX } from "../../shared/work/approvalReply";
import { PREVIEW_FYI_PREFIX } from "./previewStamp";
import { mailOf, type Mail } from "../effects/mail";
import { storeAttachments } from "./requestMaterials";
import { hearVoiceNotes, recordFilesNotOpened, stopOnUnheardVoiceNotes, withVoiceNotes } from "./voiceNotes";
import { readLinkedDriveFiles } from "./driveShares";
import { tellStarted } from "./partnerProgress";
import { isTakenOver } from "../../shared/work/takeover";
import { answerQuestionForCard, type QuestionAnswerer, type QuestionAnswerResult } from "./questionRouting";
import { previewAllPartnerEmailsIsOn } from "./kindRules";
import { routedByFor } from "./requestReply";
import { sendOrPreview } from "./previewApproval";
import { notifyPartners } from "./notifications";
import { defaultReadReplyIntent, readReplyIntent, type ReplyIntent, type ReplyIntentReader } from "./replyIntent";

/**
 * A PARTNER'S REPLY IS KEPT WHOLE (14 Nov 2026). Scooter's 4,130-character "whole vision" reply to
 * a Porter preview was cut at 4,000 here before `answerBlock` ever saw it, so the card's answer and
 * note stopped mid-word at "we expan" and lost "What do you need from me to start?" — and a build
 * started from it. Every reply this file stores goes through this one cap, which says where it
 * stopped when it does.
 */
function keptWords(text: string): string {
  return statedCut(text, PARTNER_ANSWER_MAX, "the stored email");
}

/**
 * A REPLY, MATCHED TO ITS CONVERSATION AND TURNED INTO A STEER (17 Sep 2026).
 *
 * The scheme is in `shared/email/thread.ts` (why `References` and not `provider_message_id`, and
 * why no capability token), the split is in `shared/intake/replyBody.ts` (what a person wrote
 * versus what their client quoted), and migration 0180 holds the two tables. This file is the half
 * that needs a database.
 */

// ── Outbound: the thread a note starts ────────────────────────────────────────────────────────

export interface StartThreadInput {
  token?: string;
  objectType: string;
  objectId: string;
  /** The `work_card.kind`, when there is one, so a reply steers the KIND of recurring work. */
  cardKind?: string | null;
  employee?: string | null;
  to: string;
  subject: string;
  firmScope: string;
}

/**
 * Mint the token for a message about to go out, and return the headers that carry it.
 *
 * WRITTEN BEFORE THE SEND, not after, and deliberately. The row has to exist by the time a reply
 * could arrive, and a reply can arrive within seconds; recording it afterwards would open a window
 * in which a partner's answer is unmatched for no reason anybody could see. A row whose message
 * then failed to send is harmless: it is an address nobody will ever quote back.
 */
export async function startThread(
  env: Env,
  input: StartThreadInput,
): Promise<{ token: string; headers: Record<string, string> }> {
  // A send that may be tried again names its own token, so both tries are the same bytes and one row.
  const token = input.token ?? mintThreadToken();
  await env.WP_OS_DB.prepare(
    `INSERT OR IGNORE INTO email_thread (token, object_type, object_id, card_kind, employee, to_address, subject, firm_scope)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  )
    .bind(
      token,
      input.objectType,
      input.objectId,
      input.cardKind ?? null,
      input.employee ?? null,
      input.to.trim().toLowerCase(),
      input.subject,
      input.firmScope,
    )
    .run();
  return { token, headers: threadHeaders(token) };
}

/**
 * Record what the transport called the message.
 *
 * EVIDENCE, NEVER A KEY. `provider_message_id` is what a receipt should say when somebody asks how
 * a message left the building; it is not what a reply points at. See `shared/email/thread.ts` for
 * the confirmed reason — Resend's id is not the Message-ID and SES issues its own; Cloudflare's is
 * a log identifier and refuses to let anybody set the header at all.
 */
export async function recordThreadDelivery(
  env: Env,
  token: string,
  result: { provider: string; provider_message_id: string | null },
): Promise<void> {
  await env.WP_OS_DB.prepare(
    "UPDATE email_thread SET provider = ?2, provider_message_id = ?3 WHERE token = ?1",
  )
    .bind(token, result.provider, result.provider_message_id)
    .run();
}

// ── Inbound: the reply that comes back ────────────────────────────────────────────────────────

export interface SteerFromReply {
  /** True when the message was matched to one of our threads AND accepted as a partner's. */
  steered: boolean;
  /**
   * 20 Sep 2026. True when the reply CLEARED A BLOCK: the card was BLOCKED with a question for the
   * partner who asked, and their reply is the answer. The card is OPEN again with the answer on
   * it, and the next sweep resumes the work with it.
   */
  answered?: boolean;
  thread: EmailThreadRow | null;
  /** What the partner WROTE. Never the quoted original. Empty when they wrote nothing above it. */
  written: string;
  /** 0237: the files the reply carried, kept against the card for its next run. */
  attached?: string[];
  /** The build this reply opened (handBuildToPorter): the message is indexed against it, not the card replied on. */
  linkTo?: string;
  /** Why it was not acted on, for the routing card. Empty when it was. */
  reason: string;
  /** True when the message carried one of our tokens at all — an ordinary email carries none. */
  attempted: boolean;
  /**
   * 9 Oct 2026 (rule 1d): a NEW email the router could not place — several open jobs, no site named,
   * no clear match. The door asks the partner once which job it is and opens nothing meanwhile.
   */
  clarify?: Candidate[];
}

/** The `email_thread` object of the info mailbox's "your yes was not counted" note. */
export const YES_NOTICE_OBJECT = "yes_not_counted_notice";

const NOT_A_REPLY: SteerFromReply = { steered: false, thread: null, written: "", reason: "", attempted: false };

/**
 * THE OPEN WEBSITE CARD A PARTNER'S NEW EMAIL BELONGS TO, or null (28 Sep 2026).
 *
 * Only for an AUTHENTICATED partner (the same `mailAuthority` bar the assignment door applies), and
 * only when the words read as a website change (`parseWebPropertyAsk`) or are addressed to Porter
 * by name. The card is theirs (`requested_by_email`), not finished, not merged away, and for the
 * same property when the message names one; a message that names no property joins their newest
 * open website card, which is what "the site" means the morning after. Returns the newest thread
 * this system sent them about that card, so the reply machinery below has a token, a kind and an
 * employee to work with — the shape a real reply would have carried back.
 *
 * NEVER THROWS: an unreadable table means "not a follow-up", and the message takes the ladder it
 * always took. Exported so the invariant — one open website card per partner per property — is
 * tested against this function and not against prose.
 */
export async function openSiteCardFor(
  env: Env,
  message: { fromHeader: string | null; authenticationResults: string | null; subject: string; raw: string; mail?: Mail | null },
  readWords: ReplyIntentReader = defaultReadReplyIntent,
): Promise<{ thread: EmailThreadRow; cardId: string; targetRepo: string | null } | null> {
  /*
   * THE WHOLE RULE NOW LIVES IN services/emailRouting.ts (9 Oct 2026, rules 1c/1d): a named site —
   * registered, unregistered, or called by the name the partner's profile says he uses — joins only
   * the open card for THAT site; no site named joins his one open job unless the email says it is
   * new; several open jobs need the words to match one clearly, else he is asked once.
   */
  const d = await siteCardDecision(env, message, null, readWords);
  return d.kind === "JOIN" ? { thread: d.thread, cardId: d.cardId, targetRepo: d.targetRepo } : null;
}

/**
 * A SUBJECT IN THE FORM TWO MAIL CLIENTS WOULD AGREE ON. Pure. Strips every leading "Re:"/"Fwd:",
 * collapses a repeated employee prefix ("Porter: Porter: X" → "Porter: X"), unifies dashes and
 * quotes, drops a trailing ellipsis, folds whitespace and case. Used on BOTH sides of the match, so
 * what we rendered and what came back only have to agree after the same normalisation.
 */
export function comparableSubject(subject: string): string {
  let s = (subject ?? "").replace(/\s+/g, " ").trim();
  for (;;) {
    const next = s.replace(/^(?:(?:re|fwd?|fw|aw|sv)\s*:\s*)+/i, "").trim();
    if (next === s) break;
    s = next;
  }
  // "Porter: Porter: Plan ready" → "Porter: Plan ready" (the doubled prefix, 27 Sep 2026).
  for (;;) {
    const next = s.replace(/^([A-Za-z]+): \1: /, "$1: ");
    if (next === s) break;
    s = next;
  }
  return s
    .replace(/[\u2013\u2014\u2012\u2015]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s*(?:\u2026|\.{3})/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * IS THIS MESSAGE A REPLY TO ONE OF OURS? (27 Sep 2026.) The same two doors `steerFromReply` uses —
 * our `wpt_` token in the threading headers, or "Re: <a subject we sent this sender>" — answered
 * without acting. Read by the reingest door before its "again supersedes" step: a reply supersedes
 * nothing, because the card it is about is the card it steers.
 */
export async function isReplyToOurs(env: Env, message: { from: string | null; subject: string; inReplyTo: string | null; references: string | null }): Promise<boolean> {
  if (threadTokensIn({ inReplyTo: message.inReplyTo, references: message.references }).length > 0) return true;
  if ((await replyThreadFromHeaders(env, { fromHeader: message.from, subject: message.subject, inReplyTo: message.inReplyTo, references: message.references })) !== null) return true;
  if (!/^\s*(?:re|fwd?|aw|sv)\s*:/i.test(message.subject)) return false;
  const from = (message.from ?? "").trim().toLowerCase();
  const bare = comparableSubject(message.subject);
  if (!from || !bare) return false;
  const recent = (await env.WP_OS_DB.prepare("SELECT subject FROM email_thread WHERE to_address = ?1 ORDER BY created_at DESC LIMIT 200").bind(from).all<{ subject: string }>()).results ?? [];
  return recent.some((r) => comparableSubject(r.subject) === bare);
}

/**
 * WHICH OF OUR THREADS A MESSAGE ANSWERS, FROM ITS HEADERS ALONE (15 Nov 2026). By our `wpt_` token in
 * `In-Reply-To`/`References`, else by "Re: <a subject we sent this sender>", then the card a merged card went into.
 * No body is read, so the email door can route a partner's 11 MB reply to its card without decoding it.
 */
export async function replyThreadFromHeaders(
  env: Env,
  message: { fromHeader: string | null; subject: string; inReplyTo: string | null; references: string | null },
): Promise<EmailThreadRow | null> {
  const tokens = threadTokensIn({ inReplyTo: message.inReplyTo, references: message.references });
  let thread: EmailThreadRow | null = null;
  for (const token of tokens) {
    const row = await env.WP_OS_DB.prepare("SELECT * FROM email_thread WHERE token = ?1")
      .bind(token)
      .first<EmailThreadRow>();
    // Newest first, so the first hit is the message being answered rather than the one that started
    // the conversation four weeks ago.
    if (row) {
      thread = row;
      break;
    }
  }

  /*
   * "RE: <ONE OF OUR SUBJECTS>" IS A REPLY EVEN WHEN THE TOKEN DID NOT COME BACK (21 Sep 2026).
   * Scooter answered Walker's blocked note from his iPhone — "Yes he can open." — and the
   * References header did not carry our token, so the door opened a NEW assignment card (kind
   * BLOG_HELP, because the subject said "newsletter") and would have written a blog outline on
   * "Yes he can open". A message from an authenticated partner whose subject is Re:/Fwd: of a note
   * we sent THEM is that note's reply: matched on the subject we rendered and the address we sent
   * it to, newest first. Only for the partners (the authority check below still decides), and
   * only for subjects that are ours.
   */
  /*
   * THE SES MESSAGE-ID, WHATEVER THE SUBJECT BECAME (18 Nov 2026): the reply names the exact email it
   * answers by its provider id, and that id's clock matches one send to this partner. See
   * `threadForSesIds` in shared/email/thread.ts for the measurement.
   */
  if (!thread && tokens.length === 0) {
    const from = (addressIn(message.fromHeader) ?? "").toLowerCase();
    if (from && /amazonses\.com/i.test(`${message.inReplyTo ?? ""} ${message.references ?? ""}`)) {
      const sent =
        (await env.WP_OS_DB.prepare("SELECT * FROM email_thread WHERE to_address = ?1 ORDER BY created_at DESC LIMIT 200").bind(from).all<EmailThreadRow>()).results ?? [];
      thread = threadForSesIds(message, sent);
    }
  }
  if (!thread && tokens.length === 0 && /^\s*(?:re|fwd?|aw|sv)\s*:/i.test(message.subject)) {
    const from = (addressIn(message.fromHeader) ?? "").toLowerCase();
    const bare = comparableSubject(message.subject);
    if (from && bare) {
      /*
       * COMPARED IN CODE, NOT IN SQL (27 Sep 2026). Both of Scooter's replies today carried only the
       * SES message id in References — no `wpt_` token — so this fallback was the only match, and an
       * exact string compare is brittle against what a mail client does to a subject: Gmail's
       * encoding, a dash rewritten, an ellipsis dropped, and our own doubled prefix ("Porter: Porter:
       * Plan ready", stored on the threads sent that morning). The partner's recent threads are read
       * newest first and compared on a normalised form of each side.
       */
      const recent =
        (await env.WP_OS_DB.prepare("SELECT * FROM email_thread WHERE to_address = ?1 ORDER BY created_at DESC LIMIT 200").bind(from).all<EmailThreadRow>()).results ?? [];
      thread = recent.find((r) => comparableSubject(r.subject) === bare) ?? null;
    }
  }
  /*
   * RULE 1a (9 Oct 2026): A REPLY STEERS ITS CARD — OR THE CARD THAT CARD WAS MERGED INTO. A reply to a
   * card merged away (two cards from two re-reads, a follow-up folded into the open job) used to land
   * on the dead card: a closed-card answer, or nothing. It steers the survivor, on the same token.
   */
  if (thread && thread.object_type === "work_card") {
    const survivor = await survivorOf(env, thread.object_id);
    if (survivor !== thread.object_id) thread = { ...thread, object_id: survivor };
  }
  return thread;
}

/**
 * THE OPEN CARD BEHIND A THREAD THE WRITER WAS NEVER SENT. One partner answers the other on a thread about a job,
 * with this system only copied. Every matcher above asks "which note did WE send THIS sender", so it found nothing
 * and the email opened a second card. The evidence here, in order: our token; the SES id of a note sent to the other
 * partner; the Message-ID of an email already filed on a card (the reply being answered). Never the subject.
 */
async function cardOfCopiedThread(env: Env, headers: { inReplyTo: string | null; references: string | null }, sender: string): Promise<string | null> {
  const found: string[] = [];
  for (const token of threadTokensIn(headers)) {
    const row = await env.WP_OS_DB.prepare("SELECT object_id FROM email_thread WHERE token = ?1 AND object_type = 'work_card'").bind(token).first<{ object_id: string }>();
    if (row) found.push(row.object_id);
  }
  for (const partner of PARTNERS) {
    if (partner.email.toLowerCase() === sender) continue;
    const sent =
      (await env.WP_OS_DB.prepare("SELECT * FROM email_thread WHERE to_address = ?1 ORDER BY created_at DESC LIMIT 200").bind(partner.email.toLowerCase()).all<EmailThreadRow>()).results ?? [];
    const hit = threadForSesIds(headers, sent);
    if (hit?.object_type === "work_card") found.push(hit.object_id);
  }
  const ids = (value: string | null) => [...(value ?? "").matchAll(/<([^<>\s]+)>/g)].map((m) => m[1]!);
  for (const id of [...ids(headers.inReplyTo), ...ids(headers.references).reverse()]) {
    const row = await env.WP_OS_DB.prepare("SELECT work_card_id FROM inbound_message WHERE message_id = ?1 AND work_card_id IS NOT NULL").bind(id).first<{ work_card_id: string }>();
    if (row) found.push(row.work_card_id);
  }
  for (const id of found) {
    const card = await survivorOf(env, id);
    const open = await env.WP_OS_DB.prepare("SELECT 1 AS open FROM work_card WHERE id = ?1 AND state NOT IN ('DONE', 'CANCELLED')").bind(card).first();
    if (open) return card;
  }
  return null;
}

/**
 * WHAT A REPLY CARRIED, KEPT ON ITS CARD, FOR BOTH REPLY DOORS (the ordinary one and the copied one). A REPLY'S FILES
 * ARE KEPT, FOR EVERY CARD (23 Sep 2026, 0237): "here's the logo" with the logo attached used to lose the logo. A VOICE
 * NOTE IS HIS WORDS (15 Nov 2026, wc_c548d043): it is transcribed and joins what he typed. A DRIVE LINK IS HIS MATERIAL
 * TOO: read as him. Anything that cannot be kept, heard or opened is named on the card, never dropped. A reply that is
 * only files still says what it carried.
 */
async function keepReplyMaterials(
  env: Env,
  input: { cardId: string; firmScope: string; partnerAddress: string; raw: string; mail: Mail; emlKey: string | null; written: string; typed: string },
): Promise<{ written: string; attached: string[] }> {
  const { cardId, firmScope, partnerAddress, mail } = input;
  const kept = await storeAttachments(env, { cardId, raw: input.raw, mail, emlKey: input.emlKey, firmScope, source: "REPLY" });
  let attached = kept.stored;
  if (kept.stored.length || kept.unread.length || (kept.attachments > 0 && !input.emlKey)) {
    await env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || ?2, 1, 16000) WHERE id = ?1")
      .bind(
        cardId,
        [
          ...(kept.stored.length ? [`• ATTACHED WITH A REPLY from ${partnerAddress}: ${kept.stored.join(", ")}`] : []),
          ...(kept.attachments > 0 && !input.emlKey ? ["• A reply's attachment(s) could NOT be kept — the message itself was not kept."] : []),
          ...kept.unread.map((u) => `• Could NOT keep a reply's attachment: ${u}.`),
        ].join("\n"),
      )
      .run();
  }
  // The recording is transcribed on the platform's own no-training route (voiceNotes.ts); one that cannot be read is a
  // named stop on Sequoia's desk and on the card.
  const voice = await hearVoiceNotes(env, mail);
  let written = withVoiceNotes(input.written, voice.heard);
  if (voice.heard.length) {
    await appendEvent(env, {
      eventType: "work_card.voice_note_transcribed",
      actorType: "system",
      actorId: "voice_notes",
      objectType: "work_card",
      objectId: cardId,
      firmScope,
      payload: { files: voice.heard.map((h) => ({ filename: h.filename, chars: h.text.length })) },
    });
  }
  await stopOnUnheardVoiceNotes(env, { cardId, firmScope, partner: partnerByEmail(partnerAddress)?.firstName ?? "a partner", failed: voice.failed });
  // His own link, or Gmail's for a file over 25 MB.
  const drive = await readLinkedDriveFiles(env, { cardId, partnerEmail: partnerAddress, text: input.typed, firmScope, source: "REPLY" });
  written = withVoiceNotes(written, drive.heard);
  attached = [...attached, ...drive.filed];
  await recordFilesNotOpened(env, { cardId, firmScope, failed: [...kept.unread.map((u) => ({ filename: u.replace(/\s*\(.*$/, ""), reason: u })), ...voice.failed, ...drive.failed] });
  if (written.length < 2 && attached.length) written = `Attached: ${attached.join(", ")}`;
  return { written, attached };
}

/** The key a partner email's Got it (or its "filed as a note" notice) is sent under, and the token a key makes. */
export const gotItKey = (inboundMessageId: string): string => `got_it:${inboundMessageId}`;
export const tokenForKey = async (key: string): Promise<string> => `wpt_${(await sha256Hex(key)).slice(0, 32)}`;

/** Was this token a copied email's "filed as a note" notice? It is the Got it key of a copied email, so nothing new is stored. */
export async function isCopiedNotice(env: Env, token: string): Promise<boolean> {
  const rows =
    (await env.WP_OS_DB.prepare("SELECT id FROM inbound_message WHERE json_extract(mail_authority_json, '$.copied_to') IS NOT NULL ORDER BY received_at DESC LIMIT 500").all<{ id: string }>()).results ?? [];
  for (const row of rows) if ((await tokenForKey(gotItKey(row.id))) === token) return true;
  return false;
}

/** A steer written to somebody else (`joinCopiedReply`) carries this id, so no reader of "what he replied" takes it. */
const COPIED_STEER = "wst_copied_";
export const NOT_A_COPIED_STEER = `substr(id, 1, ${COPIED_STEER.length}) <> '${COPIED_STEER}'`;

/**
 * FILE A COPIED REPLY ON THE CARD ITS THREAD IS ABOUT, and nothing more. The words were written to somebody else, so
 * they never answer the card's block, never approve or force anything, and do not wake a waiting card (a wake would
 * turn the approver's next "approved" into a note). Returns the card, or null when this is not that case: the writer
 * was sent this thread themselves (the ordinary reply door reads it), or no open card is behind it. With `noteOnly`
 * (the door has already ruled this copy can land nothing) neither exit applies: it is filed on the card its headers
 * name, else on the card of the thread the door matched.
 */
export async function joinCopiedReply(
  env: Env,
  message: { fromHeader: string | null; subject: string; inReplyTo: string | null; references: string | null; messageId: string | null; raw: string; mail: Mail; emlKey: string | null },
  partnerEmail: string,
  noteOnly?: { threadCardId: string | null },
): Promise<string | null> {
  const sender = partnerEmail.toLowerCase();
  const partner = partnerByEmail(sender);
  if (!partner) return null;
  if (!noteOnly) {
    if (!message.inReplyTo && !message.references) return null;
    const own = await replyThreadFromHeaders(env, message);
    if (own && own.to_address.toLowerCase() === sender) return null;
  }
  const cardId = (await cardOfCopiedThread(env, message, noteOnly ? "" : sender)) ?? noteOnly?.threadCardId ?? null;
  if (!cardId) return null;
  const card = await env.WP_OS_DB.prepare("SELECT firm_scope, kind, state FROM work_card WHERE id = ?1").bind(cardId).first<{ firm_scope: string; kind: string | null; state: string }>();
  if (!card) return null;
  // ONE EMAIL, ONE NOTE, keyed by its Message-ID: a re-read files nothing more, and a second "stop" a day later is its
  // own email and is heard (comparing the words dropped it).
  const noteId = message.messageId ? `wcn_copied_${await sha256Hex(`${cardId}\n${message.messageId}`)}` : `wcn_${crypto.randomUUID()}`;
  if (await env.WP_OS_DB.prepare("SELECT 1 AS filed FROM work_card_note WHERE id = ?1").bind(noteId).first()) return cardId;
  const split = writtenAndQuoted(`\r\n\r\n${message.mail.text}`, { inReplyTo: message.inReplyTo, references: message.references, subject: message.subject });
  const { written } = await keepReplyMaterials(env, {
    cardId, firmScope: card.firm_scope, partnerAddress: sender, raw: message.raw, mail: message.mail, emlKey: message.emlKey,
    written: fenceQuoted((split.applied ? partnersOwnWords(split.written) : split.written).trim()), typed: split.written,
  });
  if (written.length >= 2) {
    // The steer the ordinary door files: the words a hand-back counts as answered (developerDirection.ts).
    if (card.kind) {
      await env.WP_OS_DB.prepare(
        "INSERT OR IGNORE INTO work_steer (id, card_kind, from_card_id, said_by, body, thread_token, firm_scope, message_id) VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?7)",
      )
        .bind(`${COPIED_STEER}${crypto.randomUUID()}`, card.kind, cardId, sender, keptWords(written), card.firm_scope, message.messageId)
        .run();
    }
    await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(noteId, cardId, partner.firmUserId, `${COPIED_REPLY_NOTE_PREFIX}${keptWords(written)}`, card.firm_scope)
      .run();
    // A card waiting on an answer is not woken by words written to someone else, so the card says they are there.
    if (card.state === "BLOCKED") {
      await env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000) WHERE id = ?1")
        .bind(cardId, `${partner.firstName} wrote to someone else on this job's thread with this system copied. It is filed as a note. The card still waits for the answer it asked for: these words did not count as one.`)
        .run();
    }
  }
  await appendEvent(env, {
    eventType: "work_card.copied_reply_filed",
    actorType: "firm_user",
    actorId: partner.firmUserId,
    objectType: "work_card",
    objectId: cardId,
    firmScope: card.firm_scope,
    payload: { said: written.slice(0, 400), stored: message.emlKey },
  });
  return cardId;
}

/**
 * Read an arriving message as a steer on the work it is replying to.
 *
 * ─── TWO FACTS, BOTH REQUIRED, AND NEITHER IS A SECRET ─────────────────────────────────────────
 *
 *   1 · One of our thread tokens in `In-Reply-To` or `References` — which says WHICH conversation,
 *       and nothing else. A token is not a permission.
 *   2 · The message authenticated through the trusted resolver as one of the two partners, which is
 *       the same bar an emailed work assignment passes. That is the whole authority.
 *
 * ─── AND THE WRITTEN HALF ONLY ─────────────────────────────────────────────────────────────────
 *
 * What is stored is what the person typed above the quote. Storing the whole body would feed the
 * firm's own note back to the interpreter as though the partner had written it, and a model asked
 * to read "not this one" plus eight hundred words of Walker's own prose has been handed the wrong
 * question.
 *
 * The QUOTED half is not lost: the caller still has the whole message and still files it, so the
 * context a bare "not this one" refers to is intact — that is the property the operator asked to
 * keep. What the quote may no longer do is FIRE anything.
 */
export async function steerFromReply(
  env: Env,
  message: {
    fromHeader: string | null;
    authenticationResults: string | null;
    subject: string;
    raw: string;
    /** This request's parse of `raw` (the door's one parse); parsed here once when absent. */
    mail?: Mail | null;
    inReplyTo: string | null;
    references: string | null;
    /**
     * The stored `.eml` this reply lives in, kept once at the door (0226).
     *
     * A STEER KEEPS ONLY THE WRITTEN HALF, and that is correct — feeding the firm's own quoted note
     * back to an interpreter as though a partner had written it is the wrong question. But until
     * 22 Sep 2026 the quoted half was simply GONE: nothing stored the message a steer came from, so
     * "what was he actually answering" had no answer at all. The whole message is now kept at the
     * door and the key travels with the reply, so the written half drives the work and the complete
     * original is one join away on `inbound_message.work_card_id`.
     */
    emlKey: string | null;
    /** 9 Oct 2026 (rule 1d): where the partner said this email goes, when he answered Porter's question. */
    routeAs?: RouteAs | null;
    /** The message's own Message-ID (angle brackets off), so one email is filed as a steer once however often it is read. */
    messageId?: string | null;
  },
  /**
   * INJECTABLE, LIKE `ActionabilityClassifier`/`QuestionAnswerer` ELSEWHERE, so a test can prove the
   * ROUTING on a reply to a DONE card (confident vs. not, and what a partner receives) without a
   * live model call. Omitted, this defaults to Addendum 12's own real answerer — the production
   * path is unchanged by this parameter existing.
   */
  deps: { answerQuestion?: QuestionAnswerer; readWords?: ReplyIntentReader } = {},
): Promise<SteerFromReply> {
  // This request's one parse of the message (the door's), or parsed here once when called on its own; every reader
  // below, the follow-up match included, reads this one.
  const mail = await mailOf(message.raw, message.mail);
  const tokens = threadTokensIn({ inReplyTo: message.inReplyTo, references: message.references });
  let thread = await replyThreadFromHeaders(env, message);
  // The "your yes was not counted" note (infoYesNotice.ts) is not a conversation about any work: a reply to it is read as
  // ordinary mail, so it approves nothing and is never dropped.
  if (thread?.object_type === YES_NOTICE_OBJECT) return NOT_A_REPLY;
  /*
   * ── A PARTNER'S NEW EMAIL ABOUT A SITE JOB ALREADY OPEN IS A FOLLOW-UP ON THAT JOB (28 Sep 2026) ──
   *
   * WHAT HAPPENED. Scooter sent five emails in one night about the community site — "Three more
   * changes", "Names missing on the HBCU flyers", "Update form is broken", "Two more" — each with a
   * fresh subject and no thread token, while Porter's card for that very site was open. The door
   * read each as a new assignment: five cards, five Walker hand-offs, five "Got it" emails, five
   * plans queued to the Mac, and a "Blocked" for each when the Mac slept. Her ruling: "we should
   * have not made 5 workcards for this one site job... scooter's emails should have registered as
   * follow ups to one card. and those items should go back to plan mode and fix automatically b/c
   * the ask itself is approval."
   *
   * So: an AUTHENTICATED partner's message that reads as a website change (or is addressed to
   * Porter), when that partner already has an open WEB_PROPERTY_CHANGE card for the same repo, is a
   * follow-up on that card — exactly as if it had come back on the card's own thread. The newest
   * thread this system sent them about that card stands in for the token, and everything below
   * (attachments kept against the card, a BLOCKED card answered and re-opened with its attempts
   * reset, an OPEN card given the note the next stage reads) applies unchanged. Nothing new is
   * created. The invariant this keeps: ONE open website card per partner per repo.
   */
  let followUp: { cardId: string; subject: string } | null = null;
  if (!thread && tokens.length === 0) {
    const decision = await siteCardDecision(env, { ...message, mail }, message.routeAs ?? null, deps.readWords ?? defaultReadReplyIntent);
    if (decision.kind === "JOIN") {
      thread = decision.thread;
      followUp = { cardId: decision.thread.object_id, subject: message.subject };
    } else if (decision.kind === "UNCLEAR") {
      return { ...NOT_A_REPLY, clarify: decision.candidates };
    }
  }
  /*
   * A REPLY ON A FINISHED JOB'S THREAD THAT IS ABOUT A SITE JOB STILL OPEN STEERS THAT JOB (14 Dec 2026, wc_5f2e58ee).
   * Scooter's "push the voting fix and staff-only confirmed-votes export live tonight" came back on the thread of the
   * DONE "Top Barz is live" card while the voting fix itself (wc_66dc2168, PR #39) waited on his word. The closed card
   * had no build to steer, so the build door opened a second Porter card for the same site, which queued behind the
   * spent AI plans past his deadline, and the open job never heard him. A finished card's thread is only where he
   * happened to reply: the reply is routed exactly like a new email about a site (rule 1c, `siteCardDecision`, the one
   * read of what it is about), and when that read joins one of his open website jobs it steers that job, with a new
   * email's standing (instructions, never the answer to its block). Anything else falls through to the doors below.
   */
  if (thread && !followUp && thread.object_type === "work_card") {
    const was = await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(thread.object_id).first<{ state: string }>();
    if (was && ["DONE", "CANCELLED"].includes(was.state)) {
      const decision = await siteCardDecision(env, { ...message, mail }, message.routeAs ?? null, (e, asked) => (deps.readWords ?? defaultReadReplyIntent)(e, { ...asked, newEmail: false })); // A reply: its own card's read still follows when it joins nothing.
      if (decision.kind === "JOIN" && decision.cardId !== thread.object_id) {
        await appendEvent(env, { eventType: "work.reply_on_closed_card_joined_open_site_job", actorType: "system", actorId: "email_thread", objectType: "work_card", objectId: decision.cardId, firmScope: decision.thread.firm_scope, payload: { replied_on: thread.object_id, why: decision.why.slice(0, 200) } });
        thread = decision.thread;
        followUp = { cardId: decision.thread.object_id, subject: message.subject };
      }
    }
  }
  if (!thread && tokens.length === 0) return NOT_A_REPLY;
  if (!thread) {
    return {
      steered: false,
      thread: null,
      written: "",
      reason: "it answers a conversation this system does not have a record of",
      attempted: true,
    };
  }

  const authority = mailAuthority({
    fromHeader: message.fromHeader,
    authenticationResults: message.authenticationResults,
  });
  if (!authority.isAssignment) {
    return {
      steered: false,
      thread,
      written: "",
      reason: `it replies to one of our notes, and it was not accepted as coming from a Managing Partner: ${authority.reason}`,
      attempted: true,
    };
  }

  // THE WORDS, NOT THE MIME (21 Sep 2026): a Gmail or iPhone reply is multipart; the answer is its
  // text part, decoded, and only what sits above the quote.
  const split = writtenAndQuoted(`\r\n\r\n${mail.text}`, {
    inReplyTo: message.inReplyTo,
    references: message.references,
    subject: message.subject,
  });
  // HIS OWN NEW WORDS ONLY (15 Nov 2026): quoted history, a wrapped Gmail attribution, signature and footer are cut here,
  // deterministically, before anything downstream (or any model) reads the reply. A fresh message or forward is untouched.
  let written = (split.applied ? partnersOwnWords(split.written) : split.written).trim();
  // A follow-up arrived under its own subject; the subject is part of what was said ("Names missing
  // on the HBCU flyers"), so the note the next stage reads carries it.
  if (followUp && followUp.subject.trim()) written = `${followUp.subject.trim()}\n\n${written}`.trim();
  let attached: string[] = [];
  let linkTo: string | null = null;
  if (thread.object_type === "work_card") {
    ({ written, attached } = await keepReplyMaterials(env, {
      cardId: thread.object_id, firmScope: thread.firm_scope, partnerAddress: authority.partnerAddress!,
      raw: message.raw, mail, emlKey: message.emlKey, written, typed: split.written,
    }));
  }
  // One character is an answer ("1", Porter's which-job question); only nothing at all is not (15 Nov 2026: the phone's
  // footer used to make "1" long enough, and is no longer kept).
  if (written.length < 1) {
    return {
      steered: false,
      thread,
      written: "",
      reason: "it replies to one of our notes but has nothing written above the quoted original",
      attempted: true,
    };
  }
  // A forwarded block under the partner's words is data (p0-split): fenced before any note, model or build reads it.
  const theirs = partnerTyped(mail.text, message.subject);
  written = fenceQuoted(written);
  // A bare forward is somebody else's words: filed on the card as data, and it decides, redirects and builds nothing.
  if (!theirs) {
    if (thread.object_type !== "work_card") {
      return { steered: false, thread, written, reason: "it forwards somebody else's words with nothing of the partner's own typed over them", attempted: true };
    }
    await env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(`wcn_${crypto.randomUUID()}`, thread.object_id, partnerByEmail(authority.partnerAddress)?.firmUserId ?? "unknown", keptWords(written), thread.firm_scope)
      .run();
    return { steered: true, thread, written, reason: "", attempted: true, answered: false, attached };
  }

  /*
   * RULE 1d (9 Oct 2026): THE ANSWER TO PORTER'S "WHICH JOB IS THIS FOR?" — a number, a site, or "new".
   * The stored email it was about is routed by it, once; nothing else here reads it.
   */
  /*
   * A REPLY ON THE LP DECK PREVIEW THREAD (26 Oct 2026). Recorded here — a change request, or
   * "approved" — and applied by the diagnostics sweep, which updates the SAME preview and answers on
   * this thread. Nothing else reads it: no card is opened, no funnel is touched.
   */
  if (thread.object_type === "deck_preview") {
    const { recordReply } = await import("./deckPreview");
    const out = await recordReply(env, thread.object_id, written, authority.partnerAddress ?? "", thread.token);
    await appendEvent(env, {
      eventType: "work.steered_by_reply",
      actorType: "firm_user",
      actorId: partnerByEmail(authority.partnerAddress)?.firmUserId ?? "unknown",
      objectType: thread.object_type,
      objectId: thread.object_id,
      firmScope: thread.firm_scope,
      payload: { thread_token: thread.token, deck_preview: out?.kind ?? "UNKNOWN_PREVIEW", said: written.slice(0, 200) },
    });
    if (!out) return { steered: false, thread, written, reason: "it replies to a deck preview that no longer exists", attempted: true };
    return { steered: true, thread, written, reason: "", attempted: true, answered: false, attached };
  }

  // His answer to Wren's round-up of the firm inbox, or to one reply she rewrote: kept now, worked by the next tick.
  if (thread.object_type === "inbox_roundup" || thread.object_type === "inbox_offer") {
    const { keepRoundupReply } = await import("./inboxRoundup");
    await keepRoundupReply(env, { aboutType: thread.object_type, aboutId: thread.object_id, from: authority.partnerAddress!, subject: message.subject, words: written, messageId: message.messageId ?? null });
    return { steered: true, thread, written, reason: "", attempted: true, answered: false, attached };
  }

  if (thread.object_type === "inbound_clarification") {
    const out = await answerClarification(env, thread.object_id, written, authority.partnerAddress ?? "partner");
    await appendEvent(env, {
      eventType: "work.steered_by_reply",
      actorType: "firm_user",
      actorId: partnerByEmail(authority.partnerAddress)?.firmUserId ?? "unknown",
      objectType: thread.object_type,
      objectId: thread.object_id,
      firmScope: thread.firm_scope,
      payload: { thread_token: thread.token, clarification: true, routed: out.routed, route_as: out.routeAs === "NEW" ? "NEW" : (out.routeAs?.cardId ?? null), said: written.slice(0, 200) },
    });
    return { steered: true, thread, written, reason: "", attempted: true, answered: false, attached };
  }

  /*
   * STORED AGAINST THE KIND OF WORK, NOT THE CARD — and without this the whole feature is inert.
   *
   * By the time a partner answers Monday's note, Monday's card is DONE, and next Monday's card is a
   * different row with no notes on it. A note filed on the closed card would be read by nothing,
   * ever. See migration 0180.
   */
  const kind = thread.card_kind;
  /*
   * ONE EMAIL, ONE STEER (15 Nov 2026, wc_bd8b68cb, 0305). Scooter's 14 Nov reply was read through this door four times
   * (re-reads of the stored message) and filed four times; every copy rode to the interpreter. The Message-ID is the
   * key: a second read of the same message files nothing more, and the open-card note below is not written twice.
   */
  let alreadyFiled = false;
  // A steer carries at least two characters (0182's trigger); a one-character answer still answers below.
  if (kind && written.length >= 2) {
    const filed = await env.WP_OS_DB.prepare(
      `INSERT OR IGNORE INTO work_steer (id, card_kind, from_card_id, said_by, body, thread_token, firm_scope, message_id)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    )
      .bind(
        `wst_${crypto.randomUUID()}`,
        kind,
        thread.object_type === "work_card" ? thread.object_id : null,
        authority.partnerAddress!,
        keptWords(written),
        thread.token,
        thread.firm_scope,
        message.messageId ?? null,
      )
      .run();
    alreadyFiled = Boolean(message.messageId) && (filed.meta?.changes ?? 0) === 0;
  }

  /*
   * ── APPROVAL THAT RESUMES (20 Sep 2026, Plan A) ────────────────────────────────────────────
   *
   * A BLOCKED card emailed its question to the partner who asked for the work. A partner's reply IS the
   * answer, and it goes through the SAME door the button on the card uses — `answerBlock` with
   * ANSWER — so the card is OPEN again with `block_answer` on it, a note for the loop, and the
   * attempts reset; the next sweep resumes the run with the answer in front of it. Nothing here
   * interprets the words: "go", "yes to 1, no to 2, use the orange" and a paragraph are all
   * answers, and the runner reads them.
   *
   * EITHER PARTNER ANSWERS (her ruling, 13 Dec 2026, replacing "Scooter answers Scooter's questions"): whoever asked and
   * whoever it was handed to, one reply from either managing partner clears the block, and the one who wrote is recorded.
   */
  /*
   * ONE CARD READ, THREE OUTCOMES (22 Sep 2026). Used to be two separate `WHERE state IN (...)`
   * reads — one for BLOCKED, one for OPEN/IN_PROGRESS — and whichever missed left the reply with
   * nowhere to go. Read once, and the state on the row itself decides which of the three doors below
   * takes it, so there is no fourth, unhandled shape hiding between two queries that could disagree.
   */
  let answered = false;
  if (thread.object_type === "work_card") {
    const partner = partnerByEmail(authority.partnerAddress);
    const cardRow = await env.WP_OS_DB.prepare(
      `SELECT id, title, kind, state, requested_by_email, secondary_partner_email, preview_first, preview_owner_id, assigned_from_card_id, firm_scope, held_reason, owner_id
         FROM work_card WHERE id = ?1`,
    )
      .bind(thread.object_id)
      .first<{
        id: string;
        title: string;
        kind: string | null;
        state: string;
        requested_by_email: string | null;
        secondary_partner_email: string | null;
        preview_first: number | null;
        preview_owner_id: string | null;
        assigned_from_card_id: string | null;
        firm_scope: string;
        held_reason: string | null;
        owner_id: string | null;
      }>();
    /*
     * A CARD A DEVELOPER HAS TAKEN OVER (15 Nov 2026, developerDirection.ts): his reply is filed on the card, once, and
     * nothing acts on it — no answer, no build, no hand-off. The hand-back gives it to the employee with the rest.
     */
    const takenOver = Boolean(cardRow && partner && isTakenOver(cardRow.held_reason));
    if (takenOver && !alreadyFiled) {
      await env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
        .bind(`wcn_${crypto.randomUUID()}`, cardRow!.id, partner!.firmUserId, keptWords(written), thread.firm_scope)
        .run();
      await appendEvent(env, { eventType: "work_card.reply_filed_during_takeover", actorType: "firm_user", actorId: partner!.firmUserId, objectType: "work_card", objectId: cardRow!.id, firmScope: thread.firm_scope, payload: { thread_token: thread.token, said: written.slice(0, 200) } });
    }

    /*
     * WHAT HIS REPLY SAYS ABOUT THE CARD ITSELF IS THE FIRST READ'S (owner ruling, 19 Nov 2026). Hand-off, take-back,
     * a secondary's "approved", "cc Scooter" (0239) and "back on <day>" (0302) are no longer read here by keywords:
     * this door files the reply (the steer above, and below), and `firstReadDecides.ts#decideReplyWords` decides them
     * when the first read of this email is in (the sweep holds the card until then), the keywords only when no reader
     * answered within the ten minutes. A hand-off that answered a block puts the block back before the card moves.
     */

    /*
     * A REPLY THAT ASKS FOR A BUILD GOES TO THE BUILD DOOR (14 Nov 2026). Her ask: "intelligent enough to
     * figure out what to do". A reply on a memo, a deck or a monthly note that asks for a dashboard, an
     * app or a site is read by the one reader (replyIntent.ts); a build opens Porter's job through the same
     * door a new email takes (#409, `handBuildToPorter`), linked to this card, and he hears which build is
     * starting on this thread. The card he replied on is left as it was. A keyword or an unreadable read
     * never builds anything.
     */
    let builtFromReply = false;
    let wordsRead: ReplyIntent | null = null;
    /*
     * A REPLY ON A LIVE PARTNER SESSION REDIRECTS IT (14 Nov 2026). From the partner who asked (redirectSession holds
     * that rule; a scheduled daily session names no requester and answers the chief's own partner): his words are a
     * correction (or the answer to its question). The live run is abandoned with his words as the reason, exactly one
     * new run is parked on the same card with those words above the brief, and he hears "Changed course: …".
     * Read before the build door: "no, make it a one-pager instead" steers this session, it does not open a new job.
     */
    const sessionReply =
      !alreadyFiled && !takenOver && cardRow && partner && cardRow.kind === PARTNER_SESSION_KIND && !["DONE", "CANCELLED"].includes(cardRow.state)
        ? await (await import("./partnerSession")).redirectSession(env, cardRow.id, written, partner.email, thread.token)
        : null;
    if (sessionReply) answered = true;
    /*
     * A FINISHED WEBSITE JOB IS NOT A LIVE ONE (17 Nov 2026). A reply on an OPEN or BLOCKED website card steers that
     * build (below). One on a DONE or CANCELLED website card has no build left to steer: Scooter's "New build for the
     * Top Barz site: a holiday party version of the booth flow" came back on the thread of October's cancelled
     * voting.topbarz.xyz card, skipped this door because the card was a website job, and became a "question after
     * done" notice — no build opened. A closed website card is read like any other finished card.
     */
    const closedSite = cardRow?.kind === WEB_PROPERTY_CHANGE_KIND && ["DONE", "CANCELLED"].includes(cardRow.state);
    // A reply on a chief's finished note: new work for that chief, never a "question after done" (openReplySession).
    const { chiefSessionFor } = await import("../../shared/work/chiefOfStaff");
    const doneNote = !alreadyFiled && !takenOver && cardRow && partner && written.trim() && cardRow.kind === PARTNER_SESSION_KIND && ["DONE", "CANCELLED"].includes(cardRow.state) && chiefSessionFor(cardRow.owner_id) ? cardRow : null;
    if (!sessionReply && !alreadyFiled && !takenOver && cardRow && partner && (cardRow.kind !== WEB_PROPERTY_CHANGE_KIND || closedSite)) {
      /*
       * A REPLY THAT ASKS FOR A BUILD NAMES ITS SITE BY MEANING TOO (9 Dec 2026, review of #686): the same read is shown the
       * firm's sites and says which one the reply is about; a signature's link is only a hint. Before, the build was filed
       * by the hosts written in the reply, signature included, and its Got it named that site.
       */
      const { loadRegistry } = await import("./webPropertyRegistry");
      const { parseWebPropertyAsk, sitesListFor } = await import("../../shared/intake/webPropertyChange");
      const siteList = await loadRegistry(env).catch(() => undefined);
      const guess = parseWebPropertyAsk(cardRow.title, written, siteList)?.property_host ?? null;
      const read = await readReplyIntent(
        env,
        {
          cardId: cardRow.id,
          firmScope: thread.firm_scope,
          text: written,
          from: partner.email,
          where: replyWhere(cardRow),
          sites: { list: sitesListFor(siteList), hints: `a reply on the job "${cardRow.title.slice(0, 120)}"; the addresses and site names written anywhere in it, signature included, would suggest ${guess ?? "no site"}` },
        },
        deps.readWords ?? defaultReadReplyIntent,
      );
      wordsRead = read;
      // On a chief's finished note the whole reply goes to the chief, who hands a build on: one list, not one build.
      if (!doneNote && read.source === "MODEL" && read.door === "BUILD" && read.kind !== "STOP") {
        const { handBuildToPorter } = await import("./employeeWork");
        const out = await handBuildToPorter(env, cardRow.id, { words: written, buildIn: read.buildIn ?? null, requestedBy: partner.email, replyOnThread: thread.token, ...(read.sites !== undefined ? { sites: read.sites } : {}) });
        builtFromReply = out.ok;
        /*
         * HIS EMAIL AND ITS ASKS FOLLOW THE BUILD (16 Nov 2026). The first read files a partner's asks on the card his
         * email is linked to, and the final reply cannot go until every ask is answered. A reply that opens a build was
         * linked to the card he replied on (Scooter's Top Barz brief: October's cancelled card), so the asks sat there
         * and Porter's build carried none. The message, and any asks already read from it, now move to the build.
         */
        if (out.ok && out.cardId) {
          await followToCard(env, message, cardRow.id, out.cardId);
          linkTo = out.cardId;
        }
        await appendEvent(env, {
          eventType: "work.reply_opened_build",
          actorType: "firm_user",
          actorId: partner.firmUserId,
          objectType: "work_card",
          objectId: cardRow.id,
          firmScope: thread.firm_scope,
          payload: { ok: out.ok, build_card: out.cardId, detail: out.detail.slice(0, 300), build_in: read.buildIn ?? null, reason: read.reason.slice(0, 200) },
        });
      }
    }

    if (sessionReply) {
      // Handled: the session was redirected (services/partnerSession.ts redirectSession).
    } else if (builtFromReply) {
      // Handled: the build is Porter's own job now, and the partner was told on this thread.
    } else if (takenOver) {
      // Filed on the card above; the developer's hand-back is what puts it in front of the employee.
    } else if (doneNote && partner) {
      // Only a model's reading can say it needs nothing: with no reader the words are work.
      if (!(wordsRead?.source === "MODEL" && (wordsRead.nothing || wordsRead.kind === "STOP"))) {
        const moved = await replyBecomesWork(env, message, doneNote, partner, written, thread);
        if (moved) { linkTo = moved; answered = true; }
      }
    } else if (cardRow && partner && cardRow.state === "BLOCKED") {
      /*
       * EITHER PARTNER ANSWERS ANY BLOCKED CARD (her ruling, 13 Dec 2026), whoever asked and whoever it was handed to.
       * `partner` is the writer, authenticated above: his id is what `answerBlock` records, and who approved is read
       * from that, never from who asked.
       */
      /*
       * A REPLY IS READ AGAINST THE STAGE OF THE EMAIL IT ANSWERS, NEVER THE CARD'S CURRENT STAGE
       * (27 Sep 2026; #194: the approval binds to the latest preview). A website job's plan can be
       * approved by the request while its PLAN email is still in the partner's inbox; a late
       * "approved" on THAT thread must never land the PREVIEW the card is now waiting on. The
       * thread token names the notice it was sent as; when the card waits on its preview and the
       * notice was not the preview, the reply is kept as a note with a prefix the runner reads:
       * its instructions are applied, its approval lands nothing, and it is acknowledged.
       */
      /*
       * RULE 1b (9 Oct 2026): A NEW EMAIL IS NEVER THE ANSWER TO A BLOCK. Scooter's "New site build:
       * voting.topbarz.xyz/entry" was recorded as the answer to his spam card's preview gate. A new
       * email that joined this card (same site) is kept as INSTRUCTIONS with a prefix the runner reads
       * (never an approval, never `block_answer`), and the card goes back to the sweep so the work
       * carries them — the 28 Sep ruling "the ask itself" re-opens the job, it does not answer it.
       */
      const stale = followUp ? "new-email" : await answersAnEarlierStage(env, cardRow.id, cardRow.kind, thread.token);
      if (stale === "new-email") {
        await env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
          .bind(`wcn_${crypto.randomUUID()}`, cardRow.id, partner.firmUserId, `${NEW_EMAIL_NOTE_PREFIX}${keptWords(written)}`, thread.firm_scope)
          .run();
        await env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000) WHERE id = ?1")
          .bind(cardRow.id, `${partner.firstName} sent a new email about this job while it waited ("${(followUp?.subject ?? "").slice(0, 80)}"): read as instructions for the work, never as the answer to the block or an approval.`)
          .run();
        await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN', work_attempts = 0, lease_until = NULL, block_nag_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1 AND state = 'BLOCKED'")
          .bind(cardRow.id)
          .run();
      } else if (stale) {
        const prefix = stale === "earlier preview" ? EARLIER_PREVIEW_NOTE_PREFIX : LATE_THREAD_NOTE_PREFIX;
        await env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
          .bind(`wcn_${crypto.randomUUID()}`, cardRow.id, partner.firmUserId, `${prefix}${keptWords(written)}`, thread.firm_scope)
          .run();
        await env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000) WHERE id = ?1")
          .bind(cardRow.id, `${partner.firstName} replied on the ${stale} email thread while the card waits on its PREVIEW: "${statedCut(written, 200, "the note on this card")}". Read as instructions for the build, never as approval of a preview it did not answer; the preview still waits for a reply to the preview email.`)
          .run();
        // BACK IN THE SWEEP'S HANDS so the note is read on the next tick: the sweep claims only OPEN
        // and IN_PROGRESS cards. The block's own words stay on the row; the runner re-blocks on the
        // same preview (or rebuilds with the instructions) once it has read the note.
        await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN', work_attempts = 0, lease_until = NULL, block_nag_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1 AND state = 'BLOCKED'")
          .bind(cardRow.id)
          .run();
      } else {
        /*
         * R8 FOR EVERY KIND (6 Oct 2026): the block email offers "drop it", "try again" and "send it
         * to an engineer" as replies (shared/work/porterWaits.ts#blockWait), so on any kind but
         * Porter's — whose runner reads its own reply words — a reply leading with one of them takes
         * that door. Everything else is the answer, as before.
         */
        let door: "ANSWER" | "DROP" | "RETRY" | "ESCALATE" = "ANSWER";
        if (cardRow.kind !== WEB_PROPERTY_CHANGE_KIND) {
          const offered = await env.WP_OS_DB.prepare("SELECT block_actions_json FROM work_card WHERE id = ?1").bind(cardRow.id).first<{ block_actions_json: string | null }>();
          let actions: Array<{ key: string }> = [];
          try {
            actions = JSON.parse(offered?.block_actions_json ?? "[]");
          } catch {
            actions = [];
          }
          door = blockReplyDoor(written, actions);
        }
        const out = await answerBlock(env, cardRow.id, partner.firmUserId, { action: door, text: keptWords(written) });
        answered = out.ok;
        // THE OTHER PARTNER'S ANSWER LANDED FIRST (both wrote within seconds): his words are kept as a note the next run
        // reads, so a "stop" or a change in them still holds or rebuilds. Never lost.
        if (!out.ok) {
          await env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
            .bind(`wcn_${crypto.randomUUID()}`, cardRow.id, partner.firmUserId, keptWords(written), thread.firm_scope)
            .run();
        }
        // His answer starts the run again: one note on his thread with when to expect it (partnerProgress.ts).
        if (out.ok && door === "ANSWER" && cardRow.kind !== WEB_PROPERTY_CHANGE_KIND) await tellStarted(env, { cardId: cardRow.id, partnerEmail: partner.email, thread: thread.token, messageId: message.messageId ?? null });
      }
    } else if (alreadyFiled) {
      // The same email read again: what it said is already on the card. Nothing more is filed.
    } else if (cardRow && partner && (cardRow.state === "OPEN" || cardRow.state === "IN_PROGRESS")) {
      /*
       * A NOTE ON THE CARD ITSELF WHEN IT IS STILL OPEN, because the card's thread is where a
       * person looks for what was said about a piece of work. `steerFor` reads unacknowledged
       * notes, so a reply that lands mid-run reaches the very next stage — which is the behaviour
       * `services/instruction.ts` already promises for a note typed in the UI.
       */
      await env.WP_OS_DB.prepare(
        "INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)",
      )
        .bind(`wcn_${crypto.randomUUID()}`, cardRow.id, partner.firmUserId, keptWords(written), thread.firm_scope)
        .run();
      // The run that reads his note is already going or next: he hears when to expect it (partnerProgress.ts).
      if (cardRow.kind !== WEB_PROPERTY_CHANGE_KIND) await tellStarted(env, { cardId: cardRow.id, partnerEmail: partner.email, thread: thread.token, messageId: message.messageId ?? null });
    } else if (cardRow && partner && cardRow.kind === "PARTNER_MESSAGE") {
      /*
       * A REPLY TO A PARTNER MESSAGE IS FOR THE PARTNER WHO ASKED FOR IT (9 Oct 2026). Scooter
       * answering Porter's "Sequoia asked me to pass along a note" used to reach the closed-card door
       * below: a reply with no question in it was dropped with only a `work_steer` row nothing reads
       * for this kind, and a question became a firm-wide notification — never an email to Sequoia,
       * whose note it was. It now lands on the same card and is relayed to her, by email, once.
       */
      await relayPartnerMessageReply(env, cardRow, partner, written, thread);
    } else if (cardRow && partner) {
      /*
       * ── A REPLY ON A CARD NEITHER BLOCKED NOR OPEN — THE COMMON CASE, AND UNTIL NOW A SILENT
       * DROP (22 Sep 2026). By the time a partner reads and replies to a weekly deliverable, the
       * card has almost always finished: DONE, or CANCELLED (auto-resolved, dropped, or Addendum
       * 12's own auto-answer). Neither branch above ever claimed that shape, so a genuine QUESTION
       * riding alongside the steering — Scooter's "What's her email, do you have it?" next to his
       * "prefer a music background going forward" — went nowhere. The steering half is already
       * filed into `work_steer` above, unconditionally, regardless of card state; this is only the
       * missing other half.
       */
      const reworked =
        cardRow.state === "DONE" && REWORKABLE_AFTER_DONE.has(cardRow.kind ?? "")
          ? await reopenForRework(env, cardRow, partner, written, thread, wordsRead, deps.readWords ?? defaultReadReplyIntent)
          : false;
      if (!reworked) await handleReplyOnClosedCard(env, cardRow, partner, written, thread, message.emlKey, deps.answerQuestion, wordsRead);
    }
  }

  await appendEvent(env, {
    eventType: "work.steered_by_reply",
    actorType: "firm_user",
    actorId: partnerByEmail(authority.partnerAddress)?.firmUserId ?? "unknown",
    objectType: thread.object_type,
    objectId: thread.object_id,
    firmScope: thread.firm_scope,
    payload: {
      thread_token: thread.token,
      card_kind: kind,
      employee: thread.employee,
      // The written length and the quoted length, side by side: the one number that shows the split
      // did something. A reply where these are equal is one with no quote, not a failed split.
      written_chars: written.length,
      quoted_chars: split.quoted.length,
      said: written.slice(0, 400),
      answered_block: answered,
      // Where the whole reply is, quoted half included — the half a steer deliberately does not act
      // on and just as deliberately no longer throws away.
      stored: message.emlKey,
      // A new-subject email joined the partner's open website card instead of opening a new one (28 Sep 2026).
      ...(followUp ? { follow_up: true, follow_up_subject: followUp.subject.slice(0, 200) } : {}),
    },
  });

  return { steered: true, thread, written, reason: "", attempted: true, answered, attached, ...(linkTo ? { linkTo } : {}) };
}

/**
 * The notice kind the reply's thread was sent as — when the card is a website job waiting on its
 * PREVIEW and that notice was NOT the preview (PLAN, RECEIVED, a question). Null otherwise: the
 * reply is an answer to the question the card is asking now. Read from `work_card_notice.message_id`
 * (the thread token every notice records) and the card's own row; no state is duplicated here.
 */
export async function answersAnEarlierStage(env: Env, cardId: string, kind: string | null, token: string): Promise<string | null> {
  if (kind !== "WEB_PROPERTY_CHANGE") return null;
  const row = await env.WP_OS_DB.prepare(
    "SELECT check_state, publish_ready, preview_only, land_approved_at, forced_by, plan_approved_at FROM web_property_change WHERE work_card_id = ?1",
  )
    .bind(cardId)
    .first<{ check_state: string | null; publish_ready: number; preview_only: number; land_approved_at: string | null; forced_by: string | null; plan_approved_at: string | null }>();
  if (!row) return null;
  const atPreview = row.check_state === "GREEN" && (row.publish_ready === 0 || row.preview_only === 1) && !row.land_approved_at && !row.forced_by && Boolean(row.plan_approved_at);
  if (!atPreview) return null;
  // Only the stages BEFORE the preview are an earlier stage. A question or a "nothing new found"
  // sent while the preview waits is part of the preview conversation, and a reply to it answers the
  // preview.
  const notice = await env.WP_OS_DB.prepare("SELECT kind, cause, sent_at FROM work_card_notice WHERE message_id = ?1 ORDER BY sent_at DESC LIMIT 1").bind(token).first<{ kind: string; cause: string; sent_at: string }>();
  if (notice?.kind === "PREVIEW" && notice.cause.startsWith(PREVIEW_FYI_PREFIX)) return "earlier preview";
  if (!notice || !["RECEIVED", "PLAN"].includes(notice.kind)) return null;
  // A "filed as a note" notice sent while the preview waits tells them to reply and say it: that reply is about the preview.
  if (notice.kind === "RECEIVED" && (await isCopiedNotice(env, token))) {
    const preview = await env.WP_OS_DB.prepare("SELECT MAX(sent_at) AS at FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'PREVIEW'").bind(cardId).first<{ at: string | null }>();
    if (preview?.at && notice.sent_at >= preview.at) return null;
  }
  return notice.kind;
}

// ── "Redo it with these notes" on a finished deliverable (2 Nov 2026) ─────────────────────────────

/**
 * Deliverables whose runner can simply be run again on the same card, and that a partner reworks by
 * replying to the note. Walker's monthly Productions note is the case that found it: Scooter replied
 * "use these notes to construct a more tailored approach" with three targeting rules, and the reply
 * became a firm-wide "question after done" notice (his "1. Are national organisations…" reads as a
 * question opener) while the card stayed DONE. Nothing rebuilt the note; he waited for a revision the
 * system had no path to make. The weekly hire search is NOT here on purpose: its steer is read by
 * next week's card (`standingSteer`), and a re-run of last week's search is not what a reply asks.
 */
export const REWORKABLE_AFTER_DONE: ReadonlySet<string> = new Set(["PRODUCTIONS_MONTHLY", "PRODUCTIONS_CUSTOMERS", "PRODUCTIONS_PRESS"]);

/**
 * What the reader is told the words arrive on. A finished reworkable deliverable says so, and says
 * what CONTINUE means there (14 Nov 2026): Scooter's "ok this is great all around … what do we lead
 * with? case study or a vision?" on Walker's rebuilt November note was read as if nothing had been
 * built yet, came back CONTINUE ("agreement in any words is CONTINUE") and reopened the note he had
 * just praised for a full rebuild instead of answering his question.
 */
function replyWhere(card: { title: string; kind: string | null; state: string }): string {
  if (card.state === "DONE" && REWORKABLE_AFTER_DONE.has(card.kind ?? "")) {
    return (
      `a reply to a note that is already finished and was emailed to them: "${card.title.slice(0, 120)}" (${card.kind}, DONE). ` +
      "For this note, CONTINUE means they want the note itself redone or revised with changes. " +
      "If they are happy with it (praise, agreement, comments or context on the items in it, or what they plan to do with it) and ask something, that is QUESTION; with nothing asked, NOTHING"
    );
  }
  if (card.kind === WEB_PROPERTY_CHANGE_KIND && ["DONE", "CANCELLED"].includes(card.state)) {
    return (
      `a reply on a website job that is already closed: "${card.title.slice(0, 120)}" (${card.kind}, ${card.state}). ` +
      "Nothing is being built on it any more: any change or new build it asks for, on that site or another, is a new BUILD"
    );
  }
  return `a reply on a card that is not a build: "${card.title.slice(0, 120)}" (${card.kind ?? "general work"}, ${card.state})`;
}

/**
 * A reply that asks for the deliverable to be redone puts the card back in the sweep with the
 * partner's words as an unacknowledged note — exactly what `steerFor` reads on the next run — so the
 * same employee rebuilds the deliverable and the revised note is the answer. The decision is the
 * one plain-words reader's own INTENT (read once, above, told the note is finished): CONTINUE or FIX
 * rebuilds; a QUESTION, NOTHING or STOP leaves the card done and takes the existing door, where a
 * question is answered by the card's owner. A reader that could not run carries the words on as a
 * rework (the bias toward acting). Returns true when the card was reopened.
 */
async function reopenForRework(
  env: Env,
  card: ClosedCardRow & { state: string },
  partner: Partner,
  written: string,
  thread: EmailThreadRow,
  already: ReplyIntent | null,
  reader: ReplyIntentReader,
): Promise<boolean> {
  const read = already ?? (await readReplyIntent(env, { cardId: card.id, firmScope: card.firm_scope, text: written, from: partner.email, where: replyWhere(card) }, reader));
  if (read.kind !== "CONTINUE" || read.nothing) return false;
  const verdict = { reason: read.reason, aiRunId: read.aiRunId };
  await env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(`wcn_${crypto.randomUUID()}`, card.id, partner.firmUserId, keptWords(`${partner.firstName} replied to the finished note asking for it to be redone: ${written}`), card.firm_scope)
    .run();
  const reopened = await env.WP_OS_DB.prepare(
    "UPDATE work_card SET state = 'OPEN', work_attempts = 0, lease_until = NULL, work_last_failure = NULL, next_action = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1 AND state = 'DONE'",
  )
    .bind(card.id, `Rebuild the note with ${partner.firstName}'s reply applied and email the revised version once.`)
    .run();
  await appendEvent(env, {
    eventType: "work_card.reopened_for_rework",
    actorType: "firm_user",
    actorId: partner.firmUserId,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { reason: verdict.reason, ai_run_id: verdict.aiRunId, thread_token: thread.token, reopened: (reopened.meta?.changes ?? 0) > 0 },
  });
  return true;
}

// ── A reply lands on a card that is neither BLOCKED nor OPEN/IN_PROGRESS (22 Sep 2026) ──────────

interface ClosedCardRow {
  id: string;
  title: string;
  kind: string | null;
  requested_by_email: string | null;
  preview_first: number | null;
  preview_owner_id: string | null;
  assigned_from_card_id: string | null;
  firm_scope: string;
}

/** The reply's message, the asks already read from it and its files move from the card it answered to the one that works it. */
async function followToCard(env: Env, message: { emlKey: string | null; messageId?: string | null }, from: string, to: string): Promise<void> {
  const moved = await env.WP_OS_DB.prepare(
    "UPDATE inbound_message SET work_card_id = ?1 WHERE work_card_id = ?2 AND ((?3 IS NOT NULL AND r2_key = ?3) OR (?4 IS NOT NULL AND message_id = ?4)) RETURNING id",
  )
    .bind(to, from, message.emlKey ?? null, message.messageId ?? null)
    .all<{ id: string }>();
  for (const m of moved.results ?? []) {
    await env.WP_OS_DB.prepare("UPDATE partner_ask SET work_card_id = ?1 WHERE inbound_message_id = ?2 AND work_card_id = ?3").bind(to, m.id, from).run();
  }
  if (message.emlKey) {
    await env.WP_OS_DB.prepare("UPDATE request_attachment SET work_card_id = ?1 WHERE work_card_id = ?2 AND eml_key = ?3").bind(to, from, message.emlKey).run();
  }
}

/**
 * Open the chief's new session for a reply on its finished note and say so to the writer. The new card's id, or null
 * when it could not be opened: then the words are kept on the finished card and both partners are told, never nothing.
 */
async function replyBecomesWork(
  env: Env,
  message: { emlKey: string | null; messageId?: string | null },
  card: ClosedCardRow & { owner_id: string | null },
  partner: Partner,
  written: string,
  thread: EmailThreadRow,
): Promise<string | null> {
  const note = (body: string) => env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(`wcn_${crypto.randomUUID()}`, card.id, partner.firmUserId, body, card.firm_scope)
    .run();
  const messageKey = message.messageId ?? message.emlKey ?? `${thread.token}:${written}`;
  try {
    const { openReplySession } = await import("./partnerSession");
    const out = await openReplySession(env, { from: card, words: written, partner, thread: thread.token, messageKey });
    if (!out) return null;
    await followToCard(env, message, card.id, out.card);
    if (!out.joined) {
      await note(`[REPLY AFTER DONE] ${partner.firstName}'s reply is being worked on card ${out.card}.`);
      await tellStarted(env, { cardId: out.card, partnerEmail: partner.email, thread: thread.token, messageId: message.messageId ?? null });
    }
    return out.card;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    await note(keptWords(`[REPLY AFTER DONE — could not open a session: ${why.slice(0, 200)}] ${written}`));
    await notifyPartners(env, {
      kind: "MEETING",
      severity: "WARNING",
      title: `A reply on "${card.title.slice(0, 60)}" could not become work`,
      body: `${partner.fullName} replied to a finished note and no new session could open (${why.slice(0, 160)}). The words are on the card: "${written.slice(0, 300)}"`,
      objectType: "work_card",
      objectId: card.id,
      dedupeKey: `work_card:${card.id}:reply_not_opened:${messageKey.slice(0, 200)}`,
      firmScope: card.firm_scope,
    });
    return null;
  }
}

/**
 * THE MISSING THIRD DOOR. `steerFromReply`'s two existing branches assume the card is still being
 * worked — answering a block, or leaving a note for the loop to read on its next step. A DONE (or
 * CANCELLED) card has no next step; nothing ever reads a note left on it, and nothing was ever
 * surfaced instead. This is that surfacing, scoped narrowly to the one thing that actually needs
 * it: a REAL QUESTION in the reply, never the steering instruction alone (that already reached
 * `work_steer`, above, unconditionally, and needs nothing more done with it here).
 */
async function handleReplyOnClosedCard(
  env: Env,
  card: ClosedCardRow,
  partner: Partner,
  written: string,
  thread: EmailThreadRow,
  emlKey: string | null,
  answerQuestion: QuestionAnswerer | undefined,
  wordsRead: ReplyIntent | null = null,
): Promise<void> {
  /*
   * EVERY PARTNER EMAIL GETS ONE EMAIL BACK (owner's ruling, 16 Nov 2026). Scooter's "New build for the Top Barz
   * site" came back on the thread of a CANCELLED October card: it was filed as a note and a notice, and he heard
   * nothing. A reply here that asks for work (the reader said BUILD, yet no build opened above) or asks a question
   * nobody can answer from the finished job now always reaches him: what happened and what to do next.
   */
  const askedForBuild = wordsRead?.source === "MODEL" && wordsRead.door === "BUILD" && wordsRead.kind !== "STOP";
  if (askedForBuild) {
    const out = await tellPartnerAboutClosedCard(env, card, partner, thread, "build");
    // Held for the Notifications page is not an email: only a note that left counts as telling them.
    const told = out.sent && !out.held;
    const how = told ? "partner told" : out.held ? "not emailed: the note to the partner is on the Notifications page" : "the note to the partner did NOT go";
    await env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(`wcn_${crypto.randomUUID()}`, card.id, partner.firmUserId, keptWords(`[NEW REQUEST AFTER DONE — no build opened; ${how}] ${written}`), card.firm_scope)
      .run();
    await notifyPartners(env, {
      kind: "MEETING",
      severity: "WARNING",
      title: `A new request arrived on "${card.title.slice(0, 60)}", which is already closed`,
      body: `${partner.fullName} asked for new work on a finished card and no build could open from it: "${written.slice(0, 300)}". ${told ? "He has been told to send it as a new email." : "No email has told them to send it as a new email."}`,
      objectType: "work_card",
      objectId: card.id,
      dedupeKey: `work_card:${card.id}:request_after_done:${emlKey ?? thread.token}`,
      firmScope: card.firm_scope,
    });
    return;
  }
  // A model's reading decides whether a question was asked; the written-words check is only for a reply no model read.
  const hasQuestion = wordsRead?.source === "MODEL"
    ? !wordsRead.nothing && (wordsRead.kind === "QUESTION" || Boolean(wordsRead.question))
    : containsGenuineQuestion(written);
  if (!hasQuestion) return; // pure steering — filed to work_steer above, by design.

  /*
   * ANSWER IT FROM WHAT THE FIRM ACTUALLY HAS, THE SAME WAY A LIVE CARD'S QUESTION IS TRIED FIRST
   * (Addendum 12, `services/questionRouting.ts`). Reused rather than duplicated: `answerQuestionForCard`
   * already carries the "whoever owns this kind tries first, biased hard toward NOT confident,
   * never guesses" discipline this brief asks for — the exact posture a candidate's contact email
   * needs (only a verified source counts, and "I don't know" beats a scraped guess). It looks up
   * the card's KIND against `shared/work/kindHosts.ts`; a kind with no registered owner (most of
   * them, today — `PRODUCTIONS_HIRE_SEARCH` among them) always comes back not confident, which is
   * the correct, safe default until that registry grows. THIS IS THE PLUG-IN SEAM: when Addendum
   * 12's registry grows to cover more kinds, or gains a real grounded lookup against the card's own
   * stored data (a candidate search's actual results, not just a persona's say-so), this call needs
   * no change — the mechanism it reuses gets better underneath it.
   */
  /*
   * WHAT THE CARD SENT IS PART OF THE QUESTION (14 Nov 2026). Scooter asked Walker, about the leads in
   * the note Walker had just sent him, "what do we lead with? case study or a vision?" Walker was
   * asked without the note, could not stand behind any answer, and the question went to a notice
   * instead of back to Scooter. The finished card's own note is now the facts the owner answers from:
   * its END, because a reworked card's record keeps every version and the newest is last.
   */
  const sentNote = await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE id = ?1").bind(card.id).first<{ description: string | null }>();
  const facts = sentNote?.description?.trim() ? [`The note this card sent the partner, which the question is about (the card's record, newest version last):\n${sentNote.description.trim().slice(-8000)}`] : undefined;
  const routed = await answerQuestionForCard(
    env,
    { cardId: card.id, firmScope: card.firm_scope, kind: card.kind, cardTitle: card.title, question: written, partnerName: partner.fullName, ...(facts ? { facts } : {}) },
    answerQuestion,
  );

  const dedupeKey = `work_card:${card.id}:question_after_done:${emlKey ?? thread.token}`;

  if (routed.confident && routed.answer && routed.employeeName) {
    const sent = await sendClosedCardAnswer(env, card, partner.email, written, routed, thread);
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)",
    )
      .bind(
        `wcn_${crypto.randomUUID()}`,
        card.id,
        partner.firmUserId,
        `${answeredNoteLead(routed.employeeName, sent)}: "${routed.answer}"`.slice(0, 4000),
        card.firm_scope,
      )
      .run();
    await appendEvent(env, {
      eventType: "work_card.question_after_done_answered",
      actorType: "ai_employee",
      actorId: routed.employeeId ?? "unknown",
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { employee: routed.employeeName, reason: routed.reason, ai_run_id: routed.aiRunId, sent: sent.sent, sent_reason: sent.reason, thread_token: thread.token },
    });
    return;
  }

  /*
   * NOT CONFIDENTLY ANSWERABLE — SURFACED, NEVER SILENT, AND NEVER DISGUISED AS A LIVE BLOCK. The
   * card stays exactly as done (or cancelled) as it was; nothing here reopens it or touches its
   * state, because a question arriving after the fact is not the same thing as work still being
   * done — conflating the two would make a finished deliverable look unfinished on Record. Two
   * durable, human-visible traces instead: a distinctly labelled note on the card's own thread (for
   * whoever opens it later) and a firm-wide notification (for whoever is meant to see it now).
   */
  await env.WP_OS_DB.prepare(
    "INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)",
  )
    .bind(
      `wcn_${crypto.randomUUID()}`,
      card.id,
      partner.firmUserId,
      keptWords(`[QUESTION AFTER DONE — needs a reply from you] ${written}`),
      card.firm_scope,
    )
    .run();
  await tellPartnerAboutClosedCard(env, card, partner, thread, "question");
  await notifyPartners(env, {
    kind: "MEETING",
    severity: "INFO",
    title: `A question arrived after "${card.title.slice(0, 60)}" was already done`,
    body:
      `${partner.fullName} replied to a finished card with something that reads like a question` +
      `${routed.employeeName ? ` — ${routed.employeeName} tried to answer it and was not confident (${routed.reason})` : ""}: "${written.slice(0, 300)}". ` +
      "This card is already DONE and stays that way; it will not reopen on its own. Reply to them directly, or open the card and answer it there.",
    objectType: "work_card",
    objectId: card.id,
    dedupeKey,
    firmScope: card.firm_scope,
  });
  await appendEvent(env, {
    eventType: "work_card.question_after_done_escalated",
    actorType: "system",
    actorId: routed.employeeId ?? "email_thread",
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { tried_employee: routed.employeeName, reason: routed.reason, ai_run_id: routed.aiRunId, thread_token: thread.token },
  });
}

/**
 * THE ONE EMAIL BACK FOR A REPLY ON A FINISHED CARD THAT NOTHING COULD ACT ON (16 Nov 2026). Plain words: what
 * happened, and the one thing to do. A new email to the OS mailbox is the door that always opens a job.
 */
async function tellPartnerAboutClosedCard(env: Env, card: ClosedCardRow, partner: Partner, thread: EmailThreadRow, why: "build" | "question"): Promise<{ sent: boolean; held?: true }> {
  const job = card.title.replace(/^Change [^:]+:\s*/, "").replace(/^"|"$/g, "").slice(0, 70);
  const line =
    why === "build"
      ? `Your email came in as a reply to an older job ("${job}") that is already closed, so nothing started from it. To start it, send the same message as a new email to os@joinwestpeek.com (not a reply), and ${chiefOfStaffFor(partner.fullName)} will read it and get it to the right person. Sequoia has a copy too.`
      : `Your email came in as a reply to an older job ("${job}") that is already closed, and we could not answer it from that job, so Sequoia has it and will reply. If it is a new request, send it as a new email to os@joinwestpeek.com (not a reply) and it will start right away.`;
  return (await import("./handOff")).tellPartner(env, { kind: "request_unplaced", cardId: card.id, to: partner, label: why === "build" ? "Not started yet" : "One question", line, subjectTail: why === "build" ? "send as a new email" : "with Sequoia", onThread: thread.token });
}

/** The marker a relayed partner-message reply carries on its card; the dedupe reads it. */
export const PARTNER_MESSAGE_REPLY_NOTE_PREFIX = "[REPLY TO THE MESSAGE] ";

/**
 * A REPLY TO A PARTNER MESSAGE, RELAYED TO THE PARTNER WHO ASKED FOR IT (owner, 9 Oct 2026).
 *
 * WHAT MUST BE TRUE: the reply lands on the SAME card (a note and a line on its trail — never a new
 * card), and the partner who asked for the message (`requested_by_email`; the other partner when the
 * card names nobody) gets it by email, ONCE — the same reply processed twice is one email. The card
 * stays as it was: re-opening a PARTNER_MESSAGE would put it back in the sweep and send the original
 * message again. A reply from the very partner who asked is kept on the card and not emailed back to
 * her. The relay goes through `sendOrPreview` with `cardAsked: false` — her words are relayed as
 * written, nothing is composed, so there is nothing for a preview to check — and it starts its own
 * thread on this card, so an answer to the relay lands here too.
 */
async function relayPartnerMessageReply(
  env: Env,
  card: ClosedCardRow & { state: string },
  replier: Partner,
  written: string,
  thread: EmailThreadRow,
): Promise<{ relayed: boolean; to: string | null; reason: string }> {
  // The partner who asked for the note; a card naming nobody relays to the other Managing Partner.
  const asked = partnerByEmail(card.requested_by_email ?? null);
  const relayTo = asked ? (asked.email !== replier.email ? asked : null) : (PARTNERS.find((p) => p.email !== replier.email) ?? null);
  const body = keptWords(`${PARTNER_MESSAGE_REPLY_NOTE_PREFIX}${replier.firstName} replied: ${written}`);
  const seen = await env.WP_OS_DB.prepare("SELECT 1 AS one FROM work_card_note WHERE work_card_id = ?1 AND body = ?2 LIMIT 1")
    .bind(card.id, body)
    .first<{ one: number }>();
  if (seen) return { relayed: false, to: relayTo?.email ?? null, reason: "this reply was already relayed" };
  await env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(`wcn_${crypto.randomUUID()}`, card.id, replier.firmUserId, body, card.firm_scope)
    .run();

  let outcome: { sent: boolean; reason: string } = { sent: false, reason: relayTo ? "" : "the reply came from the partner who asked for the message; kept on the card" };
  if (relayTo) {
    const owner = await env.WP_OS_DB.prepare("SELECT e.id, e.name FROM work_card c JOIN ai_employee e ON e.id = c.owner_id WHERE c.id = ?1")
      .bind(card.id)
      .first<{ id: string; name: string }>();
    const employee = owner?.name ?? thread.employee ?? "Porter";
    const what = `${replier.firstName} replied to your note`;
    const lines = written.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const out = await sendOrPreview(env, {
      kind: "partner_message",
      to: relayTo.email,
      email: {
        employee,
        what,
        tldr: `${replier.firstName} replied to the note I sent for you, in these words:`,
        sections: [
          { label: `What ${replier.firstName} wrote`, bullets: lines.length ? lines.slice(0, 6).map((l) => l.slice(0, 300)) : [written.slice(0, 300)] },
          { label: "The note it answers", bullets: [card.title.slice(0, 200)] },
        ],
        details: lines.length > 6 ? written : null,
      },
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      actorId: owner?.id ?? undefined,
      cardKind: card.kind ?? undefined,
      workCardId: card.id,
      cardAsked: false,
      tickedByFirmUserId: card.preview_owner_id ?? null,
      requestedByEmail: relayTo.email,
      what,
    });
    outcome = { sent: out.sent, reason: out.reason };
  }
  await env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1")
    .bind(
      card.id,
      relayTo
        ? outcome.sent
          ? `${replier.firstName} replied to this message; relayed to ${relayTo.firstName} by email.`
          : `${replier.firstName} replied to this message; NOT emailed to ${relayTo.firstName}: ${outcome.reason}.`
        : `${replier.firstName} replied to this message; kept here (it came from the partner who asked for it).`,
    )
    .run();
  await appendEvent(env, {
    eventType: "work_card.partner_message_reply_relayed",
    actorType: "firm_user",
    actorId: replier.firmUserId,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { thread_token: thread.token, relayed_to: relayTo?.email ?? null, sent: outcome.sent, reason: outcome.reason, state: card.state },
  });
  return { relayed: outcome.sent, to: relayTo?.email ?? null, reason: outcome.reason };
}

/**
 * THE ANSWER REACHES THE PARTNER THE SAME WAY ANY FINISHED WORK DOES — the identical "show me
 * first" gate `webPropertyChange.ts`'s own `sendQuestionAnswer` (Addendum 12) uses for a live
 * card's confident answer, applied here to a card that had already finished. No exception carved
 * out for it: it is a partner-facing email with real content, so it goes through `sendOrPreview`,
 * gated by the card's own preview tick OR'd with Addendum 8's firm-wide "preview every partner
 * email" dial (0228) — whichever asks for a look decides, and the requester is never made her own
 * approver (`tickedByFirmUserId` falls back to `PREVIEW_PARTNER`, never to the recipient).
 */
async function sendClosedCardAnswer(
  env: Env,
  card: ClosedCardRow,
  to: string,
  askedText: string,
  routed: QuestionAnswerResult,
  thread: EmailThreadRow,
): Promise<{ sent: boolean; held?: boolean; previewed?: boolean; reason: string }> {
  if (!routed.employeeName || !routed.answer) return { sent: false, reason: "nothing to send" };

  const routedBy = await routedByFor(env, card.assigned_from_card_id, routed.employeeName);
  const cardOwnTick = card.preview_first === 1 ? true : card.preview_first === 0 ? false : null;
  const cardAsked = (await previewAllPartnerEmailsIsOn(env)) ? true : cardOwnTick;
  const tickedByFirmUserId = card.preview_owner_id ?? PREVIEW_PARTNER.firmUserId;
  const what = `answered — ${card.title.slice(0, 60)}`;

  const out = await sendOrPreview(env, {
    kind: "request_result",
    to,
    email: {
      employee: routed.employeeName,
      what,
      tldr: routed.answer.slice(0, 300),
      sections: [
        { label: "What you asked", bullets: [askedText.replace(/\s+/g, " ").trim().slice(0, 300) || card.title] },
        { label: "Where things stand", bullets: [`"${card.title.slice(0, 80)}" is already done — this answers your question, nothing more was reopened.`] },
      ],
      details: routed.answer,
      routedBy,
    },
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    actorId: routed.employeeId ?? undefined,
    cardKind: card.kind ?? undefined,
    workCardId: card.id,
    cardAsked: cardAsked,
    tickedByFirmUserId,
    requestedByEmail: to,
    what,
    replyOnThread: thread.token,
  });
  return { sent: out.sent, held: out.held === true, previewed: out.previewed, reason: out.reason };
}

/** How the card's note opens: "replied" only when an email left (held for the Notifications page is not an email). */
function answeredNoteLead(employee: string, out: { sent: boolean; held?: boolean; previewed?: boolean; reason: string }): string {
  if (out.held) return `[Answer after DONE, not emailed] ${employee} answered; it is on the Notifications page`;
  if (out.sent) return `[Answered after DONE] ${employee} replied directly, without reaching you again`;
  if (out.previewed) return `[Answer after DONE, not sent yet] ${employee} answered; it is waiting for approval`;
  return `[Answer after DONE, NOT sent] ${employee} answered, but no email went (${out.reason})`;
}

// ── The standing steer a recurring duty reads before it runs ──────────────────────────────────

/**
 * What the partners have said about this kind of work, oldest first, as instruction pieces.
 *
 * OLDEST FIRST because the interpretation prompt asks the model to let a LATER instruction win
 * where two conflict, and `gatherInstruction` relies on that ordering for the same reason.
 *
 * BOUNDED AT TEN. A duty that has run for a year should not send a year of asides to a model on
 * every run — the cost is real and the older ones have almost always been superseded. Ten is the
 * most recent conversation, which is what "what has he told me lately" means.
 */
export async function standingSteer(
  env: Env,
  cardKind: string,
  firmScope = "west-peek",
  limit = 10,
): Promise<InstructionPiece[]> {
  const rows = (
    await env.WP_OS_DB.prepare(
      `SELECT body, said_by, created_at FROM work_steer
        WHERE card_kind = ?1 AND firm_scope = ?2 AND ${NOT_A_COPIED_STEER}
        ORDER BY created_at DESC LIMIT ?3`,
    )
      .bind(cardKind, firmScope, limit)
      .all<{ body: string; said_by: string; created_at: string }>()
  ).results ?? [];
  /*
   * THE SAME REPLY ONCE (14 Nov 2026, wc_bd8b68cb). One reply of Scooter's was filed four times (re-delivered mail), and
   * each copy rode to the interpreter: a third of a 12,700-character prompt was repeats, and the seat that reads it ran
   * past the router's wait three times in a row. The newest copy of each body is kept.
   */
  const seen = new Set<string>();
  return rows
    // His own words (a reply filed before 15 Nov may still carry quoted history), each once.
    .map((r) => ({ ...r, body: partnersOwnWords(r.body) || r.body.trim() }))
    .filter((r) => { const k = r.body; if (seen.has(k)) return false; seen.add(k); return true; })
    .reverse()
    .map((r) => ({
      source: "NOTE" as const,
      text: r.body,
      who: `${partnerByEmail(r.said_by)?.fullName ?? r.said_by} (replied ${r.created_at.slice(0, 10)})`,
    }));
}
