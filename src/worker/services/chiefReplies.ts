/*
 * WREN AND WALKER ANSWER MAIL AND INVITES ON DEMAND (17 Dec 2026). The owner's words: "Build both"; "what about send
 * auto no tap - sometimes i might get comfortable with her and not want the extra step"; "and walker needs this too for
 * scooter"; "hurry just do it and merge and deploy".
 *
 *   reply      a reply in the partner's OWN mailbox, on the thread of a message already there, never a new thread.
 *              The recipients come from that message (its Reply-To or From; reply-all adds its To and Cc), never from
 *              the chief's words. Each reply waits for one tap by the mailbox's partner, unless the partner switched
 *              auto-send on for this chief on the chief's page. Even then three things still wait for a tap:
 *                - anything about an LP or a brokerage (the chief's own reading first, then the committed-LP list
 *                  and a word list as the fallback; an unreadable LP list counts as yes), and that tap is the
 *                  owner's: LP and brokerage mail needs her yes (her ruling, 17 Dec 2026);
 *                - a first email to someone the mailbox has never written to: the draft is shown first;
 *                - a turn outside a partner request or the watch they enabled.
 *   rsvp       accept, decline or say maybe to an invite on the partner's own calendar, on their ask.
 *   sent list  every reply that went, in a short end-of-day note to its partner (job `chief_sent_today`).
 *
 * Walker acts only on Scooter's own asks (the caller binds each action to Scooter's message).
 *
 *   reminders  "we should also make it so that scooter or I can tell them to stop reminders and they just stop" (the
 *              owner, 17 Dec 2026). The `reminders_off` switch stops a chief's chases, reminders, daily session, looks and
 *              own recurring notes to its partner. The chief sets it itself the moment its partner or the owner says
 *              stop, by email or on its page; only its own partner can turn reminders back on. Walker's starts off.
 */
import { z } from "zod";
import { addressParser } from "postal-mime";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { CHIEF_NAME, type Chief } from "../../shared/work/supervision";
import { PARTNERS } from "../../shared/registry/partners";
import { committedLpNamedIn } from "../../shared/ai/contentClass";
import { committedLps } from "../ai/committedLps";
import { SCOOTER_HOLD, needsScooter } from "./agentMailGate";
import { type GateKind, type OutboundGate, kindApproved, readOutbound, recordGate, replyGateStatement, unapprovedLine } from "./outboundGate";
import { CHIEF_GATE_POLICY } from "../../shared/chiefs/gatePolicy";
import { chiefCalendarEventRequest, chiefMailboxRequest } from "../effects/chiefGoogleWorkspace";
import { executeChiefReply, executeChiefRsvp } from "../effects/executor";
import type { Env } from "../env";
import { appendEvent } from "../events";
import { HOME_FIRM_SCOPE } from "./authorize";
import { NEEDS_BOTH } from "./bothPartners";
import { SPONSOR_LANE_ONLY, WHY_SPONSOR_ONLY } from "./sponsorMailGate";
import { chiefAccountGate, chiefGoogleAccess } from "./chiefAccounts";
import { requestChiefApproval } from "./chiefApprovals";
import { sendOrPreview } from "./previewApproval";
import { notifyQuietly } from "./notifications";
import { hasAskedToStop } from "./outsideStop";
import { outsideBody } from "./outsideFooter";
import { claimOutsideOnce, releaseOutsideOnce, wordsKey } from "./outsideOnce";
import { footerAtSend } from "./outsideFooter";
import { aiMemberLine } from "../../shared/email/aiLine";

const OWNER = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;
const SCOOTER_EMAIL = PARTNERS.find((partner) => partner.firstName === "Scooter")!.email.toLowerCase();
const email = z.string().trim().email().max(254).transform((address) => address.toLowerCase());
export const REPLY_BODY_MAX = 8000;
const MAX_RECIPIENTS = 20;

export const replyArgs = z.object({
  account: email,
  /** Gmail's id of the message being answered, in the partner's own mailbox. */
  message_id: z.string().regex(/^[A-Za-z0-9_-]{5,64}$/),
  body: z.string().trim().min(1).max(REPLY_BODY_MAX),
  reply_all: z.boolean().optional(),
  /** The chief's own reading of the whole thread: is it about an LP or a brokerage? The model reads first. */
  about_lp_or_brokerage: z.boolean(),
}).strict();
export type ReplyArgs = z.infer<typeof replyArgs>;

export const rsvpArgs = z.object({
  account: email,
  event_id: z.string().regex(/^[A-Za-z0-9_-]{5,1024}$/),
  response: z.enum(["accepted", "declined", "tentative"]),
  note: z.string().trim().max(500).optional(),
}).strict();
export type RsvpArgs = z.infer<typeof rsvpArgs>;

/**
 * THE WORD LIST, only as the fallback behind the chief's own reading (her rule: context-reading AI first, regex only
 * as a fallback). A match always means a tap; no match never overrides the chief saying yes.
 */
