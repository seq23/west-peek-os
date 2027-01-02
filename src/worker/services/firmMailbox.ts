import { splitQuoted } from "../../shared/intake/replyBody";
import { PARTNERS, isPartnerEmail } from "../../shared/registry/partners";
import { messageReference } from "../../shared/email/thread";
import { strippedSubject } from "../../shared/intake/emailTriggers";
import type { Env } from "../env";
import { GMAIL_COMPOSE_SCOPE, sendViaGmail, type GmailSendResult } from "../effects/googleClient";
import { decodeHeader, readMail } from "../effects/mail";
import { isServiceAccountConfigured, serviceAccountToken } from "../effects/googleWorkspaceClient";
import { redactInputs } from "../ai/scrub";

/**
 * THE FIRM'S OWN MAILBOXES, WITH NOBODY SIGNED IN (her words, 14 Dec 2026: the West Peek agents "should have 24/7 full
 * time access" to the firm's info mailbox "to send and receive and read and each of our chiefs of staff should have
 * access to our westpeek emails"). West Peek's Google Workspace lets the firm's service account read and send or draft
 * as a mailbox on its domain, so there is no sign-in to expire and no partner to wait for.
 *
 *   the info mailbox   every employee: search and open (the `inbox` action), send and reply (chiefCorrespondence.ts,
 *                      one partner's yes per email), and its new mail is worked by the same front door as os@.
 *   a partner's own    that partner's chief of staff alone (chiefAccounts.ts#chiefAccountGate).
 *
 * The info mailbox's address is a setting the owner sets (WP_OS_INFO_MAILBOX); unset, every road here is off and says
 * so. An address is only ever one of these three, chosen in code and never taken from a model's words: the permission
 * itself would reach any mailbox on the domain.
 */
export function infoMailbox(env: Env): string | null {
  const set = (env.WP_OS_INFO_MAILBOX ?? "").trim().toLowerCase();
  const domains = PARTNERS.map((p) => p.email.toLowerCase().split("@")[1]);
  return /^[^\s@]+@[^\s@]+$/.test(set) && domains.includes(set.split("@")[1]) ? set : null;
}

export function isFirmMailbox(env: Env, address: string): boolean {
  const a = address.toLowerCase();
  return a === infoMailbox(env) || PARTNERS.some((p) => p.email.toLowerCase() === a);
}

export const firmMailReady = (env: Env): boolean => isServiceAccountConfigured(env);

const READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";

/** A token for one of the firm's mailboxes; null when the firm's key is not set. Throws when Google refuses. */
export async function firmMailToken(env: Env, address: string | null, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (!address || !isFirmMailbox(env, address) || !firmMailReady(env)) return null;
  return serviceAccountToken(env, [READ_SCOPE, GMAIL_COMPOSE_SCOPE], address.toLowerCase(), fetchImpl);
}

interface Meta { id: string; threadId: string; at: number; header: (name: string) => string; snippet: string }

async function gmail<T>(token: string, path: string, fetchImpl: typeof fetch): Promise<T> {
  const res = await fetchImpl(`${API}/${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Gmail answered ${res.status}`);
  return (await res.json()) as T;
}

const WANTED = ["From", "To", "Subject", "Date", "Message-ID", "References", "List-Unsubscribe", "Precedence", "Auto-Submitted"];

async function metaOf(token: string, id: string, fetchImpl: typeof fetch): Promise<Meta> {
  const m = await gmail<{ id: string; threadId?: string; internalDate?: string; snippet?: string; payload?: { headers?: Array<{ name?: string; value?: string }> } }>(
    token, `messages/${id}?format=metadata&${WANTED.map((h) => `metadataHeaders=${h}`).join("&")}`, fetchImpl);
  const headers = m.payload?.headers ?? [];
  return { id: m.id, threadId: m.threadId ?? "", at: Number(m.internalDate ?? 0), snippet: m.snippet ?? "",
    header: (name) => headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "" };
}

