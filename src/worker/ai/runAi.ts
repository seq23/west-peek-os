import type { Env } from "../env";
import { OWNER_CONTROL_PURPOSE, operatingStopped } from "../services/chiefControls";
import { CLAUDE_SPEND_UNRECORDED } from "./providers/claudePool";
import { ANTHROPIC_KEY_FAILOVER, ANTHROPIC_PROVIDER_KEY, BACKUP_KEY_NAME, PRIMARY_KEY_NAME, WEST_PEEK_KEY_REFUSED } from "./providers/anthropic";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { BACKUP_SEATS, LANES, LP_SEAT_WAIT, MODEL_ORDER, SEAT_WAIT_CODE, modelRow, dutyKindOf, isPrivateWork, paidApiBarred, kindLanes, seatLed, workerSkips, ladderFor, orderFreeLanes, orderSeats, rerankFromLog, workClassOf } from "../../shared/ai/seatOrder";
import { appendEvent } from "../events";
import type { Actor } from "../services/authorize";
import type { PrivacyLabel } from "../../shared/privacy";
import { FREE_SEARCH_PROVIDER_KEY, isSearchGrounded } from "../../shared/ai/models";
import { committedLps } from "./committedLps";
import { backupLanesOn } from "./backupLanes";
import { SEAT_WAIT_DEFAULT_MINUTES, freeLaneMeetsFloor, qualityRank, seatWaitStartedAt, taskQualityFloor } from "./seatWaitFallback";
import { createMockLocalAdapter, MOCK_LOCAL_MODEL } from "./providers/mockLocal";
import type { ProviderAdapter } from "./providers/types";
import { firmNoticesBlock } from "./firmNotices";
import { maskPrivateInputs, redactInputs, restoreModelText, scrubInputs } from "./scrub";
import { LP_DATA_MARKERS, lpFence } from "../../shared/ai/lpFence.mjs";
import { promptTexts } from "./promptTexts";
import type { ProviderRequest } from "./providers/types";
import type { CommittedLpList } from "./committedLps";
import {
  adapterFor,
  checkScopedBudgets,
  LANE_NOT_STOOD_DOWN_SQL,
  laneIsStoodDown,
  latestRoutingPolicy,
  orderByPolicy,
  raiseCostAlert,
  recordAttribution,
  recordRouting,
  type RoutingCandidate,
} from "./routing";
import { checkFirmBudgets, currentSpendBehaviour, firmSpend } from "./spend";
import {
  CHAIN_BUDGET_MS,
  attemptDeadlineMs,
  searchAttemptDeadlineMs,
  canTryAnotherLane,
  chainBudgetExhaustedReason,
  remainingBudgetMs,
  wireOutputCeiling,
} from "./chainBudget";
import {
  deferNonCriticalFromPolicy,
  legacyCostModeFor,
  leverFromPolicy,
  protectedFromSpendPressure,
  taskKindOf,
  type SpendBehaviour,
  type TaskKind,
} from "../../shared/ai/spendLever";
import { evidenceForTaskKind, orderByEvidence, recordModelJobOutcome } from "./modelLearning";
import { directVendorRouteFor } from "../../shared/ai/directVendorRoute";
import { credentialConfigured } from "../../shared/ai/providerCredentials";
import { classifyContent, type ContentClassVerdict } from "../../shared/ai/contentClass";
import { MACHINE_REGISTRY } from "../../shared/registry/machines";
import { isModelRetired, isProviderOutage, isUnservedReply, outageKind, shouldBackOff } from "../../shared/ai/providerFailure";
import {
  dutyKindAttempts,
  isCoolingDown,
  laneHealth,
  orderByLaneHealth,
  recordLaneCompleted,
  recordLaneOutage,
  type LaneHealthRow,
} from "./laneHealth";
import { SEAT_REGISTRY, allSeatAvailability, isSeat } from "./subscriptionSeats";
import { orderByVendorFamily } from "../../shared/ai/vendorFamily";
import { createSubscriptionSeatAdapter } from "./providers/subscriptionSeat";
import { SHAPE_REJECTED, type StructuredOutput, jsonSchemaOf, readStructuredText, structuredInstruction } from "./structuredOutput";

/**
 * The fence reasons whose LP data sits IN THE TEXT, so masking can remove it: a committed LP named, or a commitment,
 * deal-term or fund-figure marker. Not the inline `<!-- confidential -->` mark (a caller's declaration in the text).
 */
const MASKABLE_FENCE_REASONS = (revokedBy: string | null | undefined): boolean =>
  revokedBy === "committed_lp_name" || revokedBy === "fund_figure" || LP_DATA_MARKERS.some((m: RegExp) => m.source === revokedBy && !/confidential/i.test(m.source));

/** The LP row's masked pass: the plan's free lanes and nothing else; never a paid lane, whatever its training terms. */
export function maskedPassAdmits(p: { provider_key: string }): boolean {
  return FREE_WORKER_KEYS.has(p.provider_key);
}

/** The Worker provider keys of the plan's free lanes (modelOrder.json `free: true`): LP data reaches them only masked. */
export const FREE_WORKER_KEYS: ReadonlySet<string> = new Set(Object.values(LANES).filter((l) => l.free === true && l.worker).map((l) => l.worker!));

/** One line per lane that failed: its lane, its reason, the next lane (model plan draft 3). Never an input or an LP name. */
export function logLaneFailure(x: { lane: string; reason: string; next: string; runId?: string | null }): void {
  console.log(JSON.stringify({ event: "model_lane_failed", lane: x.lane, reason: String(x.reason).slice(0, 300), next: x.next, run_id: x.runId ?? null }));
}

/** What the first pass decided, read by runAi's LP wrapper. */
export interface FenceProbe { workClass?: string; committed?: CommittedLpList; revokedBy?: string | null }

/**
 * runAi — THE governed AI boundary (P4). No other module may call a provider
 * (enforced by scripts/validate/no-direct-provider-calls.mjs).
 *
 * Pipeline (fail closed at every step; EVERY run — including blocked ones —
 * lands in ai_run with a trace_id, a cost estimate, and a visible reason):
 *
 *   1. cost-mode gate (CRITICAL_ONLY defers non-critical purposes),
 *   2. credential scrub (secret-shaped input → EGRESS_BLOCKED; nothing with
 *      credentials ever enters LLM context, local or external),
 *   3. privacy-mode resolution (D8): LOCKDOWN/LOCAL → deterministic local
 *      adapter only; FRONTIER → external allowed only for labels the
 *      provider_data_policy allows (default-deny),
 *   4. provider availability: globally disabled → PROVIDER_DISABLED;
 *      kill-switched → KILL_SWITCHED,
 *   5. cost preflight against provider_pricing_snapshot + budget_policy caps
 *      (per-run and daily; STRATEGIC_SURGE lifts caps only inside an unexpired,
 *      fully-specified surge record; expired/invalid surge → NORMAL),
 *   6. adapter call (mockLocal | httpExternal — never a real vendor in tests),
 *   7. output quarantine: external outputs land quarantined until a human
 *      accept step; local outputs are unquarantined,
 *   8. provider failure → BLOCKED_DEFERRED with the reason visible (never
 *      silently discarded); the deterministic app is unaffected.
 */

export const AI_RUN_STATUSES = [
  "PREFLIGHT_BLOCKED",
  "BUDGET_BLOCKED",
  "EGRESS_BLOCKED",
  "KILL_SWITCHED",
  "PROVIDER_DISABLED",
  "QUEUED",
  "RUNNING",
  "COMPLETED",
  "FAILED",
  "BLOCKED_DEFERRED",
] as const;

export type AIRunStatus = (typeof AI_RUN_STATUSES)[number];

export type PrivacyMode = "LOCAL" | "FRONTIER" | "LOCKDOWN";
/**
 * THE RETIRED ENUM, narrowed to the two values anything still WRITES.
 *
 * `budget_policy.cost_mode` is NOT NULL and historical rows carry all four values, so the column
 * cannot go; what can go is the pretence that it is a control. It is now derived from the lever by
 * `legacyCostModeFor`, which emits only these two, and nothing about routing reads it.
 * CRITICAL_ONLY and STRATEGIC_SURGE are absent from the type because nothing writes them any more —
 * they are read, where they appear in history, through `translateLegacyCostMode`.
 */
export type CostMode = "NORMAL" | "CHEAPO";

export interface AIRunRow {
  id: string;
  purpose: string;
  actor_type: string;
  actor_id: string;
  ai_employee_id: string | null;
  capability_requirement: string | null;
  sensitivity: string;
  privacy_mode: string;
  cost_mode: string;
  provider_id: string | null;
  model: string | null;
  status: AIRunStatus;
  cost_estimate_json: string;
  actual_usage_json: string | null;
  input_hash: string;
  output_quarantine: number;
  output_text: string | null;
  trace_id: string;
  failure_reason: string | null;
  firm_scope: string;
  /** Which of the four job kinds this call declared. Null on runs made before migration 0179. */
  task_kind: TaskKind | null;
  created_at: string;
  completed_at: string | null;
}

export interface RunAiBudgetContext {
  /** Marks the purpose critical (risk/deadline/LP/IC/deal/compliance class work). */
  critical?: boolean;
  expectedInputTokens?: number;
  expectedOutputTokens?: number;
  /** NORMAL-mode model preference (CHEAPO overrides with cheapest adequate). */
  preferredModel?: string;
  /**
   * THIS CALL IS JUDGEMENT, NOT MACHINERY (16 Sep 2026).
   *
   * Set it when the call INTERPRETS what a partner meant, DECIDES what is worth keeping, or DRAFTS
   * something she will send. Two consequences, and both exist because of a specific failure:
   *
   *   1. A SEARCH-GROUNDED MODEL IS NEVER A CANDIDATE. Parker's Workshop packet blocked three times
   *      because the judge was routed to `perplexity/sonar` — the cheapest priced model on the
   *      account since 0158 — and refused its own answer. Callers said "must not be the search
   *      model" in an if-statement AFTER the run; now they say it to the router before one.
   *   2. A COST POSTURE CANNOT DOWNGRADE IT. CHEAPO exists so the firm can get to nearly nothing,
   *      and it should: a URL check, a format pass, a dedupe. Writing the packet Sequoia forwards
   *      to Scooter is not the place to save two dollars, and the difference between those two
   *      kinds of call was implicit in whoever remembered to pass `preferredModel`. It is explicit
   *      here.
   *
   * Mechanical steps leave it off and stay cheap. That is the whole distinction.
   */
  judgement?: boolean;
  /**
   * THIS CALL RUNS ON ONE NAMED MODEL AND NOTHING ELSE (19 Sep 2026) — the owner's decision for
   * the morning brief: "Make the briefs on demand and make them use Sonnet — that is the new
   * solution. On demand + Sonnet for briefs only."
   *
   * WHY A PIN AND NOT A PREFERENCE. `preferredModel` yields to a cost posture and a free-first
   * lead; the routing policy's pin yields to the free lanes for public judgement work. Both were
   * right for everything else and wrong for the one twenty-thousand-token, eleven-section,
   * every-claim-cited call in this firm: thirteen attempts on free lanes 18–19 Sep wrote zero
   * acceptable briefs, twelve of them stopping at exactly 256 tokens, against 38 of 38 on Sonnet.
   *
   * WHAT IT DOES, precisely: the candidate set is reduced to lanes serving this model — at
   * OpenRouter, and at the vendor directly as the outage fallback — before any ordering, so the
   * head, every policy fallback and every last resort are that model or nothing. No free lane is
   * assembled. If no lane serves it (disabled, unpriced, egress-denied, or the lever at FREE_ONLY)
   * the run STOPS with a named reason rather than taking anything else. The affordability checks
   * run unchanged against it. `validate:brief-lands` names the one caller allowed to set this and
   * proves no other lane's routing changed.
   */
  requireModel?: string;
  /**
   * THIS CALL MAY LEAD ON THE SUBSCRIPTION SEATS EVEN THOUGH ITS CONTENT IS PUBLIC (29 Sep 2026).
   *
   * The owner's ladder for work that needs a strong model: Claude Code on her Max plan, then Codex on
   * her ChatGPT Plus, then the free lanes, and only then paid Claude, paid OpenAI. The seats were
   * offered to PRIVATE work only — public work has a free lane and the volume decision kept it off
   * her Mac — so public card work, the brief, University and the market map went straight to a free
   * model and never saw Claude at all.
   *
   * Naming a call here is a deliberate act, a short list, and a reviewable diff: it spends her
   * interactive seat capacity on work that could have run free. It changes NOTHING about content
   * safety — the seats are private-capable, so public content on them is always allowed — and it
   * changes nothing when both seats are away or out of usage: the free lanes then lead exactly as
   * before. Ignored for a call that carries an image, a document, or needs the live web.
   */
  seatFirst?: boolean;
  /**
   * A PARTNER ASKED FOR THIS WORK (owner, 13 Nov 2026): it starts on whichever free lane or seat has the best record
   * of completing this kind of duty with an answer its floor accepted (`rerankFromLog`, bestFirst). Names no route.
   */
  partnerRequested?: boolean;
  /**
   * THIS CALL NEVER REACHES A LANE THAT COSTS MONEY, WHEREVER THE LEVER STANDS (owner, 13 Nov 2026: "never a paid
   * API"). It is routed as at Free only: her seats and $0 lanes, and a named stop when none can take it.
   */
  neverPaid?: boolean;
  /**
   * THE ACCOUNT'S OWN WORKERS AI MAY CARRY THIS CALL, PRIVATE OR NOT (owner, 15 Nov 2026, west-peek-ventures brain:
   * "Out of Claude usage never stops partner mail"). Workers AI is the Worker's own binding: free within the daily
   * allowance, never trained on what it is sent (training_permitted = 0), and it runs inside Cloudflare when the Mac
   * is asleep. With this set, a Free-only or `neverPaid` call counts that lane as $0 and important or private work may
   * take it. It lifts nothing else: no free lane that trains, no paid lane, and the egress gate still decides.
   */
  ownBinding?: boolean;
  /**
   * THIS CALL MAY BE SERVED BY A WEAKER LANE WHEN THE LEVER FORBIDS PAID, AND THE RESULT SAYS SO
   * (29 Sep 2026). Meaningful only with `requireModel`.
   *
   * `requireModel` alone means "that model or the run stops" — the owner's 19 Sep decision for the
   * morning brief, made because free lanes had written no acceptable brief in thirteen tries. Her
   * 29 Sep decision relaxes exactly one half of it: with the lever at Free only and both seats away,
   * a brief written by a free reasoning model that PASSES THE BRIEF'S OWN VERIFIER is better than no
   * brief, provided the page says which model wrote it. The verifier still rejects a short or
   * uncited reply and the chain still walks on, so a poor free answer is not accepted, it is
   * refused and retried. Nothing else about the pin changes: at MODERATE and OPEN the head is still
   * that model, and `briefServing` (shared/ai/briefServing.ts) is what marks a brief degraded.
   */
  degradeAllowed?: boolean;
  /**
   * THIS CALL IS READING WHAT THE OWNER ASKED FOR (16 Sep 2026). Stricter than `judgement`, and
   * the difference is worth stating because `judgement` was not enough.
   *
   * `judgement` says "do not send this to the search model, and do not let a cost posture make it
   * worse". Both of those are true here. What `judgement` still allows is the thing that actually
   * went wrong once already: when nothing is pinned it picks the DEAREST PRICED candidate, and
   * price is the only quality signal the model registry holds. Migration 0158 gave
   * `perplexity/sonar` a price of $1/$1 and by that single row it became "cheapest adequate" for
   * every unpinned call in the firm. A pricing row is configuration. Configuration must not be
   * able to decide which model reads a partner's instruction.
   *
   * So interpretation asks the catalogue a question about CAPABILITY rather than price: the model
   * must be one `provider_model` records as `supports_reasoning = 1`, and it must not be
   * search-grounded. Only among models that pass BOTH is price used to order them. A mispriced row
   * can then make an interpretation dearer or cheaper; it cannot make it stupid.
   *
   * IT ALSO OVERRIDES A ROUTING POLICY THAT NAMES NO SUCH MODEL. A pin is somebody's quality
   * decision and normally stands — but a pin that would hand this call a model the catalogue says
   * cannot reason is a quality decision made before this rule existed, and the explanation on the
   * run says so rather than silently obeying it.
   *
   * Implies `judgement`; callers need not set both.
   */
  interpretation?: boolean;
  /**
   * THIS CALL HAS TO REACH THE LIVE WEB (17 Sep 2026).
   *
   * The third kind of call, and it exists because the other two get it exactly wrong.
   *
   * `judgement` REMOVES search-grounded models from the candidates — correctly, because a search
   * model once refused its own judgement and blocked Parker's packet three times. But the eight
   * calls that exist TO SEARCH pinned `preferredModel: SEARCH_MODEL` and marked nothing, and under
   * CHEAPO a `preferredModel` is simply ignored. So switching the firm to CHEAPO would have sent
   * every live search to the cheapest model in the catalogue — a 3-billion-parameter local model
   * with no web access at all — which would have answered fluently, from memory, about the market
   * this morning. Marking them `judgement` instead would have been worse: that removes the search
   * model on purpose.
   *
   * So this flag says the opposite thing to `judgement`, and says it to the router rather than
   * leaving it to whoever remembered a pin:
   *   1. A SEARCH-GROUNDED MODEL IS REQUIRED, not excluded.
   *   2. A COST POSTURE CANNOT DOWNGRADE IT, exactly as judgement cannot be downgraded.
   *   3. IF THE CATALOGUE HAS NO SEARCH MODEL AVAILABLE, THE RUN FAILS LOUDLY. There is no honest
   *      cheap version of "what happened in the market today", and a confident answer from memory
   *      is worse than no answer, because it gets believed.
   */
  requiresSearch?: boolean;
  /**
   * THIS CALL IS MACHINERY, and saying so is the point (17 Sep 2026).
   *
   * A URL check, a format pass, a dedupe, an extraction whose output another stage consumes. It is
   * cheap and should stay cheap. Setting it changes NOTHING about how the call is routed — it is a
   * declaration, not a lever.
   *
   * It exists so that an UNMARKED call site is impossible. Before this, the 33 calls nobody had
   * classified were indistinguishable from the ones somebody had thought about and decided were
   * mechanical, and the default was "cheapest". `scripts/validate/every-call-is-classified.mjs`
   * fails on a `runAi` call carrying none of the four markers, so a new call site is a decision
   * somebody made rather than a default nobody noticed.
   */
  mechanical?: boolean;
  /**
   * THIS CALL CARRIES LP NAMES OR DEAL TERMS (17 Sep 2026).
   *
   * The owner's line, in her words: "yes LP names and deal terms are confidential." A free model
   * route is generally free because the provider may train on what it is sent, so confidential
   * content must never reach one however good the model is — and that has to be enforced at the
   * router, before a request is formed, not remembered by a caller.
   *
   * Setting it forbids every training-permitting lane for this run, in every cost posture,
   * including CHEAPO. See `trainingPermitted` in shared/ai/freeLanes.ts.
   */
  confidential?: boolean;
  /**
   * IMPORTANT WORK (owner, 26 Oct 2026): brand- or partner-facing in her name (TLC brand drafts). Like private
   * content it leads on the Claude Code seat, then Codex, and WAITS for a seat rather than take a free lane.
   * See shared/ai/seatOrder.ts.
   */
  important?: boolean;
  /**
   * THE KIND OF WORK (model plan draft 3, 4 Dec 2026): HIGH_STAKES, HARD_INTERNAL, READING or BULK_WRITING, when the
   * caller knows it. Never LP: real LP data is decided by the fence alone, and no caller can name its way out of it.
   */
  kind?: "HIGH_STAKES" | "HARD_INTERNAL" | "READING" | "BULK_WRITING";
  /**
   * A partner's own email is what this call reads or answers (set by server code that has the sender, never from a
   * client's fields). It keeps West Peek's API open for a Learning Club call (shared/ai/seatOrder.ts#paidApiBarred).
   */
  partnerMail?: boolean;
  /** Set ONLY by runAi's own masked pass for the LP row: free lanes only, on text the fence already cleared. */
  lpMaskedPass?: boolean;
  /**
   * Set ONLY by `maskedFreeRead` (partner, chief and LP text with every known name already replaced): the owner's ruling
   * of 25 Dec 2026, "mask names and move on". Names are the whole mask, so a figure or deal term left in the text does
   * not put it back in the LP row. No route builds `budgetContext` from a client's fields (services/aiRuns.ts).
   */
  namesMaskedFreeRead?: boolean;
  /**
   * Server-only too: names beyond the committed-LP list to replace with stand-ins before a free lane reads this run
   * (a partner's words on the asks-at-done read; owner 25 Dec 2026, "mask names and move on").
   */
  extraMaskNames?: readonly string[];
  /**
   * THE OTHER HALF OF THE SAME QUESTION, and it exists because one column was answering two.
   *
   * "ITS NOT DEAL TERMS OR LP INFORMATION SO IT DOESNT MATTER IF ITS USING THIS DATA TO TRAIN. WHO
   * CARES ABOUT HIRING SEARCH AND EVENT KITS AND ROOM KITS. THEY ARE NOT PRIVATE INFO." — the
   * owner, 17 Sep 2026.
   *
   * `sensitivity: "INTERNAL"` says the work is ADDRESSED TO A PARTNER. It was being read as "too
   * private to train on", which it never meant, and since every training-permitting lane is capped
   * at PUBLIC that left one legal lane in the catalogue — the dearest model on the account — for a
   * hire search. Setting this says the CONTENT carries no LP names, deal terms, fund figures or
   * diligence material, and it lets the free reasoning lanes serve the run without moving any cap
   * and without touching the recipient label, which still drives preview and approval elsewhere.
   *
   * PRIVATE_MODEL_ONLY always wins — `confidential: true` is the legacy spelling of it and still
   * works, so the five call sites that already carry LP and deal material need no change. A caller
   * asserting both has a bug, and the safe reading of a bug is the restrictive one. See
   * shared/ai/contentClass.ts.
   */
  publicModelApproved?: boolean;
  /** Pin a specific provider by provider_key. */
  providerKey?: string;
  /** The caller owns failover and has checked credentials for this provider only. Requires providerKey. */
  requireProvider?: boolean;
}

/**
 * P16 routing/attribution context. All optional: a call that supplies none of it behaves
 * exactly as it did at P4 — cheapest priced capable model, one attempt, no fallback.
 */
export interface RunAiRoutingContext {
  /** Names a routing policy (`routing_policy.task_class`). Absent → legacy selection. */
  taskClass?: string;
  /** Machine this work belongs to — drives machine model policy and machine budgets. */
  machineId?: number;
  /** Work card this run serves, for cost attribution. */
  workCardId?: string;
  /** Spend category for category budgets and the cost centre's breakdown. */
  category?: "PROACTIVE" | "RESEARCH" | "LEGAL" | "COMPLIANCE" | "OPERATIONS" | "INTELLIGENCE" | "OTHER";
}

export interface RunAiInput {
  purpose: string;
  actor: Actor;
  inputs: string[];
  /**
   * THE CALLER'S OWN VERIFIER, RUN INSIDE THE WALK (19 Sep 2026). Returns null when the reply is
   * usable, or a sentence saying what is wrong. A rejection is recorded on the attempt as
   * `verifier_rejected:<why>` and the chain moves to the NEXT rung instead of leaving the caller to
   * ask the same lane again — which is what the brief did on 18 Sep: six calls, one lane, no brief.
   * Kept out of `budgetContext` because it is a function, not a fact about the money.
   */
  verify?: (text: string) => string | null;
  /**
   * THE SHAPE OF THE ANSWER (22 Nov 2026). A caller that reads fields hands the schema here instead of asking for a
   * prose format: every lane is told it, the lanes that can are constrained to it, and an answer that does not match
   * walks the chain like a verifier rejection. `output_text` is then the checked JSON; read it with `readStructured`.
   * The caller's `verify`, if any, sees that JSON. See `structuredOutput.ts`.
   */
  output?: StructuredOutput;
  /**
   * Images for vision work. Optional, and deliberately routed through this boundary rather than
   * around it — see the gate in the pipeline below for why that is not a formality.
   */
  images?: RunAiImage[];
  /**
   * Documents for a model to read. Routed through this boundary for the same reason images are:
   * the budget check, the credential scrubber and the model gate all have to see it.
   */
  documents?: RunAiDocument[];
  sensitivity: PrivacyLabel;
  capabilityRequirement?: string;
  budgetContext?: RunAiBudgetContext;
  /** AI employee id when an AI employee is the actor (later phases). */
  aiEmployeeId?: string;
  /** P16 routing/attribution. Optional; absence preserves P4 behaviour exactly. */
  routing?: RunAiRoutingContext;
  /**
   * What to do when the input looks like it contains a credential.
   *
   * "block" is the default and the behaviour everything had before this existed: the run is
   * refused. Use "redact" ONLY for input the firm did not author and cannot correct — gathered
   * third-party text, where a false positive costs a day's output and fixing the source is not
   * available to anybody here. The secret never reaches a provider under either setting; what
   * differs is whether a suspicious span or the whole run is discarded.
   */
  onCredentialLike?: "block" | "redact";
}

export interface RunAiImage {
  mediaType: string;
  dataBase64: string;
  label: string;
}