const LP_OR_BROKERAGE = /\b(?:LPs?|limited partners?|capital (?:call|commitment)s?|subscription (?:agreement|docs?|documents?)|side letters?|fund i\b|commitment amount|brokerage|broker(?:s|ed)?|listing agreement|commission|escrow|letter of intent|LOI)\b/i;

const addressesIn = (header: string): string[] => addressParser(header, { flatten: true }).flatMap((entry) => {
  const parsed = email.safeParse("address" in entry ? entry.address : undefined);
  return parsed.success ? [parsed.data] : [];
});


export const CHIEF_SWITCHES = ["auto_send", "watch", "reminders_off", "fast_pickup_off", "looks_off"] as const;
export type ChiefSwitch = (typeof CHIEF_SWITCHES)[number];
/** The wake switches have their own table: chief_setting allows only its own keys (migrations 0340 and 0400). */
const switchTable = (key: ChiefSwitch) => (key === "fast_pickup_off" || key === "looks_off" ? "agent_wake_setting" : "chief_setting");

/** A chief's switch, as the partner set it on the chief's page. Off unless they turned it on. */
export async function chiefSwitchOn(env: Env, chief: string, key: ChiefSwitch): Promise<boolean> {
  const value = await env.WP_OS_DB.prepare(`SELECT value FROM ${switchTable(key)} WHERE chief_id = ?1 AND key = ?2`)
    .bind(chief, key).first<string>("value");
  return value === "1";
}
export const autoSendOn = (env: Env, chief: string) => chiefSwitchOn(env, chief, "auto_send");

export async function chiefSwitches(env: Env, chief: string): Promise<Record<ChiefSwitch, boolean>> {
  const { results } = await env.WP_OS_DB.prepare(`SELECT key, value FROM chief_setting WHERE chief_id = ?1
      UNION ALL SELECT key, value FROM agent_wake_setting WHERE chief_id = ?1`).bind(chief)
    .all<{ key: string; value: string }>();
  const on = (key: ChiefSwitch) => results.some((r) => r.key === key && r.value === "1");
  return { auto_send: on("auto_send"), watch: on("watch"), reminders_off: on("reminders_off"), fast_pickup_off: on("fast_pickup_off"), looks_off: on("looks_off") };
}

