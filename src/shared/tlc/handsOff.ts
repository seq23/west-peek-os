/**
 * HANDS OFF UNTIL MONEY OR BOOKING (owner, 15 Dec 2026: "it needs to run 99.99% hands off until the end when its time
 * to send a one pager asking for money and /or when its time to book things").
 *
 * When a partner turns this on (`tlc_setting.hands_off` = 'on'; default off, so a deploy never changes what goes out
 * on its own), Wynn's brand emails that carry no money and book nothing go without a partner approving each one:
 *   - a plain answer to a brand's question, when it names no price, carries no file and books nothing (and the free
 *     samples and call times `replyWaitsForHer` lists, 16 Dec 2026).
 * NEVER A DRIP EMAIL (owner, 24 Dec 2026: she reads each first email). A first email always waits for her own yes,
 * whatever else is approved; a follow-up goes only when her yes to email 1 showed its exact words.
 * Everything else still waits for her: a proposal, a confirmation, an invitation, anything with a price, the priced
 * one-pager, the agreement, the invoice, a yes, a call or a time to meet.
 *
 * The approval card of such an email is decided by this policy, never by a person, with the rule quoted, so the trail
 * never says a partner read it. `verifyAuthorizationReceipt` accepts this decider only when `handsOffCovers` (worker
 * side, services/tlcHandsOff.ts) holds for that card's request at the moment it would send.
 */
export const TLC_HANDS_OFF_POLICY = "policy:tlc_hands_off";
export const TLC_HANDS_OFF_RULE =
  "Owner, 15 Dec 2026: hands off until money or booking. With hands-off mode on, Wynn's plain answers that name no price, carry no file and book nothing go once every send check passes; prices, the one-pager, the agreement, the invoice and anything that books wait for her. First emails always wait for her (24 Dec 2026).";
/**
 * The one line on a brand email that goes without a partner approving that email (the standing outreach rule: autonomous
 * agent email adds one disclosure line, and no bot poses as a person). An email a partner approved goes as she read it.
 */
export const AUTONOMOUS_SEND_LINE = "Sent by an AI assistant for Sequoia Taylor.";
/** The partner's switch. Anything but exactly 'on' is off, and no row is off. */
export const HANDS_OFF_SETTING = "hands_off";

/** Words that mean money or a commitment: an answer that uses any of them waits for her. */
const MONEY_OR_COMMITMENT = /\$\s?\d|\b\d[\d,.]*\s?(?:k|usd|dollars?)\b|\b(?:price[sd]?|pricing|invoices?|payments?|pay|cost[s]?|fees?|budgets?|contracts?|agreements?|sign(?:ed|ing)?|deposit[s]?|rate card|discount[s]?)\b/i;

/** True when the words name money or a commitment (see MONEY_OR_COMMITMENT). */
export function mentionsMoneyOrCommitment(text: string | null | undefined): boolean {
  return MONEY_OR_COMMITMENT.test(text ?? "");
}

/** Words that name a price or an offer of one (narrower than MONEY_OR_COMMITMENT: "budget" or "sign up" in a topic is not a price). */
const PRICE = /\$\s?\d|\b\d[\d,.]*\s?(?:k|usd|dollars?)\b|\b(?:price[sd]?|pricing|rate card|discount(?:s|ed)?|invoices?)\b/i;

/** True when the words name a price (see PRICE). */
export function namesAPrice(text: string | null | undefined): boolean {
  return PRICE.test(text ?? "");
}

/** The facts of a drafted brand answer that decide whether it may go without her. */
export interface HandsOffReplyFacts {
  kind?: string | null;
  intent?: string | null;
  draft_body?: string | null;
  draft_subject?: string | null;
  samples_id?: string | null;
  agreed_slot?: string | null;
  offered_slots_json?: string | null;
  attachments_json?: string | null;
  round?: string | null;
  /**
   * 1 when the reply's samples record is READY and carries no price she put in (`tlc_samples.approved_prices_json`
   * empty): read by the caller from the database. Anything else (missing, 0) keeps the samples with her.
   */
  samples_free?: number | null;
}

