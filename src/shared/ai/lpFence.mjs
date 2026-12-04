/**
 * THE ONE LP-DATA FENCE (owner, 4 Dec 2026, model plan draft 3: "private data is not a real constraint only when we
 * have real LPs and stuff and that is westpeek OS ONLY").
 *
 * Every model call in West Peek OS, in the Worker (`classifyContent` in contentClass.ts → runAi) and on the Mac
 * (`routeFor` in scripts/lib/model-roles.mjs), asks THIS function one question: is this real LP data? Yes → the LP row
 * (Claude → Codex → Gemini 4 Neon → free models on MASKED text only → capped Claude API). No → the kinds of work 1–4,
 * with no masking. Plain JavaScript so the Worker bundle and the Mac's node scripts run the same code.
 *
 * Real LP data is decided by the existing logic, and DOUBT COUNTS AS LP DATA:
 *   1. the caller said so (`declaredLpData`: the legacy `confidential` flag, a job the Worker marked
 *      `private_model_only`, a file beside a Mac job that could not be read);
 *   2. the run's label is anything other than PUBLIC or INTERNAL (CONFIDENTIAL, RESTRICTED, LP_PRIVATE, …);
 *   3. the committed-LP records could not be read (nothing can be shown to name no committed LP);
 *   4. the text names an LP who has COMMITTED to a West Peek fund (owner ruling 4 Nov 2026: a prospect is not LP data);
 *   5. the text carries a commitment, deal-term or fund-figure marker below.
 * Anything else is not LP data: partner mail about a Room, TLC, Productions, community, hire searches.
 * Pure. Never logs or returns an LP's name: `revokedBy` names the KIND of marker only.
 */

/** Commitment, deal-term and fund-figure markers: one list for the Worker and the Mac (it was two until 4 Dec 2026). */
export const LP_DATA_MARKERS = Object.freeze([
  // The commitment itself.
  /\bcapital call\b/i,
  /\bsubscription agreement\b/i,
  /\bside letter\b/i,
  /\bcommitment amount\b/i,
  /\bcommitted capital\b/i,
  /\bwire instructions\b/i,
  // Deal terms.
  /\bterm sheet\b/i,
  /\bcap table\b/i,
  /\bpre-?money\b/i,
  /\bpost-?money\b/i,
  /\bliquidation preference\b/i,
  /\bpro ?rata rights?\b/i,
  /\bSAFE (?:note|agreement)\b/,
  /\bconvertible note\b/i,
  // Fund figures.
  /\bfund size\b/i,
  /\bmanagement fee\b/i,
  /\bcarried interest\b/i,
  /\b\d{1,2}(?:\.\d+)?\s?%\s+carry\b/i,
  /\bcarry of \d{1,2}(?:\.\d+)?\s?%/i,
  /\b(?:net )?(?:IRR|TVPI|DPI|MOIC)\b/,
  /\bdata ?room\b/i,
  /\bdue diligence (?:questionnaire|request)\b/i,
  /<!-- confidential -->/i,
]);

/** Labels whose content the fence reads; any other label is declared private by its caller (doubt). */
const CONTENT_DECIDES = new Set(["PUBLIC", "INTERNAL"]);

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The committed LP a text names, or null. Word-bounded, any case, any run of spaces. */
export function committedLpNamedIn(texts, names) {
  for (const raw of names ?? []) {
    const name = String(raw ?? "").trim().replace(/\s+/g, " ");
    if (name.length < 3) continue;
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(name).replace(/ /g, "\\s+")}(?=$|[^\\p{L}\\p{N}])`, "iu");
    if ((texts ?? []).some((t) => re.test(String(t ?? "")))) return raw;
  }
  return null;
}

/** The first LP-data marker in the texts, as its pattern source, or null. */
export function lpMarkerIn(texts) {
  for (const marker of LP_DATA_MARKERS) {
    for (const text of texts ?? []) if (marker.test(String(text ?? ""))) return marker.source;
  }
  return null;
}

/**
 * THE FENCE. `{ lpData, revokedBy, reason }`. `committedLpListReadable` undefined means the caller did not read the
 * list (the Mac: the Worker already read it and sent its verdict as `declaredLpData`); false means it failed.
 */
export function lpFence({ inputs = [], committedLpNames = [], committedLpListReadable, declaredLpData = false, sensitivity = "INTERNAL" } = {}) {
  if (declaredLpData === true) {
    return { lpData: true, revokedBy: "declared", reason: "the caller marked this work as real LP data, so it takes the LP row" };
  }
  if (sensitivity != null && !CONTENT_DECIDES.has(String(sensitivity))) {
    return { lpData: true, revokedBy: "label", reason: `this run is labelled ${sensitivity}, so it is treated as real LP data (doubt counts as LP data)` };
  }
  if (committedLpListReadable === false) {
    return {
      lpData: true,
      revokedBy: "committed_lp_records_unreadable",
      reason: "the records of which LPs have committed could not be read, so this text cannot be shown to name no committed LP; it takes the LP row",
    };
  }
  if (committedLpNamedIn(inputs, committedLpNames)) {
    return { lpData: true, revokedBy: "committed_lp_name", reason: "the text names an LP who has committed to a West Peek fund, so it takes the LP row" };
  }
  const marker = lpMarkerIn(inputs);
  if (marker) {
    return { lpData: true, revokedBy: marker, reason: `the text contains ${marker}, a commitment, deal-term or fund-figure marker, so it takes the LP row` };
  }
  return { lpData: false, revokedBy: null, reason: "the text names no committed LP and carries no commitment, deal-term or fund-figure marker, so it is not LP data" };
}
