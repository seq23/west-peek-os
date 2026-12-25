/**
 * A partner copies or tags a chief of staff: that is an assignment, and it becomes an owned open ask.
 *
 * Her words (25 Dec 2026): "maybe the solution is to always cc our repsective chiefs of staff" and "these are types
 * of things we shouldnt have to ask ....tehy should just do".
 *
 * The ask belongs to the chief's OWN partner, whoever sent the email: that partner is who gets followed up with
 * (services/chiefAskReminders.ts). Only an authenticated partner reaches any of this (the inbound door decides that).
 */
import type { Env } from "../env";
import { seatId } from "../../shared/intake/emailTriggers";
import { addressesIn, type ChiefName, isChiefAddress } from "../../shared/intake/chiefCc";
import { logChiefAsk } from "./chiefAsks";

interface Headers {
  get(name: string): string | null;
}

const idsIn = (value: string | null) => value?.match(/<[^<>\s]+>/g) ?? [];

/** The thread's first message id: what every later reply still carries in References. */
export function threadKeyOf(headers: Headers): string | null {
  return idsIn(headers.get("references"))[0] ?? idsIn(headers.get("in-reply-to"))[0] ?? idsIn(headers.get("message-id"))[0] ?? null;
}

/** The partner who owns an ask wrote back, on its card or its thread: the reminders stop. */
export async function noteReplyOnCard(env: Env, cardId: string, sender: string, now: Date = new Date()): Promise<void> {
  await env.WP_OS_DB.prepare(
    "UPDATE chief_asks SET replied_at = ?3 WHERE work_card_id = ?1 AND partner = ?2 AND replied_at IS NULL AND status IN ('OPEN','WAITING')",
  )
    .bind(cardId, sender.toLowerCase(), now.toISOString())
    .run();
}

/**
 * Mail on a thread a chief already owns. Marks the owner's reply, and returns the card to file it on when the mail
 * only COPIES the chief (a reply-all): no second card, no second acknowledgement. A reply written TO a chief or to
 * the firm's intake address, or tagging a chief, is a new instruction and goes on down the normal path.
 */
export async function chiefThreadFollowUp(
  env: Env,
  input: { headers: Headers; sender: string; intake: string; tagged: boolean },
  now: Date = new Date(),
): Promise<string | null> {
  const ids = [...idsIn(input.headers.get("references")), ...idsIn(input.headers.get("in-reply-to"))];
  if (ids.length === 0) return null;
  const marks = ids.map((_, i) => `?${i + 1}`).join(",");
  const rows = await env.WP_OS_DB.prepare(
    `SELECT work_card_id FROM chief_asks WHERE thread_key IN (${marks}) AND status IN ('OPEN','WAITING') AND work_card_id IS NOT NULL`,
  )
    .bind(...ids)
    .all<{ work_card_id: string }>();
  const cards = (rows.results ?? []).map((r) => r.work_card_id);
  if (cards.length === 0) return null;
  for (const card of cards) await noteReplyOnCard(env, card, input.sender, now);
  const to = addressesIn(input.headers.get("to"));
  const addressedToUs = to.some((a) => isChiefAddress(a) || a === input.intake.toLowerCase());
  return addressedToUs || input.tagged ? null : cards[0]!;
}

/** The open ask behind a card opened because a partner copied or tagged a chief. One per thread per chief. */
export async function openChiefCcAsk(
  env: Env,
  input: { cardId: string; chief: ChiefName; askedBy: string; headers: Headers; subject: string; written: string },
  now: Date = new Date(),
): Promise<string | null> {
  const threadKey = threadKeyOf(input.headers);
  const slug = input.chief.toLowerCase();
  if (threadKey) {
    const had = await env.WP_OS_DB.prepare("SELECT id FROM chief_asks WHERE chief = ?1 AND thread_key = ?2 AND status IN ('OPEN','WAITING')")
      .bind(slug, threadKey)
      .first<{ id: string }>();
    if (had) return had.id;
  }
  const logged = await logChiefAsk(env, seatId(input.chief), { subject: input.subject.slice(0, 200) || "(no subject)", summary: input.written.slice(0, 600) }, now);
  if (!logged.ok) return null;
  await env.WP_OS_DB.prepare("UPDATE chief_asks SET work_card_id = ?2, thread_key = ?3, asked_by = ?4 WHERE id = ?1")
    .bind(logged.ask.id, input.cardId, threadKey, input.askedBy.toLowerCase())
    .run();
  return logged.ask.id;
}
