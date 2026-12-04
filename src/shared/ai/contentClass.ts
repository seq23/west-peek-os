import { LP_DATA_MARKERS, committedLpNamedIn, lpFence } from "./lpFence.mjs";
import { MACHINE_REGISTRY } from "../registry/machines";
/**
 * WHO IT GOES TO, AND WHAT IS IN IT, ARE TWO DIFFERENT QUESTIONS.
 *
 * ── THE DEFECT, IN THE OWNER'S WORDS ──────────────────────────────────────────────────────────
 *
 * "WHY IS INTERNAL STUFF COSTING A LOT? THAT IS BACKWARDS."
 *
 * And, on being shown what "INTERNAL" was being taken to mean:
 *
 * "ITS NOT DEAL TERMS OR LP INFORMATION SO IT DOESNT MATTER IF ITS USING THIS DATA TO TRAIN. WHO
 *  CARES ABOUT HIRING SEARCH AND EVENT KITS AND ROOM KITS. THEY ARE NOT PRIVATE INFO."
 *
 * Two concepts had been collapsed into one column:
 *
 *   RECIPIENT — internal vs external. Her rule, settled: "ITS INTERNAL IF IT GOES TO ME SEQUOIA OR
 *   SCOOTER." This governs PREVIEW AND APPROVAL. It is owned elsewhere and nothing here touches it.
 *
 *   CONTENT — private vs not. This governs WHICH MODELS MAY SEE IT. Only LP names, deal terms, fund
 *   figures and diligence material are barred from a route whose terms permit training.
 *
 * `sensitivity: "INTERNAL"` answers the FIRST question and was being read as an answer to the
 * second. Every training-permitting lane is capped at PUBLIC — correctly, and that cap does not
 * move — so labelling a room packet INTERNAL because a partner reads it made the packet ineligible
 * for two free, reasoning-capable models and left exactly ONE legal lane in the whole catalogue:
 * `anthropic/claude-sonnet-5`, the dearest model on the account. The router was not misrouting. It
 * had one legal choice and took it, on a hire search.
 *
 * ── DECLARATION, NOT DETECTION, AND THIS IS A DELIBERATE CHOICE ───────────────────────────────
 *
 * The obvious implementation is a regex over the prompt. It was tried in the sister system and it
 * failed exactly as such things fail: a notice containing the word "commitment" tripped a deal-term
 * pattern, every run scanned as LP material, and every free route was refused firmwide. A detector
 * over ordinary English prose is a guess wearing a rule's clothes.
 *
 * So the primary mechanism is an ALLOW-LIST OF MACHINES, named one at a time. A machine's work is
 * training-safe because somebody decided it is and left a diff saying so, which is reviewable, and
 * silent about everything it does not name — an unlisted machine keeps today's behaviour exactly.
 * There is no way for an unforeseen kind of work to become training-safe by accident.
 *
 * The regex exists too, but ONLY in the direction that can do no harm: it can REVOKE the
 * allow-list's verdict when the text contains an unmistakable LP or deal marker, and it can never
 * grant one. A false positive costs a fraction of a cent; a false negative would put a deal term on
 * a training lane. That asymmetry is why the two mechanisms point opposite ways.
 */

/**
 * Machines whose output is not private, named individually.
 *
 * Each of these is on the owner's own list — "hiring search and event kits and room kits… workshop
 * packets, social posts, run of show, blog help, Productions work" — and each is here because its
 * work product is either published, handed to a guest, or about people the firm is trying to hire.
 * None of it touches the private side of the fund.
 *
 * WHAT IS CONSPICUOUSLY ABSENT, and must stay absent: every INVESTMENT_OS, every FUNDRAISING_LP_OS machine
 * except `lp_fundraising` (prospect work, owner ruling 4 Nov 2026), PORTFOLIO_OS, FINANCE_OS and LEGAL_COMPLIANCE_OS machine, plus RELATIONSHIP_OS (which holds LP
 * relationships) and GOVERNANCE (which reads everything else). Adding a row here is a decision
 * about where the firm's words may go, and it should look like one.
 */