export async function setChiefSwitch(env: Env, chief: string, key: ChiefSwitch, on: boolean, by: string) {
  await env.WP_OS_DB.prepare(`INSERT INTO ${switchTable(key)} (chief_id, key, value, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
      ON CONFLICT (chief_id, key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(chief, key, on ? "1" : "0", by, new Date().toISOString()).run();
  await appendEvent(env, { eventType: `chief.${key}_${on ? "on" : "off"}`, actorType: "firm_user", actorId: by,
    objectType: "ai_employee", objectId: chief, firmScope: HOME_FIRM_SCOPE, payload: {} });
}

/** The partner's own mailbox, and the token for it: the only mailbox a chief may answer from. */
async function ownMailbox(env: Env, chief: string, account: string) {
  const seat = chiefSessionFor(chief);
  const own = seat?.principal.email.toLowerCase();
  if (!seat || !own || account !== own) return { refusal: "ONLY_YOUR_PARTNERS_OWN_MAILBOX" } as const;
  const gate = await chiefAccountGate(env, chief, own, "gmail");
  if (!gate) return { refusal: "GOOGLE_ACCOUNT_OFF" } as const;
  const tokens = await chiefGoogleAccess(env, gate.principalId, own, gate.ref, "gmail").catch(() => null);
  if (!tokens) return { refusal: "GOOGLE_SIGN_IN_UNAVAILABLE" } as const;
  return { seat, own, token: tokens.access } as const;
}

type Header = { name?: string; value?: string };
interface Answered { threadId: string; headers: Header[] }

/** Who a reply goes to, from the message it answers. Pure. */
export function replyRecipients(header: (name: string) => string, own: string, replyAll: boolean) {
  const from = addressesIn(header("from"));
  const fromSelf = from.includes(own);
  // Answering one of the partner's own messages goes back to the people it was sent to.
  const replyTo = header("reply-to");
  const base = fromSelf ? addressesIn(header("to")) : replyTo ? addressesIn(replyTo) : from;
  const to = [...new Set(base)].filter((a) => a !== own);
  const others = replyAll ? [...addressesIn(header("to")), ...addressesIn(header("cc"))] : (fromSelf ? addressesIn(header("cc")) : []);
  const cc = [...new Set(others)].filter((a) => a !== own && !to.includes(a));
  return { to, cc };
}

type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[] };
/** Their words, from the first text/plain part (Gmail sends it base64url). Pure. */
export function plainText(part: Part | undefined): string {
  if (!part) return "";
  if (part.mimeType === "text/plain" && part.body?.data) {
    const bytes = Uint8Array.from(atob(part.body.data.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  for (const child of part.parts ?? []) { const text = plainText(child); if (text) return text; }
  return "";
}

/** "Re: " once. Pure. */
export function replySubject(subject: string): string {
  const s = subject.replace(/[\r\n]+/g, " ").trim();
  return /^re:/i.test(s) ? s : `Re: ${s || "(no subject)"}`;
}

const KIND_WORDS: Record<GateKind, string> = { sponsor_follow_up: "sponsor follow-up", sponsor_pitch: "sponsor pitch", meeting_scheduling: "scheduling reply",
  information_answer: "answer to a question", introduction: "introduction", event_logistics: "event logistics reply", thank_you: "thank-you", other: "reply of its own kind" };

/** Why this reply needs a tap, or none. Pure: the caller supplies what it read. */
export function whyTap(input: { autoSend: boolean; watch?: boolean; aboutLpOrBrokerage: boolean; lpNamed: boolean; lpListReadable: boolean; words: string; gate: Pick<OutboundGate, "read" | "passed" | "kind" | "both" | "lpOrBrokerage" | "why">; kindApproved: boolean }) {
  const why: string[] = [];
  const lpOrBrokerage = input.aboutLpOrBrokerage || input.lpNamed || !input.lpListReadable || input.gate.lpOrBrokerage || (LP_OR_BROKERAGE.test(input.words) || /@spry\.vc\b/i.test(input.words));
  if (lpOrBrokerage) why.push("it is about an LP or a brokerage, so it waits for Sequoia's yes");
  const { gate } = input;
  if (!gate.read) why.push("the outgoing check could not read it, so both partners say yes");
  else {
    if (!gate.passed) why.push(`the outgoing check held it: ${gate.why}`);
    if (gate.both) why.push("it is about money, a lock-in or the fund deck, so both partners say yes");
    else if (!input.kindApproved) why.push(`first ${KIND_WORDS[gate.kind]} from this chief, so the draft is shown first`);
  }
  if (!input.autoSend) why.push("auto-send is off");
  return { lpOrBrokerage, why };
}

/**
 * Write a reply. It goes now when auto-send is on and nothing above holds it; otherwise one approval email goes to the
 * mailbox's partner (to Sequoia for anything about an LP or a brokerage) and the reply goes the moment they tap Approve.
 */
export async function chiefReply(env: Env, chief: string, card: string, args: ReplyArgs, opts: { watch?: boolean } = {}) {
  const box = await ownMailbox(env, chief, args.account);
  if ("refusal" in box) return { ok: false, code: box.refusal } as const;
  const { own, token } = box;
  const response = await chiefMailboxRequest(token, `messages/${args.message_id}?format=full`);
  const got = await response.json().catch(() => null) as (Answered & { snippet?: string; payload?: Part & { headers?: Header[] } }) | null;
  if (!response.ok || !got?.threadId) return { ok: false, code: "MESSAGE_TO_ANSWER_NOT_FOUND" } as const;
  const headers = got.payload?.headers ?? [];
  const header = (name: string) => headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
  const messageId = header("message-id").trim();
  if (!/^<[^<>\s]+>$/.test(messageId)) return { ok: false, code: "MESSAGE_TO_ANSWER_NOT_FOUND" } as const;
  const { to, cc } = replyRecipients(header, own, args.reply_all === true);
  if (!to.length) return { ok: false, code: "NOBODY_TO_ANSWER" } as const;
  if (to.length + cc.length > MAX_RECIPIENTS) return { ok: false, code: "TOO_MANY_RECIPIENTS" } as const;
  for (const address of [...to, ...cc]) if (await hasAskedToStop(env, address)) return { ok: false, code: "RECIPIENT_ASKED_TO_STOP", address } as const;
  const subject = replySubject(header("subject"));
  const references = [...new Set([...header("references").split(/\s+/).filter((r) => /^<[^<>\s]+>$/.test(r)), messageId])].slice(-20);

  const lps = await committedLps(env, HOME_FIRM_SCOPE);
  const words = [subject, got.snippet ?? "", args.body, ...to, ...cc].join("\n");
  const lpNamed = lps.readable ? committedLpNamedIn([words], lps.names) !== null : false;
  // On-demand replies and the watch use the same owner-controlled sending policy.
  const autoSend = await autoSendOn(env, chief);
  const read = await readOutbound(env, { chief, to, cc, subject, body: args.body, theirs: plainText(got.payload) || (got.snippet ?? "") }, HOME_FIRM_SCOPE);
  // Mail that goes out as Scooter needs his own yes, so he is asked now and never found missing at the send. What is in
  // Sequoia's own mailbox is never shown to him: a reply from it is written under her name or an assistant's.
  const asScooter = await needsScooter(env, { from: own, to, cc, text: args.body });
  if (asScooter && own === OWNER.email.toLowerCase()) return { ok: false, code: SCOOTER_HOLD, why: "It is signed as Scooter and would leave from Sequoia's mailbox. Sign it as Sequoia, or as yourself." } as const;
  const tap = whyTap({ autoSend, watch: opts.watch === true, aboutLpOrBrokerage: args.about_lp_or_brokerage, lpNamed, lpListReadable: lps.readable, words, gate: read, kindApproved: await kindApproved(env, chief, read.kind) });
  if (asScooter) tap.why.push("it goes out as Scooter, so he says yes to it");
  // An LP or brokerage reply from his mailbox keeps her yes and needs his: two yeses, as for money.
  const gate = { ...read, both: read.both || (asScooter && tap.lpOrBrokerage) };

  let id = `crp_${crypto.randomUUID()}`;
  const forWhom = PARTNERS.find((p) => p.email.toLowerCase() === own)?.firstName ?? OWNER.firstName;
  // One AI line either way: the unapproved line says it on mail no partner saw, the employee's own on the rest.
  const unapproved = tap.why.length ? null : unapprovedLine(chief, forWhom);
  const body = await outsideBody(env, { words: args.body, to: [...to, ...cc], unapproved,
    said: unapproved ? null : aiMemberLine(CHIEF_NAME[chief as Chief] ?? "an assistant") });
  if (body === null) return { ok: false, code: "UNSUBSCRIBE_LINK_UNAVAILABLE" } as const;
  const insert = env.WP_OS_DB.prepare(`INSERT OR IGNORE INTO chief_reply (id, chief_id, work_card_id, mailbox, answers_message, thread_id, in_reply_to, references_json,
      to_json, cc_json, subject, body, why_tap, watch, words_key) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`)
    .bind(id, chief, card, own, args.message_id, got.threadId, messageId, JSON.stringify(references), JSON.stringify(to), JSON.stringify(cc),
      subject, body, tap.why.length ? tap.why.join("; ") : null, opts.watch ? 1 : 0, await wordsKey(args.body));
  const [added] = await env.WP_OS_DB.batch([insert, replyGateStatement(env, id, chief, gate)]);
  if (!added!.meta.changes) {
    // The same words whose asking failed are waiting again, never "already prepared" and left unasked.
    const failed = await env.WP_OS_DB.prepare(`UPDATE chief_reply SET state = 'WAITING', failure = NULL, why_tap = ?7
        WHERE chief_id = ?1 AND work_card_id IS ?2 AND answers_message = ?3 AND body = ?4 AND to_json = ?5 AND cc_json = ?6
          AND state = 'FAILED' AND failure IN ('APPROVAL_COULD_NOT_ASK', '${SCOOTER_HOLD}') RETURNING id`)
      .bind(chief, card, args.message_id, body, JSON.stringify(to), JSON.stringify(cc), tap.why.length ? tap.why.join("; ") : null).first<{ id: string }>();
    if (!failed) return { ok: false, code: "REPLY_ALREADY_PREPARED" } as const;
    id = failed.id;
    await recordGate(env, id, chief, "reply", gate);
  }

  if (!tap.why.length) {
    const sent = await sendReply(env, id);
    return { ...sent, how: "auto-send" };
  }
  // The tap goes to the mailbox's own partner; an LP or brokerage reply goes to the owner (her ruling, 17 Dec 2026).
  // Money, a lock-in or the fund deck asks BOTH partners, and it goes only on the second yes.
  const approvers = gate.both ? PARTNERS.map((partner) => partner.email.toLowerCase()) : [tap.lpOrBrokerage ? OWNER.email.toLowerCase() : asScooter ? SCOOTER_EMAIL : own];
  for (const approver of approvers) {
    // Asking that throws is asking that did not happen: it is said, and the same words can be asked again.
    const asked = await requestChiefApproval(env, {
      chief, cardId: null, kind: "send", approver,
      action: { reply: id, from: own, to, cc, subject, body, ...(gate.both ? { for: approver } : {}) },
      effect: { kind: "chief_reply", id, preview: { from: own, to: to.join(", "), cc: cc.join(", ") || null, subject, body } },
      what: `Reply from ${own} to ${to.join(", ")}${cc.length ? ` (cc ${cc.join(", ")})` : ""}: ${subject}${gate.both ? " (needs both partners)" : ""}`,
    }).catch(() => ({ ok: false as const }));
    if (!asked.ok) {
      await env.WP_OS_DB.prepare("UPDATE chief_reply SET state = 'FAILED', failure = 'APPROVAL_COULD_NOT_ASK' WHERE id = ?1").bind(id).run();
      return { ok: false, code: "APPROVAL_COULD_NOT_ASK" } as const;
    }
  }
  const who = approvers.map((approver) => PARTNERS.find((p) => p.email.toLowerCase() === approver)?.firstName ?? "the partner").join(" and ");
  return { ok: true, id, sent: false, waiting_for_tap: who, why: tap.why, to, cc, subject } as const;
}

/** For mail that needs both partners: how many different partners have said yes. */
export async function yesCount(env: Env, id: string): Promise<number> {
  const row = await env.WP_OS_DB.prepare(`SELECT COUNT(DISTINCT COALESCE(approver_email, 'owner')) AS n FROM chief_action_approval
      WHERE effect_kind = 'chief_reply' AND json_extract(action_json, '$.reply') = ?1 AND status IN ('APPROVED', 'USED')`).bind(id).first<{ n: number }>();
  return row?.n ?? 0;
}

type ReplyRow = { id: string; chief_id: string; mailbox: string; thread_id: string; in_reply_to: string; references_json: string; to_json: string;
  cc_json: string; subject: string; body: string; state: string; approval_id: string | null; work_card_id: string; words_key: string | null };

/** Send a written reply, once. A send whose outcome is unknown is never retried blind. */
export async function sendReply(env: Env, id: string) {
  const claimed = await env.WP_OS_DB.prepare("UPDATE chief_reply SET state = 'SENDING' WHERE id = ?1 AND state = 'WAITING' RETURNING *")
    .bind(id).first<ReplyRow>();
  if (!claimed) return { ok: false, id, sent: false, code: "ALREADY_HANDLED" } as const;
  const to = JSON.parse(claimed.to_json) as string[];
  const cc = JSON.parse(claimed.cc_json) as string[];
  const fail = async (code: string, why = "Nothing was sent twice.") => {
    await env.WP_OS_DB.prepare("UPDATE chief_reply SET state = 'FAILED', failure = ?2 WHERE id = ?1").bind(id, code).run();
    const seat = chiefSessionFor(claimed.chief_id);
    if (seat) await notifyQuietly(env, { firmUserId: seat.principal.firmUserId, kind: "EMPLOYEE_EXCEPTION", severity: "WARNING",
      title: `${seat.employee.name}'s reply did not go: ${code}`, body: `To ${to.join(", ")}: ${claimed.subject}. ${why}`,
      objectType: "chief_reply", objectId: id, dedupeKey: `chief_reply:${id}:${code}`, firmScope: HOME_FIRM_SCOPE }).catch(() => null);
    return { ok: false, id, sent: false, code } as const;
  };
  for (const address of [...to, ...cc]) if (await hasAskedToStop(env, address)) return fail("RECIPIENT_ASKED_TO_STOP");
  const box = await ownMailbox(env, claimed.chief_id, claimed.mailbox);
  if ("refusal" in box) return fail(box.refusal ?? "GOOGLE_ACCOUNT_OFF");
  // The footer and the AI line are put on as it sends, so an answer drafted before they shipped still carries them.
  let text: string;
  try {
    text = await footerAtSend(env, { words: claimed.body, to: [...to, ...cc], brand: false, said: aiMemberLine(CHIEF_NAME[claimed.chief_id as Chief] ?? "an assistant") });
  } catch {
    return fail("UNSUBSCRIBE_LINK_UNAVAILABLE");
  }
  // The same words to the same person about this card never go twice, whichever chief or path sent them first.
  const once = await claimOutsideOnce(env, { chiefId: claimed.chief_id, cardId: claimed.work_card_id, rowId: id, recipients: [...to, ...cc],
    wordsKey: claimed.words_key ?? await wordsKey(claimed.body) });
  if (once !== "CLAIMED") return fail(once === "ALREADY_SENT" ? once : "SENT_LIST_UNREADABLE");
  try {
    const out = await executeChiefReply(env, claimed.chief_id, id, box.token, {
      from: claimed.mailbox, to: to.join(", "), ...(cc.length ? { cc } : {}),
      subject: claimed.subject, text, inReplyTo: claimed.in_reply_to,
      references: (JSON.parse(claimed.references_json) as string[]).filter((r) => r !== claimed.in_reply_to), threadId: claimed.thread_id,
    });
    if (out === SPONSOR_LANE_ONLY) {
      await releaseOutsideOnce(env, id);
      return fail(SPONSOR_LANE_ONLY, `Not sent: ${WHY_SPONSOR_ONLY}.`);
    }
    if (out && "code" in out) {
      await releaseOutsideOnce(env, id);
      return fail(out.code, out.why);
    }
    if (out === null) {
      await releaseOutsideOnce(env, id);
      return fail("DELIVERY_REFUSED");
    }
    if (!out) return fail("DELIVERY_UNCONFIRMED");
    await env.WP_OS_DB.prepare("UPDATE chief_reply SET state = 'SENT', gmail_id = ?2, sent_at = ?3 WHERE id = ?1")
      .bind(id, out.id, new Date().toISOString()).run();
    await appendEvent(env, { eventType: "chief.reply_sent", actorType: "ai_employee", actorId: claimed.chief_id, objectType: "chief_reply",
      objectId: id, firmScope: HOME_FIRM_SCOPE, payload: { recipients: to.length + cc.length, tapped: Boolean(claimed.approval_id) } });
    return { ok: true, id, sent: true, to, cc, subject: claimed.subject } as const;
  } catch {
    // Google may have taken it before failing: recorded as failed, told to the partner, and never sent again.
    return fail("DELIVERY_UNCONFIRMED");
  }
}

