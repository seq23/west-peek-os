/**
 * WESLEY'S LP REPLY DESK, THE DAILY RUN (owner, 4 Dec 2026; `shared/fund/lpReplies.ts` says why it moved here).
 *
 * 05:45 on her clock (`lp_replies_daily`): the fund mailbox is read through the firm's service account, READ-ONLY
 * (`gmail.readonly`, the same delegation the Learning Club's brand-reply read already uses on this mailbox). Each
 * message not read before is read once by a model on the inbound ladder (`inboundLadder`: a committed LP reaches
 * her seats only; anyone else, LP prospects included, may take the masked free first read). Before ANY reader sees
 * the thread, every outside person it names is masked (names, initials, addresses, domains) and put back after.
 * Interested conversations go on the desk once by Gmail's conversation id.
 *
 * NOTHING IS SENT AND, IN SHADOW, NOTHING IS WRITTEN TO HER MAILBOX. This file calls no Gmail write at all; held
 * drafts are the next step and are gated on `payload_json.mode = "LIVE"`.
 *
 * A message that could not be read (no reader, an answer that did not parse, her mailbox unreadable, the per-run cap)
 * is left unread and the run ends on a NAMED STOP, never SUCCEEDED as if it had read everything (Rule 0).
 */
import type { Env } from "../env";
import { getGmailThreadRaw, listGmailIds } from "../effects/googleClient";
import { serviceAccountToken } from "../effects/googleWorkspaceClient";
import { mailOf, decodeHeader, type Mail } from "../effects/mail";
import { maskPrivateInputs } from "../ai/scrub";
import { committedLps, nameInitials } from "../ai/committedLps";
import { structuredOutput, readStructured } from "../ai/structuredOutput";
import { inboundLadder } from "./inboundRead";
import type { Reader } from "./partnerUnderstood";
import { PARTNERS } from "../../shared/registry/partners";
import { addressIn } from "../../shared/intake/partnerAuthority";
import {
  INTERESTED, LP_LIST_PER_RUN, LP_READS_PER_RUN, LP_REPLY_SHAPE, deskModeOf, deskSummary, lpReplyPrompt, lpReplyQuery,
  peopleToMask, settleRead, type DeskCounts, type LpDeskMode, type LpReplyRead, type ThreadEntry,
} from "../../shared/fund/lpReplies";

export const LP_REPLY_OUTPUT = structuredOutput("lp_reply", LP_REPLY_SHAPE);
const GMAIL_READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const WESLEY_ID = "aie_wesley";
/** The fund mailbox the LP outreach goes from and the replies come to: the owner's own (Boss OS read the same one). */
export const FUND_MAILBOX = PARTNERS.find((p) => p.firstName === "Sequoia")!.email.toLowerCase();
/** Wall-clock budget for one run's model reads; the rest wait for the next run. */
const READ_BUDGET_MS = 8 * 60_000;

/** Her mailbox, read-only. Tests hand in a fake. */
export interface LpMailbox {
  list(query: string, max: number): Promise<Array<{ id: string; threadId: string }>>;
  thread(threadId: string): Promise<Array<{ id: string; raw: string; internalDate: string | null }>>;
}

export async function fundMailbox(env: Env, mailbox: string): Promise<LpMailbox> {
  const token = await serviceAccountToken(env, [GMAIL_READ_SCOPE], mailbox);
  return { list: (q, max) => listGmailIds(token, q, max), thread: (id) => getGmailThreadRaw(token, id) };
}

/** True when any listed name is still in the text, on the masker's own word boundaries (letters and digits). */
export function nameLeftIn(text: string, names: readonly string[]): boolean {
  return names.some((n) => n.trim().length >= 3 && new RegExp(
    `(^|[^\\p{L}\\p{N}])${n.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?=$|[^\\p{L}\\p{N}])`, "iu",
  ).test(text));
}

export interface LpDeskRun { ok: boolean; mode: LpDeskMode; counts: DeskCounts; stop: string | null; summary: string }

