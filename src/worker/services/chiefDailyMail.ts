import type { Env } from "../env";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { boundedText, readChiefWorkspace, workspaceRequest } from "../effects/chiefGoogleWorkspace";
import { chiefAccountGate, chiefAccountList, chiefGoogleAccess } from "./chiefAccounts";
import { infoMailbox } from "./firmMailbox";
import { redactInputs } from "../ai/scrub";

/*
 * THE DAILY MAIL READ (chiefs step 5). One call reads every inbox the chief may read for its partner and hands back a
 * compact list (sender, subject, date, snippet, thread id): the chief opens only the threads that need the partner,
 * through read_workspace, and drafts through the existing draft door. Each account's outcome is recorded against the
 * card, so the day's note can never call an inbox clear that was not read (dailyMailGap).
 */
export const DAILY_MAIL_QUERY = "in:inbox newer_than:2d -category:promotions -category:social -category:forums";
export const DAILY_MAIL_MAX = 20;
/** Pages of DAILY_MAIL_MAX read per inbox (60 threads). A busier inbox is recorded PARTLY_READ and the note names it
 * (review of #654: a busy inbox was recorded READ after 20 threads, so the note could read as an all-clear). */
export const DAILY_MAIL_PAGES = 3;

type Thread = { thread_id: string; from: string; subject: string; date: string; snippet: string; unread: boolean };
export type MailAccount = { account: string; ok: true; threads: Thread[]; more: boolean }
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

async function readInbox(env: Env, chief: string, address: string): Promise<MailAccount> {
  try {
    const account = await chiefAccountGate(env, chief, address, "gmail");
    if (!account) return { account: address, ok: false, code: "MAIL_UNREADABLE", why: "access to this inbox ended" };
    const tokens = await chiefGoogleAccess(env, account.principalId, address, account.ref, "gmail");
    if (!tokens) return { account: address, ok: false, code: "MAIL_UNREADABLE", why: "the Google sign-in is unavailable" };
    const ids: { id?: string }[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < DAILY_MAIL_PAGES; page++) {
      const list = await getJson("threads", { q: DAILY_MAIL_QUERY, maxResults: DAILY_MAIL_MAX, ...(pageToken ? { pageToken } : {}) }, tokens.access) as
        { threads?: { id?: string }[]; nextPageToken?: string };
      if (!list || typeof list !== "object") throw new Error("Gmail's thread list was not readable");
      ids.push(...(list.threads ?? []));
      pageToken = list.nextPageToken || undefined;
      if (!pageToken) break;
    }
    const threads: Thread[] = [];
    for (const { id } of ids) {
      if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Gmail returned a thread without a usable id");
      const t = await getJson(`threads/${id}`, { format: "metadata", metadataHeaders: ["From", "Subject", "Date"] }, tokens.access) as
        { messages?: { snippet?: string; labelIds?: string[]; payload?: { headers?: { name?: string; value?: string }[] } }[] };
      const last = t.messages?.at(-1);
      if (!last) throw new Error(`thread ${id} came back without messages`);
      threads.push({ thread_id: id, from: header(last.payload?.headers, "From"), subject: header(last.payload?.headers, "Subject"),
        date: header(last.payload?.headers, "Date"), snippet: String(last.snippet ?? "").slice(0, 240),
        unread: (t.messages ?? []).some((m) => m.labelIds?.includes("UNREAD")) });
    }
    const evidence = JSON.stringify(threads);
    if (evidence.includes(tokens.access) || evidence.includes(tokens.refresh)) throw new Error("the answer carried a credential");
    return { account: address, ok: true, threads, more: Boolean(pageToken) };
  } catch (err) {
    return { account: address, ok: false, code: "MAIL_UNREADABLE", why: (err instanceof Error ? err.message : String(err)).slice(0, 200) };
  }
}

/** Read every inbox; record each outcome on the card. No inbox at all is a named failure too, never an empty all-clear. */
export async function scanDailyMail(env: Env, chief: string, cardId: string) {
  const inboxes = await readableInboxes(env, chief);
  const accounts = await Promise.all(inboxes.map((address) => readInbox(env, chief, address)));
  for (const a of accounts) {
    await env.WP_OS_DB.prepare(`INSERT INTO chief_mail_read (work_card_id, chief_id, account, outcome, threads, why) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
      ON CONFLICT (work_card_id, account) DO UPDATE SET outcome = CASE WHEN chief_mail_read.outcome = 'READ' THEN 'READ' ELSE excluded.outcome END,
        threads = excluded.threads, why = excluded.why, read_at = excluded.read_at`)
      .bind(cardId, chief, a.account, !a.ok ? "UNREADABLE" : a.more ? "PARTLY_READ" : "READ", a.ok ? a.threads.length : 0,
        !a.ok ? a.why : a.more ? `only the newest ${a.threads.length} threads were read; the inbox holds more` : null).run();
  }
  const shown = accounts.map((a) => a.ok ? { ...a, threads: a.threads.map((t) => ({ ...t,
    from: redactInputs([t.from]).inputs[0]!, subject: redactInputs([t.subject]).inputs[0]!, snippet: redactInputs([t.snippet]).inputs[0]! })) } : a);
  if (!inboxes.length) return { ok: false as const, code: "NO_MAIL_ACCOUNT", accounts: [] };
  return { ok: accounts.every((a) => a.ok), ...(accounts.some((a) => !a.ok) ? { code: "MAIL_UNREADABLE" } : {}), query: DAILY_MAIL_QUERY, accounts: shown };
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
