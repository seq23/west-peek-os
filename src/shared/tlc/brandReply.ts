/**
 * A BRAND ANSWERED (owner, 26 Oct 2026). Wynn's duty: read the answer, and either
 *   - an out-of-office / auto-reply  → the drip resumes the day after they are back (no email to anybody); a second
 *                                       auto-reply from the same address, or one saying nobody reads the inbox, stops
 *                                       the drip to that address instead (owner, 23 Nov 2026),
 *   - "write to X instead"            → the drip moves to X (their own domain, in their words, NeverBounce-clean),
 *                                       from a person or an auto-reply alike,
 *   - a "no"                          → the deal is DECLINED and nothing more goes,
 *   - anything else (a real reply)    → Wynn drafts Sequoia's answer and it waits for her in ONE approval email
 *                                       a day, with their message and the draft word for word.
 * Pure: the worker stores, drafts and sends.
 */
import { TLC_SAMPLES_OFFER, TLC_TIERS, TLC_TIER_KEYS, replyLooksLikeNo } from "./learningClub";
import { namesAnAddress } from "./ownerInstruction";
import { WORD_LISTS, type InboundRead } from "../intake/inboundRead";

export const BRAND_REPLY_REF_RE = /\bTLR-[A-Z0-9]{6}\b/;
export const BRAND_REPLY_ASK = "Reply approved to send, or reply with changes";

export type BrandReplyIntent = "QUESTION" | "CALL" | "YES";
export type BrandReplyClass =
  | { kind: "AUTO_REPLY"; resumeAt: string }
  | { kind: "NO"; unsubscribe?: true }
  | { kind: "REDIRECT"; to: string; machine?: true }
  | { kind: "DEAD_INBOX"; why: string }
  | { kind: "NO_REPLY_NEEDED"; why: NoReplyWhy }
  | { kind: "REPLY"; intent: BrandReplyIntent };
/** Why a real reply needs no answer from us: they passed it on, they are reviewing, or they asked for nothing. */
export type NoReplyWhy = "PASSED_ON" | "REVIEWING" | "NO_ASK";

/*
 * AN AUTO-REPLY IS HEARD ONCE (owner, 23 Nov 2026: "i get auto reply from those TLC brand drip campaign emails … there
 * is one in my inbox that has sent several auto replies to say to direct emails to a another inbox"). The two numbers,
 * in one place: an auto-reply with no return date in it puts the drip off a week, and the second auto-reply from one
 * address stops the drip to that address for good (services/tlcBrandReply.ts counts them across every club).
 */
export const AUTO_REPLY_RESUME_DAYS = 7;
export const AUTO_REPLY_LIMIT = 2;
/** When the drip may go again after an auto-reply: the day after the return date in it, else a week from now. */
export function autoReplyResume(words: string, now: Date): string {
  const back = returnDateIn(words, now);
  return (back ? new Date(back.getTime() + 86_400_000) : new Date(now.getTime() + AUTO_REPLY_RESUME_DAYS * 86_400_000)).toISOString();
}

const AUTO_SUBJECT = /\b(out of (?:the )?office|automatic reply|auto[- ]?reply|autoreply|away from (?:the |my )?(?:office|desk)|on (?:annual |parental |maternity |paternity )?leave|on vacation|on holiday|ooo)\b/i;
const AUTO_BODY = /\b(i am|i'm|i will be|i'll be) (?:currently )?(?:out of (?:the )?office|away|on (?:annual |parental |maternity |paternity )?leave|on vacation|on holiday|travelling|traveling)\b|\b(?:limited|no) access to (?:my )?e-?mail\b|\bthis is an automatic reply\b|\bauto(?:matic|mated)? (?:reply|response)\b|\b(?:i will|i'll) (?:respond|reply|get back to you) (?:when|once|upon) (?:i return|my return|i'm back|i am back)\b/i;

/** Their words, and only theirs: a quoted original under "On … wrote:" is cut off. */
export function theirNewText(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    const next = (lines[i + 1] ?? "").trim();
    if (/^>/.test(line)) break;
    // Gmail's "On Sun, Oct 25, 2026 at 5:14 PM Name <address>" wraps "wrote:" onto the next line.
    if (/^On .+wrote:?$/i.test(line) || (/^On .+\d{4}/.test(line) && /^(.*\s)?wrote:?$/i.test(next))) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(line) || /^From: .+/.test(line)) break;
    out.push(raw);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "back on Monday, 2 November", "returning Nov 2", "until 11/02": the first date after `now`, at 14:00 UTC. */