/** The partner tapped Approve (or Decline) on a reply's approval: send it now, or drop it. */
export async function decideReply(env: Env, approvalId: string, approved: boolean) {
  // Found through the approval's own action, not chief_reply.approval_id: when both partners are asked, that column only
  // holds the second request.
  const found = await env.WP_OS_DB.prepare(`SELECT r.id, COALESCE(g.both, 0) AS both FROM chief_action_approval a
      JOIN chief_reply r ON r.id = json_extract(a.action_json, '$.reply') AND r.chief_id = a.chief_id
      LEFT JOIN chief_gate g ON g.id = r.id
      WHERE a.id = ?1 AND r.state = 'WAITING'`).bind(approvalId).first<{ id: string; both: number }>();
  if (!found) {
    const declined = await env.WP_OS_DB.prepare(`SELECT r.id FROM chief_action_approval a
        JOIN chief_reply r ON r.id = json_extract(a.action_json, '$.reply') AND r.chief_id = a.chief_id
        WHERE a.id = ?1 AND r.state = 'DECLINED'`).bind(approvalId).first<{ id: string }>();
    return declined ? { ok: true, id: declined.id, sent: false, already_declined: true } as const : null;
  }
  const row = found.id;
  if (!approved) {
    // One no settles it: the other partner's open request closes with it, so nobody is left a link that can do nothing.
    await env.WP_OS_DB.batch([
      env.WP_OS_DB.prepare("UPDATE chief_reply SET state = 'DECLINED' WHERE id = ?1 AND state = 'WAITING'").bind(row),
      env.WP_OS_DB.prepare(`UPDATE chief_action_approval SET status = 'REFUSED', refused_reason = 'OTHER_PARTNER_DECLINED'
          WHERE status = 'PENDING' AND effect_kind = 'chief_reply' AND json_extract(action_json, '$.reply') = ?1`).bind(row),
    ]);
    return { ok: true, id: row, sent: false, declined: true } as const;
  }
  if (found.both && await yesCount(env, row) < 2) return { ok: true, id: row, sent: false, waiting_other: true } as const;
  await env.WP_OS_DB.prepare("UPDATE chief_reply SET approval_id = ?2 WHERE id = ?1 AND state = 'WAITING'").bind(row, approvalId).run();
  const sent = await sendReply(env, row);
  if (sent.sent) {
    await env.WP_OS_DB.prepare(`UPDATE chief_action_approval SET status = 'USED', used_at = ?2
        WHERE status = 'APPROVED' AND effect_kind = 'chief_reply' AND json_extract(action_json, '$.reply') = ?1`)
      .bind(row, new Date().toISOString()).run();
  }
  return sent;
}

