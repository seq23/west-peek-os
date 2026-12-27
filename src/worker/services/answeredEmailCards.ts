/**
 * AN "UNCLEAR EMAIL" CARD WHOSE SENDER ALREADY HAS OUR REPLY CLOSES ITSELF (26 Dec 2026).
 *
 * Porter's card asks where an untagged email belongs. Once somebody has answered that email the question is over, but
 * nothing closed the card, and when the email failed the sender check it was never stored, so there was no message to
 * look a reply up by.
 *
 * THE PROOF is a sent reply whose In-Reply-To names the very message the card is about, addressed to the person who
 * wrote it: in the info mailbox's Sent, or a chief's reply recorded SENT. A shared subject alone is never proof.
 *   stored email      its Message-ID is on `inbound_message`.
 *   not stored        the arrival event kept who wrote and the subject, and `inbound_email_seen` kept the Message-ID the
 *                     door claimed just before it opened the card. A candidate counts only when its sender and subject
 *                     match the arrival, and never when two such emails arrived together or joined one card.
 *
 * Nothing is sent and no partner decision is made here: a held card, a tagged email (a deal, a person for the network)
 * and a card that was closed this way once and reopened are all left alone. No proof, or no reading: it stays blocked.
 */
import type { Env } from "../env";
import { appendEvent } from "../events";
import { sameSubject, sentInfoReply } from "./firmMailbox";

export const ANSWERED_CARD_EVENT = "work_card.closed_on_sent_reply";
const EVERY_MINUTES = 5;
const PER_PASS = 5;
/** How long before its card a message can have been claimed by the door (a retried read included). */
const DOOR_MS = 30 * 60_000;
const CANDIDATES = 10;

interface Card { id: string; firm_scope: string; description: string | null; created_at: string; block_reason: string | null; block_who: string | null }
interface Original { message_id: string; from_address: string; to_address: string | null; subject?: string }
interface Arrival { card_id: string | null; from_address: string | null; to_address: string | null; subject: string | null }
interface Proof { source: "info_mailbox" | "chief_reply"; reply_id: string; thread_id: string; sent_at: string; original_stored: boolean }

/** `openRoutingCard`'s own reason line for an untagged email, read above the message so its words can never supply it. */
const untagged = (description: string | null): boolean => (description ?? "").split("--- the message ---")[0]!.includes("No recognised tag");

/**
 * Every message on the card, each as the few originals it can be. A second email under the same subject joins the open
 * card, so one answered email never closes a card another is still waiting on. Empty when the messages cannot be told apart.
 */
async function messagesOf(env: Env, card: Card): Promise<{ stored: boolean; originals: Original[] }[]> {
  const stored = (await env.WP_OS_DB.prepare(
    "SELECT message_id, from_address, to_address FROM inbound_message WHERE work_card_id = ?1 AND firm_scope = ?2 ORDER BY received_at DESC, id DESC",
  ).bind(card.id, card.firm_scope).all<Original>()).results ?? [];

  const at = Date.parse(card.created_at);
  const iso = (ms: number) => new Date(ms).toISOString();
  // Emails that were not kept: this card's whenever they came, and any others that arrived around it.
  const unkept = (await env.WP_OS_DB.prepare(
    `SELECT json_extract(payload_json, '$.routing_card_id') AS card_id, json_extract(payload_json, '$.from') AS from_address,
            json_extract(payload_json, '$.to') AS to_address, json_extract(payload_json, '$.subject') AS subject, created_at
       FROM event_record
      WHERE event_type = 'inbound_email.unrouted' AND firm_scope = ?1 AND created_at >= ?2
        AND (created_at <= ?3 OR json_extract(payload_json, '$.routing_card_id') = ?4)
        AND json_extract(payload_json, '$.stored_row') IS NULL`,
  ).bind(card.firm_scope, iso(at - DOOR_MS), iso(at + DOOR_MS), card.id).all<Arrival>()).results ?? [];
  const mine = unkept.filter((a) => a.card_id === card.id);
  if (!mine.length) return stored.map((m) => ({ stored: true, originals: [m] }));

  const from = mine[0]!.from_address?.toLowerCase();
  const subject = mine[0]!.subject?.trim();
  // Two unkept emails from one person under one subject cannot be told apart, so neither is guessed at.
  const alike = unkept.filter((a) => a.from_address?.toLowerCase() === from && sameSubject(a.subject ?? "", subject ?? ""));
  if (stored.length || mine.length > 1 || alike.length > 1 || !from || !subject) return [];

  const seen = (await env.WP_OS_DB.prepare(
    `SELECT s.message_id FROM inbound_email_seen s
      WHERE s.firm_scope = ?1 AND s.seen_at BETWEEN ?2 AND ?3
        AND NOT EXISTS (SELECT 1 FROM inbound_message m WHERE m.message_id = s.message_id)
      ORDER BY s.seen_at DESC LIMIT ?4`,
  ).bind(card.firm_scope, iso(at - DOOR_MS), iso(at), CANDIDATES).all<{ message_id: string }>()).results ?? [];
  return [{ stored: false, originals: seen.map((s) => ({ message_id: s.message_id, from_address: from, to_address: mine[0]!.to_address, subject })) }];
}

