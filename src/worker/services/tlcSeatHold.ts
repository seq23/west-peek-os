/**
 * THE SEATS AND THE CATEGORY CALL (sponsor panel 20 and 21). Categories are seats: one competing product an evening.
 * Alcohol, prediction markets and financial promotion are hers to call, one by one; peptides and sportsbooks are refused
 * (R-EVT-04). A model names the category from our own record of the brand, never from their mail, so nothing a brand
 * writes can talk its way out of the hold. No reading is a hold.
 */
import { z } from "zod/v4";
import { brandDisplayName } from "../../shared/tlc/learningClub";
import { seatState, type SigningDeal } from "../../shared/tlc/sponsorPlan";
import { readStructuredText, structuredOutput } from "../ai/structuredOutput";
import type { Env } from "../env";
import type { Reader } from "./partnerUnderstood";
import type { TlcDealRow } from "./learningClub";

const CALLS = {
  NONE: "none of the others: an ordinary food, drink, home, pet, wellness or service brand",
  ALCOHOL: "beer, wine, spirits or any drink or product with alcohol",
  PREDICTION_MARKET: "a prediction market or event contracts",
  FINANCIAL_PROMOTION: "the sponsorship would promote a financial product: investing, lending, credit, crypto, securities or insurance",
  PEPTIDES: "peptides sold for the body",
  SPORTSBOOK: "a sportsbook or sports betting",
  UNSURE: "you cannot tell which of these it is",
} as const;
type Call = keyof typeof CALLS;

export const CATEGORY_OUTPUT = structuredOutput("sponsor_category_call", z.object({ call: z.enum(Object.keys(CALLS) as [Call]) }));

export const REFUSED: ReadonlySet<string> = new Set<Call>(["PEPTIDES", "SPORTSBOOK"]);

/** The category from our own record: the brand, its seat, why we picked it and the first email we wrote. */
export async function readCategoryCall(env: Env, deal: TlcDealRow, readers: readonly Reader[]): Promise<Call | "UNREAD"> {
  const first = await env.WP_OS_DB.prepare("SELECT body FROM tlc_words WHERE deal_id = ?1 AND slot = 'E1'").bind(deal.id).first<string>("body");
  const prompt = [
    "We may let this company sponsor one of our evenings. Name its category from our own notes below. The categories:",
    ...Object.entries(CALLS).map(([k, words]) => `${k}: ${words}.`),
    "If it could be one of the named categories and you are not sure, answer UNSURE.",
    `Company: ${brandDisplayName(deal.brand)}`,
    `Seat: ${deal.category ?? ""}`,
    `Why we picked it: ${deal.why_fit ?? ""}`,
    `Our first email: ${first ?? ""}`,
  ].join("\n").slice(0, 8000);
  for (const r of readers) {
    const out = await r.read(env, { prompt, firmScope: deal.firm_scope, employeeId: "aie_wynn", purpose: "which category a sponsor is in", output: CATEGORY_OUTPUT }).catch(() => null);
    if (!out?.ok) continue;
    const read = readStructuredText(CATEGORY_OUTPUT, out.text);
    if (read.ok) return read.value.call;
  }
  return "UNREAD";
}

/** What her card says about the category, or null for an ordinary one. */
export function categoryNote(call: string | null | undefined): string | null {
  if (!call || call === "NONE") return null;
  if (call === "UNREAD" || call === "UNSURE") return "For her: category call (no model could say what category they are).";
  return `For her: category call (${call.toLowerCase().replace(/_/g, " ")}).`;
}

/** Whether this deal's seat at its evening is gone, or cannot be told. */
export async function seatFor(env: Env, dealId: string): Promise<"TAKEN" | "UNKNOWN" | null> {
  const deals = (await env.WP_OS_DB.prepare("SELECT id, event_id, category, stage FROM tlc_deal WHERE firm_scope = (SELECT firm_scope FROM tlc_deal WHERE id = ?1)")
    .bind(dealId).all<SigningDeal>()).results ?? [];
  const deal = deals.find((d) => d.id === dealId);
  return deal ? seatState(deal, deals) : "UNKNOWN";
}

const storedCall = async (env: Env, replyId: string | undefined): Promise<string | null> =>
  replyId ? ((await env.WP_OS_DB.prepare("SELECT category_call FROM tlc_brand_reply WHERE id = ?1").bind(replyId).first<string>("category_call")) ?? null) : null;

/** We are saying no to them: a taken seat, or a category we refuse. */
export async function turnedAway(env: Env, replyId: string | undefined, dealId: string): Promise<boolean> {
  return (await seatFor(env, dealId)) === "TAKEN" || REFUSED.has((await storedCall(env, replyId)) ?? "");
}

/** Why the seat or the category keeps this answer from going without her, or null. */
export async function seatOrCategoryHold(env: Env, replyId: string | undefined, dealId: string): Promise<string | null> {
  const seat = await seatFor(env, dealId);
  if (seat === "TAKEN") return "that seat is taken, so this waits for you";
  if (seat === "UNKNOWN") return "a sponsor is signed for that evening and a category is not set, so this waits for you";
  return (await storedCall(env, replyId)) === "NONE" ? null : "for her: category call, so this waits for you";
}

/** The drafted no, held for her yes, or null when there is nothing to turn them away for. */
export function politeNo(deal: TlcDealRow, call: string, seat: "TAKEN" | "UNKNOWN" | null): { body: string; held: string } | null {
  const hi = `Hi ${deal.contact_name?.trim().split(/\s+/)[0] || "there"},`;
  if (REFUSED.has(call)) {
    return {
      body: `${hi}\n\nThank you for writing back. The Learning Club does not take sponsors in your category, so I won't take this further. I wish you well with it.\n\nSequoia`,
      held: "A polite no is drafted: we do not take this category. It goes only on your yes.",
    };
  }
  if (seat !== "TAKEN") return null;
  return {
    body: `${hi}\n\nThank you for writing back. That seat is taken for the evening I wrote to you about, so I can't offer it to you. If a later evening would suit you, reply and say which month.\n\nSequoia`,
    held: "That seat is taken. A short no is drafted and it goes only on your yes.",
  };
}

/**
 * Whether these are still the code's own words of a no. Such a no names no price and locks nobody in, so it needs no
 * read and no second partner. Once a partner edits it, it is read like any other answer.
 */
export async function isOurOwnNo(env: Env, replyId: string | undefined, dealId: string, words: string | null | undefined): Promise<boolean> {
  const deal = await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = ?1").bind(dealId).first<TlcDealRow>();
  if (!deal) return false;
  const no = politeNo(deal, (await storedCall(env, replyId)) ?? "", await seatFor(env, dealId));
  return no !== null && no.body === words;
}