type CalendarEvent = { etag?: string; summary?: string; start?: { dateTime?: string; date?: string }; status?: string;
  attendees?: { email?: string; self?: boolean }[]; organizer?: { email?: string; self?: boolean } };

async function inviteForChief(env: Env, chief: string, args: RsvpArgs) {
  const own = chiefSessionFor(chief)?.principal.email.toLowerCase();
  if (!own || args.account !== own) return { code: "ONLY_YOUR_PARTNERS_OWN_CALENDAR" } as const;
  const gate = await chiefAccountGate(env, chief, own, "calendar");
  if (!gate) return { code: "GOOGLE_ACCOUNT_OFF" } as const;
  const tokens = await chiefGoogleAccess(env, gate.principalId, own, gate.ref, "calendar").catch(() => null);
  if (!tokens) return { code: "GOOGLE_SIGN_IN_UNAVAILABLE" } as const;
  const response = await chiefCalendarEventRequest(tokens.access, args.event_id);
  const event = await response.json().catch(() => null) as CalendarEvent | null;
  if (!response.ok || !event?.etag || event.status === "cancelled") return { code: "INVITE_NOT_FOUND" } as const;
  if (!event.organizer?.email || event.organizer.self || event.organizer.email.toLowerCase() === own) return { code: "THIS_IS_YOUR_OWN_EVENT" } as const;
  const attendee = event.attendees?.find((a) => a.email?.toLowerCase() === own);
  if (!attendee?.email) return { code: "NOT_INVITED" } as const;
  return { own, gate, token: tokens.access, event, etag: event.etag, attendee: attendee.email } as const;
}

