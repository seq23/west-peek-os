/**
 * A PARTNER'S YES AT THE INFO MAILBOX IS ANSWERED (27 Dec 2026). Only os@ and the OS's own pages approve: the approval
 * readers ask for Cloudflare's verdict, which a message fetched from the info mailbox never carries. That refusal is
 * unchanged; the message is worked as ordinary mail. This only tells the partner, once, that the yes was not counted.
 *
 * NOTHING HERE APPROVES, DECIDES OR CHANGES WORK. It reads. It sends only when the sender is an authenticated partner
 * (the door's own `mailAuthority`), their own words are a plain yes, and that yes answers something still waiting that
 * the same words at os@ would have approved: a blocked card's question, an open deck preview, a brand-reply email or a
 * Room packet. No model is asked, so a yes said at length is missed rather than guessed at.
 */
import { BRAND_REPLY_REF_RE } from "../../shared/tlc/brandReply";
import { TLC_OWNER } from "../../shared/tlc/learningClub";
import { isApproval } from "../../shared/deck/preview";
import { newTextOf, quotedPacketTokens, readReply } from "../../shared/events/packetDecisionToken";
import { addressIn, mailAuthority } from "../../shared/intake/partnerAuthority";
import { INTAKE_MAILBOX } from "../../shared/intake/emailTriggers";
import { partnersOwnWords, writtenAndQuoted } from "../../shared/intake/replyBody";
import { partnerByEmail } from "../../shared/registry/partners";
import { opensWithApproval, readApprovalReply } from "../../shared/work/approvalReply";
import { isTakenOver } from "../../shared/work/takeover";
import { decodeHeader, readMail } from "../effects/mail";
import type { Env } from "../env";
import { claimEvent } from "../events";
import { operatingStopped } from "./chiefControls";
import { answersAnEarlierStage, replyThreadFromHeaders, YES_NOTICE_OBJECT } from "./emailThread";
import { sendOrPreview } from "./previewApproval";
import { approvalCopies, approverAddress, currentRef } from "./tlcBrandReply";

/** The claim: written before the send, so one inbound message gets at most one notice however often it is read. */
export const YES_NOT_COUNTED_EVENT = "inbound_email.yes_not_counted";
export const YES_NOT_COUNTED_SUBJECT = "Porter: your yes was not counted";
export const YES_NOT_COUNTED_LINE = `Your yes sent to the info mailbox was not counted: email ${INTAKE_MAILBOX}, as a reply to the original approval email.`;
/** A yes is a short email; anything bigger is not parsed a second time for this. */
const MAX_RAW = 5 * 1024 * 1024;

const plainYes = (words: string): boolean => {
  const kind = readApprovalReply(words).kind;
  return kind === "APPROVED" || kind === "FORCED" || kind === "PUBLISH" || opensWithApproval(words) || isApproval(words)
    || /^approved? all[.!]*\s*(?:\n|$)/i.test(words.trim());
};

/** What the same yes would have approved at os@, or null. Reads only. */
async function waitingOnIt(env: Env, input: { headers: Headers; from: string; subject: string; body: string; words: string }): Promise<string | null> {
  const { headers, from, subject, body, words } = input;
  const yes = plainYes(words);

  const refs = [...`${body}\n${subject}`.matchAll(new RegExp(BRAND_REPLY_REF_RE.source, "g"))].map((m) => m[0]);
  const ref = yes && refs.length ? await currentRef(env, refs) : null;
  if (ref) {
    const notice = await env.WP_OS_DB.prepare("SELECT sent_to, approvers_json FROM tlc_brand_reply_notice WHERE ref = ?1").bind(ref).first<{ sent_to: string | null; approvers_json: string | null }>();
    const waiting = await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_brand_reply WHERE notice_ref = ?1 AND state = 'NOTIFIED'").bind(ref).first();
    if (notice && waiting) {
      // Who may answer that email, as `applyBrandReplyApproval` decides it.
      const hers = [await approverAddress(env), TLC_OWNER.email.toLowerCase(), (notice.sent_to ?? "").toLowerCase()];
      const needed: string[] = JSON.parse(notice.approvers_json ?? "[]");
      const copied = (await approvalCopies(env)).cc.filter((a) => needed.includes(partnerByEmail(a)!.firmUserId));
      if (hers.includes(from) || copied.includes(from)) return `brand_reply:${ref}`;
    }
  }

  const tagged = readReply(body);
  const quoted = quotedPacketTokens(body);
  const token = tagged.decision === "APPROVED" ? tagged.token : !tagged.decision && !tagged.unsure && yes && quoted.length === 1 ? quoted[0]! : null;
  if (token) {
    const row = await env.WP_OS_DB.prepare(
      `SELECT t.packet_id FROM evt_packet_decision_token t JOIN evt_room_packet p ON p.id = t.packet_id
        WHERE t.token = ?1 AND t.used_at IS NULL AND t.expires_at > ?2 AND p.status = 'PROPOSED'`,
    ).bind(token, new Date().toISOString()).first<{ packet_id: string }>();
    if (row) return `room_packet:${row.packet_id}`;
  }

  if (!yes) return null;
  const thread = await replyThreadFromHeaders(env, { fromHeader: headers.get("from"), subject, inReplyTo: headers.get("in-reply-to"), references: headers.get("references") });
  if (thread?.object_type === "deck_preview") {
    const open = isApproval(words) && (await env.WP_OS_DB.prepare("SELECT 1 FROM deck_preview WHERE id = ?1 AND state = 'OPEN'").bind(thread.object_id).first());
    return open ? `deck_preview:${thread.object_id}` : null;
  }
  if (thread?.object_type !== "work_card") return null;
  // A card waiting on a person's word. A technical stop is not an approval.
  const card = await env.WP_OS_DB.prepare(
    "SELECT kind, held_reason FROM work_card WHERE id = ?1 AND state = 'BLOCKED' AND block_reason IN ('a_question_for_you','permission_to_open_a_page')",
  ).bind(thread.object_id).first<{ kind: string | null; held_reason: string | null }>();
  if (!card || isTakenOver(card.held_reason)) return null;
  // A yes on an earlier stage's email never approves the preview, at os@ either.
  if (await answersAnEarlierStage(env, thread.object_id, card.kind, thread.token)) return null;
  return `work_card:${thread.object_id}`;
}

