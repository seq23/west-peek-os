import { withBrandFooter } from "../../shared/tlc/brandFooter";
import { FOLLOW_UPS_WAIT } from "../../shared/tlc/approvalEmail";
import { TLC_OWNER } from "../../shared/tlc/learningClub";
import type { Env } from "../env";
import { brandDomainOf, brandNameKey } from "./tlcVolume";

/*
 * THE 2027 SPONSOR PLAN (owner, 24 Dec 2026: "yes to all"; "this can al lstart going with my approval only"). A brand
 * with rows in tlc_words is on the plan. Email 1's words are exactly its E1 row, and her approval covers email 1 only.
 * A follow-up is never approved with email 1: it is held, waiting for Wren (owner, 24 Dec 2026: "EACH EMAIL SHOULD BE
 * READ BY A FULL AGENT FIRST AND CONTEXT SHOULD BE CONSIDERED"), and nothing here writes or sends one.
 */

/** 10 to 15 new people a week (her plan): the cap on first emails of the plan in one New York week, Monday to Sunday. */
export const PLAN_NEW_PEOPLE_PER_WEEK = 15;
export const PLAN_COMPANY_QUIET_DAYS = 60;

/** The Monday of the New York week an instant falls in, as yyyy-mm-dd. */
export function newYorkWeek(at: Date): string {
  const day = new Date(`${new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(at)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

/** A company written to once is not written to again for 60 days (by name or mail domain, whichever brand record). */
export async function companyQuiet(env: Env, deal: { id: string; brand: string; contact_email: string }, now: Date): Promise<string | null> {
  const since = new Date(now.getTime() - PLAN_COMPANY_QUIET_DAYS * 86_400_000).toISOString();
  const rows = (await env.WP_OS_DB.prepare("SELECT brand, contact_email, last_sent_at FROM tlc_deal WHERE id <> ?1 AND last_sent_at > ?2")
    .bind(deal.id, since).all<{ brand: string; contact_email: string; last_sent_at: string }>()).results ?? [];
  const theirs = brandDomainOf(deal.contact_email);
  const hit = rows.find((r) => brandNameKey(r.brand) === brandNameKey(deal.brand) || (theirs !== "" && brandDomainOf(r.contact_email) === theirs));
  return hit ? `this company was emailed on ${hit.last_sent_at.slice(0, 10)}, under ${PLAN_COMPANY_QUIET_DAYS} days ago` : null;
}

/** Why a first email of the plan waits at the send, or null: the week's cap, or the company was just written to. */
export async function firstEmailWait(env: Env, deal: { id: string; brand: string; contact_email: string }, now: Date): Promise<string | null> {
  const sent = (await env.WP_OS_DB.prepare(
    `SELECT sent_at FROM tlc_drip_message m WHERE step = 0 AND state = 'SENT' AND sent_at > ?1
        AND EXISTS (SELECT 1 FROM tlc_words w WHERE w.deal_id = m.deal_id)`,
  ).bind(new Date(now.getTime() - 8 * 86_400_000).toISOString()).all<{ sent_at: string }>()).results ?? [];
  const week = newYorkWeek(now);
  if (sent.filter((r) => newYorkWeek(new Date(r.sent_at)) === week).length >= PLAN_NEW_PEOPLE_PER_WEEK) return `${PLAN_NEW_PEOPLE_PER_WEEK} new people have been written to this week`;
  return companyQuiet(env, deal, now);
}

export interface DealWords { subject: string; text: string }

const WHY_INCOMPLETE = "email 1's approved words are not loaded for this brand, so nothing goes to it";
const WHY_NOT_HERS = "an email of this plan goes only on the owner's own approval";
const WHY_CHANGED = "the words changed after this was approved, so neither version goes; it needs her approval again";
export const WHY_FOLLOW_UP_WAITS = "a follow-up is never approved with email 1: it is held, waiting for Wren";
const WHY_ADDRESS_CHANGED = "the brand's email address changed after this was written, so it does not go to the old one";

export async function isPlanDeal(env: Env, dealId: string): Promise<boolean> {
  return (await env.WP_OS_DB.prepare("SELECT 1 AS x FROM tlc_words WHERE deal_id = ?1 LIMIT 1").bind(dealId).first()) !== null;
}

/** What a surface says under a plan's email 1; nothing for any other email. */
export async function followUpNote(env: Env, dealId: string, step: number): Promise<string | null> {
  return step === 0 && (await isPlanDeal(env, dealId)) ? FOLLOW_UPS_WAIT : null;
}

/** The 2027 plan is in force once any brand's words are stored: from then on nothing of the old pitch is written or sent. */
export async function planLoaded(env: Env): Promise<boolean> {
  return (await env.WP_OS_DB.prepare("SELECT 1 AS x FROM tlc_words LIMIT 1").first()) !== null;
}
export const WHY_OLD_PLAN = "the 2027 plan's words are loaded and this brand has none, so nothing of the old plan is written or sent to it";

/** Email 1, or null when its subject or words are missing. It ends with the mailing address. */
export async function dealWords(env: Env, dealId: string): Promise<DealWords | null> {
  const first = await env.WP_OS_DB.prepare("SELECT subject, body FROM tlc_words WHERE deal_id = ?1 AND slot = 'E1'")
    .bind(dealId).first<{ subject: string | null; body: string }>();
  if (!first?.subject?.trim() || !first.body.trim()) return null;
  return { subject: first.subject, text: withBrandFooter(first.body) };
}

/**
 * AN UNSENT BRAND EMAIL LOSES ITS YES: the card and the request are closed and the row is held with why, so the pass
 * files it once more for a new one. What has gone is never touched.
 */
export async function takeBack(
  env: Env, row: { drip: string } | { pitch: string },
  filed: { effect_request_id: string; approval_card_id: string | null }, why: string, now: Date,
): Promise<void> {
  const reason = `WITHDRAWN ${now.toISOString().slice(0, 10)}: ${why}`;
  await env.WP_OS_DB.batch([
    env.WP_OS_DB.prepare("UPDATE approval_card SET state = 'rejected' WHERE id = ?1 AND state <> 'executed'").bind(filed.approval_card_id),
    env.WP_OS_DB.prepare("UPDATE external_effect_request SET state = 'DENIED' WHERE id = ?1 AND state IN ('REQUESTED','APPROVED') AND executed_at IS NULL").bind(filed.effect_request_id),
    "drip" in row
      ? env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET state = 'HELD', held_reason = ?2, send_claimed_at = NULL WHERE id = ?1 AND state <> 'SENT'").bind(row.drip, reason)
      : env.WP_OS_DB.prepare("UPDATE tlc_pitch_followup SET state = 'HELD', held_reason = ?2 WHERE deal_id = ?1 AND state <> 'SENT'").bind(row.pitch, reason),
  ]);
}

interface Payload { subject?: string; text?: string }

/** Why this request of a plan brand may not go, or null. The exact-words check in tlcSendGuard still runs after it. */
export async function planRefusal(env: Env, request: { id: string; destination: string; payload_json: string }, dealId: string, step: number): Promise<string | null> {
  // Whoever approved it: a follow-up of the plan does not go from here.
  if (step !== 0) return WHY_FOLLOW_UP_WAITS;
  const words = await dealWords(env, dealId);
  if (!words) return WHY_INCOMPLETE;
  const hers = await env.WP_OS_DB.prepare("SELECT 1 AS x FROM tlc_approved_email a JOIN approval_card c ON c.id = a.card_id WHERE a.request_id = ?1 AND c.decided_by = ?2")
    .bind(request.id, TLC_OWNER.firmUserId).first();
  if (!hers) return WHY_NOT_HERS;
  // Her approval covered one recipient: a deal whose address has changed since gets nothing on it.
  const deal = await env.WP_OS_DB.prepare("SELECT contact_email FROM tlc_deal WHERE id = ?1").bind(dealId).first<{ contact_email: string }>();
  if (deal?.contact_email !== request.destination) return WHY_ADDRESS_CHANGED;
  const p = JSON.parse(request.payload_json) as Payload;
  return p.subject === words.subject && p.text === words.text ? null : WHY_CHANGED;
}

/**
 * CHANGED WORDS TAKE BACK THE DRAFT. An unsent email 1 of a plan brand whose request no longer says what tlc_words
 * says is withdrawn and held, whoever wrote or approved it (a repair job, a redraft, an old approval); the drip then
 * files the current words for her approval. An unsent follow-up drafted before the brand was on the plan is withdrawn
 * too, and waits for Wren.
 */
export async function withdrawChangedWords(env: Env, firmScope: string, now: Date): Promise<number> {
  const rows = (await env.WP_OS_DB.prepare(
    `SELECT m.id, m.deal_id, m.step, m.effect_request_id, m.approval_card_id, r.payload_json FROM tlc_drip_message m
       JOIN tlc_deal d ON d.id = m.deal_id JOIN external_effect_request r ON r.id = m.effect_request_id
      WHERE d.firm_scope = ?1 AND m.state IN ('AWAITING_APPROVAL','HELD','FAILED') AND r.executed_at IS NULL
        AND r.state IN ('REQUESTED','APPROVED') AND EXISTS (SELECT 1 FROM tlc_words w WHERE w.deal_id = d.id)`,
  ).bind(firmScope).all<{ id: string; deal_id: string; step: number; effect_request_id: string; approval_card_id: string | null; payload_json: string }>()).results ?? [];
  let withdrawn = 0;
  for (const r of rows) {
    const words = r.step === 0 ? await dealWords(env, r.deal_id) : null;
    const p = JSON.parse(r.payload_json) as Payload;
    if (words && p.subject === words.subject && p.text === words.text) continue;
    await takeBack(env, { drip: r.id }, r, r.step === 0 ? WHY_CHANGED : WHY_FOLLOW_UP_WAITS, now);
    withdrawn += 1;
  }
  return withdrawn;
}