const header = (mail: Mail, name: string): string => {
  const line = mail.headerLines.find((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`));
  return line ? decodeHeader(line.slice(name.length + 1).trim()) : "";
};
const iso = (ms: string | null): string => {
  const n = Number(ms);
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : "";
};

/**
 * Read one target message in its thread: mask, walk the ladder, unmask, settle. Null when nobody could read it.
 * Exported so the masking can be proven on the exact path (tests hand in recording readers).
 */
export async function readLpReplyOnLadder(
  env: Env,
  input: { firmScope: string; mailbox: string; targetId: string; thread: Array<ThreadEntry & { from: string }>; subject: string },
  readers?: readonly Reader[],
): Promise<{ read: LpReplyRead; by: string } | null> {
  const target = input.thread.find((m) => m.id === input.targetId);
  if (!target) return null;
  const lps = await committedLps(env, input.firmScope);
  // Unreadable LP records: masking cannot know every name, so nothing is read (fail closed; the message waits).
  if (!lps.readable) return null;
  // Every committed-LP mask word the fence knows (names, contacts, distinctive words, surnames), then this thread's people.
  const names = [...(lps.maskNames ?? lps.names), ...(lps.surnames ?? []), ...peopleToMask(input.thread.map((m) => m.from), input.mailbox, nameInitials)];
  const prompt = lpReplyPrompt(input.targetId, input.thread);
  const masked = maskPrivateInputs([prompt], names);
  const maskedPrompt = masked.inputs[0]!;
  // The mask is checked, not trusted: any listed name still in the prompt and no model is asked.
  if (nameLeftIn(maskedPrompt, names)) return null;
  const ladder = await inboundLadder(env, { from: target.from, subject: input.subject, words: target.text, firmScope: input.firmScope });
  const chain = (readers ?? ladder.readers).filter((r) => ladder.sender !== "COMMITTED_LP" || r.name === "SEAT");
  for (const r of chain) {
    const out = await r.read(env, {
      prompt: maskedPrompt, firmScope: input.firmScope, employeeId: WESLEY_ID,
      purpose: "Wesley's read of a reply to the fund's LP outreach: interested, later, declined or not ours", output: LP_REPLY_OUTPUT,
    });
    if (!out.ok) continue;
    const raw = readStructured(LP_REPLY_OUTPUT, out.text);
    if (!raw) continue;
    const settled = settleRead({ ...raw, excerpt: masked.restore(raw.excerpt) }, target.text);
    if (settled) return { read: settled, by: out.reader ?? r.name };
  }
  return null;
}

export async function runLpReplyDesk(
  env: Env,
  opts: { now: Date; payloadJson: string | null; firmScope?: string; mailbox?: LpMailbox; readers?: readonly Reader[]; readsPerRun?: number },
): Promise<LpDeskRun> {
  const firmScope = opts.firmScope ?? "west-peek";
  const mode = deskModeOf(opts.payloadJson);
  const own = FUND_MAILBOX;
  const counts: DeskCounts = { listed: 0, alreadyRead: 0, read: 0, unread: 0, interested: 0, newInterested: 0, byDisposition: {} };
  const done = (stop: string | null): LpDeskRun => ({ ok: !stop, mode, counts, stop, summary: deskSummary(mode, counts, stop) });

  let box: LpMailbox;
  let listed: Array<{ id: string; threadId: string }>;
  try {
    box = opts.mailbox ?? (await fundMailbox(env, own));
    listed = await box.list(lpReplyQuery(own), LP_LIST_PER_RUN);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return done(`NAMED STOP [LP_MAILBOX_UNREADABLE] the fund mailbox could not be read (${why.slice(0, 120)}); nothing was read, nothing written`);
  }
  counts.listed = listed.length;
  const seen = new Set<string>();
  for (let i = 0; i < listed.length; i += 50) {
    const chunk = listed.slice(i, i + 50).map((m) => m.id);
    const rows = await env.WP_OS_DB.prepare(`SELECT message_id FROM lp_reply_receipt WHERE message_id IN (${chunk.map((_, j) => `?${j + 1}`).join(",")})`)
      .bind(...chunk).all<{ message_id: string }>();
    for (const r of rows.results ?? []) seen.add(r.message_id);
  }
  counts.alreadyRead = seen.size;

  // Oldest first among the unread, so a conversation's replies are read in order.
  const todo = listed.filter((m) => !seen.has(m.id)).reverse();
  const cap = opts.readsPerRun ?? LP_READS_PER_RUN;
  const started = Date.now();
  const threads = new Map<string, Array<ThreadEntry & { from: string; subject: string }> | null>();
  for (const m of todo) {
    if (counts.read >= cap || Date.now() - started > READ_BUDGET_MS) { counts.unread += 1; continue; }
    if (!threads.has(m.threadId)) {
      try {
        const raw = await box.thread(m.threadId);
        const entries: Array<ThreadEntry & { from: string; subject: string }> = [];
        for (const r of raw) {
          const mail = await mailOf(r.raw);
          const from = header(mail, "from");
          entries.push({ id: r.id, mine: addressIn(from) === own, at: iso(r.internalDate), text: mail.text, from, subject: mail.subject });
        }
        threads.set(m.threadId, entries);
      } catch {
        threads.set(m.threadId, null);
      }
    }
    const thread = threads.get(m.threadId);
    const target = thread?.find((e) => e.id === m.id);
    if (!thread || !target) { counts.unread += 1; continue; }
    const address = addressIn(target.from) ?? "";
    const result = await readLpReplyOnLadder(env, { firmScope, mailbox: own, targetId: m.id, thread, subject: target.subject }, opts.readers);
    if (!result) { counts.unread += 1; continue; }
    const { read, by } = result;
    counts.read += 1;
    counts.byDisposition[read.disposition] = (counts.byDisposition[read.disposition] ?? 0) + 1;
    const interested = INTERESTED.has(read.disposition);
    await env.WP_OS_DB.prepare(
      `INSERT OR IGNORE INTO lp_reply_receipt (message_id, firm_scope, thread_id, address, disposition, side, resume_on, excerpt, read_by, message_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
    ).bind(m.id, firmScope, m.threadId, address, read.disposition, read.side, read.resumeOn, interested ? read.excerpt : "", by, target.at || null).run();
    if (interested) {
      // One row per conversation, ever: a second interested reply moves the row on, never adds a second.
      const prior = await env.WP_OS_DB.prepare("SELECT 1 FROM lp_reply_thread WHERE thread_id = ?1").bind(m.threadId).first();
      await env.WP_OS_DB.prepare(
        `INSERT INTO lp_reply_thread (thread_id, firm_scope, address, disposition, last_message_id, last_reply_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(thread_id) DO UPDATE SET disposition = excluded.disposition, last_message_id = excluded.last_message_id,
           last_reply_at = excluded.last_reply_at, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      ).bind(m.threadId, firmScope, address, read.disposition, m.id, target.at || null).run();
      if (!prior) counts.newInterested += 1;
    }
  }
  const desk = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM lp_reply_thread WHERE firm_scope = ?1").bind(firmScope).first<{ n: number }>();
  counts.interested = desk?.n ?? 0;
  return done(counts.unread
    ? `NAMED STOP [LP_REPLY_UNREAD] ${counts.unread} message(s) not read yet (no reader answered, the thread could not be read, or the run's cap of ${cap} reads or 8 minutes); they are read on the next run`
    : null);
}