async function rawOf(token: string, id: string, fetchImpl: typeof fetch): Promise<string> {
  const m = await gmail<{ raw?: string }>(token, `messages/${id}?format=raw`, fetchImpl);
  const bin = atob(String(m.raw ?? "").replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

const addressIn = (from: string): string => (/<([^<>\s]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();
/** The same subject once Re:, Fwd:, tags, spacing and case are set aside. */
export const sameSubject = (a: string, b: string): boolean => {
  const plain = (s: string) => strippedSubject(s).replace(/\s+/g, " ").trim().toLowerCase();
  return plain(a) === plain(b);
};
const idOk = (id: string): boolean => /^[A-Za-z0-9_-]{5,64}$/.test(id);

/** A sign-in code, link or password notice: its words are never handed to an employee (the mailbox is also a login). */
const SIGN_IN_MAIL = /\b(?:verification code|security code|sign[- ]?in|log[- ]?in|one[- ]time|passcode|password|magic link|2fa|two[- ]factor|confirm your email)\b/i;

// ── Read ─────────────────────────────────────────────────────────────────────────────────────

export const INBOX_LIST_MAX = 10;
const OPEN_MAX_CHARS = 12_000;

/**
 * What an employee sees of the info mailbox: the newest matches for a Gmail search, one line each with its id, or one
 * whole message when `open` names an id from that list. Read-only: nothing is marked, moved or changed.
 */
export async function readInfoInbox(env: Env, ask: { query?: string; open?: string }, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; text: string }> {
  try {
    const token = await firmMailToken(env, infoMailbox(env), fetchImpl);
    if (!token) return { ok: false, text: "The info mailbox could not be read: it is not set up here." };
    if (ask.open) {
      if (!idOk(ask.open)) return { ok: false, text: "That is not a message id from the inbox list." };
      const meta = await metaOf(token, ask.open, fetchImpl);
      if (SIGN_IN_MAIL.test(meta.header("subject"))) return { ok: true, text: `Message ${meta.id} is a sign-in or security notice; its words are not shown.` };
      const mail = await readMail(await rawOf(token, ask.open, fetchImpl));
      const text = [`From: ${meta.header("from")}`, `To: ${meta.header("to")}`, `Date: ${meta.header("date")}`, `Subject: ${meta.header("subject")}`, "", mail.text.slice(0, OPEN_MAX_CHARS),
        ...(mail.files.length ? ["", `Files attached: ${mail.files.length}`] : [])].join("\n");
      return { ok: true, text: redactInputs([text]).inputs[0]! };
    }
    const query = (ask.query ?? "in:inbox").slice(0, 300);
    const list = await gmail<{ messages?: Array<{ id: string }> }>(token, `messages?maxResults=${INBOX_LIST_MAX}&q=${encodeURIComponent(query)}`, fetchImpl);
    const metas = await Promise.all((list.messages ?? []).map((m) => metaOf(token, m.id, fetchImpl)));
    if (!metas.length) return { ok: true, text: `Nothing in the info mailbox matches "${query}".` };
    const lines = metas.map((m) => `[${m.id}] ${m.header("date")} · ${m.header("from")} · ${m.header("subject")} · ${SIGN_IN_MAIL.test(m.header("subject")) ? "(sign-in notice, not shown)" : m.snippet.slice(0, 160)}`);
    return { ok: true, text: redactInputs([lines.join("\n")]).inputs[0]! };
  } catch (err) {
    return { ok: false, text: `The info mailbox could not be read just now (${err instanceof Error ? err.message.slice(0, 160) : "unknown"}). This is not "no mail".` };
  }
}

/** The conversation a reply belongs to, from the message it answers. */
export async function infoThread(env: Env, messageId: string, fetchImpl: typeof fetch = fetch): Promise<{ gmail_thread_id: string; in_reply_to: string; references: string[] } | null> {
  if (!idOk(messageId)) return null;
  const token = await firmMailToken(env, infoMailbox(env), fetchImpl);
  if (!token) return null;
  const meta = await metaOf(token, messageId, fetchImpl);
  const replyTo = meta.header("message-id").replace(/^<|>$/g, "");
  if (!replyTo || !meta.threadId) return null;
  return { gmail_thread_id: meta.threadId, in_reply_to: replyTo, references: [...meta.header("references").matchAll(/<([^<>\s]+)>/g)].map((x) => x[1]!) };
}

/** Somebody outside the firm whose newest email to the info mailbox has no answer from us. */
export interface InfoWaiting { messageId: string; threadId: string; ids: string[]; from: string; name: string; subject: string; at: number }
interface ThreadMail { id: string; at: number; sent: boolean; header: (name: string) => string }

async function threadMails(token: string, threadId: string, fetchImpl: typeof fetch): Promise<ThreadMail[]> {
  const t = await gmail<{ messages?: Array<{ id: string; internalDate?: string; labelIds?: string[]; payload?: { headers?: Array<{ name?: string; value?: string }> } }> }>(
    token, `threads/${threadId}?format=metadata&${WANTED.map((h) => `metadataHeaders=${h}`).join("&")}`, fetchImpl);
  return (t.messages ?? []).filter((m) => !m.labelIds?.includes("DRAFT")).map((m) => ({ id: m.id, at: Number(m.internalDate ?? 0), sent: Boolean(m.labelIds?.includes("SENT")),
    header: (name: string) => m.payload?.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "" })).sort((a, b) => a.at - b.at);
}

/** The thread's last word is an outsider's own email: nobody here, a partner writing from elsewhere included, came after it. */
function waitingIn(mails: readonly ThreadMail[], own: string): ThreadMail[] {
  const out: ThreadMail[] = [];
  for (const m of [...mails].reverse()) {
    const from = addressIn(m.header("from"));
    if (m.sent || from === own || isPartnerEmail(from) || !writtenToUs(m.header, own) || SIGN_IN_MAIL.test(m.header("subject"))) break;
    out.push(m);
  }
  return out;
}

const writtenSince = async (token: string, to: string, at: number, fetchImpl: typeof fetch, only?: Only): Promise<boolean> =>
  Boolean((await gmail<{ messages?: unknown[] }>(token, `messages?maxResults=1&q=${encodeURIComponent(`in:sent to:${to} after:${Math.floor(at / 1000)}${only?.tested(to) ? " -subject:test" : ""}`)}`, fetchImpl)).messages?.length);

/** Which emails count. A round-up's TEST and the real one never see each other's mail, so neither hides a real email. */
export interface Only { has: (from: string, subject: string) => boolean; tested: (to: string) => boolean }

/** Everyone waiting on the info mailbox, one entry a person, newest email first. Throws when Google cannot be read: never "nobody". */
export async function waitingOnInfo(env: Env, now: Date, days: number, fetchImpl: typeof fetch = fetch, only?: Only): Promise<InfoWaiting[]> {
  const own = infoMailbox(env);
  const token = own ? await firmMailToken(env, own, fetchImpl) : null;
  if (!own || !token) throw new Error("the info mailbox is not set up here");
  const threads = new Set<string>();
  let page: string | undefined;
  do {
    const q = encodeURIComponent(`-in:sent -in:drafts -in:chats after:${Math.floor(now.getTime() / 1000) - days * 86_400}`);
    const list = await gmail<{ messages?: Array<{ threadId?: string }>; nextPageToken?: string }>(token, `messages?maxResults=500&q=${q}${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`, fetchImpl);
    for (const m of list.messages ?? []) if (m.threadId) threads.add(m.threadId);
    page = list.nextPageToken;
  } while (page);
  const people = new Map<string, InfoWaiting>();
  const all = [...threads];
  for (let i = 0; i < all.length; i += 20) {
    const read = await Promise.all(all.slice(i, i + 20).map(async (id) => ({ id, mails: waitingIn(await threadMails(token, id, fetchImpl), own) })));
    for (const { id, mails } of read) {
      // Each person in the thread on their own, so a colleague's "thanks" never hides somebody's question.
      for (const from of new Set(mails.map((m) => addressIn(m.header("from"))))) {
      const theirs = mails.filter((m) => addressIn(m.header("from")) === from && (!only || only.has(from, m.header("subject")))), newest = theirs[0];
      if (!newest) continue;
      const sender = newest.header("from");
      const had = people.get(from);
      const entry = { messageId: newest.id, threadId: id, ids: theirs.map((m) => m.id), from, name: sender.replace(/<[^>]*>/, "").replace(/"/g, "").trim() || from, subject: newest.header("subject"), at: newest.at };
      people.set(from, !had ? entry : had.at >= entry.at ? { ...had, ids: [...had.ids, ...entry.ids] } : { ...entry, ids: [...entry.ids, ...had.ids] });
      }
    }
  }
  const out: InfoWaiting[] = [];
  for (const p of people.values()) if (!(await writtenSince(token, p.from, p.at, fetchImpl, only))) out.push(p);
  return out;
}

/** The same person, read again just before anything is shown or sent. Throws when it cannot be read. */
export async function infoStillWaiting(env: Env, o: { threadId: string; messageId: string; from: string; at: number }, fetchImpl: typeof fetch = fetch, only?: Only): Promise<"waiting" | "answered" | "wrote_again"> {
  const own = infoMailbox(env);
  const token = own ? await firmMailToken(env, own, fetchImpl) : null;
  if (!own || !token) throw new Error("the info mailbox is not set up here");
  const mails = waitingIn(await threadMails(token, o.threadId, fetchImpl), own).filter((m) => addressIn(m.header("from")) === o.from && (!only || only.has(o.from, m.header("subject"))));
  if (!mails.length || (await writtenSince(token, o.from, o.at, fetchImpl, only))) return "answered";
  return mails[0]!.id === o.messageId ? "waiting" : "wrote_again";
}

/** Has this person written to the info mailbox lately? A chief writing to them is answering it, whatever the chief calls it. */
export async function wroteToInfo(env: Env, address: string, now = new Date(), fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const token = await firmMailToken(env, infoMailbox(env), fetchImpl);
  if (!token) throw new Error("the info mailbox is not set up here");
  const q = encodeURIComponent(`from:${address} after:${Math.floor(now.getTime() / 1000) - 60 * 86_400}`);
  return Boolean((await gmail<{ messages?: unknown[] }>(token, `messages?maxResults=1&q=${q}`, fetchImpl)).messages?.length);
}

/**
 * What they wrote, newest first, as plain text. `written` is only what they typed: history quoted under it can hold a
 * partner's own mail, so it is never given to a model. `whole` is for code's own checks.
 */
export async function infoWords(env: Env, ids: readonly string[], fetchImpl: typeof fetch = fetch): Promise<{ written: string; whole: string; typed: boolean }> {
  const token = await firmMailToken(env, infoMailbox(env), fetchImpl);
  if (!token) throw new Error("the info mailbox is not set up here");
  const mails = await Promise.all(ids.slice(0, 3).map(async (id) => (await readMail(await rawOf(token, id, fetchImpl))).text));
  const typed = mails.map((m) => splitQuoted(m).written.trim().slice(0, 3000));
  return { written: redactInputs([typed.filter(Boolean).join("\n\n--- their earlier email ---\n\n")]).inputs[0]!, whole: mails.join("\n"), typed: typed.some(Boolean) };
}

/**
 * A later direct reply from the info mailbox, including replies written in Gmail itself. Read metadata only.
 * `subject`, when given, must be the original's too. `answers_sender` is true only when the reply was addressed to the
 * person who wrote the original and is not an automatic one.
 */
export async function sentInfoReply(env: Env, original: { message_id: string; from_address: string; to_address: string | null; subject?: string }, fetchImpl: typeof fetch = fetch) {
  const own = infoMailbox(env);
  const reference = messageReference(original.message_id);
  if (!own || own !== original.to_address?.toLowerCase() || !reference) return null;
  const token = await firmMailToken(env, own, fetchImpl);
  if (!token) return null;

  const matches = await gmail<{ messages?: Array<{ id: string; threadId: string }>; nextPageToken?: string }>(
    token, `messages?maxResults=2&q=${encodeURIComponent(`rfc822msgid:${reference}`)}`, fetchImpl);
  const [match] = matches.messages ?? [];
  if (!match || matches.messages?.length !== 1 || matches.nextPageToken || !idOk(match.threadId)) return null;

  interface ThreadMessage {
    id: string;
    internalDate?: string;
    labelIds?: string[];
    payload?: { headers?: Array<{ name: string; value: string }> };
  }
  const thread = await gmail<{ messages?: ThreadMessage[] }>(
    token, `threads/${match.threadId}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=From&${["In-Reply-To", "Subject", "To", "Cc", "Auto-Submitted"].map((h) => `metadataHeaders=${h}`).join("&")}`, fetchImpl);
  const header = (message: ThreadMessage, name: string) =>
    message.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "";
  const source = thread.messages?.find((m) => m.id === match.id &&
    messageReference(header(m, "message-id")) === reference &&
    addressIn(header(m, "from")) === addressIn(original.from_address) &&
    (original.subject === undefined || sameSubject(decodeHeader(header(m, "subject")), original.subject)));
  const received = Number(source?.internalDate);
  if (!Number.isFinite(received) || received <= 0) return null;

  const replies = (thread.messages ?? []).filter((m) => m.id !== match.id && idOk(m.id) &&
    m.labelIds?.includes("SENT") && !m.labelIds.includes("DRAFT") && Number(m.internalDate) > received &&
    addressIn(header(m, "from")) === own && messageReference(header(m, "in-reply-to")) === reference);
  const answersSender = (m: ThreadMessage) => /^(?:no)?$/i.test(header(m, "auto-submitted").trim()) &&
    `${header(m, "to")},${header(m, "cc")}`.split(",").some((a) => addressIn(a) === addressIn(original.from_address));
  const answer = replies.find(answersSender);
  const reply = answer ?? replies[0];
  const sentAt = Number(reply?.internalDate);
  return reply && Number.isFinite(sentAt) ? { thread_id: match.threadId, message_id: reply.id, sent_at_ms: sentAt, answers_sender: Boolean(answer) } : null;
}

// ── Send ─────────────────────────────────────────────────────────────────────────────────────

/** Send from the info mailbox. Called only by the executor, after the approval is checked. Refuses; never another sender. */
export async function sendAsInfo(
  env: Env,
  message: { to: string; subject: string; text: string; fromName: string; inReplyTo?: string; threadId?: string; references?: readonly string[] },
  fetchImpl: typeof fetch = fetch,
): Promise<GmailSendResult> {
  const from = infoMailbox(env);
  const token = await firmMailToken(env, from, fetchImpl);
  if (!from || !token) throw new Error("NAMED STOP [INFO_MAILBOX_UNAVAILABLE]: nothing sent; the info mailbox is not set up here");
  return sendViaGmail(token, { ...message, from }, fetchImpl);
}

// ── Receive ──────────────────────────────────────────────────────────────────────────────────

const CURSOR = "info_inbox:cursor_ms";
/** Google dates mail to the whole second, so the ones already handled in the cursor's own second are remembered by id. */
const HANDLED = "info_inbox:handled_at_cursor";
const second = (ms: number) => Math.floor(ms / 1000);
const EVERY_MINUTES = 5;
const PER_TICK = 10;
/** More than one tick works, so mail the clock second already counted never fills the read. */
const OLDEST_READ = 50;
/** Account notices (the bank, the card processor): kept in the mailbox for anyone to read, never made into a task. */
const NOTICE_DOMAINS = ["mercury.com", "stripe.com", "google.com", "cloudflare.com", "github.com", "anthropic.com"];

/**
 * Is this a message somebody wrote to the firm? Judged on the envelope alone, never on its words: our own agents
 * (joinwestpeek.com, and the mailbox itself) would loop; a list, a bulk send, an auto-reply or a no-reply address has
 * nobody to answer. A partner's own email always counts. Pure.
 */
export function writtenToUs(header: (name: string) => string, ownAddress: string): boolean {
  const from = addressIn(header("from"));
  if (PARTNERS.some((p) => p.email.toLowerCase() === from)) return true;
  const domain = from.split("@")[1] ?? "";
  if (!domain || from === ownAddress || domain === "joinwestpeek.com") return false;
  if (NOTICE_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return false;
  if (header("list-unsubscribe") || /\b(?:bulk|list|junk)\b/i.test(header("precedence"))) return false;
  if (header("auto-submitted") && !/^no$/i.test(header("auto-submitted").trim())) return false;
  // login@, verify@ and their like send sign-in codes: each one used to open a card asking what it was. The whole name
  // before the @, so somebody writing from login.labs@ is still a person.
  return !/^(?:no-?reply|do-?not-?reply|notifications?|alerts?|mailer-daemon|postmaster|bounces?)\b|^(?:log-?in|sign-?in|verify|verification|otp)@/.test(from);
}

/**
 * New mail in the info mailbox, worked through the same front door as os@: stored, read once, routed to the employee
 * who owns it, deduplicated by its Message-ID (an email sent to both addresses is one email). Every five minutes on the
 * Worker's own clock, day and night. The cursor moves only past what was handled, so Google being down loses nothing.
 */
/**
 * D6 (24 Dec 2026): Google writes its verdict ABOVE everything the sender wrote, so only the topmost
 * Authentication-Results counts, and only when it is Google's. Every other one is cut from the copy that is kept,
 * so a later re-read of the stored message judges exactly what this read judged.
 */
export function onlyGooglesVerdict(raw: string): { raw: string; verdict: string | null } {
  const end = /\r?\n\r?\n/.exec(raw)?.index ?? raw.length;
  const fields = raw.slice(0, end).split(/\r?\n(?![ \t])/);
  const claims = fields.filter((f) => /^authentication-results\s*:/i.test(f));
  const top = claims[0]?.replace(/\r?\n[ \t]+/g, " ").replace(/^authentication-results\s*:\s*/i, "") ?? "";
  const verdict = /^mx\.google\.com\s*;/i.test(top) ? top : null;
  const kept = fields.filter((f) => !claims.includes(f) || (verdict !== null && f === claims[0]));
  return { raw: kept.join("\r\n") + raw.slice(end), verdict };
}

export async function sweepInfoInbox(env: Env, now: Date, fetchImpl: typeof fetch = fetch): Promise<Array<{ id: string; did: string }>> {
  const own = infoMailbox(env);
  if (now.getUTCMinutes() % EVERY_MINUTES !== 0 || !own || !firmMailReady(env) || !env.WP_OS_KV) return [];
  const since = Number(await env.WP_OS_KV.get(CURSOR));
  if (!since) {
    // The first run starts from now: the mail already there was handled by a person.
    await env.WP_OS_KV.put(CURSOR, String(now.getTime()));
    await env.WP_OS_KV.put(HANDLED, JSON.stringify({ second: second(now.getTime()), ids: [] }));
    return [{ id: "-", did: "started watching" }];
  }
  // Loaded here, not at the top: the door reaches the executor, and the executor sends through this file.
  const { handleInboundEmail, headersOfRaw } = await import("../effects/inboundEmail");
  const { recordStop } = await import("./outsideStop");
  const token = (await firmMailToken(env, own, fetchImpl))!;
  // Google lists the newest first, so after an outage every page is read and the oldest are worked first: with only the
  // first page, the cursor moved past whatever came before it. Mail a person has already archived counts too.
  const before = JSON.parse((await env.WP_OS_KV.get(HANDLED)) ?? "null") as { second: number; ids: string[] } | null;
  const handled = new Set(before?.ids);
  const ids: string[] = [];
  let page: string | undefined;
  do {
    const q = encodeURIComponent(`-in:sent -in:drafts -in:chats after:${second(since)}`);
    const list = await gmail<{ messages?: Array<{ id: string }>; nextPageToken?: string }>(token, `messages?maxResults=500&q=${q}${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`, fetchImpl);
    ids.push(...(list.messages ?? []).map((m) => m.id).filter((id) => !handled.has(id)));
    page = list.nextPageToken;
  } while (page);
  const metas = (await Promise.all(ids.slice(-OLDEST_READ).map((id) => metaOf(token, id, fetchImpl)))).filter((m) => (before ? second(m.at) >= second(since) : m.at > since)).sort((a, b) => a.at - b.at).slice(0, PER_TICK);
  const out: Array<{ id: string; did: string }> = [];
  let at = before ?? { second: second(since), ids: [] as string[] };
  for (const meta of metas) {
    if (writtenToUs((name) => meta.header(name), own)) {
      const raw = await rawOf(token, meta.id, fetchImpl);
      const headers = headersOfRaw(raw);
      // Kept before anything else works the email; if it cannot be kept, the email is read again next time. One whose
      // words cannot be read never holds up the rest: the door below puts it on the desk.
      const words = await readMail(raw).then((m) => m.text, () => "");
      await recordStop(env, { from: addressIn(meta.header("from")), text: words, messageId: meta.id });
      // Only Google's own verdict on who sent it: a sender can write this header into their own message.
      const seenByGoogle = onlyGooglesVerdict(raw);
      headers.delete("authentication-results");
      if (seenByGoogle.verdict) headers.set("authentication-results", seenByGoogle.verdict);
      const bytes = new TextEncoder().encode(seenByGoogle.raw);
      try {
        await handleInboundEmail({ from: addressIn(meta.header("from")), to: own, headers, raw: new Blob([bytes as BlobPart]).stream(), rawSize: bytes.byteLength }, env, { fromFirmMailbox: true });
        out.push({ id: meta.id, did: "worked" });
        // A partner's yes here approved nothing: they are told once (infoYesNotice.ts). Never holds up the mail.
        await import("./infoYesNotice")
          .then((m) => m.tellPartnerYesNotCounted(env, { headers, raw: seenByGoogle.raw, own }))
          .catch((err) => console.error("the yes-not-counted notice failed; the email itself was worked", err));
      } catch (err) {
        // The door has already put it on the desk (`raiseUnreadMail`); one bad email never holds up the next.
        out.push({ id: meta.id, did: `could not be worked: ${err instanceof Error ? err.message.slice(0, 120) : "unknown"}` });
      }
    } else out.push({ id: meta.id, did: "a notice, left in the inbox" });
    // The ids first: a stop between the two writes works nothing twice; one before both works that one email again. None is skipped.
    at = at.second === second(meta.at) ? { ...at, ids: [...at.ids, meta.id] } : { second: second(meta.at), ids: [meta.id] };
    await env.WP_OS_KV.put(HANDLED, JSON.stringify(at));
    await env.WP_OS_KV.put(CURSOR, String(meta.at));
  }
  return out;
}
