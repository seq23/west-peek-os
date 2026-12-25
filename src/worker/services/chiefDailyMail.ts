import type { Env } from "../env";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { boundedText, readChiefWorkspace, workspaceRequest } from "../effects/chiefGoogleWorkspace";
import { chiefAccountGate, chiefAccountList, chiefGoogleAccess } from "./chiefAccounts";
import { infoMailbox } from "./firmMailbox";
import { redactInputs } from "../ai/scrub";
import { CHIEF_ADDRESSES } from "../../shared/intake/chiefCc";

/*
 * THE DAILY MAIL READ (chiefs step 5). One call reads every inbox the chief may read for its partner and hands back a
 * compact list (sender, subject, date, snippet, thread id): the chief opens only the threads that need the partner,
 * through read_workspace, and drafts through the existing draft door. Each account's outcome is recorded against the
 * card, so the day's note can never call an inbox clear that was not read (dailyMailGap).
 *
 * THE SENT BACKSTOP (panel decision 6, 25 Dec 2026). The cc is the assignment, and a cc gets forgotten. So the same call
 * also reads the partner's Sent mail for the last 14 days and hands back the threads no chief was copied on. Whether one
 * of them is a follow-up that should not be dropped is the chief's reading of it, never a word match here.
 */
export const DAILY_MAIL_QUERY = "in:inbox newer_than:2d -category:promotions -category:social -category:forums";
export const DAILY_MAIL_MAX = 20;
/** Pages of DAILY_MAIL_MAX read per inbox (60 threads). A busier inbox is recorded PARTLY_READ and the note names it
 * (review of #654: a busy inbox was recorded READ after 20 threads, so the note could read as an all-clear). */
export const DAILY_MAIL_PAGES = 3;
export const SENT_MAIL_QUERY = `in:sent newer_than:14d ${Object.keys(CHIEF_ADDRESSES).map((a) => `-to:${a} -cc:${a}`).join(" ")}`;
/** Pages of DAILY_MAIL_MAX read from Sent (100 threads over 14 days). More than that is recorded PARTLY_READ too. */
export const DAILY_SENT_PAGES = 5;

type Thread = { thread_id: string; from: string; subject: string; date: string; snippet: string; unread: boolean };
type SentThread = { thread_id: string; to: string; subject: string; date: string; snippet: string };
type SentRead = { ok: true; threads: SentThread[]; more: boolean } | { ok: false; why: string };
export type MailAccount = { account: string; ok: true; threads: Thread[]; more: boolean; sent: SentRead }
  | { account: string; ok: false; code: "MAIL_UNREADABLE"; why: string };

/** The inboxes this chief may read today: connected, switched on, and allowed by the account gate. */
async function readableInboxes(env: Env, chief: string): Promise<string[]> {
  const seat = chiefSessionFor(chief);
  if (!seat) return [];
  // The info mailbox is worked as it arrives (firmMailbox.ts#sweepInfoInbox), so the daily read is the partner's own
  // mail: the two chiefs never both work one email. Either opens the info mailbox on request, through the same door.
  const listed = (await chiefAccountList(env, seat.principal.firmUserId)).filter((a) => a.address !== infoMailbox(env) && a.enabled && !a.disconnecting);
  const allowed: string[] = [];
  for (const { address } of listed) if (await chiefAccountGate(env, chief, address, "gmail")) allowed.push(address);
  return allowed;
}