/** Called by the info mailbox's sweep, after the message has been worked as ordinary mail. */
export async function tellPartnerYesNotCounted(env: Env, input: { headers: Headers; raw: string; own: string }): Promise<"sent" | "not_sent" | "nothing"> {
  const { headers, raw, own } = input;
  if (raw.length > MAX_RAW) return "nothing";
  // The door's own check of who sent it. Nobody else is ever written to.
  const authority = mailAuthority({ fromHeader: headers.get("from"), authenticationResults: headers.get("authentication-results"), fromFirmMailbox: true });
  const partner = authority.isAssignment ? authority.partnerAddress : null;
  if (!partner || addressIn(headers.get("from")) !== partner) return "nothing";
  const auto = (headers.get("auto-submitted") ?? "").trim();
  if ((auto && !/^no$/i.test(auto)) || headers.has("x-autoreply") || headers.has("x-autorespond") || /\b(?:bulk|list|junk|auto_reply)\b/i.test(headers.get("precedence") ?? "")) return "nothing";
  // Sent to os@ as well: that copy is the one that counts.
  if (`${headers.get("to") ?? ""} ${headers.get("cc") ?? ""}`.toLowerCase().includes(INTAKE_MAILBOX)) return "nothing";
  const key = (headers.get("message-id") ?? "").trim().replace(/^<|>$/g, "").trim().slice(0, 998);
  if (!key) return "nothing";
  // A blind copy to os@ leaves no header: the row the os@ delivery stored says so.
  const stored = await env.WP_OS_DB.prepare("SELECT to_address FROM inbound_message WHERE message_id = ?1").bind(key).first<{ to_address: string }>();
  if (stored && stored.to_address.toLowerCase() !== own.toLowerCase()) return "nothing";
  const mail = await readMail(raw);
  if (mail.problem) return "nothing";
  const subject = decodeHeader(headers.get("subject") ?? "");
  const split = writtenAndQuoted(`\r\n\r\n${mail.text}`, { inReplyTo: headers.get("in-reply-to"), references: headers.get("references"), subject });
  const words = (split.applied ? partnersOwnWords(split.written) : split.written).trim() || newTextOf(mail.text).trim();
  if (!words) return "nothing";
  const waiting = await waitingOnIt(env, { headers, from: partner.toLowerCase(), subject, body: mail.text, words });
  if (!waiting || (await operatingStopped(env))) return "nothing";

  const actor = { objectType: YES_NOTICE_OBJECT, objectId: key, firmScope: "west-peek" };
  // The id is the message's own, so two sweeps reading it at once cannot both claim it.
  const won = await claimEvent(env, `evt_claim_yes_not_counted_${key}`, { eventType: YES_NOT_COUNTED_EVENT, actorType: "system", actorId: "inbound_email", ...actor, payload: { to: partner, waiting } });
  if (!won) return "nothing";
  const text = YES_NOT_COUNTED_LINE;
  const out = await sendOrPreview(env, {
    kind: "request_unplaced",
    to: partner,
    // No card asked for this, so nobody ticked "Show me first?".
    cardAsked: null,
    ...actor,
    actorId: "inbound_email",
    events: { sent: "inbound_email.yes_not_counted_emailed", notSent: "inbound_email.yes_not_counted_not_emailed" },
    email: { employee: "Porter", what: "your yes was not counted", tldr: text, sections: [], laidOut: { subject: YES_NOT_COUNTED_SUBJECT, text, html: `<p>${text}</p>` } },
  });
  if (!out.sent) console.error("the yes-not-counted notice did not go", out.reason);
  return out.sent ? "sent" : "not_sent";
}