const filled = (json: string | null | undefined): boolean => {
  if (!json) return false;
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.length > 0 : v !== null && v !== "" && typeof v === "object" ? Object.keys(v as object).length > 0 : Boolean(v);
  } catch {
    return true; // unreadable: treat as filled, so it waits for her
  }
};

/**
 * Why a drafted answer waits for her, or null when hands-off mode may send it. An allowlist of three:
 *   - a plain answer (kind ANSWER, which the reply pipeline writes, REPLY or none) to a question, with no price, no
 *     file, no samples and no time;
 *   - THE FREE SAMPLES (owner, 16 Dec 2026: it "should not bother me" until an ask for money or a yes): a brand's yes to
 *     the three sample pages (kind SAMPLES, intent YES), when the samples are READY and carry no price, no time is in
 *     it and the cover note names no money. The 3-page PDF is the one file hands-off mode ever sends;
 *   - TIMES OFFERED FOR A CALL (same day): a brand asking for a call gets the times offered (kind CALL, intent CALL,
 *     offered slots, nothing agreed, no file, no money words). Nothing is put on a calendar by offering; an agreed time,
 *     and the calendar invitation it makes, still waits for her.
 * Everything else waits: a proposal, a confirmation, an invitation, a priced one-pager, an agreement, an invoice.
 */
export function replyWaitsForHer(r: HandsOffReplyFacts): string | null {
  if (r.round === "PARTNERS") return "a priced answer waits for both partners";
  if (r.agreed_slot) return "anything that books a time waits for you";
  if (r.kind === "SAMPLES") {
    if (r.intent !== "YES" || !r.samples_id) return "the sample pages wait for you";
    if (r.samples_free !== 1) return "sample pages that are not ready, or that name a price, wait for you";
    if (filled(r.offered_slots_json)) return "anything that books a time waits for you";
    if (mentionsMoneyOrCommitment(r.draft_body) || mentionsMoneyOrCommitment(r.draft_subject)) return "an answer about money or terms waits for you";
    return null;
  }
  if (r.kind === "CALL") {
    if (r.intent !== "CALL" || !filled(r.offered_slots_json)) return "a call waits for you";
    if (r.samples_id) return "the sample pages wait for you";
    if (filled(r.attachments_json)) return "an answer with a file waits for you";
    if (mentionsMoneyOrCommitment(r.draft_body) || mentionsMoneyOrCommitment(r.draft_subject)) return "an answer about money or terms waits for you";
    return null;
  }
  if (r.kind && r.kind !== "ANSWER" && r.kind !== "REPLY") return "a proposal, confirmation or invitation waits for you";
  if (r.intent !== "QUESTION") return "a yes or a request for a call waits for you";
  if (r.round === "PARTNERS") return "a priced answer waits for both partners";
  if (r.samples_id) return "the sample pages wait for you";
  if (r.agreed_slot || filled(r.offered_slots_json)) return "anything that books a time waits for you";
  if (filled(r.attachments_json)) return "an answer with a file waits for you";
  if (mentionsMoneyOrCommitment(r.draft_body) || mentionsMoneyOrCommitment(r.draft_subject)) return "an answer about money or terms waits for you";
  return null;
}

/**
 * The 2027 plan's answers (owner, 25 Dec 2026). The same allowlist as a plain answer, except that the one-page sheet may
 * ride with it and money is not judged here by a word list: the send door's locks and a model's read of both messages do
 * that, with the first-of-kind record (services/tlcPlanReply.ts `planAnswerWaits`).
 */
export function planAnswerWaitsForHer(r: HandsOffReplyFacts): string | null {
  if (r.kind !== "ANSWER") return "a proposal, confirmation or invitation waits for you";
  return replyWaitsForHer({ ...r, attachments_json: null, draft_body: "", draft_subject: "" });
}