export async function chiefRsvp(env: Env, chief: string, args: RsvpArgs) {
  const invite = await inviteForChief(env, chief, args);
  if (invite.code) return { ok: false, code: invite.code } as const;
  const action = { args, etag: invite.etag, event: invite.event.summary ?? "(no title)",
    organizer: invite.event.organizer?.email, start: invite.event.start?.dateTime ?? invite.event.start?.date };
  const approval = await requestChiefApproval(env, { chief, cardId: null, kind: "send", approver: invite.own,
    action, effect: { kind: "chief_calendar_rsvp" }, what: `Calendar response: ${args.response} · ${action.event} · ${action.start ?? ""} · ${action.organizer}` });
  return approval.ok ? { ok: true, waiting_for_tap: true, event: action.event, response: args.response } as const : approval;
}

export async function decideRsvp(env: Env, approvalId: string, chief: string, actionJson: string) {
  try {
    const action = z.object({ args: rsvpArgs, etag: z.string().min(1) }).parse(JSON.parse(actionJson));
    const invite = await inviteForChief(env, chief, action.args);
    if (invite.code) return { ok: false, code: invite.code } as const;
    if (invite.etag !== action.etag || (await chiefAccountGate(env, chief, invite.own, "calendar"))?.ref !== invite.gate.ref) {
      return { ok: false, code: "INVITE_OR_ACCESS_CHANGED" } as const;
    }
    const changed = await executeChiefRsvp(env, chief, approvalId, invite.token, action.args.event_id, {
      email: invite.attendee, responseStatus: action.args.response, ...(action.args.note ? { comment: action.args.note } : {}),
    }, invite.etag, invite.event.summary ?? "(no title)",
      [invite.event.organizer?.email, ...(invite.event.attendees ?? []).map((a) => a.email)].filter((a): a is string => Boolean(a)));
    if (changed === NEEDS_BOTH) return { ok: false, code: NEEDS_BOTH } as const;
    if (changed === SPONSOR_LANE_ONLY) return { ok: false, code: SPONSOR_LANE_ONLY } as const;
    await changed?.body?.cancel();
    if (!changed?.ok) return { ok: false, code: "GOOGLE_COULD_NOT_CHANGE" } as const;
    await env.WP_OS_DB.prepare("UPDATE chief_action_approval SET status = 'USED', used_at = ?2 WHERE id = ?1 AND status = 'APPROVED'")
      .bind(approvalId, new Date().toISOString()).run();
    await appendEvent(env, { eventType: "chief.invite_answered", actorType: "ai_employee", actorId: chief, objectType: "chief_action_approval",
      objectId: approvalId, firmScope: HOME_FIRM_SCOPE, payload: { response: action.args.response } });
    return { ok: true } as const;
  } catch {
    return { ok: false, code: "CALENDAR_RESPONSE_UNCONFIRMED" } as const;
  }
}

