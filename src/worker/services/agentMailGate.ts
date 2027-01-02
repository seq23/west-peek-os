/**
 * THE LAST LOOK AT A LETTER NO PARTNER TYPED, asked at the send door of the finished letter (the words, and the HTML
 * where there is one, as the transport is handed them), never of the draft before its footer and layout.
 *
 * Two refusals:
 *   · AI_DISCLOSURE_MISSING: it goes to someone outside, no partner said yes to it, and its last line does not say an
 *     AI wrote it. Mail a partner approved needs no line, and this file never adds one.
 *   · SCOOTER_HOLD: it is signed as Scooter (his address, his name on the From line, or his name as the sign-off),
 *     Scooter has not approved this mail himself, and his own "send as me" switch (partner_send_as) is not on.
 *
 * What cannot be read is refused. A sign-off woven into a sentence is not caught: the sign-off is read by its place
 * and shape, on a line of its own at the foot of the letter.
 */
import type { Env } from "../env";
import { hasAiLine, splitAiLine } from "../../shared/email/aiLine";
import { stripUnsubscribeLines } from "../../shared/email/unsubscribe";
import { PARTNERS, isPartnerEmail } from "../../shared/registry/partners";
import { withoutBrandFooter } from "../../shared/tlc/brandFooter";
import { outsideRecipients } from "./outsideFooter";
import { STOP_LINE } from "./outsideStop";

export const AI_DISCLOSURE_MISSING = "AI_DISCLOSURE_MISSING";
export const SCOOTER_HOLD = "SCOOTER_HOLD";

const SEQUOIA = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const SCOOTER = PARTNERS.find((p) => p.firstName === "Scooter")!;

export interface Letter {
  from?: string | null;
  fromName?: string;
  to: readonly string[];
  cc?: readonly string[];
  bcc?: readonly string[];
  text: string;
  html?: string;
}

/** Where this letter's yes would be on record. */
export type YesOnRecord =
  | { effectRequestId: string; receiptId: string | undefined; typedBy?: string | null }
  | { chiefReplyId: string }
  | { firmUserId: string | null };

export interface MailRefusal {
  code: typeof AI_DISCLOSURE_MISSING | typeof SCOOTER_HOLD;
  why: string;
}

const HOLD_WHY =
  "Nothing was sent: it is signed as Scooter and he has not said yes. He can approve this mail himself, or turn on " +
  "\"Send as me instead\" on the email connection.";
const LINE_WHY = "Nothing was sent: no partner approved it and its last line does not say an AI wrote it.";