/**
 * A document for a model to read — a pitch deck, a term sheet, a report.
 *
 * SEPARATE FROM AN IMAGE and not a special case of one. A provider sends a picture as an image
 * block and a PDF as a file block, and the difference is not cosmetic: sent as an image, a
 * twenty-page deck is one unreadable thumbnail. Most decks the firm receives are PDFs, so a deck
 * pipeline that only handled images would work on the rare case and fail on the common one.
 */
export interface RunAiDocument {
  /** `application/pdf` and nothing else for now — see DOCUMENT_CAPABLE_MODELS. */
  mediaType: string;
  dataBase64: string;
  /** Sent as the filename, which is what a model quotes back when it cites a page. */
  label: string;
}

/**
 * A document is bigger than an image and the estimate has to reflect that.
 *
 * A deck runs to twenty pages of text and diagrams. Under-counting it would let exactly the run the
 * budget check exists to stop go through, so this is deliberately generous — the cost of over-
 * estimating is a refusal somebody can override, and of under-estimating is a bill nobody expected.
 */
export const TOKENS_PER_DOCUMENT = 12_000;

/** One per run. A deck is a deck; wanting four of them is a different job than this. */
export const MAX_DOCUMENTS_PER_RUN = 1;

/**
 * Models known to actually read a PDF, kept apart from the vision list for the same reason the
 * types are apart: seeing a picture and reading a document are different capabilities, and a model
 * that does one does not necessarily do the other.
 */
const DOCUMENT_CAPABLE_MODELS: ReadonlySet<string> = new Set([
  // Anthropic direct (migration 0326, West Peek's own key): the adapter sends PDFs as `document` blocks.
  "claude-sonnet-5-5",
  "anthropic/claude-sonnet-5",
  "anthropic/claude-opus-5",
  "anthropic/claude-sonnet-4",
  "google/gemini-2.5-pro",
  "google/gemini-2.5-flash",
]);

/**
 * Images cost tokens, and a lot of them.
 *
 * A screenshot at 1440×900 runs to roughly this many input tokens on the models that can see. It is
 * an approximation and it is deliberately generous: the budget check exists to stop a run that
 * would be expensive, and under-estimating an image would let exactly that run through.
 */
const TOKENS_PER_IMAGE = 1_200;

/**
 * The most images one run may carry.
 *
 * Two viewports of one page is the real case. A run trying to send twenty screenshots is either a
 * mistake or a way to spend a lot of money in one call, and neither should be possible by accident.
 */
const MAX_IMAGES_PER_RUN = 4;

/**
 * Models known to actually accept images.
 *
 * Maintained by hand and deliberately so. The provider registry has no vision concept — every model
 * in it declares `text-completion` and nothing else — so there is nothing to derive this from, and
 * inferring it from the model name would let anything through that happened to be spelled right.
 *
 * The consequence of an omission is a blocked run with the model named in the reason, which is the
 * right direction to fail: a missing entry is a five-second fix, and a wrong entry is a design
 * review of a page the model never saw.
 */
const VISION_CAPABLE_MODELS: ReadonlySet<string> = new Set([
  // Anthropic direct (migration 0326): the adapter sends pictures as `image` blocks.
  "claude-sonnet-5-5",
  "anthropic/claude-sonnet-5",
  "anthropic/claude-opus-5",
  "anthropic/claude-sonnet-4",
  "openai/gpt-5",
  "openai/gpt-4o",
  "google/gemini-2.5-pro",
  "google/gemini-2.5-flash",
]);

export interface RunAiDeps {
  /** Set by runAi's LP wrapper only: the first pass writes its kind and the committed-LP list it read here. */
  fenceProbe?: FenceProbe;
  /** Injected into the external adapter — tests ALWAYS pass a stub. */
  fetchImpl?: typeof fetch;
  /** Clock override for surge-expiry testing. */
  now?: Date;
  /**
   * TESTS ONLY: the per-attempt deadline handed to every adapter, in place of the one
   * `chainBudget.attemptDeadlineMs` derives. It exists so a test can prove that a lane which never
   * answers is abandoned on its deadline and the walk moves on, without waiting 450 seconds for
   * it. Production never sets it; `validate:brief-lands` fails if any caller outside tests does.
   */
  attemptDeadlineMsForTests?: number;
}

export interface AIRunResult {
  run: AIRunRow;
}

export class RunAiError extends Error {
  constructor(
    public status: number,
    public code: string,
    detail?: string,
  ) {
    super(detail ?? code);
  }
}

// ── Policy loading ──

export interface BudgetPolicyRow {
  id: string;
  firm_scope: string;
  cost_mode: CostMode;
  /**
   * Whether a routing pin survives CHEAPO. 0 only under the "free only" posture, which is the one
   * setting allowed to override the brief's frontier pin — see the routing branch below.
   */
  honours_pins?: number;
  /**
   * Which way UNPINNED work leans. 1 only under "best available", which is the posture that was
   * indistinguishable from "balanced" until there was somewhere to record this.
   */
  prefers_frontier?: number;
  privacy_mode: PrivacyMode;
  daily_cap_usd: number;
  per_run_cap_usd: number;
  strategic_surge_json: string | null;
  set_by: string;
  created_at: string;
}

/** Fail-closed default when no policy row exists: LOCKDOWN, zero caps. */
const FAIL_CLOSED_POLICY: Omit<BudgetPolicyRow, "id" | "firm_scope" | "set_by" | "created_at"> = {
  cost_mode: "NORMAL",
  privacy_mode: "LOCKDOWN",
  daily_cap_usd: 0,
  per_run_cap_usd: 0,
  strategic_surge_json: null,
};

export async function getLatestBudgetPolicy(env: Env, firmScope: string): Promise<BudgetPolicyRow> {
  const row = await env.WP_OS_DB.prepare(
    "SELECT * FROM budget_policy WHERE firm_scope = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1",
  )
    .bind(firmScope)
    .first<BudgetPolicyRow>();
  if (row) return row;
  return {
    id: "bp_fail_closed",
    firm_scope: firmScope,
    set_by: "system",
    created_at: "",
    ...FAIL_CLOSED_POLICY,
  };
}


/**
 * ── STRATEGIC_SURGE IS RETIRED, AND THIS IS WHAT REPLACED IT ────────────────────────────────
 *
 * It was a LEVER POSITION meaning "lift the caps for a while", which is the wrong shape for that
 * idea in three ways, and all three bit:
 *
 *   · it sat in the same enum as NORMAL and CHEAPO, so "spend more temporarily" and "spend less"
 *     were mutually exclusive settings of one control, and choosing either was choosing both;
 *   · it was a STATE somebody could leave the firm in by forgetting about it, since a lever stays
 *     where it was put;
 *   · its expiry, owner and budget lived in a JSON blob that had to be re-validated on every single
 *     call, with a malformed one silently degrading to NORMAL — a safety feature whose failure mode
 *     was indistinguishable from its success.
 *
 * A bypass is now a `spend_bypass` ROW: a decision taken at a moment, for a reason, by a named
 * person, until a time. It lapses on its own, it is consulted only on the path where a ceiling
 * would actually bite (see `checkFirmBudgets`), and it cannot be confused with how much the firm
 * wants to spend in general, which is what the lever is for.
 *
 * `resolveEffectiveCostMode` and the `StrategicSurge` interface are gone with it. A policy row
 * still carrying `strategic_surge_json` is simply not read: the column stays for the history, and
 * `scripts/validate/one-lever-not-four.mjs` fails the build if any routing decision reads it again.
 */

const CRITICAL_PURPOSE = /critical|risk|deadline|\blp\b|\bic\b|deal|compliance/i;

export function isCriticalPurpose(purpose: string, budgetContext?: RunAiBudgetContext): boolean {
  return budgetContext?.critical === true || CRITICAL_PURPOSE.test(purpose);
}

// ── Provider selection ──

interface ProviderRow {
  id: string;
  provider_key: string;
  display_name: string;
  enabled: number;
  kill_switched: number;
  capabilities_json: string;
  cost_metadata_json: string;
  base_url: string | null;
  /** 1 when this lane's terms permit the vendor to train on what it is sent. See migration 0178. */
  training_permitted?: number;
  /**
   * 1 when no Worker can dial this lane: the run is parked and an agent claims it. See migration
   * 0187. A claimable lane is excluded from ordinary ranking for the same reason a free one is —
   * both cost $0 and would otherwise take every unpinned call in the firm.
   */
  claimable?: number;
  /** Set when the owner stood this lane down from a blocked work card. See migration 0185. */
  paused_until?: string | null;
}

interface PricingRow {
  provider_id: string;
  model: string;
  input_per_mtok_usd: number;
  output_per_mtok_usd: number;
  /** Per-request fee on top of tokens. Search-grounded models charge one; most models do not. */
  request_usd: number;
  /** SOURCED | STALE | ILLUSTRATIVE | UNKNOWN — the provenance of the two numbers above. */
  pricing_state: string;
  supports_reasoning: number;
  /** FULL | DEGRADED | UNMEASURED — the owner's per-model quality decision (0251). */
  quality_tier?: string | null;
}

interface ModelOption {
  provider: ProviderRow;
  pricing: PricingRow;
}

async function dataPolicyAllows(env: Env, providerId: string, label: string): Promise<boolean> {
  const row = await env.WP_OS_DB.prepare(
    "SELECT allowed FROM provider_data_policy WHERE provider_id = ?1 AND privacy_label = ?2",
  )
    .bind(providerId, label)
    .first<{ allowed: number }>();
  // DEFAULT DENY: no allowing row → denied.
  return row?.allowed === 1;
}

/**
 * THE CATALOGUE DECIDES WHAT IS SELECTABLE. A PRICE ONLY ORDERS WHAT ALREADY IS.
 *
 * This query used to read `provider_pricing_snapshot` alone. `provider_model.status` — the column
 * whose whole job is to say which models this firm has decided to use — was never consulted, so
 * inserting a pricing row was sufficient to put a model in front of a partner. That is not a
 * hypothetical: migration 0158 added one snapshot for `perplexity/sonar` and by that single row a
 * search model became "cheapest adequate" for every unpinned call in the firm; migration 0088
 * recorded that Workers AI's three BENCH models were being routed to for the same reason, and
 * nothing acted on it.
 *
 * Joining `provider_model` and requiring ACTIVE closes it structurally. Becoming ACTIVE requires a
 * recorded evaluation and an authorised human (`handlePromoteModel`) or a reviewed migration. A
 * number can no longer elect anything; it can only order models somebody already approved. That is
 * the doctrine this file already applies to interpretation — "a mispriced row can make this dearer
 * or cheaper; it cannot make it stupid" — generalised to every selection.
 */
async function latestPricing(env: Env, providerIds: string[]): Promise<PricingRow[]> {
  if (providerIds.length === 0) return [];
  const placeholders = providerIds.map((_, i) => `?${i + 1}`).join(", ");
  const rows = await env.WP_OS_DB.prepare(
    `SELECT p.provider_id, p.model, p.input_per_mtok_usd, p.output_per_mtok_usd, p.request_usd,
            m.pricing_state, m.supports_reasoning, m.quality_tier
       FROM provider_pricing_snapshot p
       JOIN provider_model m ON m.provider_id = p.provider_id AND m.model = p.model
      WHERE p.provider_id IN (${placeholders})
        AND m.status = 'ACTIVE'
        AND p.captured_at = (
          SELECT MAX(p2.captured_at) FROM provider_pricing_snapshot p2
           WHERE p2.provider_id = p.provider_id AND p2.model = p.model
        )`,
  )
    .bind(...providerIds)
    .all<PricingRow>();
  return rows.results ?? [];
}

// ── Spend accounting ──

interface CostEstimate {
  input_tokens: number;
  output_tokens: number;
  estimated_cost_usd: number;
  provider_key: string | null;
  model: string | null;
  input_per_mtok_usd: number | null;
  output_per_mtok_usd: number | null;
  surge_applied: boolean;
}

/**
 * Today's committed spend for a firm scope.
 *
 * This function used to carry its own copy of the definition — and its own day boundary,
 * `date(created_at) = date('now')`, while the scoped budgets next to it used a UTC midnight ISO
 * bound. Two of the three figures the operator found disagreeing came from exactly that. It is now
 * one line over `ai/spend.ts`, which every other reader of "what has this cost" also goes through.
 *
 * It now includes vendor spend as well as model spend, because the daily cap is the firm's ceiling
 * on what it spends, and an image bought outside the model boundary is money the firm spent.
 */
export async function dailySpendUsd(env: Env, firmScope: string): Promise<number> {
  return (await firmSpend(env, firmScope, "TODAY")).total_usd;
}

// ── Run recording ──

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function actorTypeForEvent(actor: Actor): "firm_user" | "ai_employee" | "system" {
  return actor.type === "HUMAN" ? "firm_user" : actor.type === "AI" ? "ai_employee" : "system";
}

function actorIdOf(actor: Actor): string {
  return actor.firmUserId ?? actor.aiEmployeeId ?? "system";
}

interface RunRecordInput {
  input: RunAiInput;
  firmScope: string;
  privacyMode: PrivacyMode;
  costMode: CostMode;
  /**
   * WHICH JOB THIS WAS, stored on the run so that an outcome recorded later — at the moment a human
   * accepts or throws the output away — knows which (task kind, model) cell it belongs to. Without
   * it the learning table could only ever be populated by guessing at a purpose string.
   */
  taskKind: TaskKind;
  providerId: string | null;
  /** Provider key for the routing record; the run row itself stores provider_id. */
  providerKey?: string | null;
  model: string | null;
  status: AIRunStatus;
  estimate: CostEstimate;
  inputHash: string;
  traceId: string;
  runId: string;
  failureReason?: string;
  /**
   * WHAT THE WIRE DOOR NEEDS (third review of PR #657, F1). Set once the run's text is fenced: whether its lanes were
   * chosen for LP data (`lpRow`) and the committed-LP list the fence read. Absent = never fenced = refused at the door.
   */
  wireFence?: WireFence;
}

/** See `RunRecordInput.wireFence`. */
export interface WireFence {
  lpRow: boolean;
  names: readonly string[];
  /** Every name, contact word and initials of a committed LP in the records: masked before any free-lane call. */
  maskNames?: readonly string[];
  surnames: readonly string[];
  readable: boolean;
}

/**
 * THE WIRE DOOR: the last check before any adapter is called, on the exact request it would be sent (third review of
 * PR #657, F1). A run whose lanes were chosen for LP data (the LP row: its seats and no-training paid lanes) passes. Any
 * other run, a masked pass included, is fenced again over EVERY prompt field (`promptTexts`); LP data there means a
 * field reached the request without being read when the run was classified, and nothing is sent. The deterministic
 * local adapter sends nothing anywhere. Returns the refusal, or null. Pure; exported for its test.
 */
export function wireDoorRefusal(req: ProviderRequest, providerKey: string | null | undefined, fence: WireFence | undefined): string | null {
  if (providerKey === "local") return null;
  if (!fence) return "lp_wire_door:this request was never fenced, so it cannot be shown to carry no LP data";
  if (fence.lpRow) return null;
  const verdict = lpFence({ inputs: promptTexts(req), committedLpNames: [...fence.names], committedLpSurnames: [...fence.surnames], committedLpListReadable: fence.readable });
  return verdict.lpData ? `lp_wire_door:${verdict.revokedBy ?? "lp_data"}:a prompt field carries LP data the run was not classified for; nothing was sent` : null;
}

/**
 * The free-lane name mask (see executeAttempt). A request to a free lane of the plan has its purpose and body masked
 * by the committed-LP records' names, contact words and initials, nothing else; any other lane, and the LP row's
 * masked pass (masked already, with the same names), is sent as it is. Pure; exported for its test.
 */
export function freeLaneNameMask(
  req: ProviderRequest,
  providerKey: string | null | undefined,
  fence: WireFence | undefined,
  alreadyMasked: boolean,
): { ok: true; request: ProviderRequest; restore: ((t: string) => string) | null } | { ok: false; refusal: string } {
  if (!providerKey || !FREE_WORKER_KEYS.has(providerKey) || alreadyMasked) return { ok: true, request: req, restore: null };
  if (!fence || fence.readable !== true) return { ok: false, refusal: "free_lane_name_mask:the committed-LP records could not be read, so names cannot be masked; nothing was sent" };
  try {
    const m = maskPrivateInputs([req.purpose, ...req.inputs], fence.maskNames ?? fence.names);
    const [purpose, ...inputs] = m.inputs;
    if (purpose === undefined || inputs.length !== req.inputs.length) throw new Error("mask shape");
    return { ok: true, request: { ...req, purpose, inputs }, restore: m.count > 0 ? m.restore : null };
  } catch {
    return { ok: false, refusal: "free_lane_name_mask:masking could not run; nothing was sent" };
  }
}

async function insertRun(env: Env, rec: RunRecordInput): Promise<AIRunRow> {
  await env.WP_OS_DB.prepare(
    `INSERT INTO ai_run
       (id, purpose, actor_type, actor_id, ai_employee_id, capability_requirement, sensitivity,
        privacy_mode, cost_mode, provider_id, model, status, cost_estimate_json, input_hash,
        trace_id, failure_reason, firm_scope, task_kind)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)`,
  )
    .bind(
      rec.runId,
      rec.input.purpose,
      rec.input.actor.type,
      actorIdOf(rec.input.actor),
      rec.input.aiEmployeeId ?? null,
      rec.input.capabilityRequirement ?? null,
      rec.input.sensitivity,
      rec.privacyMode,
      rec.costMode,
      rec.providerId,
      rec.model,
      rec.status,
      JSON.stringify(rec.estimate),
      rec.inputHash,
      rec.traceId,
      rec.failureReason ?? null,
      rec.firmScope,
      rec.taskKind,
    )
  .run();
  return (await env.WP_OS_DB.prepare("SELECT * FROM ai_run WHERE id = ?1").bind(rec.runId).first<AIRunRow>())!;
}

async function recordBlockedRun(env: Env, rec: RunRecordInput): Promise<AIRunRow> {
  const row = await insertRun(env, rec);
  await appendEvent(env, {
    eventType: "ai_run.blocked",
    actorType: actorTypeForEvent(rec.input.actor),
    actorId: actorIdOf(rec.input.actor),
    objectType: "ai_run",
    objectId: row.id,
    firmScope: rec.firmScope,
    payload: { status: rec.status, reason: rec.failureReason ?? null, trace_id: rec.traceId, purpose: rec.input.purpose },
  });
  return row;
}

/**
 * One candidate the run may fall back to, and what it engages on.
 *
 * "ANY" is the existing policy fallback: a routing policy that sets allow_fallback has said it
 * wants the next candidate tried whatever went wrong. "OUTAGE" is the direct-vendor lane, and it
 * engages ONLY when the failure was the provider's — see shared/ai/providerFailure.ts. The
 * distinction is the difference between resilience and quietly asking a second vendor to repeat a
 * mistake: a model that refused a PDF because it cannot read one will refuse it again, and a
 * failover there would find a vendor willing to answer without having seen the file.
 */
export interface FallbackOption {
  candidate: RoutingCandidate;
  adapter: ProviderAdapter;
  engageOn: "ANY" | "OUTAGE";
  /**
   * THE RATES THIS CANDIDATE IS PRICED AT, so a run that falls over is billed at what it actually
   * used. The comment in `executeAttempt` admitted the old behaviour as "a knowable inaccuracy":
   * a run that fell back priced its tokens at the PLANNED model's rate. That was tolerable when a
   * fallback was the same price class; it is not tolerable now that a free lane can hand work to a
   * paid one, where the difference between the two rates is the entire point.
   */
  estimate?: CostEstimate;
}

/**
 * Execute one or more candidate providers for a run already decided as executable.
 *
 * One `ai_run` row is written regardless of how many candidates are tried: a run is one unit of
 * governed work, and the attempts are recorded on `ai_run_routing` instead of multiplying runs.
 * Candidates after the first are only supplied when a routing policy explicitly allows fallback.
 */
async function executeRun(
  env: Env,
  rec: RunRecordInput,
  adapter: ProviderAdapter,
  quarantine: boolean,
  fallbacks: FallbackOption[] = [],
  attempts: Array<{ provider_key: string; model: string; outcome: string; detail?: string; lane?: string }> = [],
  attemptDeadlineMsForTests?: number,
): Promise<AIRunRow> {
  const running = await insertRun(env, { ...rec, status: "RUNNING" });
  /*
   * THE CLOCK ON THE WHOLE SEARCH STARTS HERE, not on each attempt. A run gets one budget for
   * finding a lane that answers, however many lanes that takes — see `chainBudget.ts` for why a
   * per-attempt deadline alone is not enough, and for the five and a half minutes on 18 Sep that
   * made the case.
   */
  return executeAttempt(env, rec, running.id, adapter, quarantine, fallbacks, attempts, {
    startedAtMs: Date.now(),
    budgetMs: CHAIN_BUDGET_MS,
    ...(attemptDeadlineMsForTests !== undefined ? { attemptDeadlineMsForTests } : {}),
  });
}

/** The whole-run allowance for finding a lane that answers, and when it started being spent. */
interface ChainClock {
  startedAtMs: number;
  budgetMs: number;
  /** See `RunAiDeps.attemptDeadlineMsForTests`. */
  attemptDeadlineMsForTests?: number;
}

/**
 * A FREE LANE THAT MAY BE WEAKER THAN THE WORK WANTS SAYS SO (0251, 1 Oct 2026).
 *
 * Returns the sentence for the deliverable when this attempt was served by a $0 (by estimate), non-seat lane for a PROTECTED call
 * (judgement, interpretation) and that model's `quality_tier` is not FULL — and null for everything else: a seat is full
 * quality and free, a paid lane is the model the call wanted, and an unprotected call never needed better. The tier is the
 * owner's decision per model; the default is UNMEASURED, and the sentence says "not measured" rather than "worse", because
 * nothing in this repo has measured it.
 */
async function degradedLaneNote(env: Env, rec: RunRecordInput): Promise<string | null> {
  // Judged from the lane SELECTED (a $0 estimate on a non-seat lane), never from the recorded cost: a paid response whose
  // provider omitted usage would otherwise read as free.
  if ((rec.estimate.estimated_cost_usd ?? 0) > 0) return null;
  if (!protectedFromSpendPressure(rec.input.budgetContext ?? {})) return null;
  if (rec.providerKey && isSeat(rec.providerKey)) return null;
  const row = await env.WP_OS_DB.prepare("SELECT quality_tier, display_name FROM provider_model WHERE provider_id = ?1 AND model = ?2")
    .bind(rec.providerId, rec.model)
    .first<{ quality_tier: string; display_name: string | null }>();
  const tier = row?.quality_tier ?? "UNMEASURED";
  if (tier === "FULL") return null;
  const name = row?.display_name ?? rec.model ?? "a free model";
  return tier === "DEGRADED"
    ? `Written by ${name}, a free model that is known to be weaker than the Claude and OpenAI seats. Read it with that in mind.`
    : `Written by ${name}, a free model whose quality has not been measured against the Claude and OpenAI seats. Read it with that in mind.`;
}