/**
 * THE END-OF-DAY NOTE (job `chief_sent_today`): each partner hears, in one short email, every reply their chief sent
 * from their mailbox in the last day, and any that did not go. Nothing sent and nothing failed is no email.
 */
export async function sendTodaysSentNotes(env: Env, now: Date) {
  const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const lines: string[] = [];
  let due = 0;
  let emailed = 0;
  for (const chief of ["aie_wren", "aie_walker"]) {
    const seat = chiefSessionFor(chief);
    if (!seat) continue;
    const { results } = await env.WP_OS_DB.prepare(`SELECT state, to_json, subject, failure, approval_id FROM chief_reply
        WHERE chief_id = ?1 AND ((state = 'SENT' AND sent_at >= ?2) OR (state = 'FAILED' AND created_at >= ?2)) ORDER BY created_at`)
      .bind(chief, since).all<{ state: string; to_json: string; subject: string; failure: string | null; approval_id: string | null }>();
    // New email, from the firm's info mailbox. Every one is logged to the partner here, with the switch that stops the next.
    const { results: news } = await env.WP_OS_DB.prepare(`SELECT c.recipient, c.needs_yes, a.decided_by, e.payload_json FROM chief_correspondence c
        JOIN external_effect_request e ON e.id = c.effect_id LEFT JOIN approval_card a ON a.id = c.approval_id WHERE c.chief_id = ?1 AND c.state = 'SENT' AND c.sent_at >= ?2 ORDER BY c.sent_at`)
      .bind(chief, since).all<{ recipient: string; needs_yes: string | null; decided_by: string | null; payload_json: string }>();
    const switches = await chiefSwitches(env, chief);
    if (!results.length && !news.length && !switches.watch) { lines.push(`${seat.employee.name}: nothing sent`); continue; }
    const newLines = news.map((r) => `To ${r.recipient}: ${(JSON.parse(r.payload_json) as { subject: string }).subject}${!r.needs_yes && r.decided_by === CHIEF_GATE_POLICY ? " (auto-sent)" : " (you tapped)"}`);
    const sent = results.filter((r) => r.state === "SENT");
    const failed = results.filter((r) => r.state === "FAILED");
    const line = (r: (typeof results)[number]) => `To ${(JSON.parse(r.to_json) as string[]).join(", ")}: ${r.subject}${r.approval_id ? " (you tapped)" : " (auto-sent)"}`;
    due += 1;
    const out = await sendOrPreview(env, {
      kind: "daily_note",
      to: seat.principal.email, cardAsked: null, objectType: "chief_sent_today", objectId: `${chief}:${now.toISOString().slice(0, 10)}`, firmScope: HOME_FIRM_SCOPE, actorId: chief,
      finished: true,
      events: { sent: "chief.sent_today_note_sent", notSent: "chief.sent_today_note_not_sent" },
      email: {
        employee: seat.employee.name, what: "email sent today",
        tldr: `${seat.employee.name} sent ${sent.length} ${sent.length === 1 ? "reply" : "replies"} from your mailbox${newLines.length ? ` and ${newLines.length} new ${newLines.length === 1 ? "email" : "emails"}` : ""} today${failed.length ? `, and ${failed.length} did not go` : ""}.`,
        sections: [
          { label: "Sent", bullets: sent.length ? sent.map(line) : ["No replies sent."] },
          { label: "Gmail", bullets: ["You can open each reply in your Sent mail."] },
          ...(newLines.length ? [{ label: "New emails", bullets: newLines }, { label: "To stop the next one", bullets: ["A sent email cannot be taken back. Turn off Auto-send replies at https://os.joinwestpeek.com."] }] : []),
          ...(failed.length ? [{ label: "Did not go", bullets: failed.map((r) => `To ${(JSON.parse(r.to_json) as string[]).join(", ")}: ${r.subject} (${r.failure ?? "unknown"})`) }] : []),
        ],
      },
    }).catch(() => ({ sent: false, previewed: false }));
    if (out.sent) emailed += 1;
    lines.push(`${seat.employee.name}: ${sent.length} sent, ${failed.length} did not go, note ${out.sent ? "emailed" : "not emailed"}`);
  }
  // `due` against `emailed` is what the job stores: a swallowed send is a note owed and not done.
  return { lines, due, emailed };
}