export function returnDateIn(text: string, now: Date): Date | null {
  const t = text.toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, "$1");
  const cue = /(?:back|return(?:ing)?|returns|until|through|till|resume|in the office)\b[^.\n]{0,60}/g;
  for (const m of t.matchAll(cue)) {
    const s = m[0];
    let month = -1;
    let day = -1;
    const md = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/.exec(s);
    const dm = /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/.exec(s);
    const num = /\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/.exec(s);
    if (md) { month = MONTHS.indexOf(md[1]!); day = Number(md[2]); }
    else if (dm) { month = MONTHS.indexOf(dm[2]!); day = Number(dm[1]); }
    else if (num) { month = Number(num[1]) - 1; day = Number(num[2]); }
    if (month < 0 || month > 11 || day < 1 || day > 31) continue;
    for (const year of [now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
      const d = new Date(Date.UTC(year, month, day, 14, 0, 0));
      if (d.getTime() > now.getTime() - 86_400_000) return d;
    }
  }
  return null;
}

/*
 * DOES THIS NEED A REPLY? (owner, 2 Nov 2026: "Every email doesn't need a fucking reply - this latest email from Mike
 * pinecone doesn't need a reply they are reviewing the materials i sent"). The first decision on every real reply,
 * before any draft: Wynn drafts ONLY when the brand asks for or invites something. A reply that passes the note on,
 * loops someone in, says they are reviewing it or will get back, or simply asks nothing, gets NO draft: the deal
 * waits on them until they write again.
 */
