/**
 * THE 2027 SPONSOR PLAN'S RULES (owner, 24 Dec 2026). One level, Title sponsor. One signed sponsor is enough for an
 * evening to go ahead. At most three sponsors an evening whose products do not compete. At most two evenings sold
 * before the first has happened. Guests come free.
 *
 * MONEY IS NOT IN THIS REPO (it is public). The price and what is kept back from a sponsor's money live in the private
 * database, one row: tlc_setting `sponsor_plan` = {"price_usd": n, "keep_usd": n}. No row, or a bad one, means the
 * price is unknown (nothing priced is produced) and nothing may be spent. A failed read is an error, never a default.
 */
import { familyOf } from "./learningClub";
import { COMMITTED_STAGES } from "./goNoGo";

export const TLC_MAX_SPONSORS_PER_EVENING = 3;
export const TLC_EVENINGS_BEFORE_FIRST = 2;
export const SPONSOR_PLAN_KEY = "sponsor_plan";

export interface PlanMoney {
  priceUsd: number | null;
  keepUsd: number | null;
}

const whole = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);

export function parsePlanMoney(raw: string | null | undefined): PlanMoney {
  try {
    const o = JSON.parse(raw ?? "null") as { price_usd?: unknown; keep_usd?: unknown } | null;
    return { priceUsd: whole(o?.price_usd), keepUsd: whole(o?.keep_usd) };
  } catch {
    return { priceUsd: null, keepUsd: null };
  }
}

/** What may be spent on an evening: the signed money less what is kept back. Unknown keep: null, nothing approved. */
export function spendBudgetUsd(signedUsd: number, money: PlanMoney): number | null {
  return money.keepUsd === null ? null : Math.max(0, signedUsd - money.keepUsd);
}

export const isSigned = (stage: string | null | undefined): boolean => (COMMITTED_STAGES as readonly string[]).includes(stage ?? "");

const DATE_LATER = "March or later";
/** A date no room has confirmed is no date: the old third-Thursday defaults are never read out to anyone. */
export function clubDateWords(ev: { month: string; event_date: string; confirmed_date?: string | null }): string {
  if (ev.confirmed_date) {
    return new Date(`${ev.event_date.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  }
  return ev.month <= "2027-04" ? `date not set yet (${DATE_LATER})` : "date not set yet";
}

export interface SigningDeal {
  id: string;
  event_id: string;
  category: string | null;
  stage: string;
}

const sameKind = (a: string, b: string): boolean => {
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  const f = familyOf(a);
  return f !== null && f === familyOf(b);
};

/**
 * IS THIS DEAL'S SEAT GONE? Its evening is full, or a competing product is signed for it. UNKNOWN when a sponsor is
 * signed there and a category is not set. A deal already signed keeps its own.
 */
export function seatState(candidate: SigningDeal, deals: ReadonlyArray<SigningDeal>): "TAKEN" | "UNKNOWN" | null {
  if (isSigned(candidate.stage)) return null;
  const here = deals.filter((d) => d.id !== candidate.id && d.event_id === candidate.event_id && isSigned(d.stage));
  if (here.length >= TLC_MAX_SPONSORS_PER_EVENING) return "TAKEN";
  const category = candidate.category?.trim();
  if (category && here.some((d) => d.category?.trim() && sameKind(d.category, category))) return "TAKEN";
  return here.length && (!category || here.some((d) => !d.category?.trim())) ? "UNKNOWN" : null;
}

/**
 * MAY THIS DEAL BE SIGNED? Returns why not, or null. `deals` are every deal of the firm; `events` every club.
 * A deal already signed is never refused again (its stage may still move to PAID and DELIVERED).
 */
export function signRefusal(
  candidate: SigningDeal,
  deals: ReadonlyArray<SigningDeal>,
  events: ReadonlyArray<{ id: string; status: string }>,
): string | null {
  if (isSigned(candidate.stage)) return null;
  const signed = deals.filter((d) => d.id !== candidate.id && isSigned(d.stage));
  const here = signed.filter((d) => d.event_id === candidate.event_id);
  if (here.length >= TLC_MAX_SPONSORS_PER_EVENING) return `this evening already has ${TLC_MAX_SPONSORS_PER_EVENING} signed sponsors, the most it takes`;
  if (here.length) {
    if (!candidate.category?.trim() || here.some((d) => !d.category?.trim())) return "set each sponsor's category first: two sponsors an evening must not compete";
    if (here.some((d) => sameKind(d.category!, candidate.category!))) return "a sponsor with a competing product is already signed for this evening";
    return null;
  }
  if (events.some((e) => e.status === "DONE")) return null;
  const dead = new Set(events.filter((e) => e.status === "CANCELLED").map((e) => e.id));
  const sold = new Set(signed.filter((d) => !dead.has(d.event_id)).map((d) => d.event_id));
  if (sold.size >= TLC_EVENINGS_BEFORE_FIRST) return `${TLC_EVENINGS_BEFORE_FIRST} evenings are already sold, the most before the first has happened`;
  return null;
}