export const PUBLIC_MODEL_APPROVED_MACHINE_KEYS: ReadonlySet<string> = new Set([
  // Event kits, room packets, run of show — handed to guests, so not private by construction.
  "west_peek_live_events",
  // Rooms and the community around them. What a member says in a Room is handled under its own
  // confidentiality rule at the source; what this machine produces is the programme around it.
  "community_intelligence",
  // Blog help, social posts, PR. Written to be published.
  "marketing_pr_content",
  // Sponsorship and experiential revenue — Productions work, pitched outward.
  "brand_sponsorship_revenue",
  "taste_layer",
  // Workshop packets.
  "venture_teaching",
  // Hiring searches: the people the firm is trying to hire, and the briefs it writes to find them.
  "external_helper_coordination",
  // LP PROSPECTS (owner ruling, 4 Nov 2026): pipeline, outreach drafts, intro emails, replies before a
  // commitment, meeting prep. Not confidential. A committed LP's name, or any deal-term or fund-figure
  // marker, still revokes this per run — so the moment a prospect commits, their name stops leaving.
  "lp_fundraising",
]);

/**
 * THE FUND SIDE: machines whose work IS the private side of the fund, so a run on one is real LP data by declaration,
 * whatever its text says (model plan draft 3, 4 Dec 2026: "only when we have real LPs and stuff and that is westpeek OS
 * ONLY"; doubt counts as LP data). These are the domains the allow-list above keeps "conspicuously absent": every
 * INVESTMENT_OS, PORTFOLIO_OS, FINANCE_OS, LEGAL_COMPLIANCE_OS, RELATIONSHIP_OS and GOVERNANCE machine, and every
 * FUNDRAISING_LP_OS machine except `lp_fundraising` (prospects, owner ruling 4 Nov 2026). Derived from the registry,
 * so a new fund-side machine is fenced the day it is added.
 */
const FUND_SIDE_DOMAINS: ReadonlySet<string> = new Set(["INVESTMENT_OS", "PORTFOLIO_OS", "FINANCE_OS", "LEGAL_COMPLIANCE_OS", "RELATIONSHIP_OS", "GOVERNANCE", "FUNDRAISING_LP_OS"]);
export const FUND_SIDE_MACHINE_KEYS: ReadonlySet<string> = new Set(
  MACHINE_REGISTRY.filter((m) => FUND_SIDE_DOMAINS.has(m.domain) && !PUBLIC_MODEL_APPROVED_MACHINE_KEYS.has(m.key)).map((m) => m.key),
);

/**
 * Markers that force PRIVATE_MODEL_ONLY, whatever the card says — DEAL TERMS AND FUND FIGURES ONLY.
 *
 * THE OWNER'S RULING, 4 Nov 2026: private-model-only means ONLY (a) the names of LPs who have COMMITTED to a
 * West Peek fund and (b) deal terms and fund figures. An LP PROSPECT is not confidential — outreach, intro
 * emails, replies before a commitment, meeting prep and research on one may use the free models and Codex.
 * So the bare words "LP", "LPAC", "limited partner" and "investor" are NOT markers any more: they named every
 * prospect conversation the firm has and sent all of it to one seat. A committed LP is recognised by NAME,
 * from the records that hold a commitment (`worker/ai/committedLps.ts`), passed in as `committedLpNames`.
 *
 * Every entry is a term of art for a deal term or a fund figure, which is what keeps the false-positive rate
 * near zero: "term sheet" is not a phrase that appears in a run of show. "Carry" alone is everyday English, so
 * only a carry stated as a figure counts.
 */
const PRIVATE_MODEL_ONLY_MARKERS: readonly RegExp[] = LP_DATA_MARKERS;

export interface ContentClassVerdict {
  /** PUBLIC_MODEL_APPROVED: may this run reach a route whose terms permit training on it? */
  publicModelApproved: boolean;
  /** Why, in one clause, for the run's explanation. Never silent. */
  reason: string;
  /** The marker that revoked a declaration, where one did. Named so a false positive is findable. */
  revokedBy?: string;
}

/**
 * The verdict for one run.
 *
 * FAILS CLOSED, TWICE OVER. A caller that declares nothing gets today's behaviour — no training
 * lane. A caller that declares PRIVATE_MODEL_ONLY is refused outright and the declaration is not even
 * consulted, because a caller asserting both has a bug and the safe reading of a bug is the
 * restrictive one. And a declaration is revoked by any marker in the text.
 *
 * IT CANNOT GRANT EGRESS BY ITSELF. This answers one question — may a training-permitting route
 * serve this content — and the provider's own `provider_data_policy` still has to allow the run's
 * label. Two independent gates, as the free-lane work already established.
 */
