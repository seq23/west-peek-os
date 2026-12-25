/** A plan's follow-ups are never approved with email 1 (owner, 24 Dec 2026): every surface says so in these words. */
export const FOLLOW_UPS_WAIT = "Your yes sends this email only. Follow-ups are held, waiting for Wren.";

/** What an approval card for a sponsor email shows: the email as it will be sent. */
export interface ApprovalEmail {
  from: string;
  to: string;
  cc: string[];
  subject: string;
  text: string;
  /** Said under a 2027 plan's email 1: its yes sends that email only. Null for every other email. */
  followupNote: string | null;
  attachments: string[];
  /** Why nothing can be sent or approved at this moment, or null. */
  hold: string | null;
}

/** Why brand mail is held, as one sentence: each reason without its own full stop, so the sentence ends once. */
export const joinReasons = (reasons: string[]): string => reasons.map((r) => r.replace(/\.$/, "")).join(" · ");