/** One provider attempt against an ai_run row that already exists. */
async function executeAttempt(
  env: Env,
  rec: RunRecordInput,
  runId: string,
  adapter: ProviderAdapter,
  quarantine: boolean,
  fallbacks: FallbackOption[] = [],
  attempts: Array<{ provider_key: string; model: string; outcome: string; detail?: string; lane?: string }> = [],
  chain: ChainClock = { startedAtMs: Date.now(), budgetMs: CHAIN_BUDGET_MS },
): Promise<AIRunRow> {
  const running = { id: runId };
  /*
   * WHAT THIS ATTEMPT IS ALLOWED, in time: derived from measured generation speed for the output
   * this call may actually emit, and shortened to whatever is left of the run's budget. Ordinary
   * work waits ~165s for a lane; the 8000-token brief waits the full 300s; and the last attempt in
   * a chain gets the time that genuinely remains rather than a deadline the budget cannot honour.
   * See `chainBudget.ts` for the production sample every one of those numbers comes from.
   */
  const remaining = remainingBudgetMs(chain.startedAtMs, Date.now(), chain.budgetMs);
  const deadlineMs =
    chain.attemptDeadlineMsForTests ??
    (rec.input.budgetContext?.requiresSearch === true ? searchAttemptDeadlineMs(remaining) : attemptDeadlineMs(rec.estimate.output_tokens, remaining));
  let request: ProviderRequest = {
    purpose: rec.input.purpose,
    inputs: rec.input.inputs,
    ...(rec.input.images?.length ? { images: rec.input.images } : {}),
    ...(rec.input.documents?.length ? { documents: rec.input.documents } : {}),
    model: rec.model,
    capabilityRequirement: rec.input.capabilityRequirement,
    ...(rec.input.verify ? { verify: rec.input.verify } : {}),
    ...(rec.input.output ? { responseSchema: { name: rec.input.output.name, schema: jsonSchemaOf(rec.input.output) } } : {}),
    /*
     * THE CALLER'S OWN ASK REACHES THE WIRE AT LAST — widened, never sent bare.
     *
     * `expectedOutputTokens` has priced every run in this system since P4 and reached no adapter,
     * so a 400-token classification and an 8000-token brief looked identical to the provider and
     * to the clock. It is sent through `wireOutputCeiling` rather than raw because callers
     * under-declare and production proves it: a step declaring 400 produced 4,570 tokens, and the
     * compliant brief of 17 Sep declared 8,000 and needed 13,396. Sending the bare ask would
     * truncate exactly that brief — PR #100's 256-token defect, reintroduced from the other side.
     * `PROVIDER_MAX_OUTPUT_TOKENS` still caps it inside every adapter.
     */
    maxOutputTokens: wireOutputCeiling(rec.estimate.output_tokens),
    deadlineMs,
  };
  /*
   * NAMES AND INITIALS NEVER REACH A FREE LANE (owner, 4 Dec 2026: "the names and initials are enough"). Before ANY
   * free-lane call, whatever the run was classified as, every name, contact word and initials of a committed LP in the
   * records is replaced by a stand-in ("[Investor A]") in the purpose and the body, and put back in the answer. Masking
   * that cannot run (records unreadable, the masker throws) sends nothing: EGRESS_BLOCKED below.
   */
  const masked = freeLaneNameMask(request, rec.providerKey, rec.wireFence, rec.input.budgetContext?.lpMaskedPass === true);
  if (masked.ok) request = masked.request;
  /*
   * THE WIRE DOOR (third review of PR #657, F1): every prompt field of the request just built is fenced again before
   * any adapter sees it. A refusal ends the run here, on no lane at all: the next lane would be sent the same request.
   */
  const refusal = masked.ok ? wireDoorRefusal(request, rec.providerKey, rec.wireFence) : masked.refusal;
  if (refusal) {
    attempts.push({ provider_key: rec.providerKey ?? "unknown", model: rec.model ?? "unknown", outcome: "REFUSED", detail: refusal, lane: `${rec.providerKey ?? "unknown"}/${rec.model ?? "unknown"}` });
    logLaneFailure({ lane: `${rec.providerKey ?? "unknown"}/${rec.model ?? "unknown"}`, reason: refusal, next: "none: nothing is sent", runId: running.id });
    await env.WP_OS_DB.prepare("UPDATE ai_run SET status = 'EGRESS_BLOCKED', failure_reason = ?2, completed_at = ?3 WHERE id = ?1")
      .bind(running.id, refusal, new Date().toISOString())
      .run();
    return (await env.WP_OS_DB.prepare("SELECT * FROM ai_run WHERE id = ?1").bind(running.id).first<AIRunRow>())!;
  }
  // West Peek's key refused for credit and the call moved to seq.taylor's key: a named event on this run, answered or
  // not, so the day her own key paid is on record (10 Dec 2026). Key names only; a failed write never fails the run.
  const keyFailoverEvent = (outcome: "answered" | "failed", reason: string) =>
    appendEvent(env, {
      eventType: ANTHROPIC_KEY_FAILOVER,
      actorType: actorTypeForEvent(rec.input.actor),
      actorId: actorIdOf(rec.input.actor),
      objectType: "ai_run",
      objectId: running.id,
      firmScope: rec.firmScope,
      payload: { purpose: rec.input.purpose, employee: rec.input.aiEmployeeId ?? null, lane: `${rec.providerKey ?? "unknown"}/${rec.model ?? "unknown"}`, from: PRIMARY_KEY_NAME, to: BACKUP_KEY_NAME, outcome, reason: reason.slice(0, 300) },
    }).catch(() => undefined);
  // A billed Claude call whose spend row Boss OS's pool did not take: named on the run the day it happens, so the pool's
  // total is known to be short (never a quiet undercount). Key name and the row id only; a failed write never fails the run.
  const spendUnrecordedEvent = (detail: string) =>
    appendEvent(env, {
      eventType: CLAUDE_SPEND_UNRECORDED,
      actorType: actorTypeForEvent(rec.input.actor),
      actorId: actorIdOf(rec.input.actor),
      objectType: "ai_run",
      objectId: running.id,
      firmScope: rec.firmScope,
      payload: { purpose: rec.input.purpose, lane: `${rec.providerKey ?? "unknown"}/${rec.model ?? "unknown"}`, detail: detail.slice(0, 300) },
    }).catch(() => undefined);
  try {
    const sent = await adapter.complete(request);
    if (sent.keyFailover) await keyFailoverEvent("answered", sent.keyFailover.reason);
    if (sent.poolSpend && !sent.poolSpend.recorded) await spendUnrecordedEvent(`${sent.poolSpend.key} ${sent.poolSpend.id}: ${sent.poolSpend.why ?? "not written"}`);
    const response = masked.ok && masked.restore ? { ...sent, text: restoreModelText(sent.text, masked.restore) } : sent;
    /*
     * ── A REPLY THAT STOPPED AT ITS CAP IS NOT A COMPLETION (19 Sep 2026) ────────────────────────
     *
     * Twelve briefs on 18 Sep came back from a Workers AI lane at exactly 256 tokens — the platform's
     * default when no cap is sent — and every one was recorded COMPLETED here, failed the brief's
     * verifier upstairs, and never walked the chain to Sonnet standing behind the free lanes as the
     * outage fallback, because nothing here called a cut-off answer a failure. Two tests, either
     * one enough: the vendor said "length" (or its own word for it — see finishReason.ts), or the
     * tokens used reached the cap this adapter was sent. The attempt is FAILED with
     * `truncated_reply:` and the catch below hands the work to the next rung.
     */
    const capSent = wireOutputCeiling(rec.estimate.output_tokens);
    if (response.finishReason === "length" || (response.usage.outputTokens > 0 && response.usage.outputTokens >= capSent)) {
      throw new Error(`truncated_reply:the lane stopped at its output cap (${response.usage.outputTokens} tokens of ${capSent} allowed) and the answer is cut off`);
    }
    /*
     * ── AND A REPLY THE CALLER'S VERIFIER REFUSES DID NOT SERVE THE CALL EITHER ──────────────────
     * The caller knows the shape it needs; the router knows the next rung. Joining the two here is
     * what turns "retry the same lane" into "walk on".
     */
    if (rec.input.verify) {
      const why = rec.input.verify(response.text);
      if (why) throw new Error(`verifier_rejected:${why.slice(0, 500)}`);
    }
    // A shaped answer is stored as the checked JSON (the verifier above has already proved it reads).
    const shaped = rec.input.output ? readStructuredText(rec.input.output, response.text) : null;
    const outputText = shaped?.ok ? shaped.json : response.text;
    // WHAT THE RUN ACTUALLY COST, priced locally when the provider will not say.
    //
    // Every completed run was recording cost_usd: 0, because OpenRouter only returns a cost when
    // asked and nobody was asking. The consequence was not cosmetic: spend-to-date is summed from
    // this field, so "spent today" was permanently zero and the firm's daily cap could never fire.
    // The only ceiling actually in force was the per-run one.
    //
    // The provider's own figure is preferred — it is the real bill. Falling back to the catalogue
    // rate on the planned model is an approximation, and on a run that fell back to a DIFFERENT
    // model it prices the tokens at the planned model's rate. That is a knowable inaccuracy and it
    // is still far better than recording nothing spent, because no run is free.
    const pricedLocally =
      (response.usage.inputTokens * (rec.estimate.input_per_mtok_usd ?? 0) +
        response.usage.outputTokens * (rec.estimate.output_per_mtok_usd ?? 0)) /
      1_000_000;
    const costUsd = response.usage.costUsd > 0 ? response.usage.costUsd : pricedLocally;

    const actualUsage = {
      input_tokens: response.usage.inputTokens,
      output_tokens: response.usage.outputTokens,
      cost_usd: costUsd,
      /** Whether the number above is the provider's bill or our own arithmetic. */
      cost_source: response.usage.costUsd > 0 ? "provider" : "catalogue_rate",
      model: response.model,
    };
    await env.WP_OS_DB.prepare(
      `UPDATE ai_run
          SET status = 'COMPLETED', actual_usage_json = ?2, output_text = ?3,
              output_quarantine = ?4, completed_at = ?5
        WHERE id = ?1`,
    )
      .bind(running.id, JSON.stringify(actualUsage), outputText, quarantine ? 1 : 0, new Date().toISOString())
      .run();
    // A free lane weaker than the call wants (0251): recorded on the run so the deliverable can carry the warning.
    const qualityNote = await degradedLaneNote(env, rec).catch(() => null);
    if (qualityNote) {
      await env.WP_OS_DB.prepare("UPDATE ai_run SET quality_degraded = 1, quality_note = ?2 WHERE id = ?1").bind(running.id, qualityNote).run();
    }
    attempts.push({ provider_key: rec.providerKey ?? "local", model: response.model, outcome: "COMPLETED", lane: `${rec.providerKey ?? "local"}/${rec.model ?? response.model}` });
    /*
     * THIS LANE WORKS. Recorded at the boundary itself, on the model the run was PLANNED on rather
     * than the one the vendor echoed back — `rec.model` is the id selection will look up next time,
     * and an alias resolving to a dated snapshot in `response.model` would file the credit under a
     * lane nothing can ever choose. Clears any back-off outright: a completion is a definitive
     * answer to "is this lane failing right now".
     */
    await recordLaneCompleted(env, rec.providerId, rec.model);
    await appendEvent(env, {
      eventType: "ai_run.completed",
      actorType: actorTypeForEvent(rec.input.actor),
      actorId: actorIdOf(rec.input.actor),
      objectType: "ai_run",
      objectId: running.id,
      firmScope: rec.firmScope,
      payload: {
        trace_id: rec.traceId,
        purpose: rec.input.purpose,
        provider_id: rec.providerId,
        model: response.model,
        output_quarantine: quarantine,
        cost_usd: costUsd,
      },
    });
  } catch (err) {
    // Manual fallback: provider failure is visible, never silently discarded (§3.5).
    const reason = err instanceof Error ? err.message : String(err);
    attempts.push({ provider_key: rec.providerKey ?? "unknown", model: rec.model ?? "unknown", outcome: "FAILED", detail: reason, lane: `${rec.providerKey ?? "unknown"}/${rec.model ?? "unknown"}` });
    if (reason.includes(`[${ANTHROPIC_KEY_FAILOVER}:`)) await keyFailoverEvent("failed", reason);
    if (reason.includes(`[${CLAUDE_SPEND_UNRECORDED}:`)) await spendUnrecordedEvent(reason);
    if (reason.includes(WEST_PEEK_KEY_REFUSED)) {
      // Named, so a spent West Peek key is seen the day it happens (never a quiet move to another account's key).
      await appendEvent(env, {
        eventType: WEST_PEEK_KEY_REFUSED,
        actorType: actorTypeForEvent(rec.input.actor),
        actorId: actorIdOf(rec.input.actor),
        objectType: "ai_run",
        objectId: running.id,
        firmScope: rec.firmScope,
        payload: { purpose: rec.input.purpose, employee: rec.input.aiEmployeeId ?? null, lane: `${rec.providerKey ?? "unknown"}/${rec.model ?? "unknown"}`, next: "the next West Peek lane; never seq.taylor's key", reason: reason.slice(0, 300) },
      }).catch(() => undefined);
    }

    // Policy-authorized fallback: retry the NEXT candidate against the same run row, so one unit
    // of governed work stays one run. The failed attempt is preserved in the routing record —
    // a fallback never hides a provider failure.
    /*
     * WHICH FALLBACKS MAY ENGAGE FOR *THIS* FAILURE.
     *
     * A policy fallback engages on anything — that is what allow_fallback has always meant. The
     * direct-vendor lane engages only on a provider outage, so a capability refusal
     * (`provider_cannot_read_documents:…`) stops here with a visible reason instead of being
     * passed to a second vendor that will answer it without the attachment.
     */
    const outage = isProviderOutage(reason);
    // A cut-off or verifier-refused reply is a lane that did not serve: every rung may engage.
    const handsOn = outage || isUnservedReply(reason);
    /*
     * ARM THE BACK-OFF, but only for a failure back-off can actually help with. A capability
     * refusal or a genuinely malformed request is OUR fault and would follow us to the next vendor.
     * A missing credential is an operator gap that will not heal in five minutes, and cooling for it
     * replaces a precise reason with a vague one. See `shouldBackOff`.
     */
    if (shouldBackOff(reason)) await recordLaneOutage(env, rec.providerId, rec.model, reason);
    // A model the vendor has retired is never tried again: out of the catalogue, not cooled for minutes.
    if (isModelRetired(reason)) await retireModel(env, rec.providerId, rec.model, reason, rec.firmScope);

    /*
     * ── FALL BACK TO ONE THAT IS WORKING ─────────────────────────────────────────────────────
     *
     * The owner's words, and the emphasis is hers: "make it fallback to one that is working". Not
     * merely the next name on a list. So two things happen here that did not before.
     *
     * FIRST, lanes in outage back-off are skipped rather than attempted. Handing the work to a
     * vendor we already know is unfunded spends the chain's remaining options on a certainty.
     *
     * SECOND — and this is the recursion, a few lines below — a fallback that ALSO fails hands on
     * to the one after it, with the ones already tried removed. The chain only stops when nothing
     * is left, which is the difference between "the work continued" and "the card deferred and
     * somebody retried it fourteen minutes later".
     *
     * DEGRADES RATHER THAN REFUSES: if back-off would leave no option at all, the cooling lanes are
     * tried anyway. A stale cooldown must never be the reason a partner gets nothing.
     */
    const health = await laneHealth(env);
    const notCooling = (f: FallbackOption): boolean =>
      !isCoolingDown(health.get(`${f.candidate.providerId} ${f.candidate.model}`), new Date());
    const engaging = fallbacks.filter((f) => f.engageOn === "ANY" || handsOn);
    const warm = engaging.filter(notCooling);
    const eligible = warm.length > 0 ? warm : engaging;
    /*
     * ── AND STOP WHEN THE SEARCH HAS COST MORE THAN THE ANSWER IS WORTH ────────────────────────
     *
     * Every guard above asks "is there another lane". None asked "is there any time left", and on
     * 18 Sep that was the whole problem: six lanes, each aborting on its own deadline, five and a
     * half minutes before a brief appeared. PR #100 raised that deadline to 180s for a very good
     * reason, which turns the same chain into eighteen minutes. A run that takes eighteen minutes
     * to fail is one the owner experiences as nothing happening.
     *
     * So the chain stops on TIME rather than on exhausting the list, and it says so in a reason
     * that carries the arithmetic. A chain of quick refusals still walks every lane; a chain of
     * slow ones stops early and leaves the remaining lanes named on the record.
     *
     * It can only ever shorten the search. A lane that is answering is never interrupted — the
     * budget is spent by failures, and this is checked between attempts, never during one.
     */
    const leftForNextLane = remainingBudgetMs(chain.startedAtMs, Date.now(), chain.budgetMs);
    const outOfTime = eligible.length > 0 && !canTryAnotherLane(leftForNextLane);
    const next = outOfTime ? undefined : eligible[0];
    if (outOfTime) {
      const spent = chain.budgetMs - leftForNextLane;
      await env.WP_OS_DB.prepare(
        "UPDATE ai_run SET status = 'BLOCKED_DEFERRED', failure_reason = ?2, completed_at = ?3 WHERE id = ?1",
      )
        .bind(running.id, chainBudgetExhaustedReason(attempts.length, spent, eligible.length), new Date().toISOString())
        .run();
      await appendEvent(env, {
        eventType: "ai_run.blocked",
        actorType: actorTypeForEvent(rec.input.actor),
        actorId: actorIdOf(rec.input.actor),
        objectType: "ai_run",
        objectId: running.id,
        firmScope: rec.firmScope,
        payload: {
          status: "BLOCKED_DEFERRED",
          reason: chainBudgetExhaustedReason(attempts.length, spent, eligible.length),
          trace_id: rec.traceId,
          purpose: rec.input.purpose,
          lanes_tried: attempts.length,
          lanes_not_tried: eligible.length,
          spent_ms: spent,
        },
      });
      return (await env.WP_OS_DB.prepare("SELECT * FROM ai_run WHERE id = ?1").bind(running.id).first<AIRunRow>())!;
    }
    if (next) {
      // Say WHAT kind of failure caused the handover, on the attempt itself, so the routing record
      // answers "did we fail over, and why" without anyone parsing an error string later.
      attempts[attempts.length - 1]!.outcome = "FAILED_OVER";
      attempts[attempts.length - 1]!.detail = `${outageKind(reason)}: ${reason} → next lane ${next.candidate.providerKey}/${next.candidate.model}`;
    }
    // EVERY LANE FAILURE IS LOGGED WITH ITS LANE, ITS REASON AND THE NEXT LANE (model plan draft 3, 4 Dec 2026).
    logLaneFailure({ lane: `${rec.providerKey}/${rec.model}`, reason: `${outageKind(reason)}: ${reason}`, next: next ? `${next.candidate.providerKey}/${next.candidate.model}` : outOfTime ? "none (chain out of time)" : "none (chain exhausted)", runId: running.id });
    if (next) {
      await env.WP_OS_DB.prepare("UPDATE ai_run SET provider_id = ?2, model = ?3 WHERE id = ?1")
        .bind(running.id, next.candidate.providerId, next.candidate.model)
        .run();
      return executeAttempt(
        env,
        {
          ...rec,
          providerId: next.candidate.providerId,
          providerKey: next.candidate.providerKey,
          model: next.candidate.model,
          estimate: next.estimate ?? rec.estimate,
        },
        running.id,
        next.adapter,
        quarantine,
        eligible.slice(1),
        attempts,
        chain,
      );
    }

    await env.WP_OS_DB.prepare(
      "UPDATE ai_run SET status = 'BLOCKED_DEFERRED', failure_reason = ?2, completed_at = ?3 WHERE id = ?1",
    )
      .bind(running.id, `provider_failure:${reason}`, new Date().toISOString())
      .run();
    await appendEvent(env, {
      eventType: "ai_run.blocked",
      actorType: actorTypeForEvent(rec.input.actor),
      actorId: actorIdOf(rec.input.actor),
      objectType: "ai_run",
      objectId: running.id,
      firmScope: rec.firmScope,
      payload: { status: "BLOCKED_DEFERRED", reason: `provider_failure:${reason}`, trace_id: rec.traceId, purpose: rec.input.purpose },
    });
  }
  return (await env.WP_OS_DB.prepare("SELECT * FROM ai_run WHERE id = ?1").bind(running.id).first<AIRunRow>())!;
}

/**
 * TAKE A MODEL THE VENDOR RETIRED OUT OF THE CATALOGUE (2 Dec 2026). Selection reads only ACTIVE rows
 * (`latestPricing`), so DEPRECATED stops every later run from walking to it. Safe in one direction only:
 * this can take a model out, never put one in (becoming ACTIVE still needs an evaluation or a migration).
 */
async function retireModel(env: Env, providerId: string | null, model: string | null, reason: string, firmScope: string): Promise<void> {
  if (!providerId || !model) return;
  const res = await env.WP_OS_DB.prepare(
    "UPDATE provider_model SET status = 'DEPRECATED' WHERE provider_id = ?1 AND model = ?2 AND status <> 'DEPRECATED'",
  )
    .bind(providerId, model)
    .run();
  if ((res.meta?.changes ?? 0) === 0) return;
  await appendEvent(env, {
    eventType: "provider_model.retired_by_vendor",
    actorType: "system",
    actorId: "run_ai",
    objectType: "provider_model",
    objectId: `${providerId}:${model}`,
    firmScope,
    payload: { provider_id: providerId, model, vendor_words: reason.slice(0, 300) },
  });
}

// ── The boundary ──

/** True when the platform gave this Worker the Workers AI binding — the near-free tier. */
export function workersAiConfigured(env: Env): boolean {
  return Boolean((env as unknown as { AI?: unknown }).AI);
}

/**
 * The schema rides on the last input (every lane reads it) and in front of the caller's verifier (every answer is checked
 * against it before it counts, inside the walk, so a reply in any other shape moves the chain to its next rung).
 */
function withStructuredOutput(input: RunAiInput, output: StructuredOutput): RunAiInput {
  const inputs = [...input.inputs];
  inputs[inputs.length - 1] = `${inputs[inputs.length - 1]}\n${structuredInstruction(output)}`;
  const callerVerify = input.verify;
  return {
    ...input,
    inputs,
    verify: (text) => {
      const read = readStructuredText(output, text);
      if (!read.ok) return `${SHAPE_REJECTED}:${read.why}`;
      return callerVerify ? callerVerify(read.json) : null;
    },
  };
}

/**
 * THE ONE AI BOUNDARY, AND THE LP ROW'S MASKED STEP (owner, 4 Dec 2026, model plan draft 3).
 *
 * Every call runs once down its kind's chain (`runAiOnce`). Real LP data (THE ONE FENCE, lpFence.mjs) runs on the
 * seats first; when they do not complete it, the SAME work goes to the free lanes with committed LPs' names, deal terms
 * and every amount replaced by stand-ins, and the answer is put back. FAILS CLOSED: no masked step when the
 * committed-LP list cannot be read, masking throws, the masked text still reads as LP data, the call carries a picture
 * or document, or its label is neither PUBLIC nor INTERNAL. Then the capped Claude API lane (a named hook until Boss
 * OS's cap ledger exists), and when nothing completed, the FIRST pass's result stands (a seat wait still requeues the
 * card; nothing is dropped silently). Every step that fails is logged with its lane, reason and next lane.
 */
export async function runAi(env: Env, runInput: RunAiInput, deps: RunAiDeps = {}): Promise<AIRunResult> {
  const probe: FenceProbe = {};
  const first = await runAiOnce(env, runInput, { ...deps, fenceProbe: probe });
  if (probe.workClass !== "LP" || first.run.status === "COMPLETED" || runInput.budgetContext?.lpMaskedPass === true) return first;
  const API_HOOK = "claude_api (named hook: West Peek OS does not call Boss OS's cap ledger yet, so nothing beyond the spend lever runs)";
  const skip = (why: string): AIRunResult => {
    logLaneFailure({ lane: "free lanes (masked)", reason: why, next: API_HOOK, runId: first.run.id });
    return first;
  };
  logLaneFailure({ lane: "LP row seats", reason: first.run.failure_reason ?? first.run.status, next: "free lanes on masked text", runId: first.run.id });
  if (runInput.images?.length || runInput.documents?.length) return skip("a picture or document cannot be masked");
  if (!["PUBLIC", "INTERNAL"].includes(String(runInput.sensitivity))) return skip(`a ${runInput.sensitivity} label never leaves for a free lane`);
  if (runInput.budgetContext?.requiresSearch === true) return skip("a web search on masked text cannot find anything, and the search itself would carry the work out");
  if (probe.revokedBy === "fund_side_machine") return skip("fund-side machine work is LP data by declaration and is never masked for a free lane");
  const committed = probe.committed;
  if (!committed || committed.readable !== true) return skip("masking could not run: the committed-LP records are unreadable");
  /*
   * ONLY LP DATA THE FENCE FOUND IN THE TEXT IS MASKED. A caller that DECLARED its work private (`confidential`: the
   * fund-side services, a meeting or an email tied to a committed LP) knows something the fence cannot see, so no mask
   * can be shown to cover it: it is never masked for a free lane, whether or not it names its machine.
   */
  if (runInput.budgetContext?.confidential === true || !MASKABLE_FENCE_REASONS(probe.revokedBy)) {
    return skip("work its caller declared private is never masked for a free lane: only LP data the fence found in the text (a committed LP's name, a deal-term marker) can be masked");
  }
  let masked: ReturnType<typeof maskPrivateInputs>;
  const maskNames = [...(committed.maskNames ?? committed.names), ...(runInput.budgetContext?.extraMaskNames ?? [])];
  try {
    // THE PURPOSE IS MASKED WITH THE BODY, in one pass so its stand-ins match (third review, F1: every adapter sends
    // the purpose as its system prompt). Names only (her ruling 10 Dec 2026, "just mask names only").
    masked = maskPrivateInputs([runInput.purpose, ...runInput.inputs], maskNames);
  } catch {
    return skip("masking could not run");
  }
  // The masked text must clear THE SAME FENCE on its own before any free lane is asked: text still private once its
  // names are masked (a deal term, a fund figure) stays off the free lanes, since only names are masked.
  const check = lpFence({ inputs: masked.inputs, committedLpNames: [...maskNames], committedLpSurnames: committed.surnames ?? [], committedLpListReadable: true });
  if (check.lpData) return skip(`masking left LP data (${check.revokedBy}): only names are masked`);
  const [maskedPurpose, ...maskedInputs] = masked.inputs;
  if (!maskedPurpose || maskedInputs.length !== runInput.inputs.length) return skip("masking could not run");
  const second = await runAiOnce(
    env,
    {
      ...runInput,
      purpose: maskedPurpose,
      inputs: maskedInputs,
      budgetContext: { ...runInput.budgetContext, confidential: false, important: false, publicModelApproved: true, lpMaskedPass: true, kind: "READING" },
    },
    deps,
  );
  if (second.run.status !== "COMPLETED") {
    logLaneFailure({ lane: "free lanes (masked)", reason: second.run.failure_reason ?? second.run.status, next: API_HOOK, runId: second.run.id });
    return first;
  }
  return { run: { ...second.run, output_text: second.run.output_text == null ? second.run.output_text : restoreModelText(second.run.output_text, masked.restore) } };
}