async function getJson(path: string, query: Record<string, string | number | string[]>, access: string): Promise<unknown> {
  const resource = workspaceRequest("gmail", { path, query });
  if (!resource) throw new Error(`the read of ${path} was refused`);
  const response = await readChiefWorkspace(resource, access);
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Gmail answered ${response.status}`); }
  const text = await boundedText(response.body, 240_000);
  if (text === null) throw new Error("Gmail's answer was too large");
  return JSON.parse(text);
}

const header = (headers: { name?: string; value?: string }[] | undefined, name: string) =>
  String(headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "").slice(0, 300);

type Message = { snippet?: string; labelIds?: string[]; payload?: { headers?: { name?: string; value?: string }[] } };

/** The newest threads that match one query, each with the headers asked for, up to `pages` pages. */
async function readThreads(q: string, pages: number, metadataHeaders: string[], access: string) {
  const ids: { id?: string }[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < pages; page++) {
    const list = await getJson("threads", { q, maxResults: DAILY_MAIL_MAX, ...(pageToken ? { pageToken } : {}) }, access) as
      { threads?: { id?: string }[]; nextPageToken?: string };
    if (!list || typeof list !== "object") throw new Error("Gmail's thread list was not readable");
    ids.push(...(list.threads ?? []));
    pageToken = list.nextPageToken || undefined;
    if (!pageToken) break;
  }
  const threads: { id: string; messages: Message[] }[] = [];
  for (const { id } of ids) {
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Gmail returned a thread without a usable id");
    const t = await getJson(`threads/${id}`, { format: "metadata", metadataHeaders }, access) as { messages?: Message[] };
    if (!t.messages?.length) throw new Error(`thread ${id} came back without messages`);
    threads.push({ id, messages: t.messages });
  }
  return { threads, more: Boolean(pageToken) };
}

function clean<T>(value: T, tokens: { access: string; refresh: string }): T {
  const evidence = JSON.stringify(value);
  if (evidence.includes(tokens.access) || evidence.includes(tokens.refresh)) throw new Error("the answer carried a credential");
  return value;
}

const why = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 200);

/** A thread a chief is already on, whatever the search said: Gmail matches a thread when any one message matches. */
const chiefOnIt = (messages: Message[]) => messages.some((m) => {
  const named = ["From", "To", "Cc"].map((name) => header(m.payload?.headers, name)).join(" ").toLowerCase();
  return Object.keys(CHIEF_ADDRESSES).some((address) => named.includes(address));
});

async function readSent(tokens: { access: string; refresh: string }): Promise<SentRead> {
  try {
    const found = await readThreads(SENT_MAIL_QUERY, DAILY_SENT_PAGES, ["From", "To", "Cc", "Subject", "Date"], tokens.access);
    const threads = found.threads.filter((t) => !chiefOnIt(t.messages)).map(({ id, messages }) => {
      const sent = messages.filter((m) => m.labelIds?.includes("SENT")).at(-1) ?? messages.at(-1)!;
      return { thread_id: id, to: header(sent.payload?.headers, "To"), subject: header(sent.payload?.headers, "Subject"),
        date: header(sent.payload?.headers, "Date"), snippet: String(sent.snippet ?? "").slice(0, 240) };
    });
    return clean({ ok: true as const, threads, more: found.more }, tokens);
  } catch (err) {
    return { ok: false, why: why(err) };
  }
}

async function readInbox(env: Env, chief: string, address: string): Promise<MailAccount> {
  try {
    const account = await chiefAccountGate(env, chief, address, "gmail");
    if (!account) return { account: address, ok: false, code: "MAIL_UNREADABLE", why: "access to this inbox ended" };
    const tokens = await chiefGoogleAccess(env, account.principalId, address, account.ref, "gmail");
    if (!tokens) return { account: address, ok: false, code: "MAIL_UNREADABLE", why: "the Google sign-in is unavailable" };
    const found = await readThreads(DAILY_MAIL_QUERY, DAILY_MAIL_PAGES, ["From", "Subject", "Date"], tokens.access);
    const threads = clean(found.threads.map(({ id, messages }) => {
      const last = messages.at(-1)!;
      return { thread_id: id, from: header(last.payload?.headers, "From"), subject: header(last.payload?.headers, "Subject"),
        date: header(last.payload?.headers, "Date"), snippet: String(last.snippet ?? "").slice(0, 240),
        unread: messages.some((m) => m.labelIds?.includes("UNREAD")) };
    }), tokens);
    return { account: address, ok: true, threads, more: found.more, sent: await readSent(tokens) };
  } catch (err) {
    return { account: address, ok: false, code: "MAIL_UNREADABLE", why: why(err) };
  }
}

/** READ only when the inbox and the Sent backstop were both read to the end. */
function outcomeOf(a: MailAccount): { outcome: "READ" | "PARTLY_READ" | "UNREADABLE"; why: string | null } {
  if (!a.ok) return { outcome: "UNREADABLE", why: a.why };
  const short = [
    a.more ? `only the newest ${a.threads.length} threads were read; the inbox holds more` : null,
    !a.sent.ok ? `Sent mail was not read: ${a.sent.why}` : a.sent.more ? "Sent mail: only the newest threads of the last 14 days were read" : null,
  ].filter(Boolean);
  return short.length ? { outcome: "PARTLY_READ", why: short.join("; ") } : { outcome: "READ", why: null };
}

const mask = (value: string) => redactInputs([value]).inputs[0]!;

/**
 * What the partner sent from their own inboxes since `since`, for the chief to read before reminding them of an ask: a
 * "done, signed" to a lawyer never reaches the firm's mail. Every inbox the chief may read, or ok:false: a Sent folder
 * that was not read is never "they said nothing".
 */
export async function partnerSentSince(env: Env, chief: string, partner: string, since: string):
  Promise<{ ok: true; lines: string[]; more: boolean } | { ok: false; why: string }> {
  try {
    if (chiefSessionFor(chief)?.principal.email.toLowerCase() !== partner.toLowerCase()) return { ok: false, why: "not this chief's principal" };
    const inboxes = await readableInboxes(env, chief);
    if (!inboxes.length) return { ok: false, why: "no inbox is connected for me to read" };
    const lines: string[] = [];
    let more = false;
    for (const address of inboxes) {
      const account = await chiefAccountGate(env, chief, address, "gmail");
      if (!account) return { ok: false, why: "access to an inbox ended" };
      const tokens = await chiefGoogleAccess(env, account.principalId, address, account.ref, "gmail");
      if (!tokens) return { ok: false, why: "the Google sign-in is unavailable" };
      const query = `in:sent after:${Math.floor(Date.parse(since) / 1000)}`;
      const found = await readThreads(query, DAILY_SENT_PAGES, ["To", "Subject", "Date"], tokens.access);
      more ||= found.more;
      // A matched thread carries its older messages too, so each message is dated on its own.
      const mine = found.threads.flatMap((t) => t.messages).filter((m) => m.labelIds?.includes("SENT") && Date.parse(header(m.payload?.headers, "Date")) > Date.parse(since));
      lines.push(...clean(mine.map((m) => `- ${new Date(header(m.payload?.headers, "Date")).toISOString().slice(0, 10)} they sent to ${mask(header(m.payload?.headers, "To"))}: ${mask(header(m.payload?.headers, "Subject"))}. ${mask(String(m.snippet ?? "").slice(0, 240))}`), tokens));
    }
    return { ok: true, lines, more };
  } catch (err) {
    return { ok: false, why: why(err) };
  }
}

/** Read every inbox; record each outcome on the card. No inbox at all is a named failure too, never an empty all-clear. */
export async function scanDailyMail(env: Env, chief: string, cardId: string) {
  const inboxes = await readableInboxes(env, chief);
  const accounts = await Promise.all(inboxes.map((address) => readInbox(env, chief, address)));
  for (const a of accounts) {
    const record = outcomeOf(a);
    await env.WP_OS_DB.prepare(`INSERT INTO chief_mail_read (work_card_id, chief_id, account, outcome, threads, why) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
      ON CONFLICT (work_card_id, account) DO UPDATE SET outcome = CASE WHEN chief_mail_read.outcome = 'READ' THEN 'READ' ELSE excluded.outcome END,
        threads = excluded.threads, why = excluded.why, read_at = excluded.read_at`)
      .bind(cardId, chief, a.account, record.outcome, a.ok ? a.threads.length : 0, record.why).run();
  }
  const shown = accounts.map((a) => !a.ok ? a : { ...a,
    threads: a.threads.map((t) => ({ ...t, from: mask(t.from), subject: mask(t.subject), snippet: mask(t.snippet) })),
    sent: !a.sent.ok ? a.sent : { ...a.sent,
      threads: a.sent.threads.map((t) => ({ ...t, to: mask(t.to), subject: mask(t.subject), snippet: mask(t.snippet) })) } });
  if (!inboxes.length) return { ok: false as const, code: "NO_MAIL_ACCOUNT", accounts: [] };
  const unread = accounts.some((a) => !a.ok || !a.sent.ok);
  return { ok: !unread, ...(unread ? { code: "MAIL_UNREADABLE" } : {}), query: DAILY_MAIL_QUERY, sent_query: SENT_MAIL_QUERY, accounts: shown };
}

/**
 * What the day's note must say first when today's mail was not fully read: one line per inbox not read, or the missing
 * connection. Null only when every readable inbox has a READ outcome on this card.
 */
export async function dailyMailGap(env: Env, chief: string, cardId: string): Promise<string | null> {
  const inboxes = await readableInboxes(env, chief);
  if (!inboxes.length) return "NO_MAIL_ACCOUNT: no inbox is connected for me to read, so today's mail was not checked. This is not an all-clear.";
  const { results } = await env.WP_OS_DB.prepare("SELECT account, outcome, why FROM chief_mail_read WHERE work_card_id = ?1")
    .bind(cardId).all<{ account: string; outcome: string; why: string | null }>();
  const seen = new Map(results.map((r) => [r.account, r]));
  const missing = inboxes.filter((address) => seen.get(address)?.outcome !== "READ")
    .map((address) => `${seen.get(address)?.outcome === "PARTLY_READ" ? "MAIL_PARTLY_READ" : "MAIL_UNREADABLE"}: ${address} (${seen.get(address)?.why ?? "it was not read in this session"})`);
  return missing.length ? [`Today's mail was not fully read, so this is not an all-clear:`, ...missing].join("\n") : null;
}