/** The HTML as a reader sees it, one line to a paragraph. */
const htmlText = (html: string): string =>
  html
    .replace(/<br\s*\/?>|<\/(?:p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

const lines = (text: string): string[] => text.split("\n").map((l) => l.trim()).filter(Boolean);

const endsWithAiLine = (text: string): boolean => hasAiLine(lines(text).at(-1) ?? "");

const SIGN_OFF =
  /^(?:(?:all the best|best regards|kind regards|best|cheers|regards|warmly|sincerely|talk soon)[,.!]?\s*)?[-–—~]*\s*scooter(?: taylor)?(?:\s*[,|·–—-]\s*(?:managing partner|general partner|partner|founder|west peek).*)?\.?$/i;

/** The last few lines the writer wrote: our footer, our lines and quoted mail are not them. */
function signsAsScooter(text: string): boolean {
  const own = stripUnsubscribeLines(withoutBrandFooter(splitAiLine(text).body));
  return lines(own).filter((l) => !l.startsWith(">") && l !== STOP_LINE).slice(-6).some((l) => SIGN_OFF.test(l));
}

function signedAsScooter(letter: Letter): boolean {
  const from = letter.from ?? "";
  const address = (/<([^<>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();
  const shown = from.includes("<") ? from.slice(0, from.indexOf("<")) : "";
  if (address === SCOOTER.email) return true;
  if ([letter.fromName ?? "", shown].some((n) => /^["\s]*scooter\b/i.test(n))) return true;
  return signsAsScooter(letter.text) || (letter.html !== undefined && signsAsScooter(htmlText(letter.html)));
}

/** The partners whose own yes is on record for this letter. A policy's decision is not a partner's. */
async function partnersWhoSaidYes(env: Env, by: YesOnRecord): Promise<string[]> {
  const db = env.WP_OS_DB;
  const emails: string[] = [];
  const chiefYes = async (key: "$.effect" | "$.reply", id: string) => {
    const { results } = await db.prepare(
      `SELECT approver_email FROM chief_action_approval WHERE status IN ('APPROVED', 'USED')
          AND CASE WHEN effect_kind = 'chief_reply' AND json_valid(action_json) THEN json_extract(action_json, ?1) END = ?2`,
    ).bind(key, id).all<{ approver_email: string | null }>();
    // No address on the row is the owner's own approval (services/chiefApprovals.ts).
    for (const r of results) emails.push(r.approver_email ?? SEQUOIA.email);
  };
  if ("chiefReplyId" in by) {
    await chiefYes("$.reply", by.chiefReplyId);
  } else if ("firmUserId" in by) {
    const email = await db.prepare("SELECT email FROM firm_user WHERE id = ?1").bind(by.firmUserId).first<string>("email");
    if (email) emails.push(email);
  } else {
    const card = await db.prepare(
      `SELECT u.email FROM approval_card a JOIN firm_user u ON u.id = a.decided_by
        WHERE a.id = ?1 AND a.state = 'approved' AND a.action_key = 'effect.email.send'
          AND a.object_type = 'external_effect_request' AND a.object_id = ?2`,
    ).bind(by.receiptId ?? "", by.effectRequestId).first<string>("email");
    if (card) emails.push(card);
    await chiefYes("$.effect", by.effectRequestId);
    // A partner who typed the words has said yes to them in their own name, never in the other partner's.
    if (by.typedBy) emails.push(by.typedBy);
  }
  return emails.map((e) => e.toLowerCase()).filter((e) => isPartnerEmail(e));
}

const scooterSendsAsHimself = async (env: Env): Promise<boolean> =>
  (await env.WP_OS_DB.prepare(
    "SELECT s.enabled FROM firm_user u JOIN partner_send_as s ON s.firm_user_id = u.id WHERE lower(u.email) = ?1",
  ).bind(SCOOTER.email).first<number>("enabled")) === 1;

/** Null when the letter may go. Never throws: a read that fails is a refusal. */
export async function agentMailRefusal(env: Env, letter: Letter, by: YesOnRecord): Promise<MailRefusal | null> {
  const asScooter = signedAsScooter(letter);
  const undisclosed =
    outsideRecipients([...letter.to, ...(letter.cc ?? []), ...(letter.bcc ?? [])]).length > 0 &&
    !(endsWithAiLine(letter.text) && (letter.html === undefined || endsWithAiLine(htmlText(letter.html))));
  if (!asScooter && !undisclosed) return null;
  const yes = await partnersWhoSaidYes(env, by).catch(() => [] as string[]);
  if (asScooter && !yes.includes(SCOOTER.email) && !(await scooterSendsAsHimself(env).catch(() => false))) {
    return { code: SCOOTER_HOLD, why: HOLD_WHY };
  }
  return undisclosed && !yes.length ? { code: AI_DISCLOSURE_MISSING, why: LINE_WHY } : null;
}

/** Must Scooter be asked before this letter can go? An unreadable switch counts as off, as it does at the send. */
export async function needsScooter(env: Env, letter: Letter): Promise<boolean> {
  return signedAsScooter(letter) && !(await scooterSendsAsHimself(env).catch(() => false));
}

/** A letter stopped at this gate has certainly not left, so it is never recorded as one that may have. */
export class MailHeld extends Error {
  constructor(readonly refusal: MailRefusal) {
    super(`NAMED STOP [${refusal.code}]: ${refusal.why}`);
  }
}

export const mailStop = (refusal: MailRefusal): MailHeld => new MailHeld(refusal);
