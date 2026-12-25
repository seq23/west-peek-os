/**
 * What happens to a club's brands when its month is dropped (no sponsor confirmed in time).
 *
 * Owner ruling, 25 Dec 2026, her words: "if they replied we should have escalated them and they shouldnt keep getting
 * emails abou t the event moving". So a drop sends a brand nothing, ever:
 *  - a brand that replied (or has a call set, or is waiting on owners) is in a live conversation a partner or Wren holds:
 *    its drip stays stopped and ONE line on its card says what to offer next. Only a partner or Wren moves it.
 *  - a brand never written to moves to the next open month when that month has room, else back to its list of prospects;
 *    its first email there is an ordinary first email.
 *  - a brand written to that never replied gets nothing more.
 * There is deliberately no "we moved this" wording anywhere.
 */
import type { Env } from "../env";
import { monthWords, nextDripAt } from "../../shared/tlc/learningClub";
import type { TlcDealRow, TlcEventRow } from "./learningClub";

export const TALK_CARD_KIND = "TLC_BRAND_TALK";

/** Stages in which a brand that answered is still talking to us. */
const TALKING = new Set(["PROSPECT", "PITCHED", "CALL", "WAITING_ON_OWNERS"]);

/** A person at the brand answered (an auto-reply clears both marks; an unsubscribe or a no stops the deal). */
export function replied(d: Pick<TlcDealRow, "stage" | "replied_at" | "stop_reason">): boolean {
  if (d.stage === "STOPPED") return false;
  return Boolean(d.replied_at) || d.stop_reason === "REPLIED" || d.stage === "CALL" || d.stage === "WAITING_ON_OWNERS";
}

export function inConversation(d: Pick<TlcDealRow, "stage" | "replied_at" | "stop_reason">): boolean {
  return replied(d) && TALKING.has(d.stage);
}

async function cardState(env: Env, cardId: string | null | undefined): Promise<string | null> {
  if (!cardId) return null;
  const row = await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(cardId).first<{ state: string }>();
  return row?.state ?? null;
}

async function talkCard(env: Env, deal: TlcDealRow, title: string, month: string): Promise<string> {
  const { openCard } = await import("./learningClub");
  const { cardId } = await openCard(env, {
    title,
    kind: TALK_CARD_KIND,
    owner: "aie_wren",
    description: `${deal.brand} answered about the ${month} Learning Club. ${deal.contact_name ?? "The contact"} <${deal.contact_email}> is in a conversation with us: a partner or Wren carries it on.`,
    nextAction: "Read the thread and carry the conversation on.",
    firmScope: deal.firm_scope,
  });
  return cardId;
}

/**
 * A reply always leads to a person: the deal's sponsor card, or, when it has none, a card for Wren. A finished card
 * still counts, so closing it does not reopen it the next morning.
 */
export async function ensureEscalationCard(env: Env, deal: TlcDealRow, ev: Pick<TlcEventRow, "month">): Promise<string> {
  const state = await cardState(env, deal.decision_card_id);
  if (deal.decision_card_id && state && state !== "CANCELLED") return deal.decision_card_id;
  const month = monthWords(ev.month);
  return talkCard(env, deal, `Wren: ${deal.brand} replied — TLC ${month} conversation`, month);
}

/** Reads the deal again (the reply may just have changed it) and escalates it when a person answered. */
export async function escalateReply(env: Env, dealId: string): Promise<string | null> {
  const deal = await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = ?1").bind(dealId).first<TlcDealRow>();
  if (!deal || !replied(deal)) return null;
  const ev = await env.WP_OS_DB.prepare("SELECT month FROM tlc_event WHERE id = ?1").bind(deal.event_id).first<{ month: string }>();
  if (!ev) return null;
  return ensureEscalationCard(env, deal, ev);
}