/** A reply a chief sent from a partner's mailbox, answering this exact message and addressed to its sender. */
async function chiefReplyTo(env: Env, original: Original): Promise<Omit<Proof, "original_stored"> | null> {
  const rows = (await env.WP_OS_DB.prepare(
    `SELECT gmail_id, thread_id, sent_at, subject FROM chief_reply
      WHERE state = 'SENT' AND gmail_id IS NOT NULL AND sent_at IS NOT NULL AND trim(in_reply_to, '<> ') = ?1
        AND EXISTS (SELECT 1 FROM json_each(to_json) WHERE lower(value) = ?2)
      ORDER BY sent_at LIMIT 5`,
  ).bind(original.message_id.replace(/^<|>$/g, ""), original.from_address.toLowerCase()).all<{ gmail_id: string; thread_id: string; sent_at: string; subject: string }>()).results ?? [];
  const sent = rows.find((r) => original.subject === undefined || sameSubject(r.subject, original.subject));
  return sent ? { source: "chief_reply", reply_id: sent.gmail_id, thread_id: sent.thread_id, sent_at: sent.sent_at } : null;
}

/** One proof per message on the card, or null while any message has none. */
async function proofsFor(env: Env, card: Card, fetchImpl: typeof fetch): Promise<Proof[] | null> {
  const proofs: Proof[] = [];
  for (const { stored, originals } of await messagesOf(env, card)) {
    let proof: Proof | null = null;
    for (const original of originals) {
      const chief = await chiefReplyTo(env, original);
      if (chief) proof = { ...chief, original_stored: stored };
      if (proof) break;
    }
    for (const original of proof ? [] : originals) {
      const info = await sentInfoReply(env, original, fetchImpl);
      if (info?.answers_sender) proof = { source: "info_mailbox", reply_id: info.message_id, thread_id: info.thread_id, sent_at: new Date(info.sent_at_ms).toISOString(), original_stored: stored };
      if (proof) break;
    }
    if (!proof) return null;
    proofs.push(proof);
  }
  return proofs.length ? proofs : null;
}

/** Every five minutes, a few cards a pass in turn. A card whose reply could not be looked up is named, never read as "no reply". */
export async function closeAnsweredEmailCards(env: Env, now: Date, fetchImpl: typeof fetch = fetch): Promise<{ closed: string[]; unread: string[] }> {
  const out = { closed: [] as string[], unread: [] as string[] };
  if (now.getUTCMinutes() % EVERY_MINUTES !== 0) return out;
  const cards = ((await env.WP_OS_DB.prepare(
    `SELECT id, firm_scope, description, created_at, block_reason, block_who FROM work_card c
      WHERE state = 'BLOCKED' AND held_at IS NULL AND title LIKE 'Unclear email: %'
        AND NOT EXISTS (SELECT 1 FROM event_record e WHERE e.object_type = 'work_card' AND e.object_id = c.id AND e.event_type = ?1)
      ORDER BY created_at, id`,
  ).bind(ANSWERED_CARD_EVENT).all<Card>()).results ?? []).filter((c) => untagged(c.description));
  const passes = Math.max(1, Math.ceil(cards.length / PER_PASS));
  const first = (Math.floor(now.getTime() / (EVERY_MINUTES * 60_000)) % passes) * PER_PASS;

  for (const card of cards.slice(first, first + PER_PASS)) {
    try {
      const proofs = await proofsFor(env, card, fetchImpl);
      if (!proofs) continue;
      const line = `• ${now.toISOString().slice(0, 10)}: closed because this email was already answered. ${proofs.map((p) => `Reply sent ${p.sent_at} (Gmail message ${p.reply_id}).`).join(" ")}`;
      const wrote = await env.WP_OS_DB.prepare(
        `UPDATE work_card SET state = 'DONE', next_action = NULL, block_nag_at = NULL, lease_until = NULL,
                description = substr(COALESCE(description, ''), 1, 15700) || char(10) || ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ?1 AND state = 'BLOCKED' AND held_at IS NULL`,
      ).bind(card.id, line).run();
      if (!wrote.meta.changes) continue;
      await appendEvent(env, {
        eventType: ANSWERED_CARD_EVENT, actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope,
        payload: { proofs, before: { state: "BLOCKED", block_reason: card.block_reason, block_who: card.block_who } },
      });
      out.closed.push(card.id);
    } catch (err) {
      out.unread.push(`${card.id}: ${err instanceof Error ? err.message.slice(0, 120) : "unknown"}`);
    }
  }
  return out;
}