async function runAiOnce(env: Env, runInput: RunAiInput, deps: RunAiDeps = {}): Promise<AIRunResult> {
  if (runInput.output) runInput = withStructuredOutput(runInput, runInput.output);
  if (!runInput.purpose || runInput.purpose.trim().length === 0) {
    throw new RunAiError(400, "invalid_input", "purpose is required");
  }
  if (!Array.isArray(runInput.inputs) || runInput.inputs.length === 0) {
    throw new RunAiError(400, "invalid_input", "at least one input is required");
  }

  const now = deps.now ?? new Date();
  const firmScope = runInput.actor.firmScopes[0] ?? "west-peek";

  /*
   * ── FIRMWIDE NOTICES ────────────────────────────────────────────────────────────────────────
   *
   * THE ONE PLACE the firm's notices enter an employee prompt. Here, and not at the seventeen call
   * sites that name an employee, because a rule that each caller has to remember is a rule that a
   * new caller silently skips — which is precisely how `internal_memo` came to hold zero rows and
   * reach nothing. An employee run is a run that names an `aiEmployeeId`; a run with no employee
   * behind it (a mechanical extraction, a transcription) is not somebody the firm is instructing,
   * and is left exactly as it was.
   *
   * Prepended, so it is read before the task, and inside the boundary, so the scrubber, the budget
   * estimate and the input hash all see the text that is actually sent.
   *
   * Guarded by tests/firmNotices.test.ts.
   */
  const noticesBlock = runInput.aiEmployeeId ? await firmNoticesBlock(env, firmScope) : "";
  const input: RunAiInput = noticesBlock === "" ? runInput : { ...runInput, inputs: [noticesBlock, ...runInput.inputs] };

  const policy = await getLatestBudgetPolicy(env, firmScope);

  /*
   * ── WHERE THE FIRM IS, AND WHAT KIND OF CALL THIS IS ────────────────────────────────────────
   *
   * Two independent readings, and keeping them independent is the entire point of this change.
   *
   * `behaviour` is HOW MUCH MONEY: the lever she set, plus — inside MODERATE only — where this
   * month's spend against this month's ELAPSED TIME has put the gradient. Computed once, here, so
   * every branch below reads the same answer and none of them re-derives a posture from a mode
   * name and two booleans, which is how `cost_mode` came to mean four things.
   *
   * `isProtected` is HOW GOOD, and it comes from the CALL SITE's own marker, never from money.
   * This is the guarantee that makes the gradient safe to run automatically: no threshold, no
   * month-end pressure and no lever position may downgrade a call marked judgement, interpretation
   * or requiresSearch. Every gradient branch below asks `isProtected` first.
   *
   * The lever never moves the mode and the mode never moves the lever. They are two controls here
   * for that reason and must never be merged.
   */
  const spendLever = leverFromPolicy(policy as unknown as Parameters<typeof leverFromPolicy>[0]);
  /*
   * LEARNING CLUB WORK NEVER SPENDS WEST PEEK'S API CREDIT (owner, 1 Jan 2027: "TLC work isnt important os yes it can
   * wait api id prefer for important things like emails from scooter or me"). Such a call is ranked exactly as a call
   * that may never pay: the Claude seat or a free lane carries it, and with none free it is a seat wait that resumes by
   * itself. A partner's own mail is not barred (`partnerMail`).
   */
  const apiBarred = paidApiBarred({
    purpose: input.purpose,
    employeeId: input.aiEmployeeId ?? (input.actor as { aiEmployeeId?: string }).aiEmployeeId ?? null,
    partnerMail: input.budgetContext?.partnerMail,
  });
  const behaviour: SpendBehaviour = await currentSpendBehaviour(env, firmScope, input.budgetContext?.neverPaid === true || apiBarred ? "FREE_ONLY" : spendLever, now);
  const isProtected = protectedFromSpendPressure(input.budgetContext ?? {});
  const taskKind: TaskKind = taskKindOf(input.budgetContext ?? {});

  const traceId = `trc_${crypto.randomUUID()}`;
  const runId = `air_${crypto.randomUUID()}`;
  const inputHash = await sha256Hex(input.inputs.join("\n"));

  const expectedInputTokens =
    input.budgetContext?.expectedInputTokens ??
    // Images are the expensive half of a vision run, and a budget check that cannot see them is
    // checking the cheap part.
    Math.max(1, Math.ceil(input.inputs.join("\n").length / 4)) +
    (input.images?.length ?? 0) * TOKENS_PER_IMAGE +
    (input.documents?.length ?? 0) * TOKENS_PER_DOCUMENT;
  const expectedOutputTokens = input.budgetContext?.expectedOutputTokens ?? 512;

  const baseEstimate: CostEstimate = {
    input_tokens: expectedInputTokens,
    output_tokens: expectedOutputTokens,
    estimated_cost_usd: 0,
    provider_key: null,
    model: null,
    input_per_mtok_usd: null,
    output_per_mtok_usd: null,
    /*
     * Always false now. The field stays because `cost_estimate_json` is written on every historical
     * run and a reader of the archive must still find the key it expects; a surge is no longer a
     * thing a run can be inside. Cap lifting is a `spend_bypass` row, checked against the firmwide
     * ceiling rather than folded into a per-run estimate.
     */
    surge_applied: false,
  };

  /*
   * MUTABLE BECAUSE REDACTION HAPPENS AFTER THIS IS BUILT. The record carries the input that is
   * handed to the provider adapter, and the credential scrub runs further down; leaving this
   * `const` meant a redacting run would have redacted a local copy and sent the original — a
   * safety feature that reported success while doing nothing. It is rebuilt in place there, and
   * `blocked()` closes over the binding rather than the value so it always sees the current one.
   */
  let baseRec: Omit<RunRecordInput, "status" | "estimate" | "failureReason" | "providerId" | "model"> = {
    input,
    firmScope,
    privacyMode: policy.privacy_mode,
    // DERIVED FROM THE LEVER, never consulted by it. `ai_run.cost_mode` is NOT NULL and every
    // archived run carries it, so it keeps being written — as a description of the lever position,
    // which is the only honest thing it can now say.
    costMode: legacyCostModeFor(spendLever),
    taskKind,
    inputHash,
    traceId,
    runId,
  };

  const attribution = {
    machineId: input.routing?.machineId ?? null,
    workCardId: input.routing?.workCardId ?? null,
    category: input.routing?.category ?? "OTHER",
  };

  const blocked = async (
    status: AIRunStatus,
    reason: string,
    estimate: CostEstimate = baseEstimate,
    providerId: string | null = null,
    model: string | null = null,
  ) => {
    const row = await recordBlockedRun(env, { ...baseRec, providerId, model, status, estimate, failureReason: reason });
    // Attribution is recorded for BLOCKED runs too: a run that was refused still tells the cost
    // centre which machine/category is generating refused work.
    await recordAttribution(env, row.id, attribution);
    return row;
  };

  // The one read that runs while she is paused: her own "resume" (chiefControls.ts). It names no employee.
  const ownerControlRead = input.purpose === OWNER_CONTROL_PURPOSE && !input.aiEmployeeId;
  if ((input.aiEmployeeId || input.actor.type !== "HUMAN") && !ownerControlRead && await operatingStopped(env)) {
    return { run: await blocked("PREFLIGHT_BLOCKED", "operations_paused_by_owner") };
  }

  /*
   * 0a. IMAGES — the gate, and it is not a formality.
   *
   * Every control in this pipeline was written for text. The credential scrubber reads strings; a
   * screenshot of a page displaying an API key is, to that scrubber, an opaque blob. So an image
   * cannot be cleared the way a paragraph can, and the only honest position is that images ride the
   * DECLARED sensitivity and nothing else.
   *
   * PUBLIC and INTERNAL only, checked here rather than left to the data policy alone. The data
   * policy would already deny RESTRICTED and above to OpenRouter, and this is the same answer
   * arrived at twice on purpose: a future provider permitted a higher label for text would silently
   * inherit that permission for images, and a screenshot of an LP portal is not the same risk as a
   * sentence about one. Refusing here means adding such a provider cannot quietly widen this.
   *
   * The count cap is a spend control. Two viewports of one page is the real case; twenty
   * screenshots in one call is either a mistake or an expensive accident.
   */
  if (input.images?.length) {
    if (input.sensitivity !== "PUBLIC" && input.sensitivity !== "INTERNAL") {
      return {
        run: await blocked("EGRESS_BLOCKED", `images_not_permitted_at_label:${input.sensitivity}`),
      };
    }
    if (input.images.length > MAX_IMAGES_PER_RUN) {
      return {
        run: await blocked("PREFLIGHT_BLOCKED", `too_many_images:${input.images.length}>${MAX_IMAGES_PER_RUN}`),
      };
    }
    const badType = input.images.find((i) => i.mediaType !== "image/jpeg" && i.mediaType !== "image/png");
    if (badType) {
      return { run: await blocked("PREFLIGHT_BLOCKED", `unsupported_image_type:${badType.mediaType}`) };
    }
  }

  /*
   * Documents get the same three guards as images, for the same reasons.
   *
   * A deck leaves the building when it is sent, so the label gate is the important one: a document
   * a partner marked confidential does not go to a third-party model because somebody pressed
   * "read the deck".
   */
  if (input.documents?.length) {
    if (input.sensitivity !== "PUBLIC" && input.sensitivity !== "INTERNAL") {
      return {
        run: await blocked("EGRESS_BLOCKED", `documents_not_permitted_at_label:${input.sensitivity}`),
      };
    }
    if (input.documents.length > MAX_DOCUMENTS_PER_RUN) {
      return {
        run: await blocked("PREFLIGHT_BLOCKED", `too_many_documents:${input.documents.length}>${MAX_DOCUMENTS_PER_RUN}`),
      };
    }
    const badDoc = input.documents.find((d) => d.mediaType !== "application/pdf");
    if (badDoc) {
      return { run: await blocked("PREFLIGHT_BLOCKED", `unsupported_document_type:${badDoc.mediaType}`) };
    }
  }

  // 0. Machine pause (P17): a paused machine cannot spend AI budget. Checked before anything
  //    else so a paused machine costs nothing, not even an estimate.
  if (attribution.machineId !== null) {
    const machineState = await env.WP_OS_DB.prepare("SELECT status, pause_reason FROM machine_state WHERE machine_id = ?1")
      .bind(attribution.machineId)
      .first<{ status: string; pause_reason: string | null }>();
    if (machineState?.status === "PAUSED") {
      return {
        run: await blocked(
          "PREFLIGHT_BLOCKED",
          `machine_paused:${attribution.machineId}:${machineState.pause_reason ?? "no reason recorded"}`,
        ),
      };
    }
  }

  /*
   * 1. "WHAT WORK RUNS AT ALL" — its own question, and now its own column.
   *
   * This was `cost_mode = 'CRITICAL_ONLY'`, sitting in the same enum as NORMAL and CHEAPO as though
   * "run less work" were a spend level. It is not: it composes with every lever position, and a
   * firm can perfectly well want MODERATE spending AND only critical work, or FREE_ONLY spending
   * and all of it. Merging them meant choosing either was choosing both.
   *
   * `defer_non_critical` is read directly rather than through the lever, and the old value still
   * works: migration 0179 set this flag on every historical CRITICAL_ONLY row, and
   * `translateLegacyCostMode` sets it for any caller still sending that value.
   */
  const deferNonCritical = deferNonCriticalFromPolicy(policy as unknown as Parameters<typeof deferNonCriticalFromPolicy>[0]);
  if (deferNonCritical && !isCriticalPurpose(input.purpose, input.budgetContext)) {
    return { run: await blocked("BLOCKED_DEFERRED", "defer_non_critical:non_critical_purpose") };
  }

  // 2. Credential scrub: no credentials in LLM context, ever.
  //
  // Two ways to honour that. Blocking refuses the run; redacting removes the span and proceeds.
  // Neither lets the matched text reach a provider, and redaction is available only to callers
  // that asked for it — see RunAiInput.onCredentialLike for when that is the right trade.
  let effectiveInputs = input.inputs;
  const scrub = scrubInputs(input.inputs);
  if (scrub.blocked) {
    if (input.onCredentialLike !== "redact") {
      return { run: await blocked("EGRESS_BLOCKED", `credential_like_content:${scrub.matches.join(",")}`) };
    }
    const cut = redactInputs(input.inputs);
    effectiveInputs = cut.inputs;
    // The record is what reaches the adapter. Rebuilding it here is the entire point of redacting.
    baseRec = { ...baseRec, input: { ...input, inputs: effectiveInputs } };
    // Recorded, because altering what a model was shown and not saying so would make the run
    // record a description of a call that did not happen.
    await appendEvent(env, {
      eventType: "ai.input_redacted",
      actorType: "system",
      actorId: "system",
      objectType: "ai_run",
      objectId: input.purpose,
      payload: { purpose: input.purpose, patterns: cut.redacted, spans: cut.count },
    });
    /*
     * BELT AND BRACES. If redaction somehow left something matching, the run is refused as it
     * would have been before. Redaction is a narrowing of the blast radius, never a way past
     * the gate.
     */
    if (scrubInputs(effectiveInputs).blocked) {
      return { run: await blocked("EGRESS_BLOCKED", `credential_like_content:${scrub.matches.join(",")}`) };
    }
  }

  /*
   * 2b. NO MODEL THAT RUNS LOCALLY CAN SEE.
   *
   * LOCKDOWN and LOCAL route to the deterministic offline adapter, which returns canned text. Hand
   * it screenshots and it does not fail — it answers from the prompt, exactly as a text-only
   * frontier model would, and a design review comes back fluent and entirely invented.
   *
   * This is the same failure the vision-capability check below guards against, arriving one step
   * earlier and by a different door: the privacy short-circuit returns before that check is ever
   * reached. Caught by instrumenting the guard and finding it was never executed in a test that
   * completed a run with images attached.
   *
   * REFUSED RATHER THAN DEGRADED. There is no honest text-only version of "look at this page and
   * tell me what is wrong with it", so the run stops and says why. Anyone who needs it can take the
   * firm out of lockdown deliberately.
   */
  if (input.images?.length && (policy.privacy_mode === "LOCKDOWN" || policy.privacy_mode === "LOCAL")) {
    return {
      run: await blocked("PREFLIGHT_BLOCKED", `images_need_a_frontier_model:privacy_mode_${policy.privacy_mode}`),
    };
  }

  // 3. Privacy-mode resolution (D8).
  if (policy.privacy_mode === "LOCKDOWN" || policy.privacy_mode === "LOCAL") {
    // Local/manual path: the deterministic local adapter always works offline.
    const adapter = createMockLocalAdapter();
    const attempts: Array<{ provider_key: string; model: string; outcome: string; detail?: string; lane?: string }> = [];
    const run = await executeRun(
      env,
      { ...baseRec, providerId: null, providerKey: "local", model: MOCK_LOCAL_MODEL, status: "RUNNING", estimate: baseEstimate },
      adapter,
      false,
      [],
      attempts,
    );
    await recordAttribution(env, run.id, attribution);
    await recordRouting(env, {
      runId: run.id,
      taskClass: input.routing?.taskClass,
      selectedProviderKey: "local",
      selectedModel: MOCK_LOCAL_MODEL,
      attempts,
      fallbackUsed: false,
      explanation: `privacy mode ${policy.privacy_mode}: no external provider may be used, so the deterministic local adapter ran. No data left this system.`,
    });
    return { run };
  }

  // ── FRONTIER: external path ──

  /*
   * A SEARCH CALL AND THE SEATS THAT CAN SERVE IT (0246, 1 Oct 2026) — decided BEFORE the provider list is
   * built, because search call sites pin `providerKey: "openrouter"`, and a pin makes that one provider
   * the whole candidate list: a seat could never be considered, whatever its claimer could do.
   *
   * A seat counts only when it is awake, not out of usage, AND its claimer declared "web_search". A
   * claimer that did not would answer from memory, which is the failure this exists to prevent; the proof
   * rule in `reportRun` (no counted search events, no answer) is the second wall behind that one.
   */
  const requiresSearch = input.budgetContext?.requiresSearch === true;
  /*
   * A FILE MAY GO TO A SEAT THAT PROVED IT CAN READ ONE (0249). Both reads below share ONE availability query.
   * `fileKinds` is what this call carries; a seat is a candidate only when it is awake AND its claimer declared,
   * from its own probe on that Mac, that it can read EVERY kind present. No proof, no file — the call keeps going
   * to the lanes that can see, exactly as before.
   */
  const fileKinds: Array<"image" | "document"> = [...(input.images?.length ? (["image"] as const) : []), ...(input.documents?.length ? (["document"] as const) : [])];
  const hasFiles = fileKinds.length > 0;
  /*
   * THE FREE-ONLY LADDER (1 Oct 2026). At Free only the owner's rule is "get the work done at the price I set":
   * the subscription seats (Claude Code, Codex) are already paid for, cost nothing per call and are FULL quality, so they
   * lead for any call that is not a live search; a free lane stands behind them, and a call is stopped only when nothing
   * at $0 can carry it. The quality label on a call ("judgement") decides how good a MODEL must be at a paid setting; it
   * never turns "free" into "stop". A free lane that is weaker than the call wants writes a degraded-quality warning onto
   * the deliverable instead (see `degradedLaneNote`), and which free model that is decides whether it is weaker at all.
   */
  const freeOnlyLadder = behaviour.freeOnly && !requiresSearch;
  // A call the owner named `seatFirst` that is not a live search: its pin (if any) must not hide the seats from it.
  const seatFirstBesidePin = input.budgetContext?.seatFirst === true && !requiresSearch && !freeOnlyLadder;
  const searchSeatAvailability = requiresSearch || hasFiles || freeOnlyLadder || seatFirstBesidePin ? await allSeatAvailability(env, now) : [];
  const fileSeatKeys = new Set(
    hasFiles ? searchSeatAvailability.filter((a) => a.available && fileKinds.every((k) => a.canRead?.[k] === true)).map((a) => a.seat as string) : [],
  );
  const searchSeatKeys = new Set(searchSeatAvailability.filter((a) => a.available && a.canSearch === true).map((a) => a.seat as string));

  // 4. Provider availability (kill switch / disabled).
  const pinnedKey = input.budgetContext?.providerKey;
  const strictPin = input.budgetContext?.requireProvider === true;
  if (strictPin && !pinnedKey) return { run: await blocked("PREFLIGHT_BLOCKED", "required_provider_missing") };
  let candidates: ProviderRow[];
  if (pinnedKey) {
    const pinned = await env.WP_OS_DB.prepare("SELECT * FROM provider_registry WHERE provider_key = ?1")
      .bind(pinnedKey)
      .first<ProviderRow>();
    /*
     * A SEARCH CALL'S PIN MAY FAIL WITHOUT STOPPING THE CALL (review of #216). Every search call site pins
     * OpenRouter, so a disabled, kill-switched or stood-down OpenRouter used to block the call before a
     * healthy search-capable seat was ever considered — which made the free search lane depend on the paid
     * one being switched on. When a seat can search, the pin's failure only removes the pin from the
     * candidates; the call is blocked only when there is neither a pin nor a seat.
     */
    // The seats a `seatFirst` call may use beside its pin (file-capable ones when it carries files).
    const seatFirstSeatKeys = seatFirstBesidePin
      ? searchSeatAvailability
          .filter((a) => a.available && (!hasFiles || fileKinds.every((k) => a.canRead?.[k] === true)))
          .map((a) => a.seat as string)
      : [];
    // A seat that may carry the call also means an unusable pin does not block it (review of #223).
    /*
     * THE $0 SEARCH LANE STANDS BESIDE THE PIN AT FREE ONLY (5 Nov 2026). Every search call pins the paid search
     * lane, which Free only cannot pay for, so without this the free search route could never be a candidate. It is
     * only ADDED here; 4b/4d below remove it from any confidential call, and the egress gate checks its PUBLIC-only
     * data policy exactly as for every other lane.
     */
    const freeSearchRows =
      behaviour.freeOnly && requiresSearch && !hasFiles
        ? ((
            await env.WP_OS_DB.prepare(
              `SELECT * FROM provider_registry WHERE provider_key = ?1 AND claimable = 0 AND enabled = 1 AND kill_switched = 0 AND ${LANE_NOT_STOOD_DOWN_SQL}`,
            )
              .bind(FREE_SEARCH_PROVIDER_KEY)
              .all<ProviderRow>()
          ).results ?? [])
        : [];
    const seatCanCarryIt = !strictPin && ((requiresSearch && searchSeatKeys.size > 0) || seatFirstSeatKeys.length > 0 || freeSearchRows.length > 0);
    const pinUnusable = !pinned || pinned.enabled !== 1 || laneIsStoodDown(pinned, now);
    if (pinUnusable && !seatCanCarryIt && !freeOnlyLadder) {
      return { run: await blocked("PROVIDER_DISABLED", `provider_disabled:${pinnedKey}`) };
    }
    if (!pinUnusable && pinned!.kill_switched === 1 && !seatCanCarryIt && !freeOnlyLadder) {
      return { run: await blocked("KILL_SWITCHED", `provider_kill_switched:${pinnedKey}`) };
    }
    candidates = !pinUnusable && pinned!.kill_switched !== 1 ? [pinned!] : [];
    if (!strictPin && requiresSearch && searchSeatKeys.size > 0) {
      // The pin names the paid search lane; the seats that can search stand beside it, so they are
      // candidates for the lead without the pin ever being widened for any other call.
      const seatRows = await env.WP_OS_DB.prepare(
        `SELECT * FROM provider_registry WHERE claimable = 1 AND enabled = 1 AND kill_switched = 0 AND ${LANE_NOT_STOOD_DOWN_SQL} AND provider_key IN (${[...searchSeatKeys].map((_, i) => `?${i + 1}`).join(", ")})`,
      )
        .bind(...searchSeatKeys)
        .all<ProviderRow>();
      candidates = [...candidates, ...(seatRows.results ?? [])];
    }
    if (!strictPin && seatFirstBesidePin) {
      /*
       * A PIN DOES NOT HIDE A SEAT FROM A `seatFirst` CALL (1 Oct 2026). Parker's Room packet pins OpenRouter for its judge and
       * its writer and is named seatFirst, yet outside Free only the pin left OpenRouter as the one candidate, so a free model
       * wrote the packet while both seats were paid for and idle. The awake seats stand beside the pin; the pin remains the
       * fallback behind them. Only seats are added — never a free lane — so content safety is unchanged.
       */
      const seatKeys = seatFirstSeatKeys;
      if (seatKeys.length > 0) {
        const seatRows = (
          await env.WP_OS_DB.prepare(
            `SELECT * FROM provider_registry WHERE claimable = 1 AND enabled = 1 AND kill_switched = 0 AND ${LANE_NOT_STOOD_DOWN_SQL} AND provider_key IN (${seatKeys.map((_, i) => `?${i + 1}`).join(", ")})`,
          )
            .bind(...seatKeys)
            .all<ProviderRow>()
        ).results ?? [];
        const have = new Set(candidates.map((c) => c.id));
        candidates = [...candidates, ...seatRows.filter((r) => !have.has(r.id))];
      }
    }
    if (!strictPin && freeSearchRows.length > 0) {
      const have = new Set(candidates.map((c) => c.id));
      candidates = [...candidates, ...freeSearchRows.filter((r) => !have.has(r.id))];
    }
    if (!strictPin && freeOnlyLadder) {
      /*
       * A PIN DOES NOT HIDE A $0 LANE AT FREE ONLY. Call sites pin a paid lane ("openrouter") for quality; at Free only that
       * pin cannot be paid, so the awake seats and the free lanes stand beside it as candidates. Content safety is not
       * relaxed by this: 4b removes every lane that may train from a confidential call and the egress gate below checks
       * each lane's data policy against the run's label, exactly as for any other candidate.
       */
      const seatKeys = searchSeatAvailability
        .filter((a) => a.available && (!hasFiles || fileKinds.every((k) => a.canRead?.[k] === true)))
        .map((a) => a.seat as string);
      const seatRows = seatKeys.length
        ? ((
            await env.WP_OS_DB.prepare(
              `SELECT * FROM provider_registry WHERE claimable = 1 AND enabled = 1 AND kill_switched = 0 AND ${LANE_NOT_STOOD_DOWN_SQL} AND provider_key IN (${seatKeys.map((_, i) => `?${i + 1}`).join(", ")})`,
            )
              .bind(...seatKeys)
              .all<ProviderRow>()
          ).results ?? [])
        : [];
      const freeRows = hasFiles
        ? []
        : ((
            await env.WP_OS_DB.prepare(
              `SELECT * FROM provider_registry WHERE claimable = 0 AND enabled = 1 AND kill_switched = 0 AND training_permitted = 1 AND ${LANE_NOT_STOOD_DOWN_SQL}`,
            ).all<ProviderRow>()
          ).results ?? []);
      const have = new Set(candidates.map((c) => c.id));
      candidates = [...candidates, ...[...seatRows, ...freeRows].filter((r) => !have.has(r.id))];
    }
    if (candidates.length === 0) {
      // The pin was unusable and no seat row survived the stand-down / kill-switch filters.
      return { run: await blocked("PROVIDER_DISABLED", `provider_disabled:${pinnedKey}`) };
    }
  } else {
    // A lane the owner stood down from a work card is out for everything, not just that card.
    const enabled = await env.WP_OS_DB.prepare(
      `SELECT * FROM provider_registry WHERE enabled = 1 AND ${LANE_NOT_STOOD_DOWN_SQL}`,
    ).all<ProviderRow>();
    const all = enabled.results ?? [];
    candidates = all.filter((p) => p.kill_switched !== 1);
    if (candidates.length === 0) {
      if (all.some((p) => p.kill_switched === 1)) {
        return { run: await blocked("KILL_SWITCHED", "provider_kill_switched:all_enabled_providers") };
      }
      return { run: await blocked("PROVIDER_DISABLED", "provider_disabled:no_enabled_providers") };
    }
  }

  /*
   * 4b. NOTHING CONFIDENTIAL GOES ANYWHERE THAT MAY TRAIN ON IT.
   *
   * The owner's line, in her words: "yes LP names and deal terms are confidential." A free route is
   * generally free BECAUSE the provider may use what you send it to improve their models — Google
   * says so in terms, verbatim: "Do not submit sensitive, confidential, or personal information to
   * the Unpaid Services."
   *
   * Two independent things stop it, because one would be enough right up until it wasn't:
   *   · the data class. Every training-permitting lane allows PUBLIC and nothing else, so anything
   *     labelled INTERNAL or above is refused by the egress gate below without this line existing.
   *   · this line. A caller marks the CALL confidential, which is a fact about the words rather
   *     than about the label — a PUBLIC-labelled summary of a deal still contains the terms.
   *
   * Refused HERE, before a request is formed, and not checked by the caller afterwards. That is the
   * sonar lesson: callers used to say "must not be the search model" in an if-statement after the
   * run, which is not a rule, it is a hope.
   */
  if (input.budgetContext?.confidential === true) {
    candidates = candidates.filter((p) => Number((p as unknown as { training_permitted?: number }).training_permitted ?? 0) !== 1);
    if (candidates.length === 0) {
      return {
        run: await blocked(
          "EGRESS_BLOCKED",
          "confidential_call_has_no_lane_that_does_not_train:LP names and deal terms may not reach a route whose terms permit training",
        ),
      };
    }
  }

  /*
   * ── 4c. WHO IT GOES TO, AND WHAT IS IN IT, ARE TWO DIFFERENT QUESTIONS ────────────────────────
   *
   * "WHY IS INTERNAL STUFF COSTING A LOT? THAT IS BACKWARDS." — the owner, 17 Sep 2026, on finding
   * that a hire search ran on `anthropic/claude-sonnet-5`.
   *
   * She was right, and the router was not at fault. `sensitivity: "INTERNAL"` means the work is
   * ADDRESSED TO A PARTNER — her own rule, settled: "ITS INTERNAL IF IT GOES TO ME SEQUOIA OR
   * SCOOTER". It had come to be read as "too private to train on", which it never meant. Every
   * training-permitting lane is capped at PUBLIC — correctly, and that cap does not move — so an
   * INTERNAL label made both free reasoning models ineligible and left exactly ONE legal lane in
   * the entire catalogue: the dearest model on the account. One legal choice is not a choice.
   *
   * So the content class is decided here, separately, and it decides ONE thing: whether a route
   * whose terms permit training may serve this run. It is declared — by the work card's own
   * `confidential` flag, or by a named machine — never inferred from the recipient, and it is
   * revoked by any LP or deal-term marker actually present in the text.
   */
  /*
   * WHO HAS COMMITTED (owner ruling, 4 Nov 2026). A committed LP's name is confidential; a prospect's is not. Read
   * from the commitment records on every run, so the moment a prospect commits their name stops leaving. Unreadable
   * records fail closed: nothing is declared public.
   */
  const committed = await committedLps(env, firmScope);
  const namesMasked = input.budgetContext?.namesMaskedFreeRead === true;
  const contentClass: ContentClassVerdict = namesMasked ? { publicModelApproved: true, reason: "names masked for a chief's free read (owner ruling 25 Dec 2026)" } : classifyContent({
    committedLpNames: committed.names,
    committedLpSurnames: committed.surnames ?? [],
    committedLpListReadable: committed.readable,
    declaredPublicModelApproved: input.budgetContext?.publicModelApproved,
    // `confidential` is the legacy spelling of PRIVATE_MODEL_ONLY and is still honoured verbatim.
    declaredPrivateModelOnly: input.budgetContext?.confidential,
    sensitivity: input.sensitivity,
    machineKey: input.routing?.machineId
      ? (MACHINE_REGISTRY.find((m) => m.id === input.routing!.machineId)?.key ?? null)
      : null,
    // EVERY prompt field, the purpose (each adapter's system prompt) and file labels included, not the body alone.
    inputs: promptTexts({
      purpose: input.purpose,
      inputs: input.inputs,
      ...(input.images ? { images: input.images } : {}),
      ...(input.documents ? { documents: input.documents } : {}),
      ...(input.output ? { responseSchema: { name: input.output.name, schema: jsonSchemaOf(input.output) } } : {}),
      ...(input.capabilityRequirement ? { capabilityRequirement: input.capabilityRequirement } : {}),
    }),
  });

  /*
   * THE CALL'S ROW IN THE ONE RULE TABLE (shared/ai/modelOrder.json, read through seatOrder.ts). Decided here, before
   * any lane is ranked, so the privacy limit below and the order further down read the same row.
   */
  const workClass = workClassOf({
    publicModelApproved: contentClass.publicModelApproved,
    confidential: input.budgetContext?.confidential,
    important: input.budgetContext?.important,
    seatFirst: input.budgetContext?.seatFirst,
    interpretation: input.budgetContext?.interpretation,
    kind: input.budgetContext?.kind ?? null,
  });
  // HER BACKUP SWITCH (agy, Codex on her own plans), read once for this call: off unless she turned it on; a failed read is off.
  const backupOn = await backupLanesOn(env);
  // The first_read kind has no free lane, so like the LP row its requests pass the wire door as they are.
  baseRec = { ...baseRec, wireFence: { lpRow: namesMasked || workClass === "LP" || workClass === "FIRST_READ", names: committed.names, maskNames: [...(committed.maskNames ?? committed.names), ...(input.budgetContext?.extraMaskNames ?? [])], surnames: committed.surnames ?? [], readable: committed.readable } };
  if (deps.fenceProbe) {
    deps.fenceProbe.workClass = workClass;
    deps.fenceProbe.committed = committed;
    deps.fenceProbe.revokedBy = contentClass.revokedBy ?? null;
  }
  // The barred call's key lane is also taken out before anything is ranked, so no later path (first read, LP, ladder)
  // can bring it back.
  if (apiBarred) candidates = candidates.filter((p) => p.provider_key !== ANTHROPIC_PROVIDER_KEY);
  /*
   * THE LP ROW'S MASKED PASS RUNS ON FREE LANES ONLY, AND ONLY ON TEXT THE FENCE CLEARED (runAi's wrapper masks it and
   * checks it first). If the masked text still reads as LP data here, nothing runs: fail closed.
   */
  if (input.budgetContext?.lpMaskedPass === true) {
    if (workClass === "LP") {
      return { run: await blocked("EGRESS_BLOCKED", `lp_masked_pass_refused:${contentClass.reason}`) };
    }
    candidates = candidates.filter(maskedPassAdmits);
    if (candidates.length === 0) {
      return { run: await blocked("EGRESS_BLOCKED", "lp_masked_pass_has_no_free_lane:the LP row's masked step runs on the plan's free lanes only, and none is up") };
    }
  }
  /*
   * 4d. PRIVATE CONTENT GOES ONLY WHERE ITS ROW SAYS (owner, 13 Nov 2026: "all private stuff can go through codex i
   * need a backup to claude"). The Codex seat on her ChatGPT plan is the named backup to Claude Code for private work
   * that is not HARD; private hard work stays on Claude Code. A free or training-permitting lane is never a
   * candidate for private content: that is a limit on a route's data use, decided first, and nothing lifts it.
   */
  if (isPrivateWork({ publicModelApproved: contentClass.publicModelApproved, confidential: input.budgetContext?.confidential })) {
    /*
     * AND NO LANE WHOSE TERMS PERMIT TRAINING (5 Nov 2026). The PUBLIC data policy alone is not enough once a
     * declaration has been REVOKED: a PUBLIC-labelled text naming a committed LP or carrying a deal term would
     * otherwise still pass a free lane's PUBLIC egress row. Unknown training terms count as training (0178).
     */
    candidates = candidates.filter((p) => Number((p as unknown as { training_permitted?: number }).training_permitted ?? 0) !== 1);
    // AND NO FREE LANE OF THE PLAN (Workers AI included): the LP row sees free lanes only masked, in runAi's masked pass.
    candidates = candidates.filter((p) => !FREE_WORKER_KEYS.has(p.provider_key));
    candidates = candidates.filter((p) => !isSeat(p.provider_key) || modelRow(workClass, backupOn).seats.includes(p.provider_key));
    if (candidates.length === 0) {
      return { run: await blocked("EGRESS_BLOCKED", "private_content_has_no_lane_it_may_use:private work runs on Claude Code, with the Codex seat as its backup unless it is hard work; no free or training-permitting lane may see it") };
    }
  }

  // 5. Egress check (D9 default-deny): the sensitivity label must be explicitly
  //    allowed for the provider. Restricted labels can never leave.
  /*
   * ONE EXCEPTION, AND IT IS NOT A LOOSENING OF THE GATE — it is the gate finally being asked the
   * question it was always meant to answer.
   *
   * A training-permitting lane's PUBLIC cap is a statement about CONTENT: do not send this route
   * anything private, because its terms let it train on what it receives. Checking that cap against
   * a label that describes the RECIPIENT answered a different question and answered it wrongly in
   * one direction only — a room packet for Sequoia was refused a free model it was perfectly
   * entitled to use.
   *
   * So for a training-permitting provider, and ONLY where the content class says this run carries
   * no LP or deal material, the cap is evaluated against PUBLIC. Every other provider, and every
   * run whose content is not declared safe, is evaluated against the run's own label exactly as
   * before. No cap moved, no label was rewritten, and nothing confidential gained a route: step 4b
   * has already removed every training-permitting lane from a call marked confidential, and
   * `classifyContent` refuses the declaration outright for such a call as well.
   */
  const egressLabelFor = (provider: ProviderRow): string =>
    Number((provider as unknown as { training_permitted?: number }).training_permitted ?? 0) === 1 && contentClass.publicModelApproved
      ? "PUBLIC"
      : input.sensitivity;
  const egressAllowed: ProviderRow[] = [];
  for (const provider of candidates) {
    if (await dataPolicyAllows(env, provider.id, egressLabelFor(provider))) egressAllowed.push(provider);
  }
  if (egressAllowed.length === 0) {
    return { run: await blocked("EGRESS_BLOCKED", `data_policy_denies_label:${input.sensitivity}`) };
  }

  // 6. Model selection from the latest pricing snapshots.
  const capability = input.capabilityRequirement ?? "text-completion";
  const capable = egressAllowed.filter((p) => {
    try {
      return (JSON.parse(p.capabilities_json) as string[]).includes(capability);
    } catch {
      return false;
    }
  });
  /*
   * A PROVIDER THAT CANNOT BE CALLED IS NOT A CANDIDATE — but only where that is knowable.
   *
   * HTTP providers are excluded from this check on purpose. A missing key there produces a run that
   * lands BLOCKED_DEFERRED with an honest reason, and the tests inject a fetch stub precisely so
   * that path stays exercisable; filtering on key presence would quietly change what they cover.
   *
   * Workers AI is different in kind. It is a BINDING: absent means there is no object to call at
   * all, it cannot be stubbed through fetch, and it is the cheapest thing in the catalogue — so it
   * wins every unpinned selection and then fails every one of them. Adding it broke every routing
   * test in exactly that way, which is the same thing that would have happened in any environment
   * where the binding was not granted.
   *
   * So: skipped when unbound, considered when bound. Narrow, and for a reason that does not
   * generalise to the others.
   */
  const bindingAbsent = !workersAiConfigured(env);
  const selectable = bindingAbsent ? capable.filter((p) => p.provider_key !== "workers_ai") : capable;

  const pricing = await latestPricing(env, selectable.map((p) => p.id));
  const options: ModelOption[] = pricing.flatMap((price) => {
    const provider = selectable.find((p) => p.id === price.provider_id);
    return provider ? [{ provider, pricing: price }] : [];
  });
  if (options.length === 0) {
    return { run: await blocked("PREFLIGHT_BLOCKED", "no_active_priced_model") };
  }

  /*
   * A PRICE NOBODY READ MAY NOT DECIDE ANYTHING.
   *
   * `pricing_state` records where a number came from. SOURCED means somebody read it from the
   * vendor and wrote down when. STALE means they did, a while ago. ILLUSTRATIVE and UNKNOWN mean
   * nobody ever did — the P4 seed's own words are "placeholder pricing seeded at P4; no vendor
   * price has been read".
   *
   * Every branch below ranks candidates BY PRICE, cheapest or dearest. Ranking on a number nobody
   * read is how migration 0158 elected a search model for every judgement call in the firm. So a
   * model whose price has never been read is removed from the ranking outright.
   *
   * WHY NOT "treat an unknown price as expensive", the obvious alternative. Because the dearest
   * candidate WINS the 'best available' and judgement branches. Scoring an unread price high would
   * hand exactly those branches — the ones that matter most — to the invented number. It is 0158
   * again with the sign flipped.
   *
   * THIS IS NOT INERT. Every price in this catalogue was ILLUSTRATIVE until migration 0177 read the
   * real ones from OpenRouter's public feed and Cloudflare's published list, so the guard has real
   * teeth today: all five ACTIVE models pass it, `openrouter/auto` (whose price the feed reports as
   * -1, i.e. there isn't one) does not. If a future row arrives priced by guesswork it is inert for
   * selection, whatever the number says.
   *
   * DEGRADES ONLY WHERE REFUSING WOULD BE WORSE: when NOTHING has a read price the ranking falls
   * back to the whole set and the run says so, because a firm whose catalogue is entirely
   * placeholders should get its work done and an explanation an operator can act on, not a blocked
   * run it cannot interpret.
   */
  const priceWasRead = (o: ModelOption): boolean =>
    o.pricing.pricing_state === "SOURCED" || o.pricing.pricing_state === "STALE";
  const READ_PRICE = new Set(options.filter(priceWasRead).map((o) => `${o.provider.id} ${o.pricing.model}`));
  /*
   * Narrow a list to the candidates a COST COMPARISON is allowed to decide between.
   *
   * Applied at each cheapest/dearest reduction and nowhere else, because that is precisely where
   * price decides. A routing policy or a machine pin NAMES a model: that is somebody's decision and
   * it stands whatever the provenance of the price beside it, so pins are ordered from the full
   * ACTIVE set and never pass through here.
   */
  const costRanked = (list: RoutingCandidate[]): RoutingCandidate[] => {
    const read = list.filter((c) => READ_PRICE.has(`${c.providerId} ${c.model}`));
    return read.length > 0 ? read : list;
  };
  const anyReadPrice = READ_PRICE.size > 0;
  const provenanceNote = anyReadPrice
    ? READ_PRICE.size < options.length
      ? " Models whose price has never been read from the vendor took no part in the cost comparison."
      : ""
    : " No candidate carries a price anybody has read from a vendor, so the cost ordering here rests on placeholder numbers and is not evidence of anything.";

  // The per-request fee is part of the price. Search-grounded models charge one — perplexity/sonar
  // is $0.005 a request, which on a short call is several times the token cost — and this system
  // modelled it as zero until migration 0177 added the column.
  const estimateFor = (option: ModelOption): number =>
    option.pricing.request_usd +
    (expectedInputTokens * option.pricing.input_per_mtok_usd + expectedOutputTokens * option.pricing.output_per_mtok_usd) / 1_000_000;

  // ── P16 routing ──
  // Precedence, most specific first: machine model policy → task routing policy →
  // explicit preferred model → cheapest adequate. Every step is recorded in the
  // explanation, so "why this model?" is answerable from stored fact.
  /*
   * A FREE LANE NEVER WINS AN ORDINARY SELECTION, and it took a test suite going quiet to notice
   * why that matters.
   *
   * A free model's price is $0, so the moment the lanes existed they became the cheapest thing in
   * the catalogue and started taking every PUBLIC-labelled call in the firm — including mechanical
   * work that had been going to a paid or platform lane. That is a widening nobody asked for: it
   * moves the DEFAULT destination for public content onto routes whose terms permit training,
   * silently, on the strength of a zero.
   *
   * Free capacity is opt-in, for quality-critical public-facing work, through the free-first path
   * at step 8a — where it is chosen deliberately and said out loud on the run. Everything else
   * keeps going where it went, and mechanical work stays on Workers AI, which is nearly free AND
   * carries no training rights at all.
   */
  /*
   * ── AND A CLAIMABLE LANE NEVER WINS AN ORDINARY SELECTION EITHER, FOR THE SAME REASON ────────
   *
   * The paragraph above is about free lanes and it is exactly the trap the Claude Code lane would
   * otherwise fall into, arriving through a different column. That lane costs $0 too — the
   * subscription is a flat fee already paid — so it is the cheapest thing in the catalogue. What it
   * is NOT is training-permitting: Anthropic's Commercial Terms §B forbid it outright, which is the
   * whole reason the lane may carry private work at all. So the `training_permitted` filter does
   * not catch it, and without this line a zero-cost Anthropic-terms lane would silently win every
   * unpinned selection in the firm — routing everything to the owner's own laptop on the strength
   * of a zero, which is precisely what she asked not to happen.
   *
   * `claimable` names the real property rather than the row: a lane no Worker can dial, served by
   * an agent that takes the run. Such a lane is assembled only by its own eligibility gate at step
   * 8a, where the two labels and the heartbeat decide, and it is said out loud on the run.
   */
  const paidOptions = options.filter(
    (o) => Number(o.provider.training_permitted ?? 0) !== 1 && Number(o.provider.claimable ?? 0) !== 1,
  );
  const everyCandidate: RoutingCandidate[] = paidOptions.map((o) => ({
    providerId: o.provider.id,
    providerKey: o.provider.provider_key,
    model: o.pricing.model,
    estimatedCostUsd: estimateFor(o),
    baseUrl: o.provider.base_url,
  }));

  /*
   * ── OPENROUTER FIRST AND FOREMOST; THE DIRECT LANES ARE FALLBACKS ─────────────────────────────
   *
   * The owner's intended order, and until now it held only because the direct vendors happened to
   * hold no ACTIVE catalogue rows. `directVendorRoute.ts` says so in as many words — "they exist on
   * this path only, and only after the primary has actually failed" — but that was a property of
   * the DATA, and on 17 Sep 2026 production had a `prov_anthropic / claude-sonnet-5` row that could
   * win an ordinary selection. It priced BELOW the OpenRouter lane for the identical model, because
   * it carries no margin, so it did win. It had never completed a run, and it answered "Your credit
   * balance is too low". The card deferred three times in fourteen minutes.
   *
   * A doctrine that depends on nobody adding a row is not a doctrine. So it is enforced here: where
   * the SAME MODEL is reachable both through OpenRouter and through its own vendor, the direct lane
   * is removed from ordinary selection. Nothing is lost — it is rebuilt a few hundred lines below as
   * an OUTAGE fallback, engaging only when OpenRouter actually fails, which is precisely the role
   * the owner described for it.
   *
   * NARROW ON PURPOSE. Only a lane that is a direct peer OF A PRESENT OPENROUTER CANDIDATE is
   * demoted. A vendor serving a model OpenRouter does not carry keeps its ordinary candidacy, so
   * this can never shrink the firm's real choice — it only refuses to let the same model be counted
   * twice at two prices and elected on the cheaper of them.
   */
  const viaOpenRouter = new Map<string, RoutingCandidate>();
  for (const c of everyCandidate) {
    if (c.providerKey !== "openrouter" && c.providerKey !== "openrouter_free") continue;
    const direct = directVendorRouteFor(c.model);
    if (direct) viaOpenRouter.set(`${direct.providerKey} ${direct.model}`, c);
  }
  const demotedDirectLanes = everyCandidate.filter((c) => viaOpenRouter.has(`${c.providerKey} ${c.model}`));
  const allCandidates: RoutingCandidate[] =
    demotedDirectLanes.length > 0 ? everyCandidate.filter((c) => !demotedDirectLanes.includes(c)) : everyCandidate;
  const directLaneNote =
    demotedDirectLanes.length === 0
      ? ""
      : ` ${demotedDirectLanes.map((c) => `${c.providerKey}/${c.model}`).join(", ")} ` +
        `${demotedDirectLanes.length === 1 ? "is the same model" : "are the same models"} OpenRouter already serves for this call, so ` +
        `${demotedDirectLanes.length === 1 ? "it was" : "they were"} not ranked against it on price: OpenRouter leads and a direct vendor lane ` +
        `is reached only when OpenRouter cannot serve.`;

  /*
   * JUDGEMENT WORK DOES NOT GO TO A SEARCH MODEL, and the filter happens here rather than in the
   * caller's if-statement afterwards. Falls back to the whole list when filtering would leave
   * nothing: a firm with only a search model registered should get a worse answer and an
   * explanation on the run, not a refusal it cannot act on.
   */
  const isInterpretation = input.budgetContext?.interpretation === true;
  const isJudgement = isInterpretation || input.budgetContext?.judgement === true;
  /*
   * A CALL THAT EXISTS TO SEARCH MUST REACH A MODEL THAT CAN SEARCH — the mirror image of the rule
   * below it, and the reason it exists is CHEAPO.
   *
   * Eight call sites pin `preferredModel: SEARCH_MODEL` and marked nothing else. CHEAPO ignores a
   * `preferredModel` outright, so switching the firm to CHEAPO would have routed every live search
   * to the cheapest model in the catalogue — a small local model with no web access — which would
   * have answered fluently, from memory, about this morning's market. Marking them `judgement`
   * would have been worse: judgement REMOVES search models on purpose.
   *
   * REFUSES RATHER THAN DEGRADES, and this is the one place in this function that does. Everywhere
   * else a missing capability produces the best available plus an explanation, because a worse
   * answer is still an answer. There is no worse-but-honest version of "what happened today": a
   * model answering from memory produces something indistinguishable from research, and it gets
   * believed.
   */
  if (requiresSearch) {
    const searchCapable = allCandidates.filter((c) => isSearchGrounded(c.model));
    // Blocked only when NEITHER a search-grounded model NOR a search-capable seat exists (seat-only
    // search, review of #216). A seat is a lane that can search only because its answer needs proof.
    // At Free only the $0 search lane (providers/freeSearch.ts) is a search-capable candidate too.
    const freeSearchOffered = behaviour.freeOnly && options.some((o) => o.provider.provider_key === FREE_SEARCH_PROVIDER_KEY);
    if (searchCapable.length === 0 && searchSeatKeys.size === 0 && !freeSearchOffered) {
      return {
        run: await blocked(
          "PREFLIGHT_BLOCKED",
          "no_search_grounded_model_available:this call has to reach the live web and no model that can is available; a confident answer from memory would be worse than none",
        ),
      };
    }
  }
  const notSearch = allCandidates.filter((c) => !isSearchGrounded(c.model));
  const judged: RoutingCandidate[] = requiresSearch
    ? allCandidates.filter((c) => isSearchGrounded(c.model))
    : isJudgement && notSearch.length > 0
      ? notSearch
      : allCandidates;
  const searchExcluded = !requiresSearch && isJudgement && notSearch.length > 0 && notSearch.length < allCandidates.length;

  /*
   * READING AN OWNER'S INSTRUCTION ASKS THE CATALOGUE ABOUT CAPABILITY, NOT PRICE.
   *
   * `judgement` below orders unpinned candidates by cost and takes the dearest, because price is
   * the only quality signal `provider_model` holds. That proxy was good enough until a single
   * pricing row (0158, `perplexity/sonar` at $1/$1) re-elected an unsuitable model for every
   * unpinned call in the firm. Price is configuration; which model reads what a partner meant must
   * not be decided by configuration.
   *
   * `supports_reasoning` is a recorded property of the model rather than of its price, so this
   * filter cannot be moved by a pricing snapshot. Among the models that pass it, price still
   * orders them — a mispriced row can make this dearer, never weaker.
   *
   * DEGRADES RATHER THAN REFUSES, and says so on the run. A firm whose catalogue records no
   * reasoning model at all should get the best it has and an explanation an operator can act on,
   * not a blocked run it cannot interpret.
   */
  let reasoningOnly: RoutingCandidate[] = judged;
  let reasoningFilterApplied = false;
  if (isInterpretation) {
    const rows = await env.WP_OS_DB.prepare(
      "SELECT provider_id, model FROM provider_model WHERE supports_reasoning = 1 AND status <> 'DEPRECATED'",
    ).all<{ provider_id: string; model: string }>();
    const canReason = new Set((rows.results ?? []).map((r) => `${r.provider_id} ${r.model}`));
    const filtered = judged.filter((c) => canReason.has(`${c.providerId} ${c.model}`));
    if (filtered.length > 0) {
      reasoningOnly = filtered;
      reasoningFilterApplied = filtered.length < judged.length;
    }
  }
  /*
   * ── FREE_ONLY: NOTHING PAID, AT ALL — AND THE ONE COLLISION, WHICH FAILS LOUDLY ─────────────
   *
   * At this lever position the head of the run must cost $0. That means the free lanes are eligible
   * to WIN a selection here, which they deliberately are not anywhere else (a $0 price would
   * otherwise make them the cheapest thing in the catalogue and quietly capture every public call
   * in the firm). Here it is not a side effect of a zero; it is the instruction.
   *
   * They arrive already filtered for confidentiality — step 4b removed every training-permitting
   * lane from `options` when the call is marked confidential — and they must clear the SAME
   * adequacy bar the paid head would have cleared. A free model does not get to read a partner's
   * instruction just because it costs nothing.
   *
   * THE COLLISION, AND SHE HAS DECIDED IT: FAIL LOUDLY.
   *
   * Protected work at FREE_ONLY that has no adequate free model STOPS and says so, naming the work
   * and naming the lever. It never quietly takes a weaker model. She understands this can stop her
   * morning brief; that is the intended behaviour, and it is the only honest resolution of two
   * instructions that genuinely conflict — "nothing paid" and "never downgrade this". The
   * alternative, silently using a weaker model, is the failure mode this whole file exists to
   * prevent: the cheap tier once produced "the 30-year U.S. tax at 19 year high" and shipped it as
   * fact, on the page the partners read first.
   */
  let routingCandidates: RoutingCandidate[] = reasoningOnly;
  let freeOnlyNote = "";
  /*
   * ── WHO MAY BE OFFERED A SUBSCRIPTION SEAT (moved up 29 Sep 2026, so FREE_ONLY can see it) ───
   *
   * A seat costs nothing per call, so at "Free only" it is a $0 candidate like any free lane — and
   * for PRIVATE work it is the only one there is, because the free lanes train on what they receive
   * and cannot see it. Asked here, once, and answered from ONE read of the device table; the chain
   * assembly further down reuses the same answer, so the two cannot disagree about whether a seat
   * was awake.
   *
   *   · judgement work only — a seat is a thinking lane, not machinery;
   *   · private content, OR a call the owner named `seatFirst` (public card work, the brief,
   *     University, the market map — see RunAiBudgetContext.seatFirst);
   *   · a picture or deck only to a seat whose claimer PROVED it can read one (0249): an adapter that
   *     dropped an attachment would answer confidently about a file the model never saw;
   *   · not a search call: a local session is not search-grounded, and a call that needs the live
   *     web must not be quietly answered from memory.
   */
  /*
   * A SEARCH CALL MAY LEAD ON A SEAT THAT CAN SEARCH (0246). Before this, a seat was excluded from every
   * search call outright — "a local session is not search-grounded" — which is why Parker's November Room
   * stopped under Free only: the one lane that could search was paid. Codex on her ChatGPT seat searches
   * the live web (`-c web_search=live`) and records every search in its own event stream, so a seat that
   * said it can search, and proves each run did, is a $0 search lane. The paid search model stays behind
   * it as the fallback.
   */
  const searchOnSeat = requiresSearch && searchSeatKeys.size > 0 && !input.images?.length && !input.documents?.length;
  /*
   * HER MODEL ORDER (owner, 26 Oct and 6 Nov 2026; the one table is MODEL_ORDER in shared/ai/seatOrder.ts). Important
   * work — private content, a confidential call, or a call named `important` — leads on Claude Code and never takes a
   * free lane. Routine work (everything else) takes the free lanes first, then Codex, then Claude Code, then stops by name.
   */
  // Kinds 1 and 2 and the LP row lead on the seats and never take an unmasked free lane (modelOrder.json).
  const important = seatLed(workClass);
  /*
   * Claude Code leads for important work AND for the calls she named `seatFirst` earlier (the brief, University, the
   * market map, the Room packet: "work that needs a strong model"). Only important work is barred from free lanes;
   * a named call keeps its old ladder behind the seats.
   */
  const claudeFirst = important || input.budgetContext?.seatFirst === true;
  const seatsEligible =
    searchOnSeat ||
    (isJudgement &&
      !requiresSearch &&
      (!hasFiles || fileSeatKeys.size > 0)) ||
    // At Free only a seat is a $0, full-quality lane for any call that is not a search: it leads, whatever the call's label.
    (freeOnlyLadder && (!hasFiles || fileSeatKeys.size > 0));
  const seatAvailability = orderSeats(!seatsEligible
    ? []
    : requiresSearch
      ? searchSeatAvailability.map((a) =>
          a.available && a.canSearch !== true
            ? { ...a, available: false, reason: `the ${SEAT_REGISTRY[a.seat].displayName} seat is awake but its claimer has not said it can search the web, so it took no part in this search call` }
            : a,
        )
      : hasFiles
        ? searchSeatAvailability.map((a) =>
            a.available && !fileKinds.every((k) => a.canRead?.[k] === true)
              ? { ...a, available: false, reason: `the ${SEAT_REGISTRY[a.seat].displayName} seat is awake but its claimer has not proved it can read ${fileKinds.map((k) => (k === "image" ? "a picture" : "a document")).join(" and ")} on this machine, so it took no part in this call` }
              : a,
          )
        : await allSeatAvailability(env, now), workClass, backupOn);
  const awakeSeatKeys = new Set(seatAvailability.filter((a) => a.available).map((a) => a.seat as string));
  /*
   * IMPORTANT WORK THAT HAS WAITED LONG ENOUGH (owner, 5 Nov 2026). Set below when non-confidential important work
   * falls back to a free lane after waiting for a seat; recorded on the run's routing explanation.
   */
  let seatWaitFallbackNote = "";
  let lpApiLane = false;
  let firstReadApiLane = false;
  if (behaviour.freeOnly) {
    // Private content: LP names of COMMITTED LPs, deal terms, fund figures, or a call marked confidential.
    const privateContent = !contentClass.publicModelApproved || input.budgetContext?.confidential === true;
    // The account's own Workers AI binding is $0 to a call that named `ownBinding` (free within the daily allowance).
    const ownBindingLane = (o: ModelOption): boolean => input.budgetContext?.ownBinding === true && o.provider.provider_key === "workers_ai";
    const zeroCostAdequate = options
      .filter((o) => estimateFor(o) === 0 || ownBindingLane(o))
      // A seat has no credential to configure — the claimer authenticates to US — so "configured"
      // means "awake, not out of usage, and entitled to this run". Every other lane is asked as before.
      .filter((o) =>
        isSeat(o.provider.provider_key)
          ? Number(o.provider.claimable ?? 0) === 1 && awakeSeatKeys.has(o.provider.provider_key)
          : credentialConfigured(env, o.provider.provider_key),
      )
      // The same bar, expressed against `options` because the free lanes are not in `allCandidates`.
      .filter((o) =>
        requiresSearch
          ? // An awake search-capable seat is already the only seat in `awakeSeatKeys` for a search call.
            isSeat(o.provider.provider_key) || isSearchGrounded(o.pricing.model)
          : !(isJudgement && isSearchGrounded(o.pricing.model)),
      )
      // The $0 search lane serves search calls and nothing else.
      .filter((o) => o.provider.provider_key !== FREE_SEARCH_PROVIDER_KEY || requiresSearch)
      .filter((o) => !isInterpretation || o.pricing.supports_reasoning === 1);
    // Important work leads on the seats. Non-confidential SEARCH may also take the $0 search lane at once: it
    // writes only from pages it fetched, each fact with its URL, so it is never a free model answering from memory.
    let freeAdequate = zeroCostAdequate.filter(
      (o) =>
        !important ||
        isSeat(o.provider.provider_key) ||
        ownBindingLane(o) ||
        (requiresSearch && !privateContent && o.provider.provider_key === FREE_SEARCH_PROVIDER_KEY),
    );
    let seatWaitDetail = "";
    /*
     * THE FIRST READ MAY USE WEST PEEK'S OWN CLAUDE API KEY AT FREE ONLY (coordinator's call 10 Dec 2026, logged, under
     * her ask "Wren and Walker turned on with West Peek's own Claude usage"). With no Claude seat free right now, the
     * first_read kind's own claude_api step carries the read: Anthropic direct, West Peek's key only (never seq.taylor's:
     * westPeekKeyOnly below), inside the policy's per-run and daily caps (checked below like any paid run). A free model
     * never gets a first read (her ruling 9 Dec 2026): with no West Peek key it waits for a seat.
     */
    if (freeAdequate.length === 0 && workClass === "FIRST_READ" && !requiresSearch) {
      const api = options
        .filter((o) => o.provider.provider_key === ANTHROPIC_PROVIDER_KEY && credentialConfigured(env, ANTHROPIC_PROVIDER_KEY))
        .filter((o) => !isInterpretation || o.pricing.supports_reasoning === 1);
      if (api.length > 0) {
        freeAdequate = api;
        firstReadApiLane = true;
        seatWaitFallbackNote = ` ${FIRST_READ_API_LANE}: no Claude seat is free for this first read, so West Peek's own Claude API key carries it (never a free model, never seq.taylor's key), inside the per-run and daily caps.`;
      }
    }
    if (freeAdequate.length === 0 && important && !privateContent && workClass !== "FIRST_READ") {
      /*
       * NON-CONFIDENTIAL IMPORTANT WORK DOES NOT WAIT FOR EVER (owner, 5 Nov 2026). With neither seat free it waits
       * at most `max_wait_minutes` of the owner's per-task quality floor (default 2 hours), then the best free model
       * that passes the floor carries it. A floor of SEAT_ONLY keeps it waiting. Confidential work never reaches here.
       */
      const floor = await taskQualityFloor(env, firmScope, input.routing?.taskClass ?? null, input.purpose);
      const maxWait = floor?.max_wait_minutes ?? SEAT_WAIT_DEFAULT_MINUTES;
      const since = await seatWaitStartedAt(env, { workCardId: input.routing?.workCardId ?? null, purpose: input.purpose }, now);
      const waited = since === null ? 0 : Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000));
      if (floor?.min_free_tier === "SEAT_ONLY") {
        seatWaitDetail = ` The owner's quality floor for this task is a seat only, so it keeps waiting.`;
      } else if (waited < maxWait) {
        seatWaitDetail =
          ` It has waited ${waited} of at most ${maxWait} minutes; after that the best free model that passes ` +
          `${floor ? `the owner's quality floor (${floor.min_free_tier})` : "the quality floor"} carries it.`;
      } else {
        const pool = zeroCostAdequate
          .filter((o) => !isSeat(o.provider.provider_key))
          // A JUDGEMENT NEVER FALLS TO AN UNMEASURED FREE LANE BY DEFAULT (13 Nov 2026). With no floor set by the owner,
          // "passes the floor" used to mean any free model: the November and December Room packets were written by
          // one nobody had measured, carrying "read with that in mind". Without her floor, a judgement takes only a
          // free model measured FULL; otherwise it keeps waiting for the seat.
          .filter((o) => freeLaneMeetsFloor(o.pricing.quality_tier, floor?.min_free_tier ?? (isJudgement ? "FULL" : null)))
          .sort((a, b) => qualityRank(b.pricing.quality_tier) - qualityRank(a.pricing.quality_tier));
        if (pool.length === 0) {
          seatWaitDetail = ` It has waited ${waited} minutes, but no free model passes ${floor ? `the owner's quality floor (${floor.min_free_tier})` : "the quality floor"}, so it keeps waiting.`;
        } else {
          freeAdequate = pool;
          seatWaitFallbackNote =
            ` seat_wait_free_fallback: this is important work and neither Mac seat was free; it waited ${waited} minutes ` +
            `(at most ${maxWait}${floor ? `, the owner's quality floor for this task` : `, the default`}), so the best free model that passes ` +
            `${floor ? `the floor (${floor.min_free_tier})` : "the quality floor"} carries it. It carries no committed LP name, deal term or fund figure.`;
        }
      }
    }

    /*
     * LP WORK WITH ITS SEATS SPENT RUNS ON WEST PEEK'S OWN CLAUDE API KEY (coordinator ruling 9 Dec 2026, logged; her ask
     * the same day: "west peek has its own claude usage ... we have credits for them to run"). wc_1d6a2b09 waited 36 hours
     * at Free only because the LP row's seats were out and nothing else may carry LP data. When no seat of the row is
     * free and at least one is out of usage (not merely a Mac asleep), the plan's claude_api step carries it: Anthropic
     * direct (no training on customer content), West Peek's key only (never seq.taylor's), inside the policy's own caps
     * (per run and per day, checked below like any paid run). Never a search call: that lane does not search.
     */
    if (freeAdequate.length === 0 && important && privateContent && !requiresSearch && lpSeatsSpent(seatAvailability)) {
      const api = options
        .filter((o) => o.provider.provider_key === ANTHROPIC_PROVIDER_KEY && credentialConfigured(env, ANTHROPIC_PROVIDER_KEY))
        .filter((o) => !isInterpretation || o.pricing.supports_reasoning === 1);
      if (api.length > 0) {
        freeAdequate = api;
        lpApiLane = true;
        seatWaitFallbackNote = ` ${LP_API_LANE}: this is LP work, no seat of its row is free and one is out of usage, so West Peek's own Claude API key carries it (never a free lane, never seq.taylor's key), inside the per-run and daily caps.`;
      }
    }

    if (freeAdequate.length === 0) {
      // A barred call waits like important work does: a seat wait is what the sweep holds and resumes.
      if (important || apiBarred) {
        const missingProof = orderSeats(searchSeatAvailability, workClass, backupOn)
          .filter((seat) => seat.available && fileKinds.some((kind) => seat.canRead?.[kind] !== true))
          .map((seat) => `The ${SEAT_REGISTRY[seat.seat].displayName} seat is awake but lacks current ${fileKinds.filter((kind) => seat.canRead?.[kind] !== true).join(" and ")} reading proof.`)
          .join(" ");
        const lpWait = missingProof ? `. ${missingProof}` : " and neither seat is free right now.";
        const seatWait = missingProof ? `. ${missingProof}` : ` and no seat ${apiBarred ? "or free lane " : ""}it may use is free right now.`;
        return {
          run: await blocked(
            "PREFLIGHT_BLOCKED",
            privateContent
              ? `${LP_SEAT_WAIT} (the LP row: Claude Code seat, then Codex, then free lanes on masked text only)${lpWait} ` +
                  `Purpose: ${input.purpose}. It goes to the masked free lanes when masking can run, else waits for a seat and tries again by itself.`
              : `${SEAT_WAIT_CODE}:this is ${workClass} work (${modelRow(workClass, backupOn).seats.filter((k) => !apiBarred || k !== ANTHROPIC_PROVIDER_KEY).map((k) => (isSeat(k) ? `${SEAT_REGISTRY[k].displayName} seat` : k)).join(", then ")})${seatWait} ` +
                  `Purpose: ${input.purpose}.${seatWaitDetail} It tries again by itself; nothing is asked of anyone.`,
          ),
        };
      }
      if (isProtected) {
        return {
          run: await blocked(
            "PREFLIGHT_BLOCKED",
            `free_only_cannot_serve_protected_work:this call is marked '${taskKind}' and needs a paid model, ` +
              `and the lever is set to FREE_ONLY. Purpose: ${input.purpose}. No subscription seat is available and no free ` +
              `lane may carry this content, so nothing at $0 could take it. Move the lever to MODERATE to let a paid model run it.`,
          ),
        };
      }
      return {
        run: await blocked(
          "PREFLIGHT_BLOCKED",
          `free_only_no_free_model_available:the lever is set to FREE_ONLY and no free model is available and adequate for this call`,
        ),
      };
    }
    routingCandidates = freeAdequate.map((o) => ({
      providerId: o.provider.id,
      providerKey: o.provider.provider_key,
      model: o.pricing.model,
      // The LP API lane is paid: its own estimate, so the caps below judge the real price.
      estimatedCostUsd: lpApiLane ? estimateFor(o) : 0,
      baseUrl: o.provider.base_url,
    }));
    freeOnlyNote = lpApiLane
      ? ` The lever is set to Free only; this LP work's seats are spent, so West Peek's own Claude API key carries it.`
      : firstReadApiLane
      ? ` The lever is set to Free only; no Claude seat is free for this first read, so West Peek's own Claude API key carries it.`
      : ` The lever is set to Free only, so only models costing nothing were candidates` +
      (isProtected ? `, and this protected call found one — the subscription seats lead at full quality, and a free lane that is weaker than the call wants writes a degraded-quality warning on the deliverable.` : `.`);
  }
  /*
   * SEAT-ONLY SEARCH (review of #216). When no search-grounded model is a candidate — OpenRouter is down or
   * stood down, or no search model is registered — but an awake, search-declared seat is, the seat IS the
   * candidate list. It leads exactly as it does at Free only, and nothing that cannot search is added behind
   * it: a general model answering a search call from memory is the failure this branch exists to prevent.
   */
  if (requiresSearch && routingCandidates.length === 0 && searchSeatKeys.size > 0) {
    routingCandidates = options
      .filter((o) => Number(o.provider.claimable ?? 0) === 1 && awakeSeatKeys.has(o.provider.provider_key))
      .map((o) => ({
        providerId: o.provider.id,
        providerKey: o.provider.provider_key,
        model: o.pricing.model,
        estimatedCostUsd: 0,
        baseUrl: o.provider.base_url,
      }));
    freeOnlyNote += " No search-grounded paid model was a candidate, so a subscription seat that can search the web is the only lane for this call.";
  }
  /*
   * SEAT-ONLY, FOR A `seatFirst` CALL WHOSE PIN IS UNUSABLE (review of #223). OpenRouter disabled, stood down or kill-switched
   * leaves the paid candidate list empty; an awake seat that may carry the call is then the candidate list, exactly as for a
   * search call above, and nothing else is added behind it. With no awake seat the pin's own block already fired.
   */
  if (seatFirstBesidePin && routingCandidates.length === 0 && awakeSeatKeys.size > 0) {
    routingCandidates = options
      .filter((o) => Number(o.provider.claimable ?? 0) === 1 && awakeSeatKeys.has(o.provider.provider_key))
      .map((o) => ({
        providerId: o.provider.id,
        providerKey: o.provider.provider_key,
        model: o.pricing.model,
        estimatedCostUsd: 0,
        baseUrl: o.provider.base_url,
      }));
  }
  /*
   * THE FIRST READ TAKES ONLY ITS OWN CLAUDE API STEP BEHIND THE SEATS (her ruling 9 Dec 2026, "stupid models
   * shouldnt get the first read"; the first_read kind). Only that kind: HIGH_STAKES and HARD_INTERNAL also have no free
   * lane but keep their paid search model and other paid lanes. Whatever else the spend lever would allow (a
   * cheaper paid lane at OpenRouter, a free model) is not a step of that kind, so it is never a candidate: the seats,
   * then West Peek's own Claude API key (info@westpeek, pool "westpeek"), then the run says no lane was free.
   */
  if (!behaviour.freeOnly && workClass === "FIRST_READ" && kindLanes(workClass).some((s) => s.lane === "claude_api")) {
    routingCandidates = routingCandidates.filter((c) => isSeat(c.providerKey) || c.providerKey === ANTHROPIC_PROVIDER_KEY);
  }
  const requiredModel = input.budgetContext?.requireModel;
  let requiredNote = "";
  if (requiredModel) {
    const serving = routingCandidates.filter((c) => c.model === requiredModel);
    if (serving.length === 0) {
      /*
       * FREE ONLY, AND THE CALLER SAID A WEAKER LANE IS BETTER THAN NONE. `routingCandidates` is the
       * free set here (the FREE_ONLY block above replaced it), so leaving it as it is IS the
       * degrade. Anything else — a call that did not say so, or a lever position that admits paid
       * lanes but has none serving this model — still stops with a named reason.
       */
      if (behaviour.freeOnly && input.budgetContext?.degradeAllowed === true && routingCandidates.length > 0) {
        requiredNote =
          ` This call is normally written by ${requiredModel}, but the lever is set to Free only and no free lane serves that model, ` +
          `so it was allowed to run on the best free lane instead. The result is marked as written by a weaker model, and the ` +
          `caller's own verifier still decides whether the reply is good enough to keep.`;
      } else {
        const lever = behaviour.freeOnly ? " The lever is set to FREE_ONLY, which admits no paid lane; move it to MODERATE to let this run." : "";
        return {
          run: await blocked(
            "PREFLIGHT_BLOCKED",
            `required_model_unavailable:this call runs on ${requiredModel} and nothing else, and no enabled, priced lane serves it right now.${lever} Purpose: ${input.purpose}.`,
          ),
        };
      }
    } else {
      routingCandidates = serving;
      requiredNote =
        input.budgetContext?.degradeAllowed === true
          ? ` This call is written by ${requiredModel}; only the subscription seats or a free lane that passes the caller's verifier may stand in front of it, and the result says when one did.`
          : ` This call runs on ${requiredModel} and nothing else, by the owner's decision; no other lane was a candidate and no free lane was assembled.`;
    }
  }
  const interpretationNote = !isInterpretation
    ? ""
    : reasoningFilterApplied
      ? " This call reads what a partner asked for, so only models the catalogue records as able to reason were candidates; price ordered those, it did not choose them."
      : reasoningOnly === judged && judged.length > 0
        ? " This call reads what a partner asked for. The catalogue records no model that can reason and is not search-grounded, so the best available was used and this run is weaker than it should be."
        : " This call reads what a partner asked for, and every available model is recorded as able to reason.";
  const judgementNote =
    (searchExcluded
      ? " This call interprets or drafts, so the search-grounded models were not candidates."
      : isJudgement && notSearch.length === 0
        ? " This call interprets or drafts, but every available model is search-grounded, so one was used anyway."
        : "") + interpretationNote;

  const machinePolicy = input.routing?.machineId
    ? await env.WP_OS_DB.prepare("SELECT * FROM machine_model_policy WHERE machine_id = ?1")
        .bind(input.routing.machineId)
        .first<{ preferred_provider_key: string | null; preferred_model: string | null }>()
    : null;
  const routePolicy = await latestRoutingPolicy(env, input.routing?.taskClass);

  let ordered: RoutingCandidate[] = [];
  let explanation: string;
  if (machinePolicy?.preferred_provider_key && machinePolicy.preferred_model) {
    const pinned = routingCandidates.find(
      (c) => c.providerKey === machinePolicy.preferred_provider_key && c.model === machinePolicy.preferred_model,
    );
    if (pinned) {
      ordered = [pinned];
      explanation = `machine ${input.routing!.machineId} pins ${pinned.providerKey}/${pinned.model}`;
    } else {
      ordered = [];
      explanation = `machine ${input.routing!.machineId} pins ${machinePolicy.preferred_provider_key}/${machinePolicy.preferred_model}, which is not available (disabled, egress-denied, or unpriced)`;
    }
  /*
   * DOES A ROUTING PIN SURVIVE THE MONEY? Exactly one condition, in one place.
   *
   * A pin is somebody's per-task quality decision, and it stands unless the firm is genuinely
   * economising AND this call is not protected. `behaviour.freeFirst` is true at FREE_ONLY and at
   * the CAUTIOUS end of the gradient — the two positions where the owner said paid models are kept
   * for protected work — and `isProtected` is the guarantee that keeps judgement, interpretation
   * and search work out of reach of any of it.
   *
   * This used to read `cost_mode === "CHEAPO" && honours_pins === 0`: two columns, in two different
   * vocabularies, expressing one idea that neither of them named.
   */
  } else if (routePolicy && !(behaviour.freeFirst && !isProtected)) {
    ordered = orderByPolicy(routePolicy, routingCandidates);
    explanation =
      ordered.length > 0
        ? `routing policy '${routePolicy.task_class}' v${routePolicy.version_no}: ${ordered.map((c) => `${c.providerKey}/${c.model}`).join(" → ")}${routePolicy.allow_fallback ? " (fallback allowed)" : " (no fallback)"}`
        : `routing policy '${routePolicy.task_class}' v${routePolicy.version_no} names no available candidate`;
  } else if (routePolicy && isProtected) {
    /*
     * UNREACHABLE BY CONSTRUCTION, AND KEPT AS THE PROOF OF THAT.
     *
     * The branch above already admits every protected call, because `!(freeFirst && !isProtected)`
     * is true whenever `isProtected` is. This exists so that if anybody ever loosens that condition,
     * protected work still lands on its pin rather than falling through to the cheapest-available
     * branch below — the guarantee has a second floor under it rather than resting on one boolean.
     */
    ordered = orderByPolicy(routePolicy, routingCandidates);
    explanation =
      `the firm is economising, but routing policy '${routePolicy.task_class}' v${routePolicy.version_no} stands: ` +
      `this call is marked '${taskKind}' and is not downgradeable by a spend position.${judgementNote}`;
  } else if (routePolicy) {
    /*
     * THE ONE POSTURE THAT OVERRIDES A PIN, and it says so on the record.
     *
     * "Free only" exists because the operator asked for a lever that gets the firm to $0, and a
     * lever that stops at the two things which actually run is not a lever. Both the morning brief
     * and employee work are pinned, so honouring pins meant CHEAPO changed nothing at all.
     *
     * Overriding is stated rather than silent for a specific reason: the brief is pinned BECAUSE
     * the cheap tier once produced "the 30-year U.S. tax at 19 year high" and shipped it as fact.
     * Anyone reading a thin brief later can find this explanation on the run and know why.
     */
    const cheapest = costRanked(routingCandidates).reduce((a, b) => (a.estimatedCostUsd <= b.estimatedCostUsd ? a : b));
    ordered = [cheapest];
    explanation =
      `${behaviour.why} That overrides routing policy '${routePolicy.task_class}' ` +
      `v${routePolicy.version_no} (pinned ${orderByPolicy(routePolicy, routingCandidates)[0]?.model ?? "nothing available"}) ` +
      `for this call, which is marked '${taskKind}' and is therefore not protected. ` +
      `Cheapest available used instead: ${cheapest.providerKey}/${cheapest.model}. Quality on this pinned work is lower by design.${freeOnlyNote}`;
  } else {
    const preferred = input.budgetContext?.preferredModel;
    /*
     * THE EXPENSIVE END OF THE LEVER, and this branch is the whole of it.
     *
     * "Best available" and "Balanced" wrote identical policy rows and therefore behaved identically:
     * unpinned work took the cheapest adequate model under both. A partner who chose to spend more
     * got exactly what the cheap setting gave them, and the page told them they were on Balanced.
     *
     * PRICE IS THE ONLY QUALITY SIGNAL THIS SYSTEM HAS, and that is worth saying rather than
     * dressing up. `provider_model` records a context window and two capability booleans; nothing
     * records "is this model better". So "best available" means "most expensive priced candidate
     * that can do the job", which is a proxy — a good one at current catalogue prices, where the
     * frontier models genuinely are the dear ones, and a proxy that would need revisiting the day
     * a cheap strong model lands. It is not a benchmark and the explanation on the run says so.
     *
     * Only reached when nothing is pinned. A pin is somebody's per-task quality decision and this
     * posture must never be able to make pinned work worse.
     */
    /*
     * WHICH WAY UNPINNED WORK LEANS.
     *
     * Two independent reasons to take the dearest capable model, and they compose rather than
     * override each other:
     *   · she set the lever to OPEN, and the gradient is not tightening (it never tightens at OPEN,
     *     so `cheaperChoices` is false there by construction — the second clause is the belt);
     *   · the call is protected, which reads as "best available" whatever the money says.
     *
     * `isProtected` is on the right of the OR, alone, deliberately: it is sufficient by itself and
     * depends on nothing about spend. That is the guarantee, written as an expression.
     */
    const prefersFrontier = (behaviour.prefersFrontier && !behaviour.cheaperChoices) || isProtected;

    /*
     * ── WHAT THESE MODELS HAVE ACTUALLY DONE, AS OPPOSED TO WHAT THEIR SPECS SAY ────────────────
     *
     * Reached only here, in the unpinned branch, and that scope is deliberate twice over. A machine
     * pin or a routing policy NAMES a model: that is a person's decision and a thin outcome table
     * does not get to overrule it. And this branch is exactly where the failure happened — migration
     * 0158 priced `perplexity/sonar` at $1/$1, which made it the cheapest priced model on the
     * account, and by that single configuration row it became the answer for every unpinned call in
     * the firm. It then refused its own answer three times.
     *
     * Evidence can only REORDER candidates that have already passed every capability and privacy
     * filter. It can never widen the set, and it can never promote a model past one the catalogue
     * says cannot do the job. That constraint is what makes a few hundred runs of history safe to
     * consult at all: the worst a wrong call here can do is pick a differently-adequate model.
     *
     * AND IT USUALLY DOES NOTHING, WHICH IS THE HONEST STATE. A cell needs 20 decided outcomes
     * before it says anything; below that it reports INSUFFICIENT_EVIDENCE, the ordering is
     * returned untouched, and the run says so in as many words rather than implying a judgement
     * nobody has earned. An unproven model is unknown, not good.
     */
    const evidence = await evidenceForTaskKind(env, taskKind);
    const learned = orderByEvidence(costRanked(routingCandidates), evidence, taskKind);
    const learnedNote = learned.note;

    /*
     * A MEASURED FAILURE IS DISQUALIFYING EVEN AT THE EXPENSIVE END. `orderByEvidence` puts POOR
     * cells last, so dropping them here stops "dearest capable" from handing protected work to a
     * model that has demonstrably not done this job — which is the sonar case exactly, since sonar
     * is not cheap once its $0.005 per-request fee is counted.
     */
    const notPoor = learned.applied
      ? learned.ordered.filter((c) => evidence.get(`${c.providerId} ${c.model}`)?.verdict !== "POOR")
      : learned.ordered;
    /*
     * ── A PRICE ON PAPER IS NOT A COST ────────────────────────────────────────────────────────
     *
     * The third instance of one shape, and the reason this line exists rather than a patch for the
     * third case. `perplexity/sonar` won a judging job on price; migration 0158 mispriced a model
     * into "cheapest adequate"; and on 17 Sep 2026 `prov_anthropic / claude-sonnet-5` — a lane with
     * ZERO completed runs, ever — undercut `prov_openrouter / anthropic/claude-sonnet-5`, which had
     * hundreds, because the direct lane carries no OpenRouter margin. It then answered "Your credit
     * balance is too low" and the partner's card deferred.
     *
     * Every one of those is the same mistake: a NUMBER beat a FACT. So the cost comparison is now
     * made on effective cost — a lane in outage back-off cannot serve, so it is infinite; a lane
     * that has never completed anything is unknown, not cheap — and cheaper-on-paper can no longer
     * beat working-in-practice.
     *
     * IT ONLY EVER DEMOTES. Lane health cannot widen the candidate set, cannot promote past the
     * capability or privacy filters, and cannot overrule `orderByEvidence` — it runs AFTER it and
     * preserves its order within each tier. And with no history at all every lane ties, which is
     * exactly today's behaviour: this is how a newly registered model still gets its first run.
     */
    const health = await laneHealth(env);
    const laneRanked = orderByLaneHealth(notPoor.length > 0 ? notPoor : learned.ordered, health, now);
    const rankable = laneRanked.ordered;
    // Both facts about which LANE, rather than which model, so they travel together on the run.
    const laneNote = laneRanked.note + directLaneNote;

    // The cheapest PROVEN model where evidence exists, and the cheapest outright where it does not:
    // `learned.ordered` is already proven-first and price-sorted within each tier.
    /*
     * `rankable` arrives already tiered — proven-first by evidence, then working-before-untried by
     * lane health, price-ordered inside each tier. Taking its head IS "cheapest effective cost", and
     * re-reducing over `estimatedCostUsd` here would throw both tierings away and re-elect the
     * untried lane on its paper price. That reduction is kept for exactly one case: nothing tiered
     * anything, so the head is whatever order the rows arrived in and price must still decide.
     */
    // Nothing left to rank (every lane filtered out above): a named stop, never a crash in the reduce below.
    if (rankable.length === 0) {
      return { run: await blocked("PROVIDER_DISABLED", `no_lane_left_to_rank:every lane was filtered out for this call (privacy, lever, health). Purpose: ${input.purpose}.`) };
    }
    const tiered = learned.applied || laneRanked.applied;
    const cheapest = tiered ? rankable[0]! : rankable.reduce((a, b) => (a.estimatedCostUsd <= b.estimatedCostUsd ? a : b));
    /*
     * The dearest is still the dearest — "best available" is a quality posture and a lane's history
     * does not make it a better model. What lane health DOES remove from this reduction is a lane in
     * back-off, because the dearest lane that cannot answer is not the best available, it is nothing.
     */
    const dearest = rankable.reduce((a, b) => (a.estimatedCostUsd >= b.estimatedCostUsd ? a : b));
    let head: RoutingCandidate;
    // `requiresSearch` joins `isJudgement` here: CHEAPO is a lever for volume, and neither the model
    // that reads a partner's instruction nor the one that has to reach the web is downgradeable by
    // a cost posture.
    /*
     * A CALLER'S `preferredModel` IS HONOURED UNLESS THE FIRM IS ECONOMISING AND THIS CALL IS NOT
     * PROTECTED — and getting this condition wrong is the whole of this morning's near-miss.
     *
     * CHEAPO ignored `preferredModel` outright. Eight call sites pinned the live-search model that
     * way and marked nothing, so flipping the firm to CHEAPO would have sent every live search to a
     * model with no web access, which does not error: it answers fluently, from memory, about this
     * morning's market. Those eight now carry `requiresSearch`, which makes them protected, which
     * makes this condition true for them at every position on the gradient.
     */
    if ((!behaviour.cheaperChoices || isProtected) && preferred) {
      head = routingCandidates.find((c) => c.model === preferred) ?? (prefersFrontier ? dearest : cheapest);
      explanation =
        head.model === preferred
          ? `no routing policy for this task; caller preferred ${preferred}`
          : `no routing policy for this task; preferred model ${preferred} unavailable, fell to ${prefersFrontier ? "the dearest available (spend posture 'best available')" : "cheapest adequate"}`;
      explanation += judgementNote + provenanceNote + learnedNote + laneNote;
    } else if (prefersFrontier) {
      head = dearest;
      explanation =
        (isJudgement
          ? `this call interprets or drafts, so it takes the dearest priced capable model rather than the cheapest: `
          : `spend posture is 'best available', so unpinned work takes the dearest priced capable model rather than the cheapest: `) +
        `${head.providerKey}/${head.model}. Price is the only quality signal ` +
        `in the model registry, so this is a proxy for capability and not a benchmark result.${judgementNote}${provenanceNote}${learnedNote}${laneNote}`;
    } else {
      head = cheapest;
      explanation =
        (behaviour.cheaperChoices
          ? `${behaviour.why} So this unpinned, unprotected call took the cheapest adequate priced model`
          : "no routing policy for this task; cheapest adequate priced model") +
        judgementNote +
        provenanceNote +
        freeOnlyNote +
        learnedNote +
        laneNote;
    }
    // No policy → no fallback. Behaviour is exactly P4's.
    ordered = [head];
  }

  /*
   * A PIN MADE BEFORE THIS RULE EXISTED DOES NOT GET TO HAND AN INSTRUCTION TO A WEAK MODEL.
   *
   * Every branch above orders `routingCandidates`, which for an interpretation already holds only
   * the models the catalogue says can reason. So a machine pin or a routing policy naming nothing
   * in that set lands here with an empty list — and refusing the run would be the wrong answer: a
   * stale pin is not a reason to stop reading what a partner asked for. It falls to the dearest
   * reasoning-capable model instead, and the run records that the pin was not honoured and why, so
   * "which model read my words" stays answerable and the stale pin is visible rather than silent.
   */
  if (ordered.length === 0 && isInterpretation && routingCandidates.length > 0) {
    const fallback = costRanked(routingCandidates).reduce((a, b) => (a.estimatedCostUsd >= b.estimatedCostUsd ? a : b));
    ordered = [fallback];
    explanation =
      `${explanation}. That pin names no model the catalogue records as able to reason, and this call reads what a ` +
      `partner asked for, so it was not honoured: ${fallback.providerKey}/${fallback.model} was used instead.`;
  }

  /*
   * A PIN THAT NAMES A PAID MODEL, AT "FREE ONLY" (29 Sep 2026). The pinned classes (University, the
   * market map, a research packet, an instruction) name Sonnet. With the lever at Free only the
   * candidate set is the $0 lanes, Sonnet is not in it, and the run used to STOP with
   * `routing_no_candidate` — the reading of "nothing paid" that put the owner's whole pinned work
   * behind a paid switch. Her rule for the $0 posture is the opposite: run on the best $0 lane, and
   * say that it did. The candidate set here has already passed every privacy, capability and search
   * filter, so this cannot hand LP or deal material to a lane that trains: private content leaves
   * NO free lane in the set, and the run is stopped further up with a sentence naming the lever.
   * Seats are preferred over free lanes because they do not train, then the free order the chain uses.
   */
  if (ordered.length === 0 && behaviour.freeOnly && routingCandidates.length > 0) {
    // The free-route list. `free_search` is $0 (Gemini unpaid quota + Brave free plan) and serves search calls only.
    const FREE_PREFERENCE = ["claude_code", "codex", "openrouter_free", "google_free", "free_search"];
    const rank = (c: RoutingCandidate): number => {
      const i = FREE_PREFERENCE.indexOf(c.providerKey);
      return i < 0 ? FREE_PREFERENCE.length : i;
    };
    const stand = [...routingCandidates].sort((a, b) => rank(a) - rank(b))[0]!;
    ordered = [stand];
    explanation =
      `${explanation}. The lever is set to Free only, so the pinned model was not available and ${stand.providerKey}/${stand.model} ` +
      `was used instead. This is a weaker lane than the pin, by the owner's rule for the $0 posture, and it is recorded as such.`;
  }

  if (ordered.length === 0) {
    return { run: await blocked("PREFLIGHT_BLOCKED", `routing_no_candidate:${explanation}`) };
  }

  const head = ordered[0]!;
  const selected = options.find((o) => o.provider.id === head.providerId && o.pricing.model === head.model)!;

  const estimate: CostEstimate = {
    ...baseEstimate,
    estimated_cost_usd: estimateFor(selected),
    provider_key: selected.provider.provider_key,
    model: selected.pricing.model,
    input_per_mtok_usd: selected.pricing.input_per_mtok_usd,
    output_per_mtok_usd: selected.pricing.output_per_mtok_usd,
  };

  /*
   * 6b. A VISION RUN MUST REACH A MODEL THAT CAN SEE.
   *
   * The capability filter above works at PROVIDER level, and every model in the registry declares
   * only "text-completion" — there is no concept of vision anywhere in the routing data. So today a
   * run carrying screenshots resolves to whatever the task class pins, and the fact that it happens
   * to be a model with eyes is luck rather than design.
   *
   * The failure that makes this worth blocking rather than warning: a text-only model handed a
   * multimodal message does not error. It ignores the images and answers from the prompt — which
   * for a design review means a fluent, confident, entirely invented critique of a page nobody
   * looked at. That is precisely the failure `look_at` exists to prevent, and it would arrive
   * looking exactly like success.
   *
   * A NAMED LIST, not a heuristic. Guessing from a model string is how a text-only model with
   * "vision" in its name gets through. Anything not on this list is refused, loudly, naming the
   * model — adding a model here is a deliberate act, and the cost of forgetting is a blocked run
   * rather than a fabricated review.
   */
  if (input.documents?.length && !DOCUMENT_CAPABLE_MODELS.has(selected.pricing.model)) {
    // Same reasoning as the vision gate below: a named list, because guessing from a model string
    // is how a model that cannot read a PDF is handed one and answers about nothing.
    return {
      run: await blocked(
        "PREFLIGHT_BLOCKED",
        `model_cannot_read_documents:${selected.pricing.model}`,
        estimate,
        selected.provider.id,
        selected.pricing.model,
      ),
    };
  }

  if (input.images?.length) {
    if (!VISION_CAPABLE_MODELS.has(selected.pricing.model)) {
      return {
        run: await blocked(
          "PREFLIGHT_BLOCKED",
          `model_cannot_see_images:${selected.pricing.model}`,
          estimate,
          selected.provider.id,
          selected.pricing.model,
        ),
      };
    }
  }

  /*
   * 7. Cost preflight: per-run and daily caps, as the owner set them — $0.75 and $2.50.
   *
   * NOTHING LIFTS THESE ANY MORE, and that is a deliberate narrowing. A surge used to raise both to
   * its own budget, which meant one JSON blob could quietly turn a $0.75 per-run cap into a $200
   * one for every call in the firm. These are operational throttles on a SINGLE run and a SINGLE
   * day; the thing a person actually wants to lift when a quarter needs closing is the monthly
   * ceiling, and that is what a `spend_bypass` lifts — one number, named, with an expiry.
   */
  const perRunCap = policy.per_run_cap_usd;
  const dailyCap = policy.daily_cap_usd;
  if (estimate.estimated_cost_usd > perRunCap) {
    return {
      run: await blocked(
        "BUDGET_BLOCKED",
        `per_run_cap_exceeded:${estimate.estimated_cost_usd.toFixed(6)}>${perRunCap}`,
        estimate,
        selected.provider.id,
        selected.pricing.model,
      ),
    };
  }
  const spentToday = await dailySpendUsd(env, firmScope);
  if (spentToday + estimate.estimated_cost_usd > dailyCap) {
    return {
      run: await blocked(
        "BUDGET_BLOCKED",
        `daily_cap_exceeded:${(spentToday + estimate.estimated_cost_usd).toFixed(6)}>${dailyCap}`,
        estimate,
        selected.provider.id,
        selected.pricing.model,
      ),
    };
  }

  /*
   * 7a. The firmwide ceilings the operator set: this month, and ever.
   *
   * "Persist is the operative word... a budget that displays but does not bind is worse than none"
   * — item 23. So the ceiling is read here, before the money moves, from the same function that
   * draws it on the page. No ceiling set means no ceiling applied; nothing is invented.
   *
   * THIS is where a bypass applies, and the only place one does. `checkFirmBudgets` consults
   * `spend_bypass` on the failing path: an unexpired, unrevoked row naming a higher ceiling and the
   * person who granted it lets the run through, and the refusal names the bypass when even that is
   * exceeded. The $75 stop is automatic; stepping over it is a decision with a name on it.
   */
  const firmCeiling = await checkFirmBudgets(env, firmScope, estimate.estimated_cost_usd, now);
  if (!firmCeiling.ok) {
    return {
      run: await blocked("BUDGET_BLOCKED", firmCeiling.reason!, estimate, selected.provider.id, selected.pricing.model),
    };
  }

  // 7b. Scoped budgets (P16): employee / machine / provider / model / category ceilings on top
  //     of the firmwide caps. A run must satisfy EVERY scope it falls inside; the first
  //     violation blocks and is named exactly.
  const scoped = await checkScopedBudgets(
    env,
    {
      employeeId: input.aiEmployeeId ?? null,
      machineId: attribution.machineId,
      providerKey: selected.provider.provider_key,
      model: selected.pricing.model,
      category: attribution.category,
    },
    estimate.estimated_cost_usd,
    firmScope,
    now,
  );
  if (!scoped.ok && scoped.violation) {
    const v = scoped.violation;
    await raiseCostAlert(env, v.scope, v.would_be, "BREACH", now);
    return {
      run: await blocked(
        "BUDGET_BLOCKED",
        `scoped_cap_exceeded:${v.scope.scope_type}:${v.scope.scope_id}:${v.scope.period}:${v.would_be.toFixed(6)}>${v.scope.cap_usd}`,
        estimate,
        selected.provider.id,
        selected.pricing.model,
      ),
    };
  }
  for (const warn of scoped.warnings) {
    await raiseCostAlert(env, warn.scope, warn.would_be, "WARNING", now);
  }

  // 8. External call through the provider's adapter (OpenRouter, Fireworks, or the generic
  //    HTTPS shape). No live credentials exist in any current environment, so a real call
  //    fails closed with `credential_missing:<provider>` — UNPROVEN, CREDENTIAL GATE.
  //    Output is quarantined until a human accepts it.
  /*
   * ── 8a. FREE FRONTIER CAPACITY FIRST, WHERE IT IS SAFE AND ADEQUATE ────────────────────────
   *
   * "i want to be cheapo for everything except the important stuff and with the important stuff u
   * should find a way to use my freemium aspect of the models."
   *
   * The important stuff splits two ways and they pull opposite. Important-because-public-facing —
   * a workshop angle, a room packet, blog help, market research — wants the best model available
   * and is delighted if that model is free. Important-because-confidential — LP names, deal terms —
   * must not go near a free tier at any quality, because free is usually free in exchange for
   * training rights.
   *
   * So the free lanes are tried FIRST for quality-critical work, and the confidentiality filter at
   * step 4b has already removed them from `candidates` when the call is marked confidential. They
   * also carry a PUBLIC-only data policy, so an INTERNAL-labelled run never got here either. Two
   * independent gates, both upstream of this line.
   *
   * WHY THIS IS SAFE ON COST AS WELL. The budget checks above all ran against the PAID head, not
   * against the free lane — "could the firm afford this if the free tier fails?" is the question
   * worth asking, and it is asked before a free run that might have to be repaid is started.
   *
   * WHY QUOTA EXHAUSTION IS VISIBLE RATHER THAN SILENT. A free tier that has run out answers HTTP
   * 429. That is an outage, the paid head is the outage fallback, and every such handover lands in
   * `ai_run_routing` with `fallback_used = 1` and a RATE_LIMITED label, which the Cockpit reads
   * back as `recent_fallbacks`. "We started paying at 11am on the 9th" is a query, not a guess.
   *
   * MECHANICAL WORK DOES NOT COME HERE, and that is deliberate: it is already going to Workers AI
   * at $0.017 per Mtok, which is free capacity that is ALSO safe for INTERNAL content. Sending it
   * through a training-permitting lane to save a fraction of a cent would trade confidentiality
   * for nothing.
   */
  /*
   * ── 8a-i. HER OWN MACHINE FIRST, FOR THE ONE SLICE THAT HAS NOWHERE CHEAP TO GO ─────────────
   *
   * The stack the owner asked both her systems to share:
   *
   *     1. Claude Code on her Mac     $0, frontier   — when it is available
   *     2. Free reasoning lanes       $0
   *     3. Sonnet via OpenRouter      paid           — last resort
   *
   * WHICH WORK COMES HERE, stated rather than defaulted: PRIVATE_MODEL_ONLY WORK, AND NOTHING ELSE.
   *
   * The reasoning is a subtraction. PUBLIC_MODEL_APPROVED work — most of what this firm does — is
   * already answered at $0 by the free reasoning lanes assembled immediately below. Moving it here
   * would not save a penny, and it WOULD spend the interactive capacity the partners use to work.
   * That is a pure loss, and it is the "do not silently route everything" failure in its most
   * tempting form, because the lane looks free from the router's side.
   *
   * What is left is the private slice, and migration 0184 already wrote down that it has no cheap
   * door: every cheap lane in this firm is a FREE lane, free lanes are capped at PUBLIC because
   * their terms permit training, and the one paid non-training alternative is benched behind an
   * unfunded account. So this slice — and only this slice — both saves real money here and is
   * legally allowed to be here, under the same Anthropic Commercial Terms §B prohibition 0184 cites
   * for `claude-haiku-4.5`. It is also where frontier quality earns its keep: the work that may not
   * use a free reasoning model is the work that most wants a strong one.
   *
   * IT IS A CHAIN MEMBER AND NEVER A DEPENDENCY. If the heartbeat is stale the lane is not
   * assembled at all — not skipped later, not waited on, simply never built — so a shut laptop
   * costs this run one indexed read and the paid head leads exactly as it did yesterday. Prove it
   * by deleting every device row: the firm's work is unchanged.
   */
  /*
   * ── THIS CALL MAY NOT BE TRAINED ON ───────────────────────────────────────────────────────
   *
   * One boolean, decided once, carried into every adapter this run builds — the head, each free
   * lane, each policy fallback, each direct-vendor lane, each last resort. Deciding it per adapter
   * is how a chain ends up with a head that refuses training and a fourth fallback that does not,
   * which is the failure the chain exists to avoid rather than one to introduce.
   *
   * `contentClass` decides, not the caller's declaration: `classifyContent` revokes a
   * public-model claim outright when an LP or deal-term marker turns up in the text, so a
   * mislabelled card still ends up here.
   */
  const denyDataCollection = !contentClass.publicModelApproved || input.budgetContext?.confidential === true;
  /*
   * WEST PEEK'S KEY ONLY on a chief's run (Wren, Walker), on every first read, and on every run whose text may not be
   * trained on (LP or deal text, at every spend setting; coordinator ruling 9 Dec 2026): seq.taylor's
   * Anthropic key is never their backup. A credit refusal fails as WEST_PEEK_KEY_REFUSED (a named
   * event below) and the chain moves to the next West Peek lane.
   */
  const westPeekKeyOnly = denyDataCollection || lpApiLane || (input.budgetContext?.kind as string | undefined) === "FIRST_READ" || chiefSessionFor(runInput.aiEmployeeId ?? null) !== null;

  // `seatsEligible` and `seatAvailability` are decided above, before the lever block, so that
  // FREE_ONLY and this chain assembly read the same answer.

  const seatLanes: FallbackOption[] = [];
  let seatNote = "";
  if (seatsEligible) {
    /*
     * ONE READ FOR BOTH SEATS, asked BEFORE anything is parked and before any wait exists. That is
     * the entire difference between a heartbeat and a timeout: absence is answered by a single
     * indexed lookup rather than by ninety seconds of a partner's time, however many seats are away.
     */
    const availability = seatAvailability;
    const awake: string[] = [];
    const away: string[] = [];
    for (const seatState of availability) {
      /*
       * EACH SEAT IS JUDGED ON ITS OWN ROW. Claude Code being asleep must not suppress Codex: they
       * are different subscriptions and different processes, and the day one hangs is exactly the
       * day the other has to carry the work.
       */
      const option = options.find(
        (o) => Number(o.provider.claimable ?? 0) === 1 && o.provider.provider_key === seatState.seat,
      );
      if (!option) continue;
      if (!seatState.available) {
        away.push(seatState.reason);
        continue;
      }
      const candidate: RoutingCandidate = {
        providerId: option.provider.id,
        providerKey: option.provider.provider_key,
        model: option.pricing.model,
        estimatedCostUsd: 0,
        baseUrl: option.provider.base_url,
      };
      seatLanes.push({
        candidate,
        adapter: createSubscriptionSeatAdapter({
          env,
          seat: seatState.seat,
          modelAccess: "PRIVATE_MODEL_ONLY",
          workCardId: input.routing?.workCardId ?? null,
          aiEmployeeId: input.aiEmployeeId ?? null,
          taskClass: input.routing?.taskClass ?? null,
          firmScope,
          needsSearch: requiresSearch,
        }),
        /*
         * ENGAGES ON AN OUTAGE ONLY. The first awake seat leads, and the SECOND one is a genuine
         * fallback behind it — a seat that failed to produce an answer hands on to the other seat
         * before any money is spent, which is the whole reason there are two.
         */
        engageOn: "OUTAGE",
        estimate: {
          ...estimate,
          estimated_cost_usd: 0,
          provider_key: candidate.providerKey,
          model: candidate.model,
          input_per_mtok_usd: 0,
          output_per_mtok_usd: 0,
        },
      });
      awake.push(seatState.reason);
    }
    if (awake.length > 0) {
      // The seats as this call's row has them (her agy and Codex switch included), never a fixed sentence.
      const seatWords = modelRow(workClass, backupOn).seats.map((k) => (isSeat(k) ? SEAT_REGISTRY[k].displayName : k)).join(", then ") +
        (backupOn ? " (her Codex after West Peek's own Claude plan, before its capped API)" : "");
      seatNote = contentClass.publicModelApproved
        ? (important
            ? ` This is important work, so it leads on the subscription seats (${seatWords}) and never on a free lane, `
            : claudeFirst
              ? ` This call was named to lead on the subscription seats (${seatWords}) before any free or paid lane, `
              : ` This is routine work: the free lanes go first where one may carry it, then the seats (${seatWords}), `) +
          `so a seat she already pays for stands in this run at no cost: ${awake.join("; ")}.`
        : ` This call may not use a training-permitting lane, and the subscription seats do not train on what they are ` +
          `sent, so it leads on a seat she already pays for at no cost: ${awake.join("; ")}.`;
      // Said even when it changed nothing, so "why did this cost money" is answerable from the run.
      if (away.length > 0) seatNote += ` The other seat took no part: ${away.join("; ")}.`;
    } else {
      // A silent skip is indistinguishable from a lane that was never wired up — which is how
      // "runs but inert" hides. Named on every run, including the ordinary ones where both sleep.
      seatNote = ` No subscription seat was available, so nothing waited on one: ${away.join("; ")}.`;
    }
  }

  const freeFirstEligible =
    isJudgement &&
    // A call pinned to one model is that model or nothing; see `requireModel`. The one exception is
    // a caller that also said `degradeAllowed` (the brief): a free lane may then stand in front of it.
    (!input.budgetContext?.requireModel || input.budgetContext?.degradeAllowed === true) &&
    /*
     * "OPEN" IS THE SWITCH FOR "I NEED GOOD WORK RIGHT NOW" (29 Sep 2026). A free reasoning model
     * that answers would end the chain before the strong lanes are reached, which is the opposite of
     * what flipping it means. So at OPEN, judgement work skips the free lanes and goes seats → the
     * paid head. Every other position keeps the free lanes where they were.
     */
    !(behaviour.lever === "OPEN" && isProtected) &&
    // Important work never leads on (or falls to) a free lane (owner, 26 Oct 2026; shared/ai/seatOrder.ts).
    !important &&
    /*
     * THE NORMAL CASE, and the owner's instruction is that it should be: "MOST WORK IS INTERNAL AND
     * NOT-CONFIDENTIAL SO CAN USE FREE TRAINING MODELS WITH REASONING AND CLOSE TO $0." A card that
     * carries no LP or deal material leads on a free reasoning lane; the paid head stands behind it
     * as an outage fallback, so quality is not at risk and the bill is.
     */
    contentClass.publicModelApproved &&
    // A free lane cannot reach the web, so a search call is not a candidate for one.
    !requiresSearch &&
    input.budgetContext?.confidential !== true &&
    // Nor can one be trusted with a picture or a deck: the vision and document gates above verified
    // the model the RUN was planned on, and a free substitute has not passed them.
    !input.images?.length &&
    !input.documents?.length;

  const freeLanes: FallbackOption[] = [];
  if (freeFirstEligible) {
    const freeOptions = options
      .filter((o) => Number(o.provider.training_permitted ?? 0) === 1)
      .filter((o) => credentialConfigured(env, o.provider.provider_key))
      // A free lane must clear the SAME bar the paid head cleared. `judged`/`routingCandidates`
      // already encode "not search-grounded" and, for an interpretation, "records supports_reasoning".
      // Reusing that set is what makes "never silently downgrade" structural rather than a promise.
      /*
       * THE SAME BAR THE PAID HEAD CLEARED, stated explicitly because the free lanes are no longer
       * in `routingCandidates` — they are excluded from ordinary ranking so a zero cannot win a
       * selection. Inheriting the bar is what makes "never silently downgrade" structural: a free
       * model that cannot reason does not get to read a partner's instruction just because it costs
       * nothing, and a search-grounded one does not get to judge.
       */
      .filter((o) => !isSearchGrounded(o.pricing.model))
      .filter((o) => !isInterpretation || o.pricing.supports_reasoning === 1);
    /*
     * A DETERMINISTIC ORDER, because both lanes cost $0 and price therefore cannot choose between
     * them — and "whatever the database returned first" is not an order, it is a coin toss that
     * looks stable until it isn't.
     *
     * OpenRouter's :free tier first: it is already connected, needs no second credential, and the
     * model behind it is 550B with a million-token window. Gemini's unpaid quota second. Anything
     * else after, in catalogue order.
     */
    // The order is the class's row in MODEL_ORDER (shared/ai/seatOrder.ts): routine work asks Gemini free first.
    for (const o of orderFreeLanes(freeOptions, workClass, (f) => f.provider.provider_key)) {
      const candidate: RoutingCandidate = {
        providerId: o.provider.id,
        providerKey: o.provider.provider_key,
        model: o.pricing.model,
        estimatedCostUsd: 0,
        baseUrl: o.provider.base_url,
      };
      freeLanes.push({
        candidate,
        adapter: adapterFor(env, candidate, deps.fetchImpl, { denyDataCollection, westPeekKeyOnly }).adapter,
        engageOn: "OUTAGE",
        estimate: {
          ...estimate,
          estimated_cost_usd: 0,
          provider_key: candidate.providerKey,
          model: candidate.model,
          input_per_mtok_usd: o.pricing.input_per_mtok_usd,
          output_per_mtok_usd: o.pricing.output_per_mtok_usd,
        },
      });
    }
  }

  const { adapter } = adapterFor(env, head, deps.fetchImpl, { denyDataCollection, westPeekKeyOnly });
  const allowFallback = routePolicy?.allow_fallback === 1;
  /*
   * ── A FALLBACK THAT IS ACTUALLY THERE ─────────────────────────────────────────────────────
   *
   * Two kinds, and they engage on different things.
   *
   * POLICY FALLBACK (existing): the remaining candidates a routing policy named, used only when
   * that policy sets allow_fallback. Opt-in per task class, engages on ANY failure, unchanged.
   *
   * OUTAGE FALLBACK (new): the same model at its own vendor, when the vendor is one this system
   * holds a key for. Always present, engages ONLY on a provider outage — a dead key, a 403, a 429,
   * a 5xx, a timeout, a model this host no longer serves. It exists because every ACTIVE model in
   * this firm sits behind OpenRouter, so one company having a bad hour stopped the entire firm
   * thinking. The owner already had the keys; nothing was wired to them.
   *
   * IT CANNOT DOWNGRADE QUALITY, by construction rather than by a rule somebody has to maintain.
   * The peer is the IDENTICAL MODEL — `anthropic/claude-sonnet-5` at OpenRouter is
   * `claude-sonnet-5` at Anthropic — so the capability bar, the reasoning filter and the price
   * class are all satisfied automatically. There is no registered "equivalent" to age into
   * something cheaper and weaker. If no direct lane exists for the model, or its vendor has no key,
   * there is NO fallback and the run fails loudly: a worse answer nobody asked for is not a
   * recovery.
   *
   * AND IT CANNOT LEAK DATA SIDEWAYS: the peer's own provider_data_policy must allow this run's
   * sensitivity label, checked here, default-deny, exactly as the primary was.
   */
  const outageFallbacks: FallbackOption[] = [];
  for (const source of ordered) {
    const direct = directVendorRouteFor(source.model);
    if (!direct || (strictPin && direct.providerKey !== pinnedKey)) continue;
    if (!credentialConfigured(env, direct.providerKey)) continue;
    const peerProvider = await env.WP_OS_DB.prepare(
      // THE DIRECT-VENDOR LANE IS THE ONE THAT REFUSED PARKER'S CARD on 17 Sep, so this is the
      // query that most needs to honour a stand-down: without it, "stop using this one" would still
      // let the failover hand the work straight back to the lane she had just switched off.
      `SELECT id, provider_key, enabled, kill_switched, base_url, paused_until FROM provider_registry WHERE provider_key = ?1 AND ${LANE_NOT_STOOD_DOWN_SQL}`,
    )
      .bind(direct.providerKey)
      .first<{ id: string; provider_key: string; enabled: number; kill_switched: number; base_url: string | null }>();
    if (!peerProvider || peerProvider.enabled !== 1 || peerProvider.kill_switched === 1) continue;
    if (!(await dataPolicyAllows(env, peerProvider.id, input.sensitivity))) continue;
    const candidate: RoutingCandidate = {
      providerId: peerProvider.id,
      providerKey: peerProvider.provider_key,
      model: direct.model,
      // The same model, so the same price. No second pricing row to be wrong, and the run's
      // approved cost estimate stays the one the budget gates already passed.
      estimatedCostUsd: source.estimatedCostUsd,
      baseUrl: peerProvider.base_url,
    };
    outageFallbacks.push({
      candidate,
      adapter: adapterFor(env, candidate, deps.fetchImpl, { denyDataCollection, westPeekKeyOnly }).adapter,
      engageOn: "OUTAGE",
      // The same model, so the same rates. Only the provider key differs.
      estimate: { ...estimate, provider_key: candidate.providerKey, model: candidate.model },
    });
  }

  const policyFallbacks: FallbackOption[] = allowFallback
    ? ordered.slice(1).map((c) => ({
        candidate: c,
        adapter: adapterFor(env, c, deps.fetchImpl, { denyDataCollection, westPeekKeyOnly }).adapter,
        engageOn: "ANY" as const,
      }))
    : [];

  /*
   * ── AND THEN ANY OTHER LANE THAT IS ACTUALLY WORKING ──────────────────────────────────────────
   *
   * "fall back to one that is working" — the owner, 17 Sep 2026, and the emphasis is hers. Not
   * merely to the next name on a list.
   *
   * THE GAP THIS CLOSES, CONFIRMED FROM PRODUCTION. Every routing policy in this firm names exactly
   * one candidate, so `policyFallbacks` is empty; the only fallback that existed was the direct
   * vendor peer of the head. When that peer was the unfunded Anthropic account, the chain had
   * nowhere left to go and the run landed BLOCKED_DEFERRED — with other lanes sitting idle, funded,
   * and perfectly able to answer. Retrying the whole card fourteen minutes later found the same
   * dead end twice more.
   *
   * So the chain does not end at the named candidates. Every OTHER adequate lane — already through
   * the capability, reasoning, search and privacy filters, so none of them is a downgrade the
   * caller did not accept — stands behind them, working lanes first, and the run only stops when
   * nothing at all is left.
   *
   * ENGAGES ON OUTAGE ONLY. A request the vendors are right to refuse must not be sprayed across
   * the whole catalogue looking for one that will answer it anyway; that is how a model that
   * silently drops an attachment ends up writing confidently about a file it never saw.
   *
   * CHEAPEST-EFFECTIVE FIRST, not cheapest-on-paper: the same `orderByLaneHealth` the selection
   * used, so the lane that has actually completed work leads even when a never-tried lane prices
   * lower. This is the recovery path — the one place where "it answers at all" outranks everything.
   */
  const alreadyInChain = new Set<string>(
    [head, ...ordered, ...policyFallbacks.map((f) => f.candidate), ...outageFallbacks.map((f) => f.candidate)].map(
      (c) => `${c.providerId} ${c.model}`,
    ),
  );
  const lastResortRanked = orderByLaneHealth(
    routingCandidates
      .filter((c) => !alreadyInChain.has(`${c.providerId} ${c.model}`))
      /*
       * A RECOVERY LANE MUST BE ONE THAT CAN ACTUALLY ANSWER.
       *
       * The primary path deliberately does NOT filter on credential presence — a missing key there
       * produces a run that lands BLOCKED_DEFERRED with an honest reason, and that path is worth
       * keeping exercisable. This path has no such reason: handing the work to a vendor we hold no
       * key for is a certainty of failure, and spending a recovery attempt on a certainty is the
       * same mistake as walking back into a lane that is already cooling.
       *
       * It is also what keeps the change from widening anything in an environment with no keys: no
       * credential, no last resort, and behaviour is exactly what it was.
       */
      // A seat is served through `seatLanes`; offered here it would get the adapter built to refuse.
      .filter((c) => !isSeat(c.providerKey))
      .filter((c) => credentialConfigured(env, c.providerKey)),
    await laneHealth(env),
    now,
  );
  /*
   * CLAUDE, THEN OPENAI, THEN THE REST — for judgement work only (29 Sep 2026). The owner's ladder
   * ends "paid Sonnet, Anthropic direct, OpenAI"; without this the leftover lanes were ordered by
   * health and price alone, which put OpenAI wherever `gpt-5-mini`'s low price happened to fall.
   * Mechanical work keeps the cheapest-first order: a URL check must not fall back to Haiku.
   */
  const lastResortOrdered = isJudgement && !requiresSearch ? orderByVendorFamily(lastResortRanked.ordered) : lastResortRanked.ordered;
  const lastResortFallbacks: FallbackOption[] = lastResortOrdered.map((c) => {
    const option = options.find((o) => o.provider.id === c.providerId && o.pricing.model === c.model);
    return {
      candidate: c,
      adapter: adapterFor(env, c, deps.fetchImpl, { denyDataCollection, westPeekKeyOnly }).adapter,
      engageOn: "OUTAGE" as const,
      // Priced at ITS OWN rates, never the head's. A recovery that bills the partner for the model
      // that failed is a second defect wearing the first one's clothes.
      estimate: option
        ? {
            ...estimate,
            estimated_cost_usd: estimateFor(option),
            provider_key: c.providerKey,
            model: c.model,
            input_per_mtok_usd: option.pricing.input_per_mtok_usd,
            output_per_mtok_usd: option.pricing.output_per_mtok_usd,
          }
        : { ...estimate, provider_key: c.providerKey, model: c.model },
    };
  });

  /*
   * THE PAID HEAD IS THE LAST RESORT WHEN A FREE LANE LEADS, and it is an OUTAGE fallback: a free
   * model that refuses the request on its merits does not get quietly repaid for at frontier
   * prices, while a free tier that has run out (429) does.
   */
  // A head that IS a seat (FREE_ONLY, private work) is already in `seatLanes`; its own adapter is the refusal built
  // for a wiring mistake, and must never be offered as a fallback.
  const headOption: FallbackOption[] = isSeat(head.providerKey) ? [] : [{ candidate: head, adapter, engageOn: "OUTAGE", estimate }];

  /*
   * THE ORDER OF THE WHOLE CHAIN IS ONE RULE: `ladderFor` over MODEL_ORDER (shared/ai/seatOrder.ts).
   * Routine work: the free lanes, then the row's seats (Codex only with her switch on, right after Claude), then whatever the spend lever leaves
   * (nothing at Free only: the run stops with the last lane's named reason). Named and important work: her seats first.
   * A seat lane exists only for a seat that is awake and entitled to this run, so a shut laptop adds no wait. A
   * live-search call or one carrying a file starts at the seats: no free lane can serve it.
   * Behind the lead, each step is a smaller concession than the one after it: the chosen head → the policy's own next
   * choice → THE SAME MODEL at its own vendor → any other adequate lane that is working.
   */
  // A routine SEARCH has a free lane too (the $0 search lane), so it also starts free; only a call carrying a file does not.
  const behindIsFree = behaviour.freeOnly && !hasFiles;
  const tableChain: FallbackOption[] = ladderFor(workClass, {
    free: freeLanes,
    seats: seatLanes.filter((f) => !BACKUP_SEATS.includes(f.candidate.providerKey)),
    backup: seatLanes.filter((f) => BACKUP_SEATS.includes(f.candidate.providerKey)),
    behind: [...headOption, ...policyFallbacks, ...outageFallbacks, ...lastResortFallbacks].filter(
      (f) => !(behindIsFree && MODEL_ORDER[workClass].free === "FIRST" && isSeat(f.candidate.providerKey)),
    ),
    behindIsFree,
  });
  /*
   * AND THE RUN LOG RE-RANKS IT (owner, 13 Nov 2026; `rerankFromLog` in shared/ai/seatOrder.ts). A lane that failed
   * this kind of duty twice running is left out for a day, so the work moves to the next candidate by itself; among
   * the free lanes the one that last completed this kind goes first. No rule here names a model: the table gives the
   * candidates, the log gives the order.
   */
  const freeProviderKeys = new Set(options.filter((o) => Number(o.provider.training_permitted ?? 0) === 1).map((o) => o.provider.provider_key));
  const laneKey = (f: FallbackOption): string => `${f.candidate.providerKey}/${f.candidate.model}`;
  const dutyKind = dutyKindOf(input.purpose);
  // Her three route tiers only: the free lanes and the two seats. A paid lane is governed by the spend lever and its
  // own back-off (laneHealth), not by this rule.
  const tierAttempts = (await dutyKindAttempts(env, firmScope, dutyKind, now)).filter((a) => {
    const providerKey = a.lane.split("/")[0]!;
    return isSeat(providerKey) || freeProviderKeys.has(providerKey);
  });
  const reranked = rerankFromLog(tableChain, laneKey, (f) => freeProviderKeys.has(f.candidate.providerKey), tierAttempts, now, (f) => isSeat(f.candidate.providerKey), input.budgetContext?.partnerRequested === true);
  const chain: FallbackOption[] = reranked.chain;
  const logMoved = chain.length !== tableChain.length || chain.some((f, i) => f !== tableChain[i]);
  if (logMoved) {
    explanation +=
      ` The run log re-ranked the lanes for "${dutyKind}":` +
      (reranked.rested.length ? ` ${reranked.rested.join(", ")} failed this kind of work twice running and ${reranked.rested.length === 1 ? "is" : "are"} left out for a day;` : "") +
      (reranked.behindSeats.length ? ` ${reranked.behindSeats.join(", ")} failed its last two tries at this kind of work, so it stands behind the seats;` : "") +
      (reranked.remembered ? ` ${reranked.remembered} last completed it, so it is tried first among the free lanes.` : "");
  }
  /** What actually runs first. Undefined when the chosen head itself leads: it runs as selected. */
  const first = chain[0];
  const freeFirst = MODEL_ORDER[workClass].free === "FIRST" && behindIsFree;
  const lead = first && first !== headOption[0] && (freeLanes.includes(first) || seatLanes.includes(first) || freeFirst || logMoved) ? first : undefined;
  const fallbacks: FallbackOption[] = lead || (first && first === headOption[0]) ? chain.slice(1) : chain;
  if (outageFallbacks.length > 0) {
    explanation +=
      ` Direct-vendor fallback is available for this call (${outageFallbacks
        .map((f) => `${f.candidate.providerKey}/${f.candidate.model}`)
        .join(", ")}) and engages only if the provider itself fails.`;
  }
  if (lastResortFallbacks.length > 0) {
    explanation +=
      ` Behind those, ${lastResortFallbacks.length} further adequate lane${lastResortFallbacks.length === 1 ? "" : "s"} ` +
      `(${lastResortFallbacks.map((f) => `${f.candidate.providerKey}/${f.candidate.model}`).join(", ")}) ` +
      `stand ready on a provider outage, so this run falls back to one that is working rather than stopping.${lastResortRanked.note}`;
  }
  const attempts: Array<{ provider_key: string; model: string; outcome: string; detail?: string; lane?: string }> = [];

  /*
   * THE LANE IS NAMED WHETHER IT SERVED OR NOT. A run whose explanation mentions her Mac only on
   * the mornings it happens to be awake reads as an intermittent bug rather than as a design, and
   * "why did this cost money today" becomes unanswerable on exactly the days it matters.
   */
  explanation += seatNote + requiredNote;
  // THE KIND, AND EVERY LANE OF IT THE WORKER SKIPS, BY NAME (model plan draft 3).
  explanation += ` model_plan_kind=${workClass}.` + workerSkips(workClass).map((x) => ` Skipped ${x.lane}: ${x.reason}.`).join("");
  if (lead && lead !== seatLanes[0] && seatLanes.length > 0 && MODEL_ORDER[workClass].free === "FIRST") {
    explanation +=
      ` A free lane is tried first for this routine call (${lead.candidate.providerKey}/${lead.candidate.model}); if the free lanes ` +
      `do not answer, the run moves on to the ${seatLanes.map((f) => isSeat(f.candidate.providerKey) ? SEAT_REGISTRY[f.candidate.providerKey].displayName : f.candidate.providerKey).join(" seat, then the ")} seat inside this same run and the handover is recorded.`;
  } else if (seatLanes.length > 0 && lead === seatLanes[0]) {
    const behind = seatLanes.length > 1 ? `the other seat, then ` : "";
    const freeStep = freeLanes.length > 0 ? `the free lanes (${freeLanes.map((f) => f.candidate.model).join(", ")}), then ` : "";
    // A head that is itself a seat (FREE_ONLY, private work) has nothing further to hand on to.
    const tail = isSeat(head.providerKey) ? "whatever else is allowed at this lever position" : `${head.providerKey}/${head.model}`;
    explanation +=
      ` If that seat does not answer within ${Math.round((requiresSearch ? searchAttemptDeadlineMs() : attemptDeadlineMs(estimate.output_tokens)) / 1000)} seconds (this attempt's deadline), or reports a failure or a spent usage limit, the run ` +
      `moves on to ${behind}${freeStep}${tail} inside this same run and the handover is recorded. ` +
      `No seat is asked for the same work twice.`;
  } else if (lead) {
    explanation +=
      ` Free frontier capacity is tried first for this call (${lead.candidate.providerKey}/${lead.candidate.model}); ` +
      `it carries no LP names or deal terms and is labelled ${input.sensitivity}, so a lane whose terms permit training is allowed to serve it. ` +
      `If the free quota is exhausted the run falls through to ${head.providerKey}/${head.model} and the handover is recorded.`;
  }

  explanation += seatWaitFallbackNote;
  const run = await executeRun(
    env,
    {
      ...baseRec,
      providerId: lead ? lead.candidate.providerId : selected.provider.id,
      providerKey: lead ? lead.candidate.providerKey : selected.provider.provider_key,
      model: lead ? lead.candidate.model : selected.pricing.model,
      status: "RUNNING",
      estimate: lead?.estimate ?? estimate,
    },
    lead ? lead.adapter : adapter,
    true,
    fallbacks,
    attempts,
    deps.attemptDeadlineMsForTests,
  );

  await recordAttribution(env, run.id, attribution);
  await recordRouting(env, {
    runId: run.id,
    taskClass: input.routing?.taskClass,
    policyId: routePolicy?.id ?? null,
    selectedProviderKey: attempts.find((a) => a.outcome === "COMPLETED")?.provider_key ?? selected.provider.provider_key,
    /*
     * THE MODEL THAT DID THE WORK, or the one this run SELECTED when nothing did.
     *
     * This read `run.model`, which is the last lane the chain touched — so a run that failed over
     * three times and then gave up recorded its final unsuccessful attempt as the "selected" model,
     * while `selected_provider_key` on the same row recorded the one the router actually chose. Two
     * columns describing the same decision and disagreeing, which is how "which model did this?"
     * becomes unanswerable exactly when a chain has run. The provider key has always resolved it
     * this way; the model now matches it.
     */
    selectedModel: attempts.find((a) => a.outcome === "COMPLETED")?.model ?? selected.pricing.model,
    attempts,
    // FAILED_OVER is an attempt that handed the work on. Counting only "FAILED" missed every
    // successful failover, which is precisely the event the Cockpit needs to be able to show.
    fallbackUsed: attempts.some((a) => a.outcome === "FAILED_OVER"),
    explanation,
  });

  /*
   * THE THIRD OUTCOME: REWORKED.
   *
   * A model that handed the work on did not do the job — something else finished it. That is a
   * weaker signal than a human rejection and it is counted as a weaker one: REWORKED sits in the
   * denominator of the acceptance rate without being a rejection, so a model is neither punished as
   * though a person refused its output nor credited as though it had succeeded.
   *
   * Recorded against the model that FAILED OVER, not against the one that finished. The one that
   * finished gets its own outcome when a human decides about the output, which is the accept path.
   */
  for (const a of attempts.filter((x) => x.outcome === "FAILED_OVER")) {
    const failedOver = options.find((o) => o.provider.provider_key === a.provider_key && o.pricing.model === a.model);
    await recordModelJobOutcome(env, {
      taskKind,
      providerId: failedOver?.provider.id ?? null,
      model: a.model,
      outcome: "REWORKED",
      aiRunId: run.id,
      firmScope,
    });
  }
  return { run };
}

/** The named note when LP work with its seats spent runs on West Peek's own Claude API key (coordinator ruling 9 Dec 2026). */
export const LP_API_LANE = "lp_api_lane";
export const FIRST_READ_API_LANE = "first_read_api_lane";

/** No seat of the row is free, and at least one is out of usage (a spent plan, not a Mac asleep). Empty: false. */
export function lpSeatsSpent(availability: ReadonlyArray<{ available: boolean; exhausted?: boolean }>): boolean {
  return availability.length > 0 && availability.every((a) => !a.available) && availability.some((a) => a.exhausted === true);
}
