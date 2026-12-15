/**
 * HANDS OFF UNTIL MONEY OR BOOKING (owner, 15 Dec 2026: "it needs to run 99.99% hands off until the end when its time
 * to send a one pager asking for money and /or when its time to book things").
 *
 * When a partner turns this on (`tlc_setting.hands_off` = 'on'; default off, so a deploy never changes what goes out
 * on its own), Wynn's brand emails that carry no money and book nothing go without a partner approving each one:
 *   - the drip: the first email and its follow-ups (they still pass every check on the send path: the switch, the
 *     approved pitch and playbook, the spam pause, a named person, a verified address, opt-outs, the day's cap);
 *   - a plain answer to a brand's question, when it names no price, carries no file and books nothing.
 * Everything else still waits for her: a proposal, a confirmation, an invitation, anything with a price, the priced
 * one-pager, the agreement, the invoice, a yes, a call or a time to meet.
 *
 * The approval card of such an email is decided by this policy, never by a person, with the rule quoted, so the trail
 * never says a partner read it. `verifyAuthorizationReceipt` accepts this decider only when `handsOffCovers` (worker
 * side, services/tlcHandsOff.ts) holds for that card's request at the moment it would send.
 */
export const TLC_HANDS_OFF_POLICY = "policy:tlc_hands_off";
export const TLC_HANDS_OFF_RULE =
  "Owner, 15 Dec 2026: hands off until money or booking. With hands-off mode on, Wynn's first emails, follow-ups and plain answers that name no price, carry no file and book nothing go once every send check passes; prices, the one-pager, the agreement, the invoice and anything that books wait for her.";
/** The partner's switch. Anything but exactly 'on' is off, and no row is off. */
export const HANDS_OFF_SETTING = "hands_off";

/** Words that mean money or a commitment: an answer that uses any of them waits for her. */
const MONEY_OR_COMMITMENT = /\$\s?\d|\b\d[\d,.]*\s?(?:k|usd|dollars?)\b|\b(?:price[sd]?|pricing|invoices?|payments?|pay|cost[s]?|fees?|budgets?|contracts?|agreements?|sign(?:ed|ing)?|deposit[s]?|rate card|discount[s]?)\b/i;

/** True when the words name money or a commitment (see MONEY_OR_COMMITMENT). */
export function mentionsMoneyOrCommitment(text: string | null | undefined): boolean {
  return MONEY_OR_COMMITMENT.test(text ?? "");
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
 * Why a drafted answer waits for her, or null when hands-off mode may send it. An allowlist: only a plain answer
 * (kind ANSWER, which the reply pipeline writes, REPLY or none) to a question, with no price, no file, no samples and no time, qualifies.
 */
export function replyWaitsForHer(r: HandsOffReplyFacts): string | null {
  if (r.kind && r.kind !== "ANSWER" && r.kind !== "REPLY") return "a proposal, confirmation or invitation waits for you";
  if (r.intent !== "QUESTION") return "a yes or a request for a call waits for you";
  if (r.round === "PARTNERS") return "a priced answer waits for both partners";
  if (r.samples_id) return "the sample pages wait for you";
  if (r.agreed_slot || filled(r.offered_slots_json)) return "anything that books a time waits for you";
  if (filled(r.attachments_json)) return "an answer with a file waits for you";
  if (mentionsMoneyOrCommitment(r.draft_body) || mentionsMoneyOrCommitment(r.draft_subject)) return "an answer about money or terms waits for you";
  return null;
}