// ── The daytime watch ───────────────────────────────────────────────────────────────────────────────

const WATCH_EVERY_MS = 30 * 60_000;
export const WATCH_TITLE = "inbox watch";

/** Chicago's hour and minute for a moment. Pure. */
export function chicagoClock(now: Date): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now);
  return { hour: Number(parts.find((p) => p.type === "hour")?.value ?? 0), minute: Number(parts.find((p) => p.type === "minute")?.value ?? 0) };
}

/** The watch turn's request: what to do this half hour. Pure. */
export function watchRequest(name: string, partner: string, now: Date, reminders: boolean): string {
  const { hour, minute } = chicagoClock(now);
  const note = reminders && hour === 12 && minute < 30 ? "midday" : null;
  return [
    `Your daytime inbox watch, which ${partner} switched on for you. Read ${partner}'s own inbox for mail that arrived since your last watch.`,
    "Sort it: label and archive what plainly needs nothing, using the labels and filters already there. Never delete anything.",
    "For each message that needs an answer from " + partner + ", write the reply with send_reply. The Worker applies the auto-send setting and all required approval holds.",
    "Nothing about an LP or a brokerage is answered here; leave it unread and list it in the note.",
    reminders ? `You may remind ${partner} of threads still waiting on them.` : `Send no reminders or nudges about open threads.`,
    note ? `This is the ${note} run: set email_partner and write ${partner} a short ${note} note: what you sorted, what waits for their tap, and anything that needs them.`
      : "Write no email this run.",
  ].join("\n");
}

/**
 * EVERY HALF HOUR, 8 AM TO 8 PM CHICAGO, for each chief whose partner switched the watch on: one session on its own
 * partner's inbox, unless the last one is still open. Runs on the West Peek OS server's own clock.
 */
export async function sweepChiefWatches(env: Env, now: Date) {
  const { hour } = chicagoClock(now);
  if (hour < 8 || hour >= 20) return [] as Array<{ chief: string; did: string }>;
  const out: Array<{ chief: string; did: string }> = [];
  for (const chief of ["aie_wren", "aie_walker"]) {
    const seat = chiefSessionFor(chief);
    if (!seat) continue;
    const switches = await chiefSwitches(env, chief);
    if (!switches.watch) continue;
    const cutoff = new Date(Math.floor(now.getTime() / WATCH_EVERY_MS) * WATCH_EVERY_MS).toISOString();
    const open = await env.WP_OS_DB.prepare(`SELECT id FROM work_card WHERE owner_id = ?1 AND title = ?2 AND state NOT IN ('DONE', 'CANCELLED') LIMIT 1`)
      .bind(chief, `${seat.employee.name} ${WATCH_TITLE}`).first<string>("id");
    if (open) { out.push({ chief, did: "last watch still open" }); continue; }
    const claim = await env.WP_OS_DB.prepare(`INSERT INTO chief_setting (chief_id, key, value, updated_by, updated_at)
        SELECT ?1, 'watch_last', ?2, 'system', ?2 WHERE EXISTS (SELECT 1 FROM chief_setting WHERE chief_id = ?1 AND key = 'watch' AND value = '1')
        ON CONFLICT (chief_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        WHERE chief_setting.value < ?3`).bind(chief, now.toISOString(), cutoff).run();
    if (!claim.meta.changes) continue;
    const { openChiefTurn } = await import("./partnerSession");
    const { sweepIdentity } = await import("./workSweep");
    const reminders = !switches.reminders_off;
    const card = await openChiefTurn(env, sweepIdentity(HOME_FIRM_SCOPE), chief, "SCHEDULE",
      watchRequest(seat.employee.name, seat.principal.firstName, now, reminders), HOME_FIRM_SCOPE, `${seat.employee.name} ${WATCH_TITLE}`);
    out.push({ chief, did: `opened ${card}` });
  }
  return out;
}

/** Is this card a watch turn, with the watch still switched on? */
export async function isWatchTurn(env: Env, chief: string, card: string | null, includeDisabled = false): Promise<boolean> {
  const seat = chiefSessionFor(chief);
  if (!seat || !card) return false;
  const row = await env.WP_OS_DB.prepare("SELECT 1 FROM work_card WHERE id = ?1 AND owner_id = ?2 AND title = ?3")
    .bind(card, chief, `${seat.employee.name} ${WATCH_TITLE}`).first();
  return Boolean(row) && (includeDisabled || await chiefSwitchOn(env, chief, "watch"));
}

/** Are this chief's partner follow-up reminders and chases stopped? */
export const remindersOff = (env: Env, chief: string) => chiefSwitchOn(env, chief, "reminders_off");