export interface HandOver {
  /** Brands in a conversation: a line on their card, no email. */
  kept: number;
  /** Never-written brands now queued for the next open month. */
  moved: number;
  /** Never-written brands put back on a list of prospects. */
  pooled: number;
  /** Never-written brands with no open month to go to. */
  left: number;
}

export async function handOverDroppedClub(env: Env, ev: TlcEventRow, next: TlcEventRow | null, now: Date): Promise<HandOver> {
  const at = now.toISOString();
  const month = monthWords(ev.month);
  const out: HandOver = { kept: 0, moved: 0, pooled: 0, left: 0 };
  const offer = next ? `offer them ${monthWords(next.month)}` : "there is no open month to offer yet";
  const line = `${month} dropped; this conversation continues — ${offer}`;
  const { prospectRoom } = await import("./tlcSendChecks");
  const deals = (await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE event_id = ?1 ORDER BY created_at, id").bind(ev.id).all<TlcDealRow>()).results ?? [];
  for (const d of deals) {
    if (inConversation(d)) {
      let cardId = await ensureEscalationCard(env, d, ev);
      const state = await cardState(env, cardId);
      // The conversation goes on, so its line cannot sit on a card nobody opens any more.
      if (state === "DONE" || state === "CANCELLED") cardId = await talkCard(env, d, `Wren: ${month} dropped; ${d.brand} conversation continues`, month);
      await env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(?2 || char(10) || COALESCE(description, ''), 1, 16000), updated_at = ?3 WHERE id = ?1 AND instr(COALESCE(description, ''), ?2) = 0")
        .bind(cardId, line, at).run();
      await env.WP_OS_DB.prepare("UPDATE tlc_deal SET next_send_at = NULL, updated_at = ?2 WHERE id = ?1").bind(d.id, at).run();
      out.kept += 1;
      continue;
    }
    // Only a brand never written to goes anywhere. A stopped one stays stopped; a written, silent one gets nothing.
    if (d.stage !== "PROSPECT" || d.first_sent_at || d.stop_reason) continue;
    if (!next) { out.left += 1; continue; }
    if ((await prospectRoom(env, next.id)) > 0) {
      const res = await env.WP_OS_DB.prepare("UPDATE OR IGNORE tlc_deal SET event_id = ?2, next_send_at = ?3, updated_at = ?4 WHERE id = ?1")
        .bind(d.id, next.id, nextDripAt(0, null, now, null), at).run();
      if ((res.meta?.changes ?? 0) > 0) out.moved += 1;
      continue; // Already on the next month under that address: that one carries it.
    }
    await env.WP_OS_DB.prepare(
      `INSERT OR IGNORE INTO tlc_prospect (id, event_id, brand, band, category, contact_name, contact_email, contact_source_url, why_fit, firm_scope, added_at)
       VALUES (?1, ?2, ?3, COALESCE((SELECT band FROM tlc_prospect WHERE deal_id = ?4 LIMIT 1), 'PARTNER'), ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
    ).bind(`tlp_${crypto.randomUUID()}`, next.id, d.brand, d.id, d.category, d.contact_name, d.contact_email, d.contact_source_url ?? "", d.why_fit, d.firm_scope, at).run();
    await env.WP_OS_DB.prepare("UPDATE tlc_deal SET stage = 'STOPPED', next_send_at = NULL, updated_at = ?2 WHERE id = ?1").bind(d.id, at).run();
    out.pooled += 1;
  }
  // Brands listed for the month but not yet queued follow it, or they would sit on a club that never sells.
  // found_topic is cleared: it named the dropped club's topic, and the pitch takes the next club's topic when it is written.
  if (next) {
    const res = await env.WP_OS_DB.prepare("UPDATE OR IGNORE tlc_prospect SET event_id = ?2, found_topic = NULL WHERE event_id = ?1 AND promoted_at IS NULL AND dropped_reason IS NULL").bind(ev.id, next.id).run();
    out.pooled += res.meta?.changes ?? 0;
  }
  return out;
}
