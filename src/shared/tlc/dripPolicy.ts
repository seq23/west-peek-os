/**
 * A RETIRED POLICY, kept by name so cards already decided by it can be read (owner rulings, 4 and 6 Nov 2026).
 * It once let the drip's follow-ups go without a partner. Today no policy decides a drip email: a first email
 * waits for the owner, and a follow-up goes only on her yes to email 1 where it showed these exact words
 * (24 Dec 2026, services/tlcWords.ts approveWithEmailOne). `verifyAuthorizationReceipt` refuses this decider.
 * The decider's id keeps its first name ("policy:drip_step_2").
 */
export const DRIP_STEP_2_POLICY = "policy:drip_step_2";
export const DRIP_STEP_2_RULE =
  "Retired. It once let the day 3/7/14 follow-ups go without a partner; every brand email now needs a partner's approval of that email. Kept so cards already decided by it can be read.";
