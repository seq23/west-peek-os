import type { Env } from "../env";
import { parsePlanMoney, signRefusal, SPONSOR_PLAN_KEY, type PlanMoney, type SigningDeal, isSigned } from "../../shared/tlc/sponsorPlan";
import { TLC_OWNER } from "../../shared/tlc/learningClub";
import { REFUSED } from "./tlcSeatHold";

/** The 2027 plan's money and signing rules where they meet the database (rules: shared/tlc/sponsorPlan.ts). */

/** The price and the kept-back sum, from the private database only. A failed read throws: never "no price". */
export async function planMoney(env: Env): Promise<PlanMoney> {
  const row = await env.WP_OS_DB.prepare("SELECT value FROM tlc_setting WHERE key = ?1").bind(SPONSOR_PLAN_KEY).first<{ value: string }>();
  return parsePlanMoney(row?.value);
}

/** Why this deal may not be signed, or null. `category` is the one being saved with it, when it is changing. */
export async function signingRefusalFor(env: Env, dealId: string, category?: string | null, by?: string): Promise<string | null> {
  const deal = await env.WP_OS_DB.prepare("SELECT id, event_id, category, stage, firm_scope FROM tlc_deal WHERE id = ?1")
    .bind(dealId).first<SigningDeal & { firm_scope: string }>();
  if (!deal) return "that deal is not on file";
  // What a model read their own words as: a category we refuse never signs, and one that is hers to call signs only on her.
  const call = isSigned(deal.stage) ? null : await env.WP_OS_DB.prepare(
    "SELECT category_call FROM tlc_brand_reply WHERE deal_id = ?1 AND category_call IS NOT NULL ORDER BY received_at DESC, rowid DESC LIMIT 1")
    .bind(dealId).first<string>("category_call");
  if (call && REFUSED.has(call)) return "we do not take sponsors in that category";
  if (call && call !== "NONE" && by !== undefined && by !== TLC_OWNER.email) return "what they sell is Sequoia's call, so only she can sign them";
  const deals = (await env.WP_OS_DB.prepare("SELECT id, event_id, category, stage FROM tlc_deal WHERE firm_scope = ?1").bind(deal.firm_scope).all<SigningDeal>()).results;
  const events = (await env.WP_OS_DB.prepare("SELECT id, status FROM tlc_event WHERE firm_scope = ?1").bind(deal.firm_scope).all<{ id: string; status: string }>()).results;
  return signRefusal({ ...deal, category: category === undefined ? deal.category : category }, deals, events);
}