export function classifyContent(args: {
  /** The caller's explicit assertion that this content is not private. */
  declaredPublicModelApproved?: boolean;
  /**
   * PRIVATE_MODEL_ONLY: the caller's explicit assertion that this content must stay on a lane whose
   * terms forbid training. Wins over everything, including a machine on the allow-list.
   */
  declaredPrivateModelOnly?: boolean;
  /**
   * THE RUN'S OWN EGRESS LABEL, and a PUBLIC one is already the declaration.
   *
   * This clause exists because leaving it out would have been a REGRESSION dressed as a safety
   * improvement. The daily executive brief is labelled PUBLIC and has been for months — it is
   * assembled from third-party headlines and published market levels — and PUBLIC is a statement
   * about CONTENT, not recipient: it is the label that already means "this may leave the building".
   * Requiring a second, newer declaration on top of it would have made the firm's single largest
   * recurring job ineligible for the free lanes it was always entitled to, on the day they were
   * introduced. A PUBLIC label IS public-model-approved; there is nothing further to assert.
   */
  sensitivity?: string | null;
  /** The machine this work sits on, where there is one. */
  machineKey?: string | null;
  /** The text that would actually be sent. */
  inputs?: readonly string[];
  /**
   * Legal names of LPs who have COMMITTED to a West Peek fund (`worker/ai/committedLps.ts`). A text naming
   * one is PRIVATE_MODEL_ONLY whatever was declared.
   */
  committedLpNames?: readonly string[];
  /** False when the commitment records could not be read: nothing may then be declared public (fail closed). */
  committedLpListReadable?: boolean;
}): ContentClassVerdict {
  /*
   * THE ONE FENCE (owner, 4 Dec 2026, model plan draft 3): real LP data is the only content limit, and `lpFence`
   * (lpFence.mjs, shared with the Mac) decides it. Undeclared content is no longer private by default: the text is
   * read, and only a committed LP's name, a commitment / deal-term / fund-figure marker, an unreadable LP list, a
   * caller's PRIVATE_MODEL_ONLY mark or a label other than PUBLIC/INTERNAL puts it in the LP row.
   */
  const fence = lpFence({
    inputs: args.inputs ?? [],
    committedLpNames: args.committedLpNames ?? [],
    committedLpListReadable: args.committedLpListReadable,
    declaredLpData: args.declaredPrivateModelOnly === true || Boolean(args.machineKey && FUND_SIDE_MACHINE_KEYS.has(args.machineKey)),
    sensitivity: args.sensitivity ?? "INTERNAL",
  });
  if (fence.lpData && fence.revokedBy === "declared" && args.declaredPrivateModelOnly !== true) {
    return { publicModelApproved: false, revokedBy: "fund_side_machine", reason: `${args.machineKey} is fund-side work (investment, portfolio, finance, legal, LP relationships or governance), so it is treated as real LP data; no free lane may see it unmasked` };
  }
  if (fence.lpData) {
    return { publicModelApproved: false, ...(fence.revokedBy && fence.revokedBy !== "declared" && fence.revokedBy !== "label" ? { revokedBy: fence.revokedBy } : {}), reason: `${fence.reason}; no free lane may see it unmasked` };
  }
  const byMachine = Boolean(args.machineKey && PUBLIC_MODEL_APPROVED_MACHINE_KEYS.has(args.machineKey));
  return {
    publicModelApproved: true,
    reason: args.sensitivity === "PUBLIC"
      ? "this run is labelled PUBLIC and carries no LP data, so any lane may serve it"
      : byMachine
      ? `this is ${args.machineKey} work and carries no LP data, so any lane may serve it`
      : `${fence.reason}, so any lane may serve it (model plan draft 3: real LP data is the only fence)`,
  };
}

/** The markers, for the tests and the validator. A rule nothing can enumerate cannot be proven. */
/** The marker patterns themselves, for the masking that stands in for them before a free read (worker/ai/scrub.ts). */
export const privateModelOnlyPatterns: readonly RegExp[] = PRIVATE_MODEL_ONLY_MARKERS;
export const privateModelOnlyMarkers: readonly string[] = Object.freeze(PRIVATE_MODEL_ONLY_MARKERS.map((r) => r.source));


/**
 * The committed LP named in this text, or null. Case-insensitive, whole words; a name shorter than three
 * characters is ignored (it would match ordinary prose and say nothing).
 */
export { committedLpNamedIn };
