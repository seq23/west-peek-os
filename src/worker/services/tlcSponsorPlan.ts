import type { Env } from "../env";
import { parsePlanMoney, signRefusal, SPONSOR_PLAN_KEY, type PlanMoney, type SigningDeal } from "../../shared/tlc/sponsorPlan";

/** The 2027 plan's money and signing rules where they meet the database (rules: shared/tlc/sponsorPlan.ts). */

/** The price and the kept-back sum, from the private database only. A failed read throws: never "no price". */
export async function planMoney(env: Env): Promise<PlanMoney> {
  const row = await env.WP_OS_DB.prepare("SELECT value FROM tlc_setting WHERE key = ?1").bind(SPONSOR_PLAN_KEY).first<{ value: string }>();
  return parsePlanMoney(row?.value);
}

/** Why this deal may not be signed, or null. `category` is the one being saved with it, when it is changing. */
export async function signingRefusalFor(env: Env, dealId: string, category?: string | null): Promise<string | null> {
  const deal = await env.WP_OS_DB.prepare("SELECT id, event_id, category, stage, firm_scope FROM tlc_deal WHERE id = ?1")
    .bind(dealId).first<SigningDeal & { firm_scope: string }>();
  if (!deal) return "that deal is not on file";
  const deals = (await env.WP_OS_DB.prepare("SELECT id, event_id, category, stage FROM tlc_deal WHERE firm_scope = ?1").bind(deal.firm_scope).all<SigningDeal>()).results;
  const events = (await env.WP_OS_DB.prepare("SELECT id, status FROM tlc_event WHERE firm_scope = ?1").bind(deal.firm_scope).all<{ id: string; status: string }>()).results;
  return signRefusal({ ...deal, category: category === undefined ? deal.category : category }, deals, events);
}