/** They passed the note on, or looped someone in. */
const PASSED_ON = /\b(?:forward(?:ed|ing)?|pass(?:ed|ing)?|send(?:ing)?|sent|shar(?:ed|ing)|flagg(?:ed|ing))\b[^.!?\n]{0,60}\b(?:along|on to|onto|over to|(?:to|with) (?:the|our|my) [\w -]{0,30}?(?:team|person|people|colleagues?|department|group|folks))\b|\b(?:loop(?:ed|ing)?|cc'?(?:ed|'d|ing)|copied|copying)\b[^!?\n]{0,80}?\b(?:in|here)\b|\bthe right (?:team|person|people|contact)\b/i;
/** They are looking at it and the next move is theirs. */
const REVIEWING = /\b(?:review(?:ing)?|reviewed|take a look|taking a look|look(?:ing)? (?:it |this |them )?over|look(?:ing)? into (?:it|this)|(?:will|'ll) (?:get back|circle back|follow up|be in touch|let you know|reach out|revert|come back)|get back to you|circle back|keep you posted|(?:discuss|talk)(?:ing)? (?:it |this )?(?:over )?internally|run (?:it|this) by|thanks? (?:you )?(?:so much )?for (?:sending|sharing)|(?:got|received) (?:it|the|your))\b/i;
/** A question or a request: always answered, whatever else the message says. */
const EXPLICIT_ASK = /\?|\b(?:please (?:send|share|do send)|do send|send (?:over|me|us|the|it|more)|could you|can you|would you|tell me more|let'?s (?:set|find|schedule|chat|talk|meet|do|go)|count us in|pricing|price|budget|what (?:do|would|is|are|does)|how (?:do|does|much|would|can))\b/i;
/** An invitation: answered unless the same message says the next move is theirs. */
const INVITES = /\b(?:call|chat|meet|meeting|zoom|calendly|hop on|speak|connect live|time next week|availability|available|deck|one[- ]?pager|pdf|deal sheet|we(?:'re| are| would be|'d be) interested|interested in|sounds (?:great|interesting|good)|we(?:'d| would) love to|love (?:the|it|this|these|that)|(?:a few|a couple of|some) (?:notes|thoughts|questions|ideas)|we(?:'d| would)? (?:want|need)|yes|sure|happy to|works for (?:me|us)|go(?:ing)? with|we'?ll take|sign us up|we'?re in|on board)\b/i;

/** The first decision: does this reply ask for or invite something? Null when it does; else why it needs nothing. */
export function noReplyNeeded(words: string): NoReplyWhy | null {
  if (EXPLICIT_ASK.test(words)) return null;
  if (PASSED_ON.test(words)) return "PASSED_ON";
  if (REVIEWING.test(words)) return "REVIEWING";
  return INVITES.test(words) ? null : "NO_ASK";
}

/**
 * A MACHINE-SENT ACKNOWLEDGEMENT IS NOT A REPLY (owner, 6 Nov 2026: Osmo's "Thanks for reaching out. Let's get you
 * connected to the right team" was read as a reply and a pricing proposal was drafted for it; Loop's "Our Partnerships
 * team will review your message" stopped its drip). A marketing or support autoresponder is recognised by its headers
 * (RFC 3834 Auto-Submitted, X-Autoreply, Precedence) or by the shapes only a template writes: "the right team / person",
 * "we have received your message", "a member of our team will", "fill out our form", "this inbox is not monitored".
 */
const AUTO_ACK = /\b(?:connected? (?:you )?(?:with|to) the right (?:team|person|people|department)|(?:we(?:'ve| have)?|has been) received your (?:message|email|e-mail|inquiry|enquiry|request|submission|note)|(?:one of our|a member of our|someone from our|our [a-z]+ team) (?:team )?(?:will|members will) (?:review|be in touch|get back|respond|reach out|follow up)|fill out (?:our|the|this) [a-z ]{0,30}form|(?:this|the) (?:mailbox|inbox|email address) is (?:not|no longer) (?:monitored|checked)|do not reply to this (?:email|message)|(?:ticket|case|request) (?:number|#|id)\b|your (?:request|ticket|case) (?:has been|was) (?:received|created|logged)|our mailbox is (?:quite |very )?busy|thank you for (?:contacting|your (?:message|email|inquiry|enquiry|interest))[^.\n]{0,60}\. (?:we|our team)(?: will|'ll))/i;
/** "This inbox isn't (actively) monitored", "this address is no longer in use": nobody reads what we send there. */
const INBOX_UNREAD = /\b(?:mailbox|inbox|e-?mail address|e-?mail account|address)\b[^.\n]{0,24}?\b(?:is not|isn'?t|is no longer|are not|aren'?t|not being|no longer)\b[^.\n]{0,16}?\b(?:monitored|checked|read|in use|active)\b|\bunmonitored\b/i;
/** A machine message's address offered only for urgent matters while someone is away: never a redirect. */
const URGENT_ONLY = /\b(?:urgent|emergenc|time[- ]sensitive|in my absence|while i(?:'m| am) (?:away|out))/i;
const AUTO_HEADERS = /^(?:auto-submitted:[ \t]*(?!no\b)\S|x-autoreply:|x-autorespond:|precedence:[ \t]*(?:bulk|auto_reply|junk)\b)/im;
/**
 * Two different template shapes, never one: a person can write "our team will review it" (that is the REVIEWING
 * no-reply-needed path, which waits on them); only a template stacks "the right team" with "fill out our form".
 */
export function looksLikeAutoAck(words: string): boolean {
  const g = new RegExp(AUTO_ACK.source, "gi");
  return new Set([...words.matchAll(g)].map((m) => m[0].toLowerCase().slice(0, 18))).size >= 2;
}
/** True when the raw message's header block says a machine sent it. Pure; a message with no header block is never. */
export function machineSentHeaders(raw: string | undefined): boolean {
  const head = (raw ?? "").split(/\r?\n\r?\n/)[0] ?? "";
  return /^from:/im.test(head) && AUTO_HEADERS.test(head);
}

/*
 * "UNSUBSCRIBE" IS NOT "NO THANKS" (owner, 16 Nov 2026: Malin+Goetz replied "unsubscribe." and it was stored as a
 * decline). A reply that asks us to stop is stored as UNSUBSCRIBED and stops the whole brand for good.
 */
const ASKS_TO_STOP = /\b(?:unsubscribe|remove (?:me|us)|take (?:me|us) off|opt(?:-| )?out|stop (?:emailing|sending|contacting)|please stop|do not (?:email|contact)|don'?t (?:email|contact))\b/i;
export function replyAsksToStop(text: string): boolean {
  return ASKS_TO_STOP.test(text.replace(/[’]/g, "'"));
}

/*
 * A REPLY THAT POINTS US ELSEWHERE IS A REDIRECT (owner, 16 Nov 2026: Therabody's info@ answered "email
 * partnerships@therabody.com … include what you do and what you have in mind", and it was closed as "they are
 * reviewing it"). Only an address on the brand's own domain counts, and only when the words around it send us there;
 * an address is never guessed. Pure: the caller checks NeverBounce and files email 1 for her approval.
 */
// "please continue by emailing partnerships@…" (Therabody's desk, 17 Nov 2026) was missed: "emailing" is not "email".
const REDIRECT_WORDS = /\b(?:e-?mail(?:ing)?|write to|writing to|reach out to|reach|contact|send [\w ]{0,30}?to|forward [\w ]{0,20}?to|direct [\w ]{0,20}?to|directed to|the right (?:route|person|team|contact|address|place)|best (?:person|contact|address|way)|handled by|handles)\b/i;
const ADDRESS = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
export function redirectAddressIn(text: string, brandDomain: string, notThese: readonly string[] = [], machine = false): string | null {
  const domain = brandDomain.trim().toLowerCase();
  if (!domain) return null;
  const skip = new Set(notThese.map((a) => a.trim().toLowerCase()));
  for (const m of text.matchAll(ADDRESS)) {
    const addr = m[0].toLowerCase().replace(/\.+$/, "");
    const at = addr.split("@")[1] ?? "";
    if (skip.has(addr) || /^(?:no-?reply|do-?not-?reply|mailer-daemon|postmaster)@/.test(addr)) continue;
    if (at !== domain && !at.endsWith(`.${domain}`)) continue;
    const before = text.slice(Math.max(0, (m.index ?? 0) - 120), m.index ?? 0);
    if (machine && URGENT_ONLY.test(before)) continue;
    if (REDIRECT_WORDS.test(before)) return addr;
  }
  return null;
}

/*
 * A HELPDESK TICKET UPDATE CARRIES A PERSON'S WORDS (16 Nov 2026: Kyle at Notion for Startups answered through Zendesk,
 * "We've responded to your message (5517441) … ---- Kyle, Nov 16, 2026, 09:41 PST · Hi Sequoia, could you send …", and
 * the desk's template line and machine headers made it read as an auto-reply: the drip resumed and her answer was
 * never drafted). The layout is comment blocks between dashed rules, each opened by "Name, Mon D, YYYY, HH:MM". The
 * newest block is the person's message; it is read as a human reply, never as an autoresponder.
 */
const DESK_RULE = /^\s*-{10,}\s*$/;
const DESK_HEADER = /^\s*[^,\n]{1,80}, [A-Z][a-z]{2,8} \d{1,2}, \d{4},? \d{1,2}:\d{2}(?:\s*[AP]M)?(?:\s+[A-Z]{2,5}|\s+GMT[+-]?\d*)?\s*$/;
export function helpdeskComment(text: string): string | null {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l, i) => DESK_HEADER.test(l) && lines.slice(0, i).some((x) => DESK_RULE.test(x)));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => DESK_RULE.test(l));
  const body = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  return body || null;
}

/*
 * OUR EMAILS SAY A REPLY OF "NO" IS ENOUGH, so a reply that is that one word, and nothing but a signature under it, is
 * also an opt-out. "No" as a first line with anything more under it is not: the model or the word lists read the rest.
 * A signature is what follows "--", "Sent from my …" or a sign-off line, or a line right after the "no" that is only a
 * name: a title, a company and a number under it are signature too. A question under the name is not. When in doubt
 * between the two, we stop writing to them.
 */
export function isBareNo(words: string): boolean {
  const lines = words.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!/^no[.!]?$/i.test(lines[0] ?? "")) return false;
  const sig = lines.findIndex((l) => /^(?:--|—|__)$|^sent from my\b|^(?:thanks|thank you|best|cheers|regards|best regards|warmly|sincerely)[,!.]?$/i.test(l));
  const rest = lines.slice(1, sig < 0 ? undefined : sig);
  // A question mark that ends a word; one inside a signature's web address asks nothing.
  return rest.length === 0 || (/^\p{Lu}[\p{L}'.-]*(?: \p{Lu}[\p{L}'.-]*){0,2}$/u.test(rest[0]!) && !rest.some((l) => /\?(?=\s|$)/.test(l)));
}

export function classifyBrandReply(input: { subject: string; text: string; raw?: string; brandDomain?: string; notThese?: readonly string[]; helpdesk?: boolean }, now: Date): BrandReplyClass {
  const comment = helpdeskComment(input.text);
  const desk = Boolean(comment) || input.helpdesk === true;
  const words = comment ?? theirNewText(input.text);
  const bareNo = isBareNo(words);
  const said = { no: replyLooksLikeNo(input.subject) || replyLooksLikeNo(words), stop: bareNo || replyAsksToStop(input.subject) || replyAsksToStop(words) };
  const unread = INBOX_UNREAD.test(words);
  const machine = AUTO_SUBJECT.test(input.subject) || AUTO_BODY.test(words) || unread || (!desk && (looksLikeAutoAck(`${input.subject}\n${words}`) || machineSentHeaders(input.raw)));
  /*
   * A redirect counts from a person, a support desk's assistant, or an auto-reply ("this inbox isn't monitored, write to
   * X"). An out-of-office that names the day they are back, or offers the address only for urgent matters, is not one:
   * the drip waits for their return.
   */
  if (input.brandDomain && !said.no && !said.stop && !(machine && returnDateIn(words, now))) {
    const to = redirectAddressIn(words, input.brandDomain, input.notThese, machine);
    if (to) return machine ? { kind: "REDIRECT", to, machine: true } : { kind: "REDIRECT", to };
  }
  if (machine && unread) return { kind: "DEAD_INBOX", why: "they said this inbox isn't read" };
  if (machine) return { kind: "AUTO_REPLY", resumeAt: autoReplyResume(words, now) };
  if (said.stop) return { kind: "NO", unsubscribe: true };
  if (said.no) return { kind: "NO" };
  const why = noReplyNeeded(words);
  if (why) return { kind: "NO_REPLY_NEEDED", why };
  return { kind: "REPLY", intent: replyIntentOf(words) };
}

/** What a real reply wants from us: a call, a yes, or (anything else) a question. */
export function replyIntentOf(words: string): BrandReplyIntent {
  if (/\b(call|chat|meet|meeting|zoom|calendly|hop on|talk|speak|connect live|time next week|availability|available)\b/i.test(words)) return "CALL";
  if (/\b(send (?:it|me|over|more|the deck|the pitch|details)|deck|one[- ]?pager|pdf|deal sheet|pricing sheet|sponsorship (?:deck|packet|kit)|we(?:'re| are) interested|sounds (?:great|interesting|good)|count us in|we(?:'d| would) love to|let'?s do it|yes)\b/i.test(words)) return "YES";
  return "QUESTION";
}

/*
 * THE MODEL'S READ DECIDES FIRST; THE WORD LISTS ARE THE FALLBACK (owner, 17 Nov 2026: "maybe every email incoming to the
 * OS should be read that way"). With no model read, `classifyBrandReply` decides alone (reader WORD_LISTS). With one:
 *   - a stop from EITHER reader is a stop (safety: the word lists can only add a stop, never remove one);
 *   - a redirect is followed only when the model says it is INSTEAD of this address (never an out-of-office's
 *     "for urgent matters"), the address is in their own words, on the brand's own domain, and not the sender's own
 *     or a no-reply address (the caller then needs NeverBounce to clear it before anything is drafted); from a
 *     person or an auto-reply alike (owner, 23 Nov 2026);
 *   - an auto-reply that says nobody reads this inbox, or sends us to an address that fails those checks, stops the
 *     drip to this address (DEAD_INBOX); any other auto-reply or machine notice resumes the drip;
 *   - a no is the model's decline (the word lists' "no" counts only when no model answered, 22 Nov 2026);
 *   - nothing owed is "no reply needed"; anything owed is a reply drafted for her approval, with the model's intent
 *     (call, yes, question).
 */
export function decideBrandReply(
  input: { subject: string; text: string; raw?: string; brandDomain?: string; notThese?: readonly string[]; helpdesk?: boolean },
  read: InboundRead | null,
  now: Date,
): { cls: BrandReplyClass; reader: string } {
  const words = helpdeskComment(input.text) ?? theirNewText(input.text);
  const regex = classifyBrandReply(input, now);
  if (!read) return { cls: regex, reader: WORD_LISTS };
  if (read.wantsStop) return { cls: { kind: "NO", unsubscribe: true }, reader: read.reader };
  if (regex.kind === "NO" && regex.unsubscribe) return { cls: regex, reader: WORD_LISTS };
  const machine = read.senderKind === "auto_reply" || read.senderKind === "system";
  const instead = read.redirectKind === "instead" && read.redirectTo ? read.redirectTo : null;
  const to = instead ? verifiedRedirect(instead, words, input.brandDomain ?? "", input.notThese ?? []) : null;
  if (to && !read.declines) return { cls: machine ? { kind: "REDIRECT", to, machine: true } : { kind: "REDIRECT", to }, reader: read.reader };
  if (machine) {
    const own = (input.notThese ?? []).some((a) => a.trim().toLowerCase() === instead);
    if (read.inboxUnread) return { cls: { kind: "DEAD_INBOX", why: "they said this inbox isn't read" }, reader: read.reader };
    if (instead && !own) return { cls: { kind: "DEAD_INBOX", why: `the address they gave (${instead}) is not one we write to (not on their own domain or not in their words)` }, reader: read.reader };
    return { cls: { kind: "AUTO_REPLY", resumeAt: autoReplyResume(words, now) }, reader: read.reader };
  }
  if (read.declines) return { cls: { kind: "NO" }, reader: read.reader };
  if (!read.weOwe) return { cls: { kind: "NO_REPLY_NEEDED", why: read.nothingOwed ?? "NO_ASK" }, reader: read.reader };
  return { cls: { kind: "REPLY", intent: read.intent ?? "QUESTION" }, reader: read.reader };
}

/** A model's redirect address, kept only when it is in their words, on the brand's own domain, and not a no-reply. */
export function verifiedRedirect(address: string, words: string, brandDomain: string, notThese: readonly string[]): string | null {
  const addr = address.trim().toLowerCase();
  const domain = brandDomain.trim().toLowerCase();
  const at = addr.split("@")[1] ?? "";
  if (!domain || !words.toLowerCase().includes(addr)) return null;
  if (notThese.some((a) => a.trim().toLowerCase() === addr) || /^(?:no-?reply|do-?not-?reply|mailer-daemon|postmaster)@/.test(addr)) return null;
  return at === domain || at.endsWith(`.${domain}`) ? addr : null;
}

/**
 * REPLY-ALL (owner, 2 Nov 2026: "We thanked Mike for looping in Aaron but we didn't keep Aaron cc"). Our answer goes to
 * the sender of the brand's latest message, with everyone else on its To and Cc copied, so a person they looped in
 * stays on the thread. Our own addresses (any address on `ourDomains`) are left out. A message with no readable
 * header block goes to `fallbackTo` alone.
 */
export function replyAllRecipients(raw: string, fallbackTo: string, ourDomains: readonly string[]): { to: string; cc: string[] } {
  const head = raw.split(/\r?\n\r?\n/)[0] ?? "";
  const header = (name: string): string =>
    [...head.matchAll(new RegExp(`^${name}:[ \\t]*(.*(?:\\r?\\n[ \\t].*)*)`, "gim"))].map((m) => m[1]!.replace(/\r?\n[ \t]+/g, " ")).join(", ");
  const addresses = (v: string): string[] => (v.match(/[^\s<>,;:"'()]+@[^\s<>,;:"'()]+\.[a-z]{2,}/gi) ?? []).map((a) => a.toLowerCase());
  const ours = (a: string): boolean => ourDomains.some((d) => a.endsWith(`@${d.toLowerCase()}`));
  const fallback = fallbackTo.trim().toLowerCase();
  if (!/^from:/im.test(head)) return { to: fallback, cc: [] };
  const to = addresses(header("From")).find((a) => !ours(a)) ?? fallback;
  const cc = [...new Set([...addresses(header("To")), ...addresses(header("Cc"))])].filter((a) => a !== to && !ours(a));
  return { to, cc };
}

/**
 * Where the deal moves when her answer goes. A call the BRAND asked for is a call. Nothing else moves it to CALL
 * (owner, 26 Oct 2026): Wynn never asks for one, so a yes or a question stays where it is until they propose one.
 */
export function stageAfterReply(intent: BrandReplyIntent, from: string): string | null {
  if (intent === "CALL" && (from === "PROSPECT" || from === "PITCHED")) return "CALL";
  return null;
}

/**
 * The levels and prices as a brand reads them: that brand's own levels when given (the sheet's, per event, lowest
 * first), else the cash levels any brand may see. Never Title or in-kind unless the brand's levels carry them.
 */
export function tierLines(levels?: ReadonlyArray<{ label: string; priceUsd: number | null; head: string; adds: readonly string[] }>): string[] {
  if (levels) return levels.map((l) => `${l.label}, ${l.priceUsd ? `$${l.priceUsd.toLocaleString("en-US")} per event` : "in kind"}: ${l.head ? `${l.head} ` : ""}${l.adds.join("; ")}`);
  return TLC_TIER_KEYS.filter((k) => k !== "TITLE" && k !== "PRODUCT").map((k) => {
    const t = TLC_TIERS[k];
    return `${t.label}, $${t.priceUsd!.toLocaleString("en-US")} per event: ${t.gets}`;
  });
}

export interface ReplyDraftInput {
  intent: BrandReplyIntent;
  brand: string;
  contactName: string | null;
  topic: string;
  month: string;
  theirText: string;
  pitchUrl: string | null;
  callLink: string | null;
}

/**
 * WYNN'S STANDING RULES, AS THE DRAFT READS THEM (owner, 26 Oct 2026). Rows of `tlc_wynn_rule`; `code` marks the
 * ones the code enforces as well as the prompt.
 */
export interface WynnRule { code: string | null; rule: string }
export const NO_MONEY_EARLY = "NO_MONEY_EARLY";
/** The rule whose text IS the facts of who we are; the prompt and the fallback both read that one row. */
export const WHO_WE_ARE = "WHO_WE_ARE";
/** Wynn never suggests or asks for a call; the brand may propose one. Deals close over email. */
export const NO_CALL_ASK = "NO_CALL_ASK";
/** The default next step when Wynn may not ask for a call (her NO_CALL_ASK rule); one text with the drip's email 2. */
export const THREE_THINGS_OFFER = TLC_SAMPLES_OFFER;
/** We host every segment or bring in a host; a brand never has to send a rep or speaker unless it wants to. */
export const WE_HOST = "WE_HOST";
/** A draft that puts a brand's people on the hook for a segment ("your team leads X", "send a speaker"). */
export const BRAND_MUST_STAFF = /\byour (?:team|people|staff|experts?|reps?|founder)\s+(?:will\s+)?(?:leads?|runs?|hosts?|presents?|teach(?:es)?|demos?|walks?)\b|\b(?:send|bring|provide)\s+(?:a|an|your|one of your)\s+(?:rep|representative|speaker|presenter|host|expert)s?\b/i;
/** A draft asking for a call (or a time, or a calendar slot) the brand did not propose. */
export const CALL_ASK = /\b(?:(?:a |the )?(?:quick |short |brief )?(?:call|zoom|phone call|video call)\b(?! you (?:asked|proposed|suggested))|hop on|jump on|book a time|pick a time|times? that suits?|calendar link|calendly)\b/i;
/** Before a call has happened: the stages in which the no-money rule holds. */
export const BEFORE_A_CALL: readonly string[] = ["PROSPECT", "PITCHED", "CALL"];

export function noMoneyNow(rules: readonly WynnRule[], stage: string): boolean {
  return rules.some((r) => r.code === NO_MONEY_EARLY) && BEFORE_A_CALL.includes(stage);
}

/** Money words in a draft: a price, a dollar amount, a budget or a partnership tier. */
export const MONEY_WORDS = /\$\s?\d|\b\d[\d,.]*\s?(?:k|usd|dollars)\b|\b(?:price|prices|pricing|priced|cost|costs|budget|budgets|fee|fees|rate card|tier|tiers|title partner|presenting partner|lead partner|sponsorship levels?|partnership levels?)\b/i;

/**
 * HER WHOLE NOTE, AND ONLY HERS (owner, 26 Oct 2026). Her note on TLR-EL84CT was cut at 600 characters, which
 * dropped her last instructions (research, a report, a new draft). The quoted email is already gone (newTextOf);
 * this takes off her signature and phone footer, and nothing else. NOTE_MAX is a guard against a pasted thread,
 * not a limit on her: past it the note says where it was cut, never silently.
 */
export const NOTE_MAX = 8000;
export function herNoteOf(said: string, ownerName: string): string {
  const first = ownerName.split(/\s+/)[0] ?? ownerName;
  const lines = said.replace(/\r\n/g, "\n").split("\n");
  const sig = lines.findIndex((l) => /^\s*(?:--|—|__)\s*$/.test(l) || /^\s*Sent from my\b/i.test(l) || new RegExp(`^\\s*(?:${first}|${ownerName}|ST)\\s*$`, "i").test(l));
  const kept = (sig >= 0 ? lines.slice(0, sig) : lines).join("\n").trim()
    // A sign-off on its own last line ("Thanks," / "Best,") is not an instruction.
    .replace(/\n\s*(?:thanks|thank you|best|cheers|xx?o?|regards|warmly)[,!.]?\s*$/i, "")
    .trim();
  return kept.length <= NOTE_MAX ? kept : `${kept.slice(0, NOTE_MAX)}\n[… her note was cut here at ${NOTE_MAX.toLocaleString("en-US")} of ${kept.length.toLocaleString("en-US")} characters; the whole note is on the reply row]`;
}

/** She asked Wynn to find something out before he writes again. */
export function wantsResearch(note: string): boolean {
  return /\b(?:research|report|look into|look up|find out|dig into|figure out|investigate)\b/i.test(note);
}

/**
 * THE STANDING PARTS OF A NOTE. A sentence that tells Wynn how to behave in general (don't…, never…, always…,
 * no…, lead with…, from now on…) is kept as one of his rules for every later draft; a sentence about this brand
 * alone is followed in this draft and not kept.
 */
const STANDING_CUE = /\b(?:don'?t|do not|never|always|no more|stop|avoid|from now on|going forward|in future|every time|lead with|make sure|i prefer)\b/i;
export function standingRulesIn(note: string): string[] {
  const sentences = note.replace(/\s+/g, " ").split(/(?<=[.!?;])\s+|\s+-\s+/).map((x) => x.trim()).filter(Boolean);
  // A sentence that hands Wynn an address is about THAT brand (services/tlcOwnerInstruction.ts applies it), never a
  // rule for every brand: on 29 Oct 2026 "<address>.When pitching <name>'s partnership team, do not frame this…" became one.
  return [...new Set(sentences.filter((x) => STANDING_CUE.test(x) && x.length >= 12 && x.length <= 400 && !namesAnAddress(x)).map((x) => x.replace(/[;]$/, "")))];
}

export interface ResearchReport { care: string[]; value: string[]; sources: Array<{ title: string; url: string }> }

/** Wynn's research answer, read strictly: at least one point in each part and one real source, or nothing. */
export function readResearch(raw: Record<string, unknown> | null): ResearchReport | null {
  if (!raw) return null;
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean).slice(0, 6) : []);
  const sources = (Array.isArray(raw.sources) ? raw.sources : [])
    .map((x) => (x && typeof x === "object" ? { title: String((x as Record<string, unknown>).title ?? "").trim(), url: String((x as Record<string, unknown>).url ?? "").trim() } : { title: "", url: "" }))
    .filter((x) => /^https?:\/\/\S+$/.test(x.url))
    .slice(0, 8);
  const r = { care: list(raw.care), value: list(raw.value), sources };
  return r.care.length && r.value.length && r.sources.length ? r : null;
}

/** The short plain report that goes ABOVE the new draft in her approval email. */
export function reportText(brand: string, r: ResearchReport): string {
  return [
    `WYNN'S REPORT ON ${brand.toUpperCase()} (you asked for research)`,
    "",
    "What they care about now",
    ...r.care.map((x) => `- ${x}`),
    "",
    "The value we bring them",
    ...r.value.map((x) => `- ${x}`),
    "",
    "Sources",
    ...r.sources.map((x) => `- ${x.title || x.url}: ${x.url}`),
  ].join("\n");
}

/** The answer when the model is unavailable: plain, short, true, and in her voice. Signature added after. */
export function fallbackReplyBody(i: ReplyDraftInput, monthWords: (m: string) => string, opts: { noMoney?: boolean; whoWeAre?: string | null } = {}): string {
  const hi = i.contactName ? `Hi ${i.contactName.split(" ")[0]},` : "Hi,";
  // NEVER A CALL WE ASK FOR (owner, 1 Nov 2026, standing): the next step is the offer of three things.
  const call = THREE_THINGS_OFFER;
  // They proposed the call: she says yes to it (their proposal, not Wynn's ask).
  const theirCall = i.callLink ? `Happy to talk. Here is my calendar, pick whatever suits you: ${i.callLink}` : "Happy to talk. Send me the times that suit you and I will send an invitation.";
  if (i.intent === "CALL") return [hi, "", "Thank you for coming back to me.", "", theirCall].join("\n");
  if (i.intent === "YES") {
    return [hi, "", `Thank you for coming back to me. Here is the one-page pitch for The Learning Club: ${i.topic}, in ${monthWords(i.month)}. The PDF is attached${i.pitchUrl ? `, and it is also here: ${i.pitchUrl}` : "."}`, "", call].join("\n");
  }
  if (opts.noMoney) {
    return [
      hi,
      "",
      "Thank you for coming back to me.",
      ...(opts.whoWeAre ? [`A little about us: ${opts.whoWeAre}`] : []),
      `In ${monthWords(i.month)} (the month may move, and the club may repeat) the club is ${i.topic}: a small, hands-on room where guests spend the evening making something with their own hands. We would love to partner with you to build something special around it.`,
      "",
      "Who are the people you most want to reach? I would love to explore together how we reach them.",
      "",
      call,
    ].join("\n");
  }
  return [
    hi,
    "",
    `Thank you for coming back to me. The Learning Club is a small, hands-on room in New York: in ${monthWords(i.month)} the club is ${i.topic}, and guests spend the evening making something with their own hands.`,
    "",
    "What I have in mind is a partnership at one of these levels, shaped around what your team wants from the room:",
    ...tierLines().map((l) => `- ${l}`),
    "",
    call,
  ].join("\n");
}
