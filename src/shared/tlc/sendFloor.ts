/**
 * THE FLOOR (owner, 24 Dec 2026: brand sending switches on 5 Jan 2027, not before). No email goes to a brand before
 * this instant, 8:00 AM Central that day, whatever the live `brand_send_resume_at` row says: the hold is the later of
 * the two, so a missing, past or edited row cannot open sending early. A partner can set a later date, never an earlier one.
 */
export const BRAND_SEND_FLOOR = "2027-01-05T14:00:00.000Z";
