/** What an approval card for a sponsor email shows: the email as it will be sent. */
export interface ApprovalEmail {
  from: string;
  to: string;
  cc: string[];
  subject: string;
  text: string;
  followups: Array<{ day: number; text: string }>;
  attachments: string[];
  /** Why nothing can be sent or approved at this moment, or null. */
  hold: string | null;
}

/** Why brand mail is held, as one sentence: each reason without its own full stop, so the sentence ends once. */
export const joinReasons = (reasons: string[]): string => reasons.map((r) => r.replace(/\.$/, "")).join(" · ");
