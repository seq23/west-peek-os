/**
 * The sponsor sheet and the "what if it doesn't happen" answer promise a refund and a payment order. The
 * agreement has to promise the same, so both sides are pinned here as SHA-256 only (the words are the
 * owner's and live in the private database). If either side drifts, the sheet and that answer are held.
 * Changing the agreement or her words means re-pinning, on purpose, in the same change.
 */
export const SHEET_PINS = {
  /** Clauses 4, 6 and 7 of the sponsorship agreement, joined by newlines. */
  agreement: "d299eb1e14e9ebba7f5f9b3694ccd5996a77530a739b537f133320a125063b1b",
  /** The sheet's line on whether the money is protected. */
  protected: "efd7cd5d97b3f4c7976c8d244b7167008ec72c05476c8d949fc1387eb0136cb0",
  /** The sheet's line on who is paid, and when. */
  pay: "c483d2aab2958d34add390c9111795787c9735f2ec7ae88e15ef2a360e3f49d3",
  /** The reply to "what if it doesn't happen". */
  refundAnswer: "02b4a6fbb86662623561bde13b07490692a41dd649f5b27cff7d65eff0f93a31",
};

export const SHEET_LOCK_REASON = "agreement clauses 4 and 7 do not yet say what the sheet says";
