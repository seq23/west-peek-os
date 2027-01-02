import { committedLpNamedIn, committedLps } from "../ai/committedLps";
import { stands } from "../../shared/text/wholeSentence";
import { privateMaterialConstraint } from "../../shared/intake/askReading";
import { cardReading } from "./askReading";
import { ccAck, ccAsksIn, isOnlyACc, resolveCc } from "../../shared/work/ccPartners";
import { approvingPartner, yourYesIsEnough } from "../../shared/work/partnerOwnership";
import { firstReadOf, logDecision, PLAN_READER, planReadAgain, propertyNamed, type FirstRead } from "./firstReadDecides";
import { firstReadQuestions, whoGaveIt, type SeatRead } from "./partnerUnderstood";
import { developerDirector, isWorkInstruction } from "./developerDirection";
import type { Env } from "../env";
import { json, type RouteContext } from "../router";
import { appendEvent, eventStatement } from "../events";
import { actorFromIdentity, type Actor } from "./authorize";
import { answerBlock, blockCard, PARTNER_ANSWER_MAX, restoreBlock } from "./blocks";
import { notifyQuietly } from "./notifications";
import { tellPartner } from "./handOff";
import { runAi } from "../ai/runAi";
import { deliver } from "./deliverables";
import { handOver } from "./employeeWork";
import { isWaitingForMac, parkRun, readRun, type SeatRunRow } from "../ai/subscriptionSeats";
import { PARTNERS, PREVIEW_PARTNER, partnerByEmail, type Partner } from "../../shared/registry/partners";
import { sendOrPreview } from "./previewApproval";
import type { SweepCard } from "./workSweep";
import { holdsHost, hostsSentence, pagesHostsOf, partsFor, readWebPropertyAsk, sitesOf, WEB_PROPERTIES, type WebPropertyAsk } from "../../shared/intake/webPropertyChange";
import { loadRegistry, recordRepoFacts, registryEntryFor } from "./webPropertyRegistry";
import { outboundFilesFor } from "./workCardFiles";
import { recordDnsWaits } from "./dnsWaits";
import { DNS_RECHECK_MINUTES, DNS_WAIT_DAYS, HELD_STUCK_STOP, PRIVATE_HELD_STOP, privateHeldWhy, asksNoApprovalYet, missingSecretLine, waitDetail } from "../../shared/work/porterWaits";
import { dueLine } from "../../shared/intake/dueTime";
import type { MissingSecret } from "../../shared/work/localJobs";
import { doneLines } from "../../shared/work/partnerPractices";
import { practicesForCard, recordPartnerConstraints } from "./partnerConstraints";
import { approvedAnswers, askLines, decidedFromAsks, EARLIER_PREVIEW_NOTE_PREFIX, everyAskRecommended, onlyRepliesWeKeep, opensWithApproval, readApprovalReply, readAsks, stripLateThreadPrefix, type ApprovalReading, type Ask } from "../../shared/work/approvalReply";
import { defaultReadReplyIntent, readReplyIntent, type ReplyIntent, type ReplyIntentReader } from "./replyIntent";
import { isReplyToOurs } from "./emailThread";
import { abandonRun, withdrawUntouchedRun } from "../ai/subscriptionSeats";
import { alreadyTold, noteAlreadyTold, recordNotice, routedByFor, SEND_FAILED, threadRootFor, type NoticeKind, noticeMailKind } from "./requestReply";
import { noticeDetail, previewCause, previewSendOnRecord, PREVIEW_FYI_PREFIX, QUIET_PREVIEW, stampPreviewEmailed, shownPreviewHead } from "./previewStamp";
import handSentPreviews from "../../shared/hand-sent-previews.json";
import { isEmailSendEnabled } from "../effects/resendClient";
import { doneReplyLaneFor, isOn, previewAllPartnerEmailsIsOn, rulesFor, ON_OFF_RULE_KEYS, type KindRule } from "./kindRules";
import { attachmentBytes, decodeHeader, readMail } from "../effects/mail";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../auth";
import { strippedSubject } from "../../shared/intake/emailTriggers";
import { etaDay, isFaultOnOurSide, OUR_SIDE_REASONS } from "../../shared/work/blocks";
import { sha256Hex } from "../../shared/tlc/sponsorSheet";
import { isCloudflareEmailEnabled } from "../effects/cloudflareEmailClient";
import { INTAKE_JUDGMENT_STANDARD } from "../../shared/registry/aiEmployeePersonas";
import { defaultGenerateBanterReply, replyToBanter, type BanterReplyGenerator } from "./banterReply";
import { answerQuestionForCard, type QuestionAnswerer, type QuestionAnswerResult } from "./questionRouting";
import {
  CLAUDE_MODEL_ALIASES,
  CLAUDE_SEAT_START,
  LOCAL_JOB_RUN_KIND,
  WEB_PROPERTY_CHANGE_KIND,
  localJobKind,
  readLocalJobReport,
  type ClaudeModelAlias,
  type LocalJobPart,
  type LocalJobPartReport,
  type LocalJobPayload,
  type LocalJobReport,
  type WebPropertyChangePhase,
} from "../../shared/work/localJobs";
import { ITEM_STATE, boundHolds, buildProblems, buildRefusalLine, checkedHolds, heldLabel, partnerWrote, placeholdersInOtherRepos, planProblems, refusalLine, reviewRuling, splitOffItems } from "../../shared/work/everyAsk";
/** The Mac's spend stop, by its tag (`SPEND_STOP` in scripts/duties/web-property-change.mjs; tests/spendStop.test.ts holds them equal; tests/webPropertyChange.test.ts holds the card). */
export const SPEND_STOP = "NAMED STOP [SPEND_NEEDS_THE_OWNER]";

/**
 * A WEB PROPERTY CHANGE, worked by Porter on her Mac (20 Sep 2026, Plan A).
 *
 * ─── WHAT THIS IS ────────────────────────────────────────────────────────────────────────────
 *
 * Scooter or Sequoia emails os@joinwestpeek.com a Drive folder and instructions. The door
 * (`dealIntake.openAssignmentCard`) reads the folder and the property, hands the card to Porter
 * and opens the `web_property_change` row (migration 0219). This file is the RUNNER the sweep
 * hands the card to on every tick — and the runner does no model work itself. It decides which
 * PHASE is next, parks ONE run for the Mac, and reads what the Mac reported.
 *
 * THREE PHASES, EACH A FRESH CLAUDE CODE CONTEXT ON HER MAC:
 *
 *   PLAN   pull the package with the service account, read the target repo's RUNBOOK.md (BLOCK
 *          if absent), write the plan as a Document on the card with decisions split into
 *          DECIDED (structure, CSS, validators, redirects, assets, build wiring — decided and
 *          recorded) and ASK (brand or colourway, copy meaning, legal or regulatory wording,
 *          removing a public claim, image rights, money — asked). The card goes BLOCKED with the
 *          asks, emailed to the REQUESTING partner; either partner may answer them (13 Dec 2026).
 *   BUILD  in a git worktree of the target repo: the change, the repo's own validators green,
 *          screenshots at desktop and 390px, every new external link curled, a PR opened. The
 *          duty script — not the model — reads `gh pr checks` and reports the check state.
 *   LAND   refused unless the card carries a recorded plan approval AND a recorded green check
 *          (`validate:no-land-without-approval` pins this in the Worker and in the script).
 *          `~/bin/land <pr>` merges, watches main, deploys; the DONE email carries the curl proof.
 *
 * ─── THE LEASE ───────────────────────────────────────────────────────────────────────────────
 *
 * `web_property_change.current_run_id` is the run the Mac holds. While it is QUEUED or CLAIMED
 * the runner does nothing but say so — no attempt is spent, no second run is parked, and the
 * general loop never sees the card. The partial unique index in 0219 makes "one live run per
 * card" true at the row even if this code is wrong.
 *
 * ─── APPROVAL THAT RESUMES ───────────────────────────────────────────────────────────────────
 *
 * The block's ANSWER door (`services/blocks.ts`) writes `block_answer` and `block_answered_at`
 * and reopens the card. A partner's EMAIL reply lands on the same door through
 * `emailThread.steerFromReply`. The runner reads the answer time against the plan's filing time
 * and records the approval; nothing here waits on a second reply once the PR is green, because
 * land-on-green is her rule (rule row `land_on_green`, ON).
 *
 * ─── ONE JOB, SEVERAL REPOS (0236, 23 Sep 2026) ──────────────────────────────────────────────
 *
 * Her words: "there is a world where we ask you to fix something on the community site and
 * westpeek live in the same email." The door groups the named sites by repo; two or more repos
 * make ONE card with one `web_property_change_part` row per repo. The parent row keeps what is one
 * per job (the request, the plan and its approval, the preview gate, the force, the lease) and the
 * AGGREGATE of its parts (every PR url, GREEN only when every part is GREEN, every merge), so every
 * gate above reads the job as a whole. ONE Mac run per phase covers every repo — the one-live-run
 * index makes that the only possible shape, and one run is what gives one plan, one approval, one
 * preview email and one landing: PLAN writes a single plan over all the repos; BUILD works each
 * repo in its own worktree and opens one PR each; LAND re-checks every PR live and lands them all
 * or none. A single-repo job has no parts and runs exactly as it always did.
 */

export interface WebPropertyChangeRow {
  work_card_id: string;
  /** 0359. The head commit(s) of the latest build: what the preview email is keyed on. */
  head_sha?: string | null;
  target_repo: string;
  property_host: string | null;
  drive_folder_id: string | null;
  drive_folder_url: string | null;
  ask: string;
  phase: WebPropertyChangePhase | "DONE";
  /** Kept for a card planned before 0231 — its plan is still a filed Document, still openable. */
  plan_deliverable_id: string | null;
  plan_document_id: string | null;
  /** 0231. The plan's own text, on the row — never filed into Documents. Null for a pre-0231 card. */
  plan_text: string | null;
  plan_filed_at: string | null;
  decided_json: string;
  asks_json: string;
  answers_json: string;
  plan_approved_at: string | null;
  plan_approved_by: string | null;
  pr_url: string | null;
  pr_number: number | null;
  branch: string | null;
  check_state: "PENDING" | "GREEN" | "RED" | null;
  check_url: string | null;
  check_green_at: string | null;
  build_proof: string | null;
  /** 0328: what this change is, in the few words the plan or build report gave it; the email subject. */
  change_name?: string | null;
  /** What the BUILD answered of the partner's questions (its `notes` and per-item lines), for his preview email. */
  build_answers?: string | null;
  merge_sha: string | null;
  landed_at: string | null;
  live_proof: string | null;
  current_run_id: string | null;
  run_history_json: string;
  last_report: string | null;
  firm_scope: string;
  created_at: string;
  updated_at: string;
  /** 0220. 0 when the plan would ship placeholders; the change previews first and lands on a second approval. */
  publish_ready: number;
  placeholders_json: string;
  /** 0220. The partner replied "preview" to a ready plan. */
  preview_only: number;
  preview_url: string | null;
  /** 0257. The public pages the PR changed (JSON list of paths); the preview email links each one. */
  changed_pages_json?: string | null;
  preview_emailed_at: string | null;
  /** 0220. The SECOND approval, after the preview email. Either partner's "approved", in his own name (0329). */
  land_approved_at: string | null;
  land_approved_by: string | null;
  /** 0220. The named bypass: either partner's "approved to production" on a not-ready plan. */
  forced_by: string | null;
  forced_at: string | null;
  forced_placeholders_json: string | null;
  /** 0220. The pre-approval phrase in the partner's own request, written at the door only. */
  pre_approved_phrase: string | null;
  force_phrase: string | null;
  /** 0221. The partner's own words, readable — the specification. */
  request_text: string | null;
  /** 0222. When "the site" was inferred: which card it came from, in a sentence for the RECEIVED email. */
  property_assumed_from: string | null;
  /** 0237. The DRIVE_MANIFEST paths the approved plan uses; BUILD fetches exactly these. */
  assets_json: string;
  /** 0240. What a rebuild filled in since the last preview (JSON list), for the next preview email. */
  filled_json?: string | null;
  /** 0244: the partner's words a CHANGES rebuild is for — the run's whole job, and the preview email's "changed since" line. */
  rebuilt_for?: string | null;
  /** 0240. The material set the last BUILD used, and a materials check she asked for. */
  materials_fingerprint?: string | null;
  refresh_requested_at?: string | null;
  refresh_intent?: "PREVIEW" | "PUBLISH" | "CHANGES" | null;
  /** 0240. Option 3 — "publish" with new materials: lands only a build green AFTER it. */
  publish_approved_at?: string | null;
  publish_approved_by?: string | null;
  /** 0253: keys the vault does not hold (JSON list of MissingSecret). Never a value. */
  missing_secrets_json?: string | null;
}

/** 0253: the keys a card still lacks, read back. */
export function missingSecretsOf(row: Pick<WebPropertyChangeRow, "missing_secrets_json">): MissingSecret[] {
  try {
    const v = JSON.parse(row.missing_secrets_json ?? "[]");
    return Array.isArray(v) ? v.filter((m) => m && typeof m === "object" && typeof m.name === "string").map((m) => ({ name: String(m.name), vendor_url: m.vendor_url ?? null, searched: Array.isArray(m.searched) ? m.searched.map(String) : [] })) : [];
  } catch {
    return [];
  }
}

/**
 * What a partner email says while a key is absent (15 Nov 2026): that it is being handled — never the names as a to-do,
 * never a way to send one. The keys themselves go to the developer (`tellDeveloperKeysMissing`).
 */
export function missingSecretsSection(missing: readonly MissingSecret[]): { label: string; bullets: string[] } | null {
  if (!missing.length) return null;
  return { label: "Being set up on our side", bullets: [`${missing.length === 1 ? "One key" : `${missing.length} keys`} the site needs ${missing.length === 1 ? "is" : "are"} not in the vault yet. Adding them is on our side; nothing is needed from you, and never send a key or password by email.`] };
}

/** The missing keys, by name, on the developer's desk: a named stop she sees, deduped per set of names. */
async function tellDeveloperKeysMissing(env: Env, card: WebPropertyChangeCard, missing: readonly MissingSecret[]): Promise<void> {
  if (!missing.length) return;
  const names = missing.map((m) => m.name).sort().join(",");
  await notifyQuietly(env, {
    firmUserId: PREVIEW_PARTNER.firmUserId,
    kind: "PROVIDER_FAILURE",
    severity: "WARNING",
    title: `KEYS_MISSING: ${missing.length} key${missing.length === 1 ? "" : "s"} for "${card.title.slice(0, 80)}"`,
    body: `KEYS_MISSING: ${missing.map((m) => missingSecretLine(m.name, m.vendor_url ?? null, m.searched.join(", ") || null)).join(" · ")}`.slice(0, 1800),
    objectType: "work_card",
    objectId: card.id,
    dedupeKey: `keys_missing:${card.id}:${names}`.slice(0, 200),
    firmScope: card.firm_scope,
  });
}

/** A notice that did not write is written by a later sweep; the dedupe key keeps it to one per set of keys. */
export async function retryKeysMissingNotices(env: Env, now: Date): Promise<void> {
  const rows = (
    await env.WP_OS_DB.prepare(
      `SELECT c.id, c.title, c.firm_scope, w.missing_secrets_json FROM web_property_change w JOIN work_card c ON c.id = w.work_card_id
        WHERE COALESCE(w.missing_secrets_json, '[]') <> '[]' AND c.state <> 'CANCELLED' AND c.updated_at >= ?1`,
    )
      .bind(new Date(now.getTime() - 7 * 86_400_000).toISOString())
      .all<WebPropertyChangeCard & { missing_secrets_json: string }>()
  ).results ?? [];
  for (const row of rows) await tellDeveloperKeysMissing(env, row, missingSecretsOf(row));
}

// A card's files and its missing materials live in one shared module (0237) — every employee's
// runs read them the same way. Re-exported so existing callers and tests are unchanged.
export { attachmentsFor };
export type { RequestAttachment };
import { attachmentsFor, missingFor, recordMissing, type RequestAttachment } from "./requestMaterials";
import { approvalReply, cleanPreviewUrls, currentPreviewLine, pagePathsFrom, withChangedPages, decidedSoFar, decisionResolutionIn, doneNotice, liveUrlsFrom, MATERIALS_ADDED_PHRASE, planNotice, previewNotice, questionNotice, STAGE, stageSubject, stuckNotice, PORTER_IF_SILENT, cardLinkFor, type NoticeEmail } from "../../shared/work/porterNotices";
import type { ActionAsk, ExecEmailInput } from "../../shared/email/execEmail";
import { reAskEmail } from "../../shared/work/blocks";
import { porterContext } from "./porterContext";
import { eachMissingOnce, knownMissing, type MissingMaterial } from "../../shared/work/missingMaterials";
import { pullRead, pullState } from "../effects/githubPullState";

/** The `block_context` of a card whose stop met a landing that is live in part, or that nobody could read. */
const LANDING_UNCLEAR_CONTEXT = JSON.stringify({ wait: "LANDING_UNCLEAR" });

/** The `block_context` of a green PR that waits for a partner's word because land-on-green is switched off. */
const LAND_WORD_CONTEXT = JSON.stringify({ wait: "LAND_WORD" });

/** The `block_context` of a question whose answer could not be emailed: it is tried again until it goes. */
const ANSWER_UNSENT_CONTEXT = JSON.stringify({ wait: "ANSWER_NOT_SENT" });

/** An hour after the first failed try, then doubling, never more than two days apart. */
const answerRetryAt = (now: Date, tried: number) => new Date(now.getTime() + Math.min(48, 2 ** tried) * 3_600_000).toISOString();

/** Resend keeps an idempotency key 24 hours (resend.com/docs/dashboard/emails/idempotency-keys): past this, no resend of an unsure one. */
const UNSURE_RESEND_MS = 23 * 3_600_000;

/**
 * WHICH EMAIL THIS IS, so it is sent at most once per cause (her rule, 21 Sep 2026). PLAN when the
 * plan is filed and waits for approval (cause: its filing time); PREVIEW when the preview waits
 * for the second approval (cause: the green time); QUESTION for any other block (cause: the
 * question's words); DONE once.
 */
export async function noticeFor(env: Env, cardId: string, outcome: "DONE" | "BLOCKED"): Promise<{ kind: NoticeKind; cause: string; approval?: boolean }> {
  if (outcome === "DONE") return { kind: "DONE", cause: "" };
  const row = await readWebPropertyChange(env, cardId);
  const card = await env.WP_OS_DB.prepare("SELECT block_needed, block_reason, block_context FROM work_card WHERE id = ?1").bind(cardId).first<{ block_needed: string | null; block_reason: string | null; block_context: string | null }>();
  // "I could not tell whether it went live" is its own question, never the preview email with its "nothing goes live".
  if (card?.block_context === LANDING_UNCLEAR_CONTEXT) return { kind: "QUESTION", cause: (card.block_needed ?? "").slice(0, 400) };
  // She set this gate herself (land-on-green off), so the ask for her word is an approval, not a reversible question.
  if (card?.block_context === LAND_WORD_CONTEXT) return { kind: "QUESTION", cause: (card.block_needed ?? "").slice(0, 400), approval: true };
  // A FAULT is "I'm stuck", not a question: a lane refused, three attempts spent, stopped part way.
  if (isFaultOnOurSide(card?.block_reason)) {
    return { kind: "STUCK", cause: `block:${card?.block_reason}` };
  }
  const isPlanBlock = /The plan is in this email|NOT PUBLISH-READY/.test(card?.block_needed ?? "");
  if (row?.plan_filed_at && !row.plan_approved_at && isPlanBlock) return { kind: "PLAN", cause: row.plan_filed_at };
  if (row?.pr_url && row.check_state === "GREEN" && needsPreview(row) && !row.land_approved_at && !row.forced_by) return { kind: "PREVIEW", cause: previewCause(row) };
  return { kind: "QUESTION", cause: (card?.block_needed ?? "").slice(0, 400) };
}

/**
 * IS THIS CARD ONLY WAITING ON A PARTNER WHO ALREADY HOLDS THE PREVIEW EMAIL (25 Dec 2026)? Returns the address that was
 * asked, or null. True only when the block is the preview's own wait (or the partner's "stop" to it) and the email for
 * this preview left: sent for this build, or kept back on purpose because they hold an earlier one (`QUIET_PREVIEW`,
 * `holdPartnerMail`). A send that failed asked nobody, so it is never a normal wait.
 */
export async function previewAskStands(env: Env, cardId: string): Promise<string | null> {
  const card = await env.WP_OS_DB.prepare("SELECT kind, state, block_reason, block_needed FROM work_card WHERE id = ?1").bind(cardId)
    .first<{ kind: string | null; state: string; block_reason: string | null; block_needed: string | null }>();
  if (card?.kind !== WEB_PROPERTY_CHANGE_KIND || card.state !== "BLOCKED" || card.block_reason !== "a_question_for_you") return null;
  if (!/PREVIEW READY|your word on the preview|your word to carry on/.test(card.block_needed ?? "")) return null;
  const notice = await noticeFor(env, cardId, "BLOCKED");
  if (notice.kind !== "PREVIEW") return null;
  const row = await readWebPropertyChange(env, cardId);
  return previewSendOnRecord(env, cardId, notice.cause, row?.check_green_at ?? null);
}

/** A preview a person sent by hand is on no send record; the file says so, and it covers builds up to that moment. */
export function previewSentByHand(cardId: string, greenAt: string | null): boolean {
  return handSentPreviews.sent.some((s) => s.card_id === cardId && (!greenAt || Date.parse(s.sent_at) >= Date.parse(greenAt)));
}

/** Longer than the send that follows a green build: younger than this, the first email may still be on its way. */
const PREVIEW_SEND_GRACE_MS = 10 * 60_000;

/**
 * A PREVIEW THAT NEVER LEFT IS SENT, NOT ONLY REPORTED (26 Dec 2026). Before the stopped card is handed to a chief: it
 * waits on a partner's preview word and NO send is on record for its build, so send the ordinary preview email once. It
 * goes the first-send way (same cause, same hold rules), so a failed send stays "not told" and a held one stays held.
 * Nothing is sent when a person sent it by hand, or unless every pull request reads OPEN (unread is not open).
 * Null: there was nothing to send. `wait`: too soon to say the first send never left, so hand the card to nobody yet.
 */
export async function resendMissingPreview(env: Env, cardId: string, now: Date): Promise<{ sent: boolean; reason: string; wait?: boolean } | null> {
  const card = await env.WP_OS_DB.prepare(
    `SELECT id, title, firm_scope, requested_by_email, preview_first, preview_owner_id, assigned_from_card_id, block_needed
       FROM work_card WHERE id = ?1 AND kind = ?2 AND state = 'BLOCKED' AND held_at IS NULL AND block_reason = 'a_question_for_you'`,
  ).bind(cardId, WEB_PROPERTY_CHANGE_KIND).first<Parameters<typeof tellRequester>[1] & { block_needed: string | null }>();
  if (!card || !/PREVIEW READY|your word on the preview|your word to carry on/.test(card.block_needed ?? "")) return null;
  const notice = await noticeFor(env, cardId, "BLOCKED");
  if (notice.kind !== "PREVIEW") return null;
  const row = await readWebPropertyChange(env, cardId);
  if (!row?.pr_url) return null;
  if (await previewSendOnRecord(env, cardId, notice.cause, row.check_green_at)) return null;
  if (previewSentByHand(cardId, row.check_green_at)) return null;
  if (row.check_green_at && now.getTime() - Date.parse(row.check_green_at) < PREVIEW_SEND_GRACE_MS) return { sent: false, reason: "the first send may still be on its way", wait: true };
  const parts = await readParts(env, cardId);
  const urls = parts.length ? parts.map((p) => p.pr_url).filter((u): u is string => Boolean(u)) : [row.pr_url];
  const states = await Promise.all(urls.map((u) => pullState(env.WP_OS_RUNNER_DISPATCH_TOKEN, u)));
  if (!states.length || states.some((s) => s !== "OPEN")) return null;
  const email = await porterNoticeEmail(env, cardId, "PREVIEW", "");
  return email ? tellRequester(env, card, notice, email) : null;
}

/**
 * THE PARTNER A CHIEF'S TURN MUST NOT ASK AGAIN, or null. The sweep's newest hand-off to this turn says whether the card
 * was a partner's preview wait (`partner_wait`). It holds while that email stands unanswered and once it is answered
 * (the card moved on); it ends when the card has since stopped on something else, which the chief may well write about.
 */
export async function partnerAlreadyAsked(env: Env, chiefCardId: string): Promise<string | null> {
  const row = await env.WP_OS_DB.prepare(
    `SELECT e.object_id AS card, json_extract(e.payload_json, '$.partner_wait') AS asked, c.state FROM event_record e JOIN work_card c ON c.id = e.object_id
      WHERE e.event_type = 'work_card.stuck_chief_handed' AND e.object_type = 'work_card' AND json_extract(e.payload_json, '$.chief_card') = ?1
      ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1`,
  ).bind(chiefCardId).first<{ card: string; asked: string | null; state: string }>();
  if (!row?.asked) return null;
  return row.state === "BLOCKED" ? previewAskStands(env, row.card) : row.asked;
}

/** The preview hand-off this turn watches, including the state that can prove its wait has ended. */
export async function watchedPreviewCard(env: Env, chiefCardId: string) {
  return env.WP_OS_DB.prepare(
    `SELECT c.id, c.title, c.state, c.block_reason, json_extract(e.payload_json, '$.partner_wait') AS asked
       FROM event_record e JOIN work_card c ON c.id = e.object_id
      WHERE e.event_type = 'work_card.stuck_chief_handed' AND e.object_type = 'work_card' AND json_extract(e.payload_json, '$.chief_card') = ?1
        AND json_extract(e.payload_json, '$.partner_wait') IS NOT NULL
      ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1`,
  ).bind(chiefCardId).first<{ id: string; title: string; asked: string; state: string; block_reason: string | null }>();
}

/** One short email through the lane, recorded as a notice; never twice for the same cause. */
/**
 * A STAGED DEVELOPER REBUILD NEVER MAILS THE PARTNER (owner, 14 Nov 2026: no email to Scooter about the
 * dashboard error). While the job's current rebuild is the developer's, staged because he holds a preview
 * (#405), nothing about it reaches him: a failed build, a review stop, a retry cap, a reminder. Each such
 * notice is held, recorded on the ledger unsent, and put on the card and the event spine for the developer's
 * tail. Only a deliberate resend of the preview (a person pressed it) still goes. His own change requests
 * are never staged, so they keep every email as before. Returns why it is held, or null.
 */
export async function partnerMailHeld(env: Env, cardId: string, notice: { kind: NoticeKind; cause: string } | null | undefined): Promise<string | null> {
  if (notice?.kind === "PREVIEW" && notice.cause.startsWith("resend:")) return null;
  // Landed by hand: the job is live and closed, so there is no staged rebuild left to keep quiet about.
  if (notice?.kind === "DONE" && notice.cause.startsWith(LANDED_BY_HAND)) return null;
  const row = await readWebPropertyChange(env, cardId);
  if (!row || !(row.branch?.endsWith(STAGE_SUFFIX) || row.refresh_intent === "CHANGES")) return null;
  const why = await rebuildWords(env, cardId, row).catch(() => null);
  // Fails closed: an unreadable record on a staged branch holds the mail rather than risk it.
  if (!why) return row.branch?.endsWith(STAGE_SUFFIX) ? "a staged rebuild whose record could not be read" : null;
  return why.developer && why.partnerHoldsPreview ? "the developer's staged rebuild: its outcomes go to the developer tail, never the partner" : null;
}

/** Hold one notice from the partner (see `partnerMailHeld`): on the ledger unsent, on the card, and on the event spine for the tail. */
export async function holdPartnerMail(env: Env, card: { id: string; firm_scope: string; requested_by_email?: string | null }, notice: { kind: NoticeKind; cause: string }, reason: string, what: string): Promise<{ sent: false; reason: string }> {
  const to = (card.requested_by_email ?? "").trim().toLowerCase();
  await recordNotice(env, { cardId: card.id, kind: notice.kind, cause: notice.cause, to, messageId: null, sent: false, detail: `held from the partner: ${reason}`, firmScope: card.firm_scope });
  await appendFinding(env, card.id, `Not emailed to ${to || "the partner"} (${notice.kind.toLowerCase()}): ${reason}. For the developer tail: ${what.slice(0, 400)}`);
  await appendEvent(env, { eventType: "web_property_change.partner_mail_held", actorType: "system", actorId: "web_property_change", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { kind: notice.kind, cause: notice.cause, to, reason, what: what.slice(0, 1000) } });
  return { sent: false, reason: `held from the partner: ${reason}` };
}

async function tellRequester(
  env: Env,
  card: Pick<WebPropertyChangeCard, "id" | "title" | "firm_scope" | "requested_by_email" | "preview_first" | "preview_owner_id"> & { assigned_from_card_id?: string | null },
  notice: { kind: NoticeKind; cause: string },
  email: { what: string; tldr: string; tldrBullets?: string[]; sections: Array<{ label: string; bullets: string[] }>; details?: string | null; ask?: ActionAsk | null },
  /** An earlier note's thread token, so this lands in the partner's same conversation. */
  replyOnThread: string | null = null,
): Promise<{ sent: boolean; reason: string; failed?: boolean }> {
  const to = (card.requested_by_email ?? "").trim().toLowerCase();
  const partner = to ? partnerByEmail(to) : null;
  if (!partner) return { sent: false, reason: "the card was not asked for by a partner's email" };
  if (await alreadyTold(env, card.id, notice.kind, notice.cause)) {
    await noteAlreadyTold(env, card, notice);
    return { sent: false, reason: `${notice.kind} already sent for this cause` };
  }
  const held = await partnerMailHeld(env, card.id, notice);
  if (held) return holdPartnerMail(env, card, notice, held, `${email.what}: ${email.tldr}`);
  /*
   * HER RULE, READ IN ONE PLACE (0223, 22 Sep 2026). A DONE reply takes the preview lane when
   * `done_reply_preview_first` is on, whatever the card's own tick says; everything else — RECEIVED,
   * PLAN, PREVIEW, QUESTION, STUCK — carries the card's tick exactly as before. `doneReplyLaneFor`
   * is the only reader, and `services/requestReply.ts` asks the same function.
   */
  const lane = await doneReplyLaneFor(env, { kind: WEB_PROPERTY_CHANGE_KIND, preview_first: card.preview_first, preview_owner_id: card.preview_owner_id }, notice);
  /*
   * HER TWO RULES, ON EVERY NOTICE PORTER SENDS (22 Sep 2026).
   *
   * WHO ROUTED IT — `routedByFor` reads `assigned_from_card_id`, so when Walker or Wren handed the
   * change to Porter the footer says so ("Walker routed this to me; the work is mine."). No
   * hand-off and it returns null, and the footer is byte-identical to what it was before.
   *
   * ONE CONVERSATION — every notice about this card lands under the first one sent about it, rather
   * than each minting a thread of its own. Before this, only RECEIVED could be handed a token by
   * its caller; PLAN, QUESTION, STUCK and DONE each started a new conversation in the partner's
   * inbox about the same request. An explicit token from the caller still wins, because that is the
   * inbound path naming the partner's own message.
   */
  const routedBy = await routedByFor(env, card.assigned_from_card_id, PORTER_NAME);
  const ctx = await porterContext(env, card.id);
  const onThread = replyOnThread ?? (await threadRootFor(env, card.id));
  /*
   * 0253: THE FILES THE JOB MADE ride on DONE and PREVIEW — attached when the set fits the 10 MB cap,
   * listed by name either way — and THE KEYS STILL MISSING ride on EVERY notice until they arrive,
   * each with where to get one and the exact email that sends it. Both read from the card, never
   * from the model's words.
   */
  const files = notice.kind === "DONE" || notice.kind === "PREVIEW" ? await outboundFilesFor(env, card.id) : { attachments: [], section: null };
  const keysRow = await readWebPropertyChange(env, card.id);
  const keys = missingSecretsSection(keysRow ? missingSecretsOf(keysRow) : []);
  let out: { sent: boolean; previewed?: boolean; approvalId?: string; reason: string; threadToken?: string | null };
  try {
    out = await sendOrPreview(env, {
      kind: noticeMailKind(notice, "BLOCKED"),
      to,
      // THE LATEST PREVIEW ON EVERY EMAIL (owner, 23 Sep 2026), once one exists — read in one place.
      email: { employee: PORTER_NAME, ...email, sections: [...email.sections, ...(files.section ? [files.section] : []), ...(keys ? [keys] : []), ...(ctx?.previewLine && !email.sections.some((s) => /preview/i.test(s.label)) ? [{ label: "Current preview", bullets: [ctx.previewLine] }] : [])], details: email.details ?? null, routedBy },
      ...(files.attachments.length ? { attachments: files.attachments } : {}),
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      cardKind: WEB_PROPERTY_CHANGE_KIND,
      workCardId: card.id,
      cardAsked: lane.cardAsked,
      becauseOfRule: lane.becauseOfRule,
      tickedByFirmUserId: lane.tickedByFirmUserId,
      requestedByEmail: to,
      what: card.title,
      replyOnThread: onThread,
      // 0239: DONE and PREVIEW copy the partners the requester asked to cc; nothing else does.
      finished: notice.kind === "DONE" || notice.kind === "PREVIEW",
    });
  } catch (err) {
    out = { sent: false, previewed: false, reason: err instanceof Error ? err.message : String(err) };
  }
  // Refused by the mail service with sending switched on: marked, so the next go sends it and it never counts as told.
  const failed = !out.sent && !out.previewed && isEmailSendEnabled(env);
  await recordNotice(env, { cardId: card.id, kind: notice.kind, cause: notice.cause, to, messageId: out.threadToken ?? null, sent: out.sent, detail: failed ? `${SEND_FAILED}${out.reason}` : noticeDetail(out), firmScope: card.firm_scope });
  if (notice.kind === "PREVIEW") await stampPreviewEmailed(env, card.id);
  return { sent: out.sent, reason: out.reason, failed };
}

/**
 * A BLOCK REMINDER REACHES AN EMAILED REQUESTER BY EMAIL (9 Oct 2026). `resurfaceStaleBlocks` rings
 * the in-app notice centre only; a partner who asked by email (Scooter works by email alone) never
 * saw "Still waiting on you". The sweep hands each rung row here, and the same Porter notice the
 * block first sent (PREVIEW, PLAN, QUESTION, STUCK) goes again on the card's thread, headed by how
 * long it has waited. Cause `nag:<n>@<blocked_at>` (reAskCause) makes it once per ring of THIS block. Null composer (not a web property
 * change card) → nothing sent here; the in-app notice stands either way.
 */
/**
 * D8 (24 Dec 2026): A REMINDER NEVER ASKS ABOUT A PULL REQUEST THAT IS NO LONGER OPEN. Read before every re-ask of a
 * preview wait. Closed without merging: the card goes back to the build, which opens a fresh one. Merged: nothing is
 * left to approve, so its chief of staff re-checks it. Unreadable: nobody is asked this time, and the next re-ask looks
 * again (unknown is never "still open").
 */
export async function previewWaitStillStands(
  env: Env,
  row: { id: string; block_reason?: string | null },
  now: Date,
): Promise<{ ask: true } | { ask: false; released: boolean; reason: string }> {
  if (row.block_reason !== "a_question_for_you") return { ask: true };
  const change = await readWebPropertyChange(env, row.id);
  if (!change || change.phase !== "BUILD" || change.check_state !== "GREEN" || !change.pr_url || change.land_approved_at) return { ask: true };
  const parts = await readParts(env, row.id);
  const urls = parts.length ? parts.map((p) => p.pr_url).filter((u): u is string => Boolean(u)) : [change.pr_url];
  const states = await Promise.all(urls.map((u) => pullState(env.WP_OS_RUNNER_DISPATCH_TOKEN, u)));
  if (states.includes("UNREAD")) return { ask: false, released: false, reason: "the pull request could not be read" };
  const closed = states.includes("CLOSED");
  const merged = states.includes("MERGED");
  if (!closed && states.includes("OPEN")) return { ask: true };
  const card = await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1 AND state = 'BLOCKED' AND held_at IS NULL").bind(row.id).first<SweepCard>();
  if (!card) return { ask: false, released: false, reason: "the card is no longer waiting" };
  if (merged) {
    const reason = "the pull request is already merged, so there is nothing left to approve";
    const onGitHub = await mergedOnGitHub(env, change, parts);
    // Their yes is on the record now: the sweep finishes the card (`releaseMergedLandings`), and no person is asked.
    if (onGitHub && !recordCanTakeMerge(change) && (await recordYesFromChiefsLand(env, row.id, change, parts))) return { ask: false, released: false, reason };
    const { handStuckToChief } = await import("./workSweep");
    await handStuckToChief(env, card, { employee: "Porter", why: reason, detail: `${urls.join(" ")}: ${reason}. No reminder was sent. Nothing closes this by itself: once the change is read on the live site, the developer closes it (scripts/ops/developer-close.mjs).`, refusal: null }, now);
    return { ask: false, released: false, reason };
  }
  const reason = "the pull request was closed without merging";
  const at = now.toISOString();
  await env.WP_OS_DB.batch([
    env.WP_OS_DB.prepare("UPDATE web_property_change SET check_state = NULL, check_green_at = NULL, preview_url = NULL WHERE work_card_id = ?1").bind(row.id),
    env.WP_OS_DB.prepare("UPDATE web_property_change_part SET check_state = NULL WHERE work_card_id = ?1").bind(row.id),
    env.WP_OS_DB.prepare(
      `UPDATE work_card SET state = 'OPEN', work_attempts = 0, work_steps = 0, lease_until = NULL, waiting_until = NULL, waiting_for = NULL,
              next_action = ?2, block_answer = ?3, block_answered_by = 'work_sweep', block_answered_at = ?4, block_nag_at = NULL, updated_at = ?4
        WHERE id = ?1 AND state = 'BLOCKED' AND held_at IS NULL`,
    ).bind(row.id, `Back in the queue: ${reason}, so it is being built again.`, `AUTO-RETRY: ${reason}`, at),
  ]);
  await appendEvent(env, { eventType: "work_card.auto_released", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: row.id, firmScope: card.firm_scope, payload: { reason, pull_requests: urls } });
  return { ask: false, released: true, reason };
}

export async function remindRequesterByEmail(
  env: Env,
  row: { id: string; title?: string | null; block_needed: string | null; block_nags: number; blocked_at: string | null; block_reason?: string | null },
  now: Date,
): Promise<{ sent: boolean; reason: string; failed: boolean }> {
  const card = await env.WP_OS_DB.prepare("SELECT id, title, kind, firm_scope, requested_by_email, preview_first, preview_owner_id, assigned_from_card_id, created_at FROM work_card WHERE id = ?1")
    .bind(row.id)
    .first<WebPropertyChangeCard & { kind: string | null }>();
  if (!card) return { sent: false, reason: "no such card", failed: false };
  const nag = (row.block_nags ?? 0) + 1;
  const days = row.blocked_at ? Math.max(1, Math.round((now.getTime() - Date.parse(row.blocked_at)) / 86_400_000)) : 1;
  const { nagAt } = await import("./blocks");
  const nextOn = nagAt(now, row.block_reason ?? null, nag);
  // Porter's thread: every other employee's card is re-asked through the shared sender (blocks.ts, reAsk).
  if (card.kind !== WEB_PROPERTY_CHANGE_KIND) return { sent: false, reason: "not a web property change card", failed: false };
  const { kind } = await noticeFor(env, row.id, "BLOCKED");
  const title = (await porterContext(env, card.id))?.title ?? card.title.replace(/^From [^:]+@[^:]+:\s*/i, "").slice(0, 70);
  // Porter's first re-ask is his stage notice again (the preview, the plan); the shared writer shapes every re-ask.
  const full = await porterNoticeEmail(env, row.id, kind, row.block_needed ?? "", { resend: true });
  if (!full) return { sent: false, reason: "not a web property change card", failed: false };
  const email = reAskEmail({ nag, days, title, cardId: card.id, needed: row.block_needed ?? "", nextAskAt: nextOn, now, stage: full, onUs: isFaultOnOurSide(row.block_reason) });
  const { reAskCause } = await import("./requestReply");
  const out = await tellRequester(env, card, { kind, cause: reAskCause(nag, row.blocked_at) }, email);
  return { sent: out.sent, reason: out.reason, failed: out.failed === true };
}

/** The cause of the "it's live" notice for a job landed by hand: one per merge. */
const LANDED_BY_HAND = "landed-by-hand:";

/**
 * A JOB LANDED BY HAND TELLS THE PARTNER WHO ASKED (her words, 13 Dec 2026: "why hasnt scooter been email ?"). The
 * hand-back closed wc_3dcb44f1 DONE and emailed nobody. The same DONE email a Mac landing sends, on the same thread,
 * with what went live and whose approval took it live. Once per merge (`work_card_notice`).
 */
export async function tellLandedByHand(env: Env, cardId: string, landed: { prUrl: string; mergeSha: string; approvedBy: string }): Promise<{ sent: boolean; reason: string }> {
  const card = await env.WP_OS_DB.prepare("SELECT id, title, firm_scope, requested_by_email, preview_first, preview_owner_id, assigned_from_card_id FROM work_card WHERE id = ?1").bind(cardId).first<WebPropertyChangeCard>();
  const email = card ? await porterNoticeEmail(env, cardId, "DONE") : null;
  if (!card || !email) return { sent: false, reason: "the job's record could not be read, so there was nothing to send" };
  // With no curl proof on the record there is no live link to name, and the email never claims a check nobody ran.
  const sections = email.sections.filter((s) => s.label !== "What went live" && s.label !== "What was merged" && (!s.label.startsWith("Live now") || s.bullets.some((b) => b.includes("http"))));
  const read = sections.some((s) => s.label.startsWith("Live now"));
  sections.unshift({ label: read ? "What went live" : "What was merged", bullets: [`${landed.prUrl}, merged as ${landed.mergeSha.slice(0, 7)}`, `Approved by ${landed.approvedBy}.`] });
  return tellRequester(env, card, { kind: "DONE", cause: `${LANDED_BY_HAND}${landed.mergeSha}` }, { what: email.what, tldr: email.tldr, tldrBullets: email.tldrBullets, sections, ask: email.ask ?? null });
}

/**
 * RECEIVED — "Got it — I'm on it." Once per card, at intake (or when a card is re-opened by hand,
 * with an apology folded in). Says what was understood and what comes next.
 */
export async function sendReceived(env: Env, cardId: string, input: { tldr?: string | null; replyOnThread?: string | null } = {}): Promise<{ sent: boolean; reason: string }> {
  const card = await env.WP_OS_DB.prepare("SELECT id, title, firm_scope, requested_by_email, preview_first, preview_owner_id, assigned_from_card_id, created_at, request_json FROM work_card WHERE id = ?1").bind(cardId).first<WebPropertyChangeCard>();
  const row = await readWebPropertyChange(env, cardId);
  if (!card || !row) return { sent: false, reason: "no such web property change" };
  /*
   * THE DOOR'S SITE IS A GUESS UNTIL THE FIRST READ (9 Dec 2026, wc_875da6aa): "topbarz edits from scooter" was filed
   * under westpeek.ventures because her signature links it, and "Got it" told her so as fact; the first read moved it to
   * voting.topbarz.xyz five minutes later. When the address and the words disagree (`property_conflict`), "Got it" says
   * both and that the site is confirmed before any plan.
   */
  const filed = readWebPropertyAsk(card.request_json);
  const conflict = filed?.property_conflict ?? null;
  // A SITE ONLY GUESSED FROM THE WORDS WRITTEN (no read named one) IS NEVER STATED AS FACT (9 Dec 2026, review of #686).
  const guessed = filed?.site_from === "HINT";
  const otherSite = conflict ? /the words also named (.+)\.$/.exec(conflict)?.[1] ?? null : null;
  const attachments = await attachmentsFor(env, cardId);
  const parts = await readParts(env, cardId);
  // The plain title (porterContext): the partner's subject, never the brief cut off mid-word.
  const asked = (await porterContext(env, cardId))?.title ?? (card.title.replace(/^From [^:]+@[^:]+:\s*/i, "").trim() || card.title);
  // WHAT COMES NEXT, READ FROM THE GATE ITSELF (0238): every site change previews first unless the
  // request carried the named force, so "the finished result" is only promised when it is true.
  // (A force phrase acts only beside a pre-approval — `approveAtFiling` is its one reader.)
  const afterBuild = needsPreview(row) && !(row.pre_approved_phrase && row.force_phrase)
    ? `the preview link — reply "approved" and it goes live`
    : "the finished result";
  const next = row.pre_approved_phrase
    ? `You pre-approved this ("${row.pre_approved_phrase}"), so the next thing you'll get is ${afterBuild}.`
    : `If any decision is yours to make — brand, copy meaning, legal wording, a public claim, image rights, money — I'll send you the plan with those questions; one word back is enough. If none is, the next thing you'll get is ${afterBuild}.`;
  const assumption = row.property_assumed_from ? `I'm reading "the site" as ${row.property_assumed_from} — reply if not.` : null;
  const unresolved = row.target_repo === UNRESOLVED_REPO ? "You said \"the site\" and I have nothing recent to go on — I'll ask you which one." : null;
  const gave = await whoGaveIt(env, cardId);
  return tellRequester(env, card, { kind: "RECEIVED", cause: "" }, {
    what: stageSubject(asked, STAGE.RECEIVED),
    tldr: input.tldr?.trim() ? [input.tldr.trim(), gave].filter(Boolean).join(" ") : `Got it — I'm on it. ${gave ? `${gave} ` : ""}${assumption ? `${assumption} ` : ""}${unresolved ? `${unresolved} ` : ""}${next}`,
    sections: [
      {
        label: "What I understood",
        bullets: [
          guessed ? "Property: not settled yet — I confirm which site from your whole email before I plan anything" : `Property: ${row.target_repo === UNRESOLVED_REPO ? "unresolved — I'll ask" : row.property_host ?? row.target_repo}${assumption ? ` (${assumption})` : ""}${otherSite ? ` — your words also named ${otherSite}; I settle which one from your whole email before I plan anything` : ""}`,
          ...(parts.length
            ? [`Repos: ${parts.map((p) => `${p.repo} (${p.property_host})`).join("; ")} — one job, one PR in each, and they land together or not at all`]
            : []),
          `Attachments: ${attachments.length === 0 ? "none" : attachments.map((a) => a.filename).join(", ")}`,
          `Drive folder: ${row.drive_folder_url ? "yes" : "no"}`,
          `Your words: "${(row.request_text ?? row.ask).replace(/\s+/g, " ").slice(0, 200)}"`,
        ],
      },
      { label: "What comes next", bullets: [next, `The card: https://os.joinwestpeek.com/#/work (card ${card.id})`] },
    ],
  }, input.replyOnThread ?? null);
}

/** STUCK — only when the work cannot proceed without a person, or has sat idle past the ceiling. Once per cause. */
export async function sendStuck(env: Env, card: WebPropertyChangeCard, cause: string, reason: string, next: string): Promise<{ sent: boolean; reason: string }> {
  return tellRequester(env, card, { kind: "STUCK", cause }, {
    what: stageSubject((await porterContext(env, card.id))?.title ?? card.title.replace(/^From [^:]+@[^:]+:\s*/i, "").slice(0, 60), STAGE.STUCK),
    tldr: `We're on it, ETA ${etaDay(new Date())}. ${reason} — ${next}`,
    sections: [
      { label: "Why", bullets: [reason] },
      { label: "What happens next", bullets: [next, `The card: https://os.joinwestpeek.com/#/work (card ${card.id})`] },
    ],
  });
}

/**
 * ASLEEP — the lane that builds is her Mac, and it is not awake (28 Sep 2026). Once per run.
 *
 * Her ruling, after a night of five "Blocked" emails for a closed lid: the closed-lid case is not a
 * block and must never say so. The partner hears, once, that the lane is closed because the Mac is
 * asleep, that Porter starts the moment it wakes, and that the owner of the Mac can be asked to wake
 * it. The subject says "Waiting for the Mac", never "Blocked"; the card is not blocked either.
 */
export async function sendAsleep(env: Env, card: WebPropertyChangeCard, cause: string, reason: string): Promise<{ sent: boolean; reason: string }> {
  return tellRequester(env, card, { kind: "STUCK", cause }, {
    what: stageSubject((await porterContext(env, card.id))?.title ?? card.title.replace(/^From [^:]+@[^:]+:\s*/i, "").slice(0, 60), STAGE.ASLEEP),
    tldr: `Not started yet: the lane I build on (Sequoia's Mac) is asleep. I'll get to work the moment it wakes; nothing you sent is lost.`,
    sections: [
      { label: "Why", bullets: [reason] },
      {
        label: "What happens next",
        bullets: [
          `The job waits in the queue and runs by itself when the Mac wakes, at any hour; I do not need anything from you.`,
          "If you want it sooner, tell Sequoia to open the Mac.",
          `The card: https://os.joinwestpeek.com/#/work (card ${card.id})`,
        ],
      },
    ],
  });
}

/** Is the "stuck" window open? `06-22` means 06:00–22:00 Central. Pure. */
export function stuckWindowOpen(window: string | undefined, now: Date): boolean {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec((window ?? "06-22").trim());
  const from = m ? Number(m[1]) : 6;
  const to = m ? Number(m[2]) : 22;
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", hour12: false }).format(now));
  return from <= to ? hour >= from && hour < to : hour >= from || hour < to;
}

/** Does this change stop at a preview before landing? Not ready, or the partner asked. */
export function needsPreview(row: Pick<WebPropertyChangeRow, "publish_ready" | "preview_only">): boolean {
  return row.publish_ready === 0 || row.preview_only === 1;
}

export interface WebPropertyChangeCard extends SweepCard {
  created_at?: string | null;
  request_json?: string | null;
  description?: string | null;
  block_answer?: string | null;
  block_answered_at?: string | null;
  block_answered_by?: string | null;
}

export const PORTER_ID = "aie_porter";
export const PORTER_NAME = "Porter";

// ── Rules ─────────────────────────────────────────────────────────────────────────────────────

/*
 * THE RULES LIVE IN `kindRules.ts` (22 Sep 2026). They moved there when the DONE path got a rule of
 * its own — `done_reply_preview_first` — because BOTH doors that can send a finished-work email
 * have to read it, and the other one (`requestReply.ts`) is imported BY this file. A reader kept
 * here would have made that a cycle, and a second copy over there would have been the defect the
 * preview lane already produced once. Re-exported so every existing call site and test is unchanged
 * and there is still exactly one implementation.
 */
export { isOn, rulesFor, type KindRule };

/**
 * THE ONE READER of the model-per-phase decision. The rule row when it names a real alias, the
 * registry's default otherwise. A typo in a rule row degrades to the default rather than to a
 * CLI error on her Mac at two in the morning.
 */
export function phaseModel(rules: Record<string, string>, phase: WebPropertyChangePhase): ClaudeModelAlias {
  /*
   * ONE VALUE, FROM THE RULE TABLE (owner, 13 Nov 2026: no standing rule about any model). The Claude seat is started
   * with its own value in shared/ai/modelOrder.json for every phase; a stored per-phase rule row from 21 Sep no longer
   * chooses. What keeps hard work safe is the route order of its job class, not a model's name.
   */
  void rules;
  void phase;
  return CLAUDE_SEAT_START;
}

// ── Opening ───────────────────────────────────────────────────────────────────────────────────

/** Open the row for a card the door has just handed to Porter. Idempotent on the card. */
export const UNRESOLVED_REPO = "unresolved";

export async function openWebPropertyChange(
  env: Env,
  input: { cardId: string; ask: WebPropertyAsk; firmScope: string; assumedFrom?: string | null },
): Promise<void> {
  if (!input.ask.target_repo && !input.ask.property_unresolved) throw new Error("a web property change needs a target repo — the door names it from the property, never from the email");
  /*
   * THE PRE-APPROVAL AND THE FORCE PHRASE COME FROM THE DOOR'S PARSE OF THE VERIFIED REQUEST — the
   * partner's own authenticated text (`parseWebPropertyAsk(subject, raw)` in openAssignmentCard),
   * never a later message, never the other partner. This is the ONLY write of either column;
   * `validate:no-land-without-approval` holds it to that.
   */
  await env.WP_OS_DB.prepare(
    `INSERT INTO web_property_change (work_card_id, target_repo, property_host, drive_folder_id, drive_folder_url, ask, firm_scope, pre_approved_phrase, force_phrase, preview_only)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
     ON CONFLICT (work_card_id) DO UPDATE SET
       target_repo = excluded.target_repo, property_host = excluded.property_host,
       drive_folder_id = excluded.drive_folder_id, drive_folder_url = excluded.drive_folder_url,
       ask = excluded.ask, pre_approved_phrase = excluded.pre_approved_phrase, force_phrase = excluded.force_phrase,
       preview_only = MAX(web_property_change.preview_only, excluded.preview_only),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  )
    /*
     * PREVIEW FIRST, ALWAYS (owner, 23 Sep 2026: "we should default to preview first for all repo
     * work"). preview_only is written 1 on every open, whatever the request said — the request's own
     * "preview first" phrase is still parsed and kept in request_json, but it no longer decides the
     * default. The ONLY way past the preview is the named force ("approved to production" →
     * `recordForce`), which leaves preview_only as it is and records `forced_by`. Never cleared by a
     * re-read. `validate:no-land-without-approval` holds this bind to the literal 1.
     */
    .bind(input.cardId, input.ask.target_repo ?? UNRESOLVED_REPO, input.ask.property_host, input.ask.drive_folder_id, input.ask.drive_folder_url, input.ask.ask, input.firmScope, input.ask.pre_approval ?? null, input.ask.force ?? null, 1)
    .run();
  // The readable request, the specification Porter reads first (0221); and, when "the site" was
  // inferred from a recent card, where the assumption came from (0222).
  await env.WP_OS_DB.prepare("UPDATE web_property_change SET request_text = ?2, property_assumed_from = ?3 WHERE work_card_id = ?1").bind(input.cardId, input.ask.ask.slice(0, 12000), input.assumedFrom ?? null).run();
  // SEVERAL REPOS → ONE PART EACH (0236). Re-opening the same card rewrites its parts from the ask;
  // a single-repo ask leaves none, so it runs exactly as before.
  if ((input.ask.parts?.length ?? 0) > 1) {
    await env.WP_OS_DB.prepare("DELETE FROM web_property_change_part WHERE work_card_id = ?1 AND merge_sha IS NULL").bind(input.cardId).run();
    for (const [i, part] of input.ask.parts!.entries()) {
      await env.WP_OS_DB.prepare(
        "INSERT INTO web_property_change_part (work_card_id, repo, position, property_host, ask) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (work_card_id, repo) DO NOTHING",
      )
        .bind(input.cardId, part.repo, i, part.property_host, part.ask.slice(0, 12000))
        .run();
    }
  }
  await env.WP_OS_DB.prepare("UPDATE work_card SET kind = ?2, request_json = ?3, next_action = ?4 WHERE id = ?1")
    .bind(
      input.cardId,
      WEB_PROPERTY_CHANGE_KIND,
      JSON.stringify(input.ask),
      `Web property change on ${input.ask.property_host ?? input.ask.target_repo}: plan on the Mac first, then ask only what is missing, build, land on green.`,
    )
    .run();
}

/**
 * EVERY BUILD'S OWN ITEM LEDGER, FOR THE FINAL REPLY (19 Nov 2026, wc_c548d043). The DONE email marks every ask the
 * partner made on the job, and the marking read saw only the LAND report: it proves the merge and the live links, so
 * 28 asks earlier builds had done and previewed (the menu order, the 15% logo, "Turnkey production services", the
 * Mid-South case) reached Scooter as "Not done". Each BUILD the Mac reported lists its items with their state; the
 * newest line per item, newest build first, is handed to the marking read beside the final report. Null when the job
 * has no reported build.
 */
export async function buildItemsLedger(env: Env, cardId: string, cap = 9000): Promise<string | null> {
  const runs = (
    await env.WP_OS_DB.prepare("SELECT reported_at, output_text FROM subscription_seat_run WHERE work_card_id = ?1 AND run_kind = 'LOCAL_JOB' AND status = 'REPORTED' AND output_text IS NOT NULL ORDER BY reported_at DESC LIMIT 60")
      .bind(cardId)
      .all<{ reported_at: string | null; output_text: string }>()
  ).results ?? [];
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const r of runs) {
    let out: { phase?: string; items?: Array<{ item?: string; state?: string; note?: string; done_when?: Array<{ note?: string; check?: string }> }> };
    try {
      out = JSON.parse(r.output_text);
    } catch {
      continue;
    }
    if (out.phase !== "BUILD" || !Array.isArray(out.items)) continue;
    for (const i of out.items) {
      const item = String(i.item ?? "").replace(/\s+/g, " ").trim();
      const key = item.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (!item || seen.has(key)) continue;
      seen.add(key);
      const note = (i.done_when ?? []).map((c) => c.note ?? "").find((n) => n.trim()) ?? i.note ?? "";
      lines.push(`- ${(r.reported_at ?? "").slice(0, 10)} ${String(i.state ?? "?").toUpperCase()}: ${item.slice(0, 220)}${note ? ` (${note.replace(/\s+/g, " ").slice(0, 140)})` : ""}`);
    }
  }
  if (!lines.length) return null;
  let text = "";
  for (const l of lines) {
    if (text.length + l.length + 1 > cap) break;
    text += `${l}\n`;
  }
  return `Every build on this job, item by item (newest build first; each item's latest state; a DONE item was built and previewed, and the merge above put it live):\n${text}`;
}

export async function readWebPropertyChange(env: Env, cardId: string): Promise<WebPropertyChangeRow | null> {
  return env.WP_OS_DB.prepare("SELECT * FROM web_property_change WHERE work_card_id = ?1").bind(cardId).first<WebPropertyChangeRow>();
}

/** One repo of a multi-repo job (0236). */
export interface WebPropertyChangePart {
  work_card_id: string;
  /** 0359. This repo's head commit at its latest build. */
  head_sha?: string | null;
  repo: string;
  position: number;
  property_host: string;
  ask: string;
  pr_url: string | null;
  pr_number: number | null;
  branch: string | null;
  check_state: "PENDING" | "GREEN" | "RED" | null;
  check_url: string | null;
  check_green_at: string | null;
  preview_url: string | null;
  /** 0257. The public pages this repo's PR changed (JSON list of paths). */
  changed_pages_json?: string | null;
  build_proof: string | null;
  merge_sha: string | null;
  landed_at: string | null;
  live_proof: string | null;
}

/** The parts of a card, in order. [] for a single-repo job — the only test of "is this multi-repo". */
export async function readParts(env: Env, cardId: string): Promise<WebPropertyChangePart[]> {
  return (await env.WP_OS_DB.prepare("SELECT * FROM web_property_change_part WHERE work_card_id = ?1 ORDER BY position ASC").bind(cardId).all<WebPropertyChangePart>()).results ?? [];
}

async function updatePart(env: Env, cardId: string, repo: string, sets: Record<string, string | number | null>): Promise<void> {
  const keys = Object.keys(sets);
  if (keys.length === 0) return;
  const assign = keys.map((k, i) => `${k} = ?${i + 3}`).join(", ");
  await env.WP_OS_DB.prepare(`UPDATE web_property_change_part SET ${assign}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE work_card_id = ?1 AND repo = ?2`)
    .bind(cardId, repo, ...keys.map((k) => sets[k]!))
    .run();
}

/**
 * THE PARENT ROW CARRIES THE AGGREGATE OF ITS PARTS, so every gate that reads the row reads the
 * whole job: GREEN only when every part is GREEN (RED when any is), a PR url for each part, a merge
 * only when every part merged. Pure.
 */
export function aggregateParts(parts: readonly Pick<WebPropertyChangePart, "repo" | "pr_url" | "check_state" | "check_green_at" | "preview_url" | "build_proof" | "merge_sha" | "head_sha">[]): {
  pr_url: string | null;
  check_state: "PENDING" | "GREEN" | "RED";
  check_green_at: string | null;
  preview_url: string | null;
  build_proof: string | null;
  merge_sha: string | null;
  head_sha: string | null;
} {
  const states = parts.map((p) => p.check_state ?? "PENDING");
  const check_state = states.some((x) => x === "RED") ? "RED" : parts.length > 0 && states.every((x) => x === "GREEN") ? "GREEN" : "PENDING";
  const greens = parts.map((p) => p.check_green_at).filter((x): x is string => Boolean(x)).sort();
  const withPr = parts.filter((p) => p.pr_url);
  return {
    pr_url: withPr.length ? withPr.map((p) => p.pr_url).join(" · ") : null,
    check_state,
    check_green_at: check_state === "GREEN" && greens.length === parts.length ? greens[greens.length - 1]! : null,
    preview_url: parts.some((p) => p.preview_url) ? parts.map((p) => `${p.repo}: ${p.preview_url ?? "no preview deployment"}`).join(" · ") : null,
    build_proof: parts.some((p) => p.build_proof) ? parts.map((p) => `── ${p.repo} ──\n${p.build_proof ?? "(no proof came back for this repo)"}`).join("\n\n").slice(0, 8000) : null,
    merge_sha: parts.length > 0 && parts.every((p) => p.merge_sha) ? parts.map((p) => `${p.repo}@${p.merge_sha}`).join(", ") : null,
    head_sha: parts.some((p) => p.head_sha) ? parts.map((p) => `${p.repo}@${p.head_sha ?? p.check_green_at ?? ""}`).join(",") : null,
  };
}

/** Which parts stop the job landing, in words for the card: "westpeek-live RED (url)". Empty when every part is green. */
export function notGreenParts(parts: readonly Pick<WebPropertyChangePart, "repo" | "pr_url" | "pr_number" | "check_state" | "check_green_at">[]): string[] {
  return parts
    .filter((p) => !(p.pr_url && p.pr_number && p.check_state === "GREEN" && p.check_green_at))
    .map((p) => `${p.repo} ${p.pr_url ? `${p.check_state ?? "PENDING"} (${p.pr_url})` : "has no PR yet"}`);
}

function partPayload(p: WebPropertyChangePart, registry: Awaited<ReturnType<typeof loadRegistry>>): LocalJobPart {
  return {
    repo: p.repo,
    property_host: p.property_host,
    // The Mac clones a repo it has not checked out from this name alone. A part without it failed
    // the whole PLAN in one second (24 Dec 2026).
    github_repo: registry.find((e) => e.repo === p.repo)?.githubRepo ?? null,
    sites: sitesOf(p.property_host, registry),
    pages_hosts: pagesHostsOf(p.property_host, registry),
    ask: p.ask,
    pr: p.pr_url ? { url: p.pr_url, number: p.pr_number, branch: p.branch, check_state: p.check_state, check_green_at: p.check_green_at, preview_url: p.preview_url } : null,
    merge_sha: p.merge_sha,
  };
}

/** Write what the Mac reported for each repo, then the parent's aggregate. Returns the fresh parts. */
async function recordPartReports(env: Env, cardId: string, reports: readonly LocalJobPartReport[], phase: "BUILD" | "LAND"): Promise<WebPropertyChangePart[]> {
  const known = await readParts(env, cardId);
  const now = new Date().toISOString();
  for (const r of reports) {
    const part = known.find((p) => p.repo === r.repo);
    if (!part) continue; // a repo this card never named is not written, whatever the Mac said
    if (phase === "BUILD" && r.pr_url) {
      const state = r.check_state ?? "PENDING";
      await updatePart(env, cardId, r.repo, {
        pr_url: r.pr_url,
        pr_number: r.pr_number ?? part.pr_number ?? null,
        branch: r.branch ?? part.branch ?? null,
        check_state: state,
        check_url: r.check_url ?? null,
        check_green_at: state === "GREEN" ? (part.check_state === "GREEN" && part.check_green_at && (!r.head_sha || r.head_sha === part.head_sha) ? part.check_green_at : now) : null,
        ...(r.head_sha ? { head_sha: r.head_sha } : {}),
        preview_url: r.preview_url ?? null,
        changed_pages_json: r.changed_files ? JSON.stringify(pagePathsFrom(r.changed_files, 8, sitesOf(part.property_host))) : (part.changed_pages_json ?? null),
        build_proof: (r.proof ?? "").slice(0, 8000) || null,
      });
    }
    if (phase === "LAND" && r.merge_sha && !part.merge_sha) {
      // The 0236 trigger refuses this unless every part is green and the approvals are on the parent.
      await updatePart(env, cardId, r.repo, { merge_sha: r.merge_sha, landed_at: now, live_proof: (r.live_proof ?? "").slice(0, 8000) || null });
    }
  }
  return readParts(env, cardId);
}

function asksOf(row: WebPropertyChangeRow): Ask[] {
  try {
    return readAsks(JSON.parse(row.asks_json || "[]"));
  } catch {
    return [];
  }
}

function list(json: string | null | undefined): string[] {
  try {
    const v = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

async function update(env: Env, cardId: string, sets: Record<string, string | number | null>): Promise<void> {
  const keys = Object.keys(sets);
  if (keys.length === 0) return;
  const assign = keys.map((k, i) => `${k} = ?${i + 2}`).join(", ");
  await env.WP_OS_DB.prepare(`UPDATE web_property_change SET ${assign}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE work_card_id = ?1`)
    .bind(cardId, ...keys.map((k) => sets[k]!))
    .run();
}

async function appendFinding(env: Env, cardId: string, text: string): Promise<void> {
  await env.WP_OS_DB.prepare(
    "UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000) WHERE id = ?1",
  )
    .bind(cardId, text.slice(0, 3000))
    .run();
}

/**
 * Why the attempts of this phase were refused since its last ok run, newest first, each once (14 Nov 2026: a retry
 * heard only the newest refusal and rebuilt the older one back in). Null when the newest run was ok. Pure.
 */
export function lastRefusalFor(historyJson: string | null | undefined, phase: string): string | null {
  let h: unknown;
  try {
    h = JSON.parse(historyJson || "[]");
  } catch {
    return null;
  }
  if (!Array.isArray(h)) return null;
  const reasons: string[] = [];
  for (const e of [...h].reverse() as Array<{ phase?: unknown; status?: unknown; reason?: unknown }>) {
    if (e?.phase !== phase) continue;
    if (String(e.status ?? "").toLowerCase() === "ok") break;
    const r = typeof e.reason === "string" ? e.reason.trim() : "";
    if (r && !reasons.includes(r)) reasons.push(r);
  }
  return reasons.length ? reasons.slice(0, 4).map((r, i) => `${i + 1}. ${r.slice(0, 700)}`).join("\n").slice(0, 3000) : null;
}

async function recordHistory(env: Env, row: WebPropertyChangeRow, entry: Record<string, unknown>): Promise<void> {
  const history = (() => {
    try {
      const v = JSON.parse(row.run_history_json || "[]");
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  })();
  history.push({ at: new Date().toISOString(), ...entry });
  await update(env, row.work_card_id, { run_history_json: JSON.stringify(history.slice(-40)) });
}

function whoFor(card: WebPropertyChangeCard): "SEQUOIA" | "SCOOTER" {
  const partner = card.requested_by_email ? partnerByEmail(card.requested_by_email) : null;
  return partner?.firstName.toUpperCase() === "SCOOTER" ? "SCOOTER" : "SEQUOIA";
}

/**
 * A QUEUED JOB IS KEPT CURRENT (27 Sep 2026). BUILD used to park only after the partner's reply, so
 * the files that reply carried were already on the card when the payload was written. Now that a plan
 * with nothing to decide parks BUILD the moment it is filed, a reply can arrive while the job waits
 * for the Mac — Scooter's Carlos photo, an hour after the plan. The Mac fetches exactly the
 * `attachments` the payload lists, so a payload frozen at parking would build without the file.
 * Until the Mac CLAIMS the job, its `attachments` and the plan's `answers` are re-read from the card
 * on every tick; a claimed job is never rewritten under the Mac.
 */
async function refreshQueuedJob(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, run: SeatRunRow): Promise<void> {
  if (!run.job_json) return;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(run.job_json) as Record<string, unknown>;
  } catch {
    return;
  }
  const before = JSON.stringify(payload);
  const after = await withCurrentFilesAndAnswers(env, card, row, payload);
  if (before === after) return;
  await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET job_json = ?2 WHERE id = ?1 AND status = 'QUEUED'").bind(run.id, after).run();
}

/** His questions told "still open" since the last preview he was sent: the build now starting answers them. */
async function owedQuestions(env: Env, cardId: string): Promise<string[]> {
  const rows = await env.WP_OS_DB.prepare(
    `SELECT DISTINCT json_extract(payload_json, '$.question') AS q FROM event_record
      WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.question_answered_mid_flow' AND json_extract(payload_json, '$.still_open') = 1
        AND created_at > COALESCE((SELECT MAX(sent_at) FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'PREVIEW' AND sent = 1 AND cause NOT LIKE 'resend:%'), '')
      ORDER BY created_at LIMIT 10`,
  ).bind(cardId).all<{ q: string }>();
  return (rows.results ?? []).map((r) => `${OWED_QUESTION}"${r.q}"`);
}

/** The card's files as a job lists them. `merged`: it came over with a merged job, so the private-document check reads it. */
async function jobAttachments(env: Env, cardId: string) {
  return (await attachmentsFor(env, cardId)).map((a) => ({ id: a.id, filename: a.filename, media_type: a.media_type, bytes: a.bytes, path: `/api/work-cards/${cardId}/attachments/${a.id}`, ...(a.merged_from ? { merged: true } : {}) }));
}

/** The chief's reading of his words, written on the job with what it requires. Returns why, when it is not had yet. */
async function stampReading(env: Env, card: WebPropertyChangeCard, payload: Record<string, unknown>): Promise<string | null> {
  const job = payload as { card?: { title?: string }; ask?: string; request?: string; plan?: { answers?: string[] } | null; reading?: { privacy?: string | null; live?: string; carried?: boolean }; constraints?: string[]; private_model_only?: boolean };
  // The chief's reading of his words decides privacy; a reading not yet had means the job waits for it (15 Dec 2026).
  const reading = await cardReading(env, { id: card.id, firm_scope: card.firm_scope }, [job.ask, job.request, job.card?.title, ...(job.plan?.answers ?? [])]);
  if (!reading.ok) return reading.reason;
  const old = job.reading?.privacy ? privateMaterialConstraint(job.reading.privacy) : null;
  // `carried`: the sentence is a merged job's, whose folder this build never fetches, so no Drive file can be asked of it.
  job.reading = { privacy: reading.privacy, live: reading.live, ...(reading.carried ? { carried: true } : {}) };
  if (reading.privacy) {
    job.constraints = [...(job.constraints ?? []).filter((c) => c !== old), privateMaterialConstraint(reading.privacy)];
    job.private_model_only = true;
  }
  return null;
}

async function withCurrentFilesAndAnswers(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, payload: Record<string, unknown>): Promise<string> {
  const attachments = await jobAttachments(env, card.id);
  const plan = payload.plan && typeof payload.plan === "object" ? { ...(payload.plan as Record<string, unknown>), answers: [...list(row.answers_json), ...(await owedQuestions(env, card.id))], approved_at: row.plan_approved_at } : payload.plan;
  const next: Record<string, unknown> = { ...payload, attachments, plan };
  // A MERGE WHILE THE JOB WAITS can bring files and a privacy sentence, so his words are read again. Not readable yet:
  // the merged files stay off the job rather than go without the sentence that covers them.
  const merged = await env.WP_OS_DB.prepare("SELECT 1 AS x FROM work_card WHERE merged_into_card_id = ?1 LIMIT 1").bind(card.id).first();
  if (merged && (await stampReading(env, card, next))) next.attachments = attachments.filter((a) => !("merged" in a));
  return JSON.stringify(next);
}

/** What a PLAN job is asked to plan from: the request, and every reply since it. */
function planRequest(row: Pick<WebPropertyChangeRow, "request_text" | "ask" | "answers_json">): string {
  const replies = list(row.answers_json);
  if (!replies.length) return row.request_text ?? row.ask;
  return `${row.request_text ?? row.ask ?? ""}\n\n${HIS_REPLIES_SINCE}\n${replies.map((a, i) => `--- reply ${i + 1} ---\n${a}`).join("\n")}`;
}

/**
 * A JOB STARTS WITH EVERYTHING HE HAS SAID BY THEN (her words, 14 Dec 2026: "fix this problem at the root"). Scooter's
 * plan was queued at 00:05; his two emails of 07:28 and 07:30 went on the card as notes, which a PLAN job never reads,
 * so it would have planned without them, been thrown away and been written again (`applyPlan`). Called by the claim
 * itself, the last moment before the Mac starts:
 *   PLAN           every partner note still unread joins the request.
 *   BUILD, CHANGES the words kept for the next build join this one: it is the next build, and it has not started.
 *   any phase      files and the plan's answers as they stand now.
 * Words that arrive after the claim take the roads they always did (`applyPlan`, `keptForNextBuild`). Returns the job
 * the Mac is handed. The job is written before a note is marked read, so a failure here loses nothing: the note is
 * still unread and those same roads pick it up.
 */
export async function jobAsClaimed(env: Env, run: SeatRunRow): Promise<string | null> {
  if (!run.work_card_id || !run.job_json) return run.job_json;
  const card = await readSiteCard(env, run.work_card_id);
  let row = card ? await readWebPropertyChange(env, card.id) : null;
  if (!card || !row || row.current_run_id !== run.id) return run.job_json;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(run.job_json) as Record<string, unknown>;
  } catch {
    return run.job_json;
  }
  let markRead = async (): Promise<void> => {};
  if (payload.phase === "PLAN") {
    const unread = await notesSince(env, card, "");
    const words = unread.map((n) => stripLateThreadPrefix(n.body).text.trim()).filter(Boolean);
    if (words.length) {
      row = { ...row, answers_json: JSON.stringify([...list(row.answers_json), ...words.map((w) => w.slice(0, PARTNER_ANSWER_MAX))]) };
      payload.request = planRequest(row);
      markRead = async () => {
        await update(env, card.id, { answers_json: row!.answers_json });
        for (const n of unread) await env.WP_OS_DB.prepare("UPDATE work_card_note SET acknowledged_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), response = ?2 WHERE id = ?1 AND acknowledged_at IS NULL").bind(n.id, PLANNED_IN).run();
        await appendFinding(env, card.id, `${unread.length === 1 ? "A reply" : `${unread.length} replies`} came while the plan was waiting to start; the plan is being written from ${unread.length === 1 ? "it" : "them"} too ("${words.join(" / ").slice(0, 200)}").`);
      };
    }
  }
  const rebuild = payload.rebuild as { intent?: unknown; changes?: unknown } | null | undefined;
  // Never joined to a developer's instruction: `rebuildWords` tells the two apart by exact text, so his wait for the next.
  if (payload.phase === "BUILD" && rebuild?.intent === "CHANGES" && !(await rebuildWords(env, card.id, row)).developer) {
    const kept = await keptForNextBuild(env, card.id);
    const changes = joinWords(typeof rebuild.changes === "string" ? rebuild.changes : null, kept.words);
    // Too long to carry whole: the next build takes them, as before. Never a reply cut short.
    if (kept.words && changes && changes.length <= PARTNER_ANSWER_MAX) {
      row = { ...row, rebuilt_for: changes, answers_json: JSON.stringify([...list(row.answers_json), kept.words.slice(0, PARTNER_ANSWER_MAX)]) };
      payload.rebuild = { ...rebuild, changes };
      markRead = async () => {
        await update(env, card.id, { rebuilt_for: changes, answers_json: row!.answers_json });
        await kept.take("Rebuilding the preview with your changes.");
      };
    }
  }
  const job = await withCurrentFilesAndAnswers(env, card, row, payload);
  if (job !== run.job_json) await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET job_json = ?2 WHERE id = ?1 AND status = 'CLAIMED'").bind(run.id, job).run();
  await markRead();
  return job;
}

// ── Parking a phase ───────────────────────────────────────────────────────────────────────────

/**
 * THE ONLY PLACE A RUN IS PARKED FOR THIS KIND, and the LAND gate lives here.
 *
 * `validate:no-land-without-approval` reads this function and asserts that the LAND branch
 * checks `plan_approved_at`, `check_green_at` and `pr_url` before `parkRun` — so the gate cannot
 * be refactored away without the build going red.
 */
export async function parkPhase(
  env: Env,
  card: WebPropertyChangeCard,
  row: WebPropertyChangeRow,
  phase: WebPropertyChangePhase,
  rules: Record<string, string>,
): Promise<{ parked: true; runId: string } | { parked: false; reason: string }> {
  const spec = localJobKind(WEB_PROPERTY_CHANGE_KIND)!;
  if (phase === "LAND") {
    // NO LAND WITHOUT APPROVAL AND GREEN. Both recorded on the row by earlier phases, never by this one.
    if (!row.plan_approved_at) return { parked: false, reason: "the plan has not been approved by a partner" };
    if (!row.pr_url) return { parked: false, reason: "there is no PR to land" };
    if (!row.check_green_at || row.check_state !== "GREEN") return { parked: false, reason: "the PR has no recorded green check" };
    // A CHANGE THAT PREVIEWS FIRST NEEDS THE SECOND APPROVAL (0220). Land-on-green does not reach here.
    if (needsPreview(row) && !row.land_approved_at && !row.forced_by) return { parked: false, reason: "this change previews first and neither partner has approved the landing after the preview, nor forced it to production" };
    // THE APPROVAL BINDS TO THE LATEST PREVIEW (0240): an "approved" older than the preview now
    // showing never lands it, and "publish" with new materials lands only a build green after it.
    if (needsPreview(row) && !row.forced_by && row.land_approved_at && row.preview_emailed_at && row.land_approved_at < row.preview_emailed_at) return { parked: false, reason: "the landing approval predates the latest preview — a stale approval never lands" };
    if (row.publish_approved_at && (!row.check_green_at || row.check_green_at <= row.publish_approved_at)) return { parked: false, reason: "\"publish\" was approved, but no build with the new materials has gone green since — nothing lands" };
    // SEVERAL REPOS LAND ALL OR NOTHING (0236): every part's PR recorded green, or nothing is parked.
    const blocking = notGreenParts(await readParts(env, card.id));
    if (blocking.length) return { parked: false, reason: `not every PR is green, so none lands: ${blocking.join("; ")}` };
  }
  if (phase === "BUILD" && !row.plan_approved_at) return { parked: false, reason: "the plan has not been approved yet" };

  const parts = await readParts(env, card.id);
  // One run covers every repo; BUILD and LAND work them one after another, so the ceiling scales.
  const maxSeconds = spec.phases[phase]!.maxSeconds * (phase === "PLAN" ? 1 : Math.max(1, parts.length));
  // 0253: the registry names the repo's GitHub home and the secret NAMES the duty may inject.
  const registry = await loadRegistry(env);
  const entry = await registryEntryFor(env, row.target_repo);
  const payload: LocalJobPayload & { queue_max_seconds: number } = {
    card_kind: WEB_PROPERTY_CHANGE_KIND,
    phase,
    model: phaseModel(rules, phase),
    max_seconds: maxSeconds,
    prompt_file: spec.promptFile,
    script: spec.script,
    // created_at picks the branch prefix on the Mac: Porter's own (porter/…) for jobs started after 28 Nov 2026.
    card: { id: card.id, title: card.title, requested_by: card.requested_by_email ?? null, created_at: card.created_at ?? null },
    target_repo: row.target_repo,
    property_host: row.property_host,
    property_conflict: phase === "PLAN" ? (readWebPropertyAsk(card.request_json)?.property_conflict ?? null) : null,
    github_repo: entry?.githubRepo ?? null,
    // 13 Nov 2026: a repo the door registered for something new — the Mac may create it (public, seq23) and its free Pages project.
    ...(readWebPropertyAsk(card.request_json)?.new_repo === true ? { new_repo: true } : {}),
    secret_names: [...(entry?.secretNames ?? [])],
    missing_secrets: missingSecretsOf(row),
    constraints: [...(entry?.constraints ?? [])],
    // R7–R23 FOR EVERY KIND (0254): the SAME standing-practices block every other duty's prompt carries,
    // with the requesting partner's constraints register — carried on the job because the duty imports nothing from src/.
    practices: await practicesForCard(env, card.id, card.firm_scope),
    // 0256: Drive files a partner shared onto this card, with their text as read through the firm's delegation.
    drive_files: await (await import("./driveShares")).driveFilesFor(env, card.id),
    due: readWebPropertyAsk(card.request_json)?.due ?? null,
    sites: sitesOf(row.property_host, registry),
    pages_hosts: pagesHostsOf(row.property_host, registry),
    drive: { folder_id: row.drive_folder_id, folder_url: row.drive_folder_url },
    ask: row.ask,
    plan: row.plan_filed_at
      ? {
          document_id: row.plan_document_id,
          /*
           * THE PLAN'S TEXT RIDES ON THE JOB, the Mac that runs BUILD may not be the one that ran
           * PLAN. Since 0231 the row's own `plan_text` is the source of truth (0231, Addendum 4.3:
           * the plan is not filed into Documents any more). `plan_deliverable_id` is read only as a
           * fallback, for a card planned before 0231 whose plan still lives solely in the
           * deliverable this row used to file.
           */
          text: row.plan_text
            ? row.plan_text
            : row.plan_deliverable_id
              ? ((await env.WP_OS_DB.prepare("SELECT body FROM deliverable WHERE id = ?1").bind(row.plan_deliverable_id).first<{ body: string }>())?.body ?? null)
              : null,
          decided: list(row.decided_json),
          asks: asksOf(row),
          answers: list(row.answers_json),
          approved_at: row.plan_approved_at,
          publish_ready: row.publish_ready !== 0,
          placeholders: list(row.placeholders_json),
          preview_only: row.preview_only === 1,
          // 0237: the Drive assets the plan will use; BUILD fetches exactly these.
          assets: list(row.assets_json),
        }
      : null,
    pre_approved: row.pre_approved_phrase,
    /*
     * A PLAN WRITTEN AGAIN CARRIES HIS REPLIES (27 Nov 2026, wc_9f7312e4, #605). A plan only ever read the request; his
     * replies rode on `plan.answers`, which a PLAN job does not have. When a reply came while the plan was being written,
     * the plan is written again (`applyPlan`), and this is where it reads what he said since.
     */
    request: phase === "PLAN" ? planRequest(row) : (row.request_text ?? row.ask),
    attachments: await jobAttachments(env, card.id),
    pr: row.pr_url ? { url: row.pr_url, number: row.pr_number, branch: row.branch, check_state: row.check_state, check_green_at: row.check_green_at, preview_url: row.preview_url, land_approved_at: row.land_approved_at, forced_by: row.forced_by, preview_emailed_at: row.preview_emailed_at ?? null, publish_approved_at: row.publish_approved_at ?? null } : null,
    // 0240: a materials check asked for by her reply or the button, and what the last build used.
    refresh: phase === "BUILD" && (row.refresh_intent === "PREVIEW" || row.refresh_intent === "PUBLISH"),
    materials_fingerprint: row.materials_fingerprint ?? null,
    // 0244: a rebuild after the preview says so, and a CHANGES rebuild carries the partner's words
    // as THE job — not one answer among many the model may decide are already done.
    rebuild:
      phase === "BUILD" && row.refresh_intent
        ? {
            intent: row.refresh_intent,
            changes: row.refresh_intent === "CHANGES" ? (row.rebuilt_for ?? list(row.answers_json).at(-1) ?? null) : null,
            since: row.preview_emailed_at ?? null,
            // 2 Jan 2027: where the Mac measures a CHANGES rebuild from, and when his words arrived (`rebuildHead`).
            ...(row.refresh_intent === "CHANGES" ? { shown_head: await shownPreviewHead(env, card.id), asked_at: row.refresh_requested_at ?? null } : {}),
            // 14 Nov 2026: the developer's rebuild while the partner holds a preview is STAGED on its own branch and
            // preview (the Mac's `stagedBranchFor`), so the link he holds never shows a half-built change.
            ...(row.refresh_intent === "CHANGES" && (await rebuildWords(env, card.id, row).then((w) => w.developer && w.partnerHoldsPreview, () => false)) ? { stage: true } : {}),
          }
        : null,
    rules,
    // 14 Nov 2026: a retry hears why the last attempt of this phase was refused (a privacy passage, a missing PR),
    // instead of rebuilding blind and failing the same way. Only the newest entry, and only when it was not ok.
    last_refusal: lastRefusalFor(row.run_history_json, phase),
    /*
     * THE OTHER OPEN JOBS ON THIS REPO (18 Nov 2026). Scooter asked for "a single preview covering the privacy
     * pages and the GA tags together"; the GA tags were another open card's PR on the same repo, and the brief
     * never said so — the builder could only make a privacy-only preview he would have to reject. Listed with
     * their branch, so words like "together", "same deployment" can be built (that branch merged in).
     */
    other_open_jobs: phase === "BUILD" ? await otherOpenJobsOnRepo(env, card.id, row.target_repo) : [],
    // #611: the builder names what it filled against this list, word for word — never a diff of two wordings.
    missing_before: phase === "BUILD" ? await missingFor(env, card.id) : [],
    ...(parts.length ? { parts: parts.map((p) => partPayload(p, registry)) } : {}),
    queue_max_seconds: spec.queueMaxSeconds,
  };
  /*
   * A COMMITTED LP NAMED ANYWHERE IN THE JOB KEEPS IT ON CLAUDE (owner ruling, 4 Nov 2026). The names never leave
   * the Worker: only the verdict rides on the job. Unreadable commitment records fail closed (private).
   */
  {
    const committed = await committedLps(env, card.firm_scope);
    const texts = [payload.card.title, payload.ask, payload.request, payload.plan?.text ?? "", ...(payload.plan?.answers ?? []), ...(payload.drive_files ?? []).map((f) => f.text ?? "")];
    payload.private_model_only = !committed.readable || committedLpNamedIn(texts, committed.names) !== null;
    // #357: the partner's "keep this private" is a standing rule on every phase, and keeps the job on the private model.
    // #363: a refused plan is planned again knowing why; the reason rides on the job as a standing constraint.
    if (phase === "PLAN") {
      const last = (() => { try { const h = JSON.parse(row.run_history_json || "[]") as Array<{ status?: string; reason?: string }>; return Array.isArray(h) ? h.at(-1) : undefined; } catch { return undefined; } })();
      if (last?.status === "REFUSED" && last.reason) payload.constraints = [...(payload.constraints ?? []), last.reason];
    }
    const unread = await stampReading(env, card, payload as unknown as Record<string, unknown>);
    if (unread) return { parked: false, reason: unread };
  }

  let runId: string;
  try {
    runId = await parkRun(env, {
      seat: "claude_code",
      purpose: `${PORTER_NAME}: ${phase} — ${card.title.slice(0, 80)}`,
      prompt: `${spec.phases[phase]!.purpose} See job_json.`,
      modelAccess: "PUBLIC_MODEL_APPROVED",
      workCardId: card.id,
      aiEmployeeId: PORTER_ID,
      taskClass: "web-property-change",
      firmScope: card.firm_scope,
      maxSeconds,
      runKind: LOCAL_JOB_RUN_KIND,
      jobJson: JSON.stringify(payload),
    });
  } catch (err) {
    // The one-live-run index refused a second row. The card already holds a run; say so.
    return { parked: false, reason: `a run is already live for this card (${err instanceof Error ? err.message.slice(0, 120) : String(err)})` };
  }
  await update(env, card.id, { current_run_id: runId, phase });
  await env.WP_OS_DB.prepare("UPDATE work_card SET next_action = ?2, waiting_until = NULL, waiting_for = NULL WHERE id = ?1")
    .bind(card.id, `${phase} is queued for the Mac (${payload.model}). ${spec.phases[phase]!.purpose}`.slice(0, 900))
    .run();
  await appendEvent(env, {
    eventType: "web_property_change.phase_queued",
    actorType: "ai_employee",
    actorId: PORTER_ID,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { phase, run_id: runId, model: payload.model, target_repo: row.target_repo },
  });
  return { parked: true, runId };
}

// ── Reading a report ──────────────────────────────────────────────────────────────────────────

export interface RunOutcome {
  finished: boolean;
  blocked: boolean;
  /** The partner's mail for this stop is the answer itself, sent again by `resendUnsentAnswer`: no stop notice now. */
  answerOwed?: boolean;
  /** This tick did its job and the card is not done: hand it back without spending an attempt. */
  progressed: boolean;
  /**
   * THE MAC HOLDS THIS CARD (21 Sep 2026). The sweep works ONE card per tick, oldest first, and a
   * card the Mac holds for an hour would be that card every tick — every other card starves. So a
   * held card asks the sweep to leave it alone for a while (`lease_until`) and take the next one.
   */
  held?: boolean;
  /**
   * WAITING FOR A PLAN TO RESET (1 Oct 2026). With `held`: the ISO time the sweep leaves this card alone until,
   * instead of the usual few minutes. Set only when both subscription seats reported a spent plan.
   */
  waitUntil?: string;
  /**
   * BANTER RESOLVED WITHOUT EVER REACHING THE MAC (Addendum 10, 22 Sep 2026). The card is already
   * terminal — `state = 'CANCELLED'`, `auto_resolution = 'NO_ACTION_NEEDED'` — by the time this
   * comes back; the sweep reads it to skip the DONE/BLOCKED bookkeeping and record its own outcome.
   */
  autoResolved?: boolean;
  /**
   * A QUESTION WAS ANSWERED BY WHOEVER OWNS THE KIND, CONFIDENTLY, WITHOUT EVER REACHING HER
   * (Addendum 12, 22 Sep 2026). The card is already terminal — `state = 'CANCELLED'`,
   * `question_auto_answered_at` set — by the time this comes back; the sweep reads it to skip the
   * DONE/BLOCKED bookkeeping and record its own outcome, the same shape `autoResolved` already is.
   */
  questionAnswered?: boolean;
  detail: string;
}

/**
 * THE QUESTION ON THE CARD, SHORT; THE PLAN IN THE MAIL, WHOLE (owner, 21 Sep 2026: "the approval
 * step must have zero friction"). The card's `block_needed` is capped at 900 characters by the
 * catalogue, so it carries the numbered asks with Porter's recommended default and the one word
 * that approves. The EMAIL carries the whole plan above them — `blockedEmailDetail` assembles it
 * where the partner email is composed, from the filed Document's text.
 */
export function askBlockText(asks: readonly Ask[], readiness?: { publishReady: boolean; placeholders: string[] }): string {
  const lines = asks.length
    ? askLines(asks)
    : ["Nothing to decide — the plan is all structure and wiring."];
  const notReady = readiness && !readiness.publishReady;
  return [
    ...(notReady
      ? [
          `NOT PUBLISH-READY. This will ship with ${readiness.placeholders.length} placeholder${readiness.placeholders.length === 1 ? "" : "s"}: ${readiness.placeholders.join("; ") || "(unnamed)"}. ` +
            `I will open the PR and send you the preview link; landing needs a second approval.`,
        ]
      : []),
    // NEVER "…on the card as a Document" (0231): the plan is not filed into Documents any more —
    // it is on the card's own trail. The literal "The plan is in this email" substring stays,
    // because `noticeFor()`/`blockedEmailDetail()` both match it to recognise a PLAN block.
    `The plan is in this email and on the card.${asks.length ? ` ${asks.length} decision${asks.length === 1 ? "" : "s"}, each with a recommendation:` : ""}`,
    ...lines,
    notReady
      ? `Reply "approved" to take every recommendation and build the preview. Reply "approved to production" to skip the preview and land on green with the placeholders as they are — the DONE email will name them and you. Reply "no" or "changes: …" to hold it. Anything else is read as your answers.`
      : `Reply "approved" to take every recommendation and build; you'll get a preview link, and it goes live only when you approve that too. Reply "approved to production" to skip the preview and land on green. Reply "no" or "changes: …" to hold it. Anything else is read as your answers.`,
  ].join("\n");
}

/**
 * WHOSE WORDS THE LAST REBUILD WAS FOR (13 Nov 2026). A partner got three "New preview ready" emails
 * in ninety minutes and an "answered" email quoting an instruction he never wrote: two of the rebuilds
 * were the developer's, entered through the tail door, and `rebuilt_for` holds whoever's words came
 * last. The event spine already records who entered them (`work_card.directed_by_developer`, and
 * `web_property_change.original_ask_reopened` for the system finishing his own ask), so this reads it:
 *
 *   · `forPartner`: what a partner-facing email may say the build was for. His own words; for a
 *     reopened original ask, the ask he wrote; for a developer's instruction, nothing. Every
 *     partner-facing reader of `rebuilt_for` goes through here.
 *   · `developer` + `partnerHoldsPreview`: the rebuild was the developer's, and when it was taken up
 *     the partner already held a preview email he had not answered (`blockOnNewPreview`).
 */
export { QUIET_PREVIEW };
/** The staging branch suffix the Mac uses for a staged rebuild (scripts/duties/web-property-change.mjs `STAGE_SUFFIX`). */
export const STAGE_SUFFIX = "-next";
/** How a partner is told a rebuild finished his own original ask: our words around his, so never inside quote marks as if he wrote them. */
const FINISHING_HIS_ASK = "finishing your original request";
const flat = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
export async function rebuildWords(env: Env, cardId: string, row: Pick<WebPropertyChangeRow, "rebuilt_for">): Promise<{ developer: boolean; partnerHoldsPreview: boolean; forPartner: string | null }> {
  const words = flat(row.rebuilt_for);
  if (!words) return { developer: false, partnerHoldsPreview: false, forPartner: null };
  const rows = await env.WP_OS_DB.prepare(
    "SELECT event_type, payload_json FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type IN ('work_card.directed_by_developer', 'web_property_change.original_ask_reopened') ORDER BY created_at DESC, rowid DESC LIMIT 50",
  )
    .bind(cardId)
    .all<{ event_type: string; payload_json: string }>();
  const events = (rows.results ?? []).map((r) => {
    let p: Record<string, unknown> = {};
    try {
      p = JSON.parse(r.payload_json) as Record<string, unknown>;
    } catch {
      /* an unreadable payload matches nothing */
    }
    return { type: r.event_type, p };
  });
  if (words.startsWith(FINISH_ORIGINAL_ASK)) {
    const ask = flat(events.find((e) => e.type === "web_property_change.original_ask_reopened" && flat(e.p.instruction) === words)?.p.ask);
    return { developer: false, partnerHoldsPreview: false, forPartner: ask ? `${FINISHING_HIS_ASK}, ${ask}` : null };
  }
  const directed = events.filter((e) => e.type === "work_card.directed_by_developer" && flat(e.p.words) === words);
  if (!directed.length) return { developer: false, partnerHoldsPreview: false, forPartner: row.rebuilt_for!.trim() };
  // The runner's own record of taking the instruction up (newest first) says whether he held a preview then.
  const taken = directed.find((e) => typeof e.p.partner_holds_preview === "boolean");
  // Her instruction on her OWN job is the requesting partner's words, whichever door carried them.
  if (taken?.p.own_job === true) return { developer: false, partnerHoldsPreview: false, forPartner: row.rebuilt_for!.trim() };
  return { developer: true, partnerHoldsPreview: taken?.p.partner_holds_preview === true, forPartner: null };
}

/** The second question: the preview is up, land it? One email for every repo of the job. `rebuilt_for` is what the partner may read (`rebuildWords`). */
export function previewBlockText(
  row: Pick<WebPropertyChangeRow, "pr_url" | "preview_url" | "placeholders_json" | "publish_ready"> & Partial<Pick<WebPropertyChangeRow, "property_host" | "branch" | "rebuilt_for" | "changed_pages_json">>,
  parts: readonly (Pick<WebPropertyChangePart, "repo" | "property_host" | "pr_url" | "preview_url"> & Partial<Pick<WebPropertyChangePart, "branch" | "changed_pages_json">>)[] = [],
  opts: { noApprovalAsk?: boolean } = {},
): string {
  const placeholders = list(row.placeholders_json);
  // 0244: a preview rebuilt for the partner's words says what it changed, in their words.
  const said = row.rebuilt_for?.trim().slice(0, 300) ?? "";
  const changed = said ? [`Changed since the last preview, as you asked: ${said.startsWith(FINISHING_HIS_ASK) ? said : `"${said}"`}.`] : [];
  // THE ONE CLEAN LINK (23 Sep 2026): the site's branch alias, never six URLs and HTML fragments.
  // 0257: plus one link per page the PR changed — /entry and /rules, never only the root.
  row = { ...row, preview_url: withChangedPages(cleanPreviewUrls(row.preview_url, pagesHostsOf(row.property_host ?? null), row.branch ?? ""), row.changed_pages_json) };
  if (parts.length) {
    return [
      `PREVIEW READY in ${parts.length} repos — one landing for all of them:`,
      ...changed,
      ...parts.map((p) =>
        `• ${p.repo} (${p.property_host}): ${p.preview_url ? `look at it here: ${withChangedPages(cleanPreviewUrls(p.preview_url, pagesHostsOf(p.property_host ?? null), p.branch ?? ""), p.changed_pages_json) ?? p.preview_url}` : "no preview deployment for this repo — the PR and its screenshots stand in for it"}. The PR: ${p.pr_url ?? "(none)"}.`,
      ),
      ...(placeholders.length ? [`Ships with ${placeholders.length} placeholder${placeholders.length === 1 ? "" : "s"}: ${placeholders.join("; ")}.`] : []),
      opts.noApprovalAsk ? NOT_ASKING_YET : `Reply "approved" to land every PR together, or "changes: …" to hold them all. Nothing lands without that word, and nothing lands unless every PR is green.${placeholders.length ? ` ("approved to production" also lands them and names the placeholders and you in the DONE email.)` : ""}`,
    ].join("\n");
  }
  return [
    `PREVIEW READY. ${row.preview_url ? `Look at it here: ${row.preview_url}` : "No preview deployment exists for this repo — the PR link and the screenshots stand in for it"}. The PR: ${row.pr_url ?? "(none)"}.`,
    ...changed,
    ...(placeholders.length ? [`Ships with ${placeholders.length} placeholder${placeholders.length === 1 ? "" : "s"}: ${placeholders.join("; ")}.`] : []),
    opts.noApprovalAsk ? NOT_ASKING_YET : `Reply "approved" to land it, or "changes: …" to hold it. Nothing lands without that word.${placeholders.length ? ` ("approved to production" also lands it and names the placeholders and you in the DONE email.)` : ""}`,
  ].join("\n");
}

/** His latest words (the open answer, else the last one the rebuild carried) say not to ask him for "approved" yet. */
function noApprovalYet(row: Pick<WebPropertyChangeRow, "answers_json">, blockAnswer: string | null | undefined): boolean {
  return asksNoApprovalYet(blockAnswer?.trim() ? blockAnswer : list(row.answers_json).at(-1) ?? null);
}

/** The reply line when the partner asked not to be asked for "approved" yet (`asksNoApprovalYet`). */
const NOT_ASKING_YET = `Nothing lands until you say you are ready, as you asked, so there is nothing to approve yet. More edits: reply "changes: …".`;

/*
 * WHAT THE BUILD ANSWERED, IN HIS EMAIL (17 Nov 2026, wc_c548d043). Scooter asked "Tell me if you recommend a better
 * approach" and "Please confirm what's already done, what needs building and your estimate". Porter answered both in
 * the BUILD's notes and items, and the preview email carried only the link and the technical proof: the answers
 * stayed on the Mac. Composed here from the report, kept on the row, printed in the preview email. Pure.
 */
/*
 * A REFUSED BUILD'S ANSWERS STILL REACH HIM (partner tail, 19 Nov 2026, wc_c548d043). Scooter wrote "Flag any additional
 * cost before starting." The first BUILD answered "No cost" in its notes, was refused on a live-links check, and the
 * accepted retry's notes ("Only the live-links proof was missing…") replaced them: the preview email never said there
 * was no cost. The refused run's notes are kept on its history entry, and the accepted build of the same round carries
 * every one it does not already say.
 */
export function refusedNotesOf(report: Pick<LocalJobReport, "notes">): string | undefined {
  const notes = onlyRepliesWeKeep(String(report.notes ?? "").replace(/\s*\(cost \$[\d.]+\)\s*$/, "")).trim();
  return notes ? notes.slice(0, 1500) : undefined;
}

/** The notes of the REFUSED builds since the last accepted one, oldest first. Pure. */
export function refusedNotesThisRound(history: ReadonlyArray<{ phase?: unknown; status?: unknown; notes?: unknown }>): string[] {
  const out: string[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i]!;
    if (e.phase !== "BUILD") break;
    if (e.status === "REFUSED") {
      if (typeof e.notes === "string" && e.notes.trim()) out.unshift(e.notes.trim());
      continue;
    }
    // An "ok" directly followed by its own REFUSED is that refused run; any other ok is an accepted build: stop there.
    const next = history[i + 1];
    if (e.status === "ok" && (i === history.length - 1 || next?.status === "REFUSED")) continue;
    break;
  }
  return out;
}

export function withRefusedNotes(answers: string | null, refused: readonly string[]): string | null {
  const extra = refused.filter((n) => !(answers ?? "").includes(n.slice(0, 120)));
  if (!extra.length) return answers;
  return [answers ?? "", ...extra.map((n) => `From an earlier try this round: ${n}`)].filter(Boolean).join("\n\n").slice(0, 12000);
}

async function answersWithRefused(env: Env, cardId: string, report: Pick<LocalJobReport, "notes" | "items" | "answers" | "review_holds">): Promise<string | null> {
  const fresh = await readWebPropertyChange(env, cardId);
  let parsed: unknown = [];
  try {
    parsed = JSON.parse(fresh?.run_history_json || "[]");
  } catch {
    parsed = [];
  }
  return withRefusedNotes(buildAnswersText(report), refusedNotesThisRound(Array.isArray(parsed) ? parsed : []));
}

export function buildAnswersText(report: Pick<LocalJobReport, "notes" | "items" | "answers" | "review_holds">): string | null {
  const lines: string[] = [];
  /*
   * HIS QUESTIONS FIRST, EACH WITH ITS ANSWER (28 Nov 2026, wc_9f7312e4). Scooter asked how the build would be
   * sequenced, how fast a Luma event appears, how the feed is matched, whether a verified-email step fits. The build
   * answered every one in `proof`; the preview showed the done-lines and none of the answers. They lead, whole.
   */
  // One bullet per answer: the preview splits on line breaks, so an answer's own breaks become spaces.
  for (const a of report.answers ?? []) lines.push(`• Answered: "${a.question.replace(/\s+/g, " ")}" — ${a.answer.replace(/\s+/g, " ")}`);
  for (const i of report.items ?? []) {
    const note = (i.done_when ?? []).map((c) => c.note ?? "").find((n) => n.trim()) ?? i.note ?? "";
    // An item not done always says why (19 Nov 2026, wc_76e6d7ff): "Partly done" alone left the partner guessing.
    /*
     * "DONE" WITH A CHECK STILL OPEN IS NOT DONE (19 Nov 2026, wc_59ef2d40). The build marked "Confirm whether the live
     * dashboard reads and writes my real tracker" done, with its one answering check met:false, blocked_by after_land, and
     * the preview said "Done:" over a test name: Scooter's question went unanswered and looked answered. An item whose
     * check is still open says so, and says what it waits on.
     */
    /*
     * WHAT HOLDS IT, AS THE REVIEW RULED (28 Nov 2026): the label and the why come from the fresh-eyes review's ruling
     * on the open check (`review_holds`), never from keywords in the check's wording. Every item not done is NAMED to
     * him with its reason, so nothing the bar let through is a silent drop.
     */
    const open = (i.done_when ?? []).find((c) => String(c.check ?? "").trim() && c.met !== true);
    const ruling = reviewRuling(report.review_holds, i.item, open ? open.check : ITEM_STATE);
    const held = ruling?.held === true ? String(ruling.by ?? "") : "";
    const why = i.state === "done" && !open ? "" : (held && String(ruling?.why ?? "").trim()) || String(open?.check ?? "").trim() || String(i.note ?? "").trim() || ((i.done_when ?? []).find((c) => c.met !== true && c.note?.trim())?.note ?? "");
    const said = why ? why.replace(/\bRUNBOOK_FORBIDS:\s*/g, "the site's runbook says ") : note && /\b(?:confirm|answer|estimate|recommend|tell me)\b/i.test(String(i.item)) ? note : "";
    const label = heldLabel(ruling) ?? (open ? "Partly done" : i.state === "done" ? "Done" : i.state === "partial" ? "Partly done" : "Not done");
    const prefix = open && !held ? "still to check: " : "";
    lines.push(`• ${label}: ${String(i.item).slice(0, 200)}${said ? ` — ${prefix}${said.slice(0, 700)}` : ""}`);
  }
  const notes = String(report.notes ?? "").replace(/\s*\(cost \$[\d.]+\)\s*$/, "").trim();
  if (notes) lines.push("", notes.slice(0, 2500));
  const text = onlyRepliesWeKeep(lines.join("\n")).trimEnd();
  return text ? text.slice(0, 12000) : null;
}

/** "fu_sequoia_taylor" / "sequoia@…" → "Sequoia"; anything else (Porter's own approval) as it is. */
export function approverName(by: string | null | undefined): string | null {
  if (!by) return null;
  const p = PARTNERS.find((x) => x.firmUserId === by || x.email === by.toLowerCase());
  if (/^request:/.test(by)) return "the request (every decision carried a recommendation)";
  return p ? p.firstName : /built without asking/.test(by) ? "Porter (nothing to ask)" : /pre-approved/.test(by) ? `${PARTNERS.find((x) => by.startsWith(x.firmUserId))?.firstName ?? "the partner"} (pre-approved in the request)` : by;
}

/**
 * EVERY ASK OF THE ROUND, MARKED (15 Nov 2026, wc_c548d043). The preview listed one reply's words, clipped at 300
 * characters, and never said the other reply's asks were not built. A preview now lists every ask stored for his emails
 * (`partner_ask`, written with each "Got it") since the last preview or final email, whole, each marked: done when the
 * email arrived before the Mac took this build (a green build met its checks), not done yet when it came later.
 */
export async function askedThisRound(env: Env, cardId: string, resend: boolean): Promise<string[]> {
  const prev = await env.WP_OS_DB.prepare("SELECT sent_at FROM work_card_notice WHERE work_card_id = ?1 AND kind IN ('PREVIEW', 'DONE') AND sent = 1 AND cause NOT LIKE 'resend:%' ORDER BY sent_at DESC LIMIT 1 OFFSET ?2")
    .bind(cardId, resend ? 1 : 0)
    .first<{ sent_at: string }>();
  const asks = (
    await env.WP_OS_DB.prepare("SELECT a.words, m.received_at FROM partner_ask a JOIN inbound_message m ON m.id = a.inbound_message_id WHERE a.work_card_id = ?1 AND m.received_at > ?2 ORDER BY m.received_at ASC, a.seq ASC")
      .bind(cardId, prev?.sent_at ?? "")
      .all<{ words: string; received_at: string }>()
  ).results ?? [];
  if (!asks.length) return [];
  const brief = await env.WP_OS_DB.prepare(
    "SELECT claimed_at FROM subscription_seat_run WHERE work_card_id = ?1 AND run_kind = 'LOCAL_JOB' AND claimed_at IS NOT NULL AND status NOT IN ('QUEUED', 'CLAIMED') AND job_json LIKE '%\"phase\":\"BUILD\"%' ORDER BY claimed_at DESC LIMIT 1",
  )
    .bind(cardId)
    .first<{ claimed_at: string }>();
  return asks.map((a) =>
    brief && a.received_at <= brief.claimed_at
      ? `Done: "${a.words.trim()}" (built into this preview; its checks passed).`
      : `Not done yet: "${a.words.trim()}" (it arrived after this build started; the next build makes it, and you get one email when it is up).`,
  );
}

/**
 * PORTER'S PLAN AND PREVIEW EMAILS, COMPOSED FROM THE ROW (owner, 23 Sep 2026). The sweep asks for
 * this before it emails the requester; null for every other notice, which keeps the shared skeleton
 * (plus the current preview line, from `porterContext`). See `shared/work/porterNotices.ts`.
 */
export async function porterNoticeEmail(env: Env, cardId: string, kind: NoticeKind, detail: string = "", opts: { resend?: boolean; fyi?: boolean } = {}): Promise<NoticeEmail | null> {
  const row = await readWebPropertyChange(env, cardId);
  const ctx = await porterContext(env, cardId);
  if (!row || !ctx) return null;
  const missing = await missingFor(env, cardId);
  // THE QUESTION ITSELF — the card's `block_needed`, what would clear it — never the long sentence the
  // sweep wraps around it; the sweep's own detail only when the card carries none.
  const needed = (await env.WP_OS_DB.prepare("SELECT block_needed FROM work_card WHERE id = ?1").bind(cardId).first<{ block_needed: string | null }>())?.block_needed ?? "";
  const lines = (needed.trim() || detail).split("\n").map((l) => l.replace(/^[•·\-*]\s+/, "").trim()).filter(Boolean);
  if (kind === "PLAN") return planNotice({ title: ctx.title, asks: asksOf(row), missing, previewLine: ctx.previewLine, cardId, sites: ctx.sites, fyi: opts.fyi ?? false });
  if (kind === "PREVIEW") {
    // A preview's round counts the previews actually sent, re-sends of the same one excluded.
    const sent = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'PREVIEW' AND sent = 1 AND cause NOT LIKE 'resend:%'").bind(cardId).first<{ n: number }>();
    return previewNotice({ yesIsEnough: yourYesIsEnough(ctx.requestedBy), title: ctx.title, previewLine: ctx.previewLine, placeholders: list(row.placeholders_json), filled: list(row.filled_json), changed: (await rebuildWords(env, cardId, row)).forPartner, asked: await askedThisRound(env, cardId, opts.resend ?? false), round: Math.max(1, (sent?.n ?? 0) + (opts.resend ? 0 : 1)), cardId, sites: ctx.sites, decided: decidedSoFar(asksOf(row), list(row.answers_json), approverName(row.plan_approved_by)), answers: (await rebuildWords(env, cardId, row)).developer ? null : row.build_answers ?? null, noApprovalAsk: noApprovalYet(row, (await env.WP_OS_DB.prepare("SELECT block_answer FROM work_card WHERE id = ?1").bind(cardId).first<{ block_answer: string | null }>())?.block_answer) });
  }
  if (kind === "QUESTION") return questionNotice({ title: ctx.title, question: lines.slice(0, 12), previewLine: ctx.previewLine, missing: missing.map((m) => m.item), cardId });
  if (kind === "STUCK") return stuckNotice({ title: ctx.title, blockedBy: lines[0] ?? "something on our side stopped the work", next: lines[1] ?? "It is ours to fix; you don't need to do anything.", previewLine: ctx.previewLine, cardId });
  if (kind === "DONE") {
    // Every site that went live, from the LAND's own curl proof — each repo's, for a job over several.
    const parts = await readParts(env, cardId);
    const proof = [row.live_proof ?? "", ...parts.map((p) => p.live_proof ?? "")].join("\n");
    const merged = proof.trim()
      ? []
      : (parts.length ? parts : [row]).flatMap((p) => (p.merge_sha && p.pr_url ? [`${p.pr_url}, merged as ${p.merge_sha.slice(0, 7)}`] : []));
    return doneNotice({ title: ctx.title, proven: Boolean(proof.trim()), liveUrls: liveUrlsFrom(proof), merged, forced: forcedLine(row), missing: missing.map((m) => m.item), previewLine: ctx.previewLine, cardId });
  }
  return null;
}

/** Record the named bypass on the row. The 0329 trigger refuses anyone but an active managing partner. */
async function recordForce(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, byFirmUserId: string): Promise<WebPropertyChangeRow> {
  const now = new Date().toISOString();
  const placeholders = list(row.placeholders_json);
  await update(env, card.id, { forced_by: byFirmUserId, forced_at: now, forced_placeholders_json: JSON.stringify(placeholders) });
  const who = PARTNERS.find((p) => p.firmUserId === byFirmUserId)?.fullName ?? byFirmUserId;
  await appendFinding(env, card.id, `FORCED TO PRODUCTION by ${who} at ${now}: the preview gate is skipped and it lands on green with ${placeholders.length} placeholder${placeholders.length === 1 ? "" : "s"} — ${placeholders.join("; ") || "(none named)"}.`);
  await appendEvent(env, {
    eventType: "web_property_change.forced_to_production",
    actorType: "firm_user",
    actorId: byFirmUserId,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { placeholders },
  });
  return { ...row, forced_by: byFirmUserId, forced_at: now, forced_placeholders_json: JSON.stringify(placeholders) };
}

/** The line at the top of a forced landing's DONE email. */
export function forcedLine(row: Pick<WebPropertyChangeRow, "forced_by" | "forced_placeholders_json">): string | null {
  if (!row.forced_by) return null;
  const placeholders = list(row.forced_placeholders_json);
  const who = PARTNERS.find((p) => p.firmUserId === row.forced_by)?.fullName ?? row.forced_by;
  return `Landed to production with ${placeholders.length} placeholder${placeholders.length === 1 ? "" : "s"} by ${who}'s instruction: ${placeholders.join("; ") || "(none named)"}.`;
}

async function blockWithAsks(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, asks: readonly Ask[]): Promise<string> {
  return blockCard(env, card, {
    reason: "a_question_for_you",
    trying: card.title,
    employee: PORTER_NAME,
    who: whoFor(card),
    detail: [waitDetail("PLAN_APPROVAL"), askBlockText(asks, { publishReady: row.publish_ready !== 0, placeholders: list(row.placeholders_json) })].join("\n").slice(0, 900),
  });
}

/** BLOCK on the preview: the second question. Records when it was asked so the second approval is read against it. */
/**
 * What her reply to a preview asks to rebuild for (0240), from the reply reader's reading of it (`replyIntent.ts`:
 * the model ladder, the word lists only when no reader answered). Null: not a rebuild — an approval, a stop, and free
 * text, which the runner acts on by its intent (CONTINUE lands or rebuilds with the changes, STOP holds, QUESTION is
 * answered). The two phrases the doors write themselves are structure, read here. Pure.
 */
export function rebuildIntentFor(answer: string, r: ApprovalReading): "PREVIEW" | "PUBLISH" | "CHANGES" | null {
  if (decisionResolutionIn(answer)) return null;
  if (/^Attached: [^\n]+$/.test(answer.trim())) return "PREVIEW";
  if (answer.trim().replace(/[.!]+$/, "").toLowerCase() === MATERIALS_ADDED_PHRASE.toLowerCase()) return "PREVIEW";
  if (r.kind === "PUBLISH") return "PUBLISH";
  if (r.kind === "PREVIEW") return "PREVIEW";
  if (r.kind === "CHANGES") return "CHANGES";
  return null;
}

/**
 * THE ONE SWITCH FOR FREE-FORM REPLIES TO A PREVIEW (owner's decision, 27 Sep 2026): a reply read
 * as CONTINUE with no changes lands the preview, the same as "approved". Off, it is noted and the
 * preview waits for a keyword. Read from the kind's rules so a partner can flip it without a deploy;
 * ON when no row says otherwise.
 */
export const FREE_REPLY_LANDS_PREVIEW = "free_reply_lands_preview";
export function freeReplyLandsPreview(rules: Record<string, string>): boolean {
  return isOn(rules[FREE_REPLY_LANDS_PREVIEW] ?? "on");
}

/**
 * QUEUE THE REBUILD HER REPLY ASKED FOR (0240). CHANGES carries her words into the build whatever the
 * materials; PREVIEW and PUBLISH ask the Mac for a materials check first and rebuild only if the set
 * changed. PUBLISH is recorded like the named force — hers alone, with the time — as a landing
 * approval that binds to a build that goes green AFTER it, never to the preview she is looking at.
 */
async function requestRebuild(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, intent: "PREVIEW" | "PUBLISH" | "CHANGES", answer: string | null, rules: Record<string, string>, opts: { directedBy?: string | null; approvedToLand?: boolean; by?: Partner | null } = {}): Promise<RunOutcome> {
  const { directedBy = null, approvedToLand = false } = opts;
  // Whose words these are: the note's writer when it was a note, else the partner who answered the card. Never who asked.
  const partner = opts.by ?? answerer(card);
  const who = partner?.email ?? "somebody";
  const now = new Date().toISOString();
  const by = partner?.firmUserId ?? null;
  const patch: Partial<WebPropertyChangeRow> = { refresh_intent: intent, refresh_requested_at: now };
  if (intent === "CHANGES" && answer) {
    // The partner's answers are the partner's: a developer's instruction is the run's job, never one of his answers.
    if (!directedBy) patch.answers_json = JSON.stringify([...list(row.answers_json), answer.slice(0, PARTNER_ANSWER_MAX)]);
    // 0244: THE WORDS THIS REBUILD IS FOR. A remark or a worry is a change to make; the Mac gets
    // them as the run's whole job, and a build that moves nothing for them is a failed attempt.
    /*
     * A SECOND ROUND BEFORE THE FIRST WAS PREVIEWED ADDS TO IT (15 Nov 2026, wc_c548d043): the words the last rebuild
     * was for have not reached a preview yet, so they are still owed and stay in the job beside the new ones. A
     * developer's instruction is never joined to a partner's words (rebuildWords tells them apart by exact text).
     */
    const owed =
      !directedBy && row.rebuilt_for?.trim() && !row.rebuilt_for.startsWith(FINISH_ORIGINAL_ASK) && row.refresh_intent === "CHANGES" && !row.rebuilt_for.includes(answer.trim()) && !(await rebuildWords(env, card.id, row)).developer
        ? row.rebuilt_for.trim()
        : null;
    patch.rebuilt_for = (joinWords(owed, answer) ?? answer).slice(0, PARTNER_ANSWER_MAX);
  } else {
    patch.rebuilt_for = null;
  }
  if (intent === "PUBLISH" && by) Object.assign(patch, { land_approved_at: now, land_approved_by: by, publish_approved_at: now, publish_approved_by: by });
  // His "approved" opened the reply: the rebuild for his words lands on green (only a partner's own words).
  const landsAfter = intent === "CHANGES" && approvedToLand && !directedBy && by !== null;
  if (landsAfter) Object.assign(patch, { land_approved_at: now, land_approved_by: by });
  await update(env, card.id, patch);
  await appendFinding(
    env,
    card.id,
    directedBy
      ? `Rebuilding on the instruction of ${directedBy}.`
      : landsAfter
        ? `After the preview, ${who} approved it and wrote: "${(answer ?? "").slice(0, 200)}". Building his words into it; it lands on green and the live links follow — no second preview to approve.`
        : intent === "CHANGES"
        ? `After the preview, ${who} asked for changes ("${(answer ?? "").slice(0, 200)}"): rebuilding with them; a new preview follows.`
        : `After the preview, ${who} ${answer ? `replied "${answer.slice(0, 80)}"` : "pressed \"I added missing items\""}: checking the Drive folder and the files on the card for anything new. ${intent === "PUBLISH" ? "If something changed, it is filled in and published without another preview" : "If something changed, a new preview follows"}; if nothing did, she is told so.`,
  );
  const parked = await parkPhase(env, card, { ...row, ...patch } as WebPropertyChangeRow, "BUILD", rules);
  if (!parked.parked) return { finished: false, blocked: false, progressed: true, detail: parked.reason };
  return { finished: false, blocked: false, progressed: true, detail: `${intent === "CHANGES" ? "Changes after the preview" : "A materials check after the preview"}; BUILD queued for the Mac (${phaseModel(rules, "BUILD")}).` };
}

async function blockOnPreview(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow): Promise<string> {
  const why = await blockCard(env, card, {
    reason: "a_question_for_you",
    trying: card.title,
    employee: PORTER_NAME,
    who: whoFor(card),
    detail: [waitDetail("PREVIEW_APPROVAL", { what: cleanPreviewUrls(row.preview_url, pagesHostsOf(row.property_host ?? null, await loadRegistry(env)), row.branch ?? ""), noApprovalAsk: noApprovalYet(row, card.block_answer) }), previewBlockText({ ...row, rebuilt_for: (await rebuildWords(env, card.id, row)).forPartner }, await readParts(env, card.id), { noApprovalAsk: noApprovalYet(row, card.block_answer) })].join("\n").slice(0, 900),
  });
  await stampPreviewAtBlock(env, card.id);
  return why;
}

/**
 * THE CARD SAYS "PREVIEW EMAILED" ONLY WHERE A SEND IS ON RECORD (26 Dec 2026). The first email of a build leaves after
 * this block, and the send stamps it (`stampPreviewEmailed`). Where this build's email is already on record the stamp
 * moves to now, so an answer to the last round is never read again. Where it is not, a stamp left from an older build is
 * cleared: nothing says "emailed" for a build nobody was sent.
 */
async function stampPreviewAtBlock(env: Env, cardId: string): Promise<void> {
  const row = await readWebPropertyChange(env, cardId);
  if (!row) return;
  if (await previewSendOnRecord(env, cardId, previewCause(row), row.check_green_at)) {
    await update(env, cardId, { preview_emailed_at: new Date().toISOString() });
  } else if (row.preview_emailed_at && row.check_green_at && row.preview_emailed_at < row.check_green_at) {
    await update(env, cardId, { preview_emailed_at: null });
  }
}

/** A person's answer since `since`; the sweep's own "AUTO-RETRY: …" release is not anyone's reply. */
function personAnswered(card: WebPropertyChangeCard, since: string | null): boolean {
  const answer = answerSince(card, since);
  return Boolean(answer && !/^AUTO-RETRY:/.test(answer) && card.block_answered_by !== "work_sweep");
}

/** The rebuild asked for after the preview has not been built (its BUILD was never claimed, failed or moved nothing): queue it again. */
async function parkOwedRebuild(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, rules: Record<string, string>, lead = ""): Promise<RunOutcome> {
  const parked = await parkPhase(env, card, row, "BUILD", rules);
  if (!parked.parked) return { finished: false, blocked: false, progressed: true, detail: `${lead}${parked.reason}` };
  await appendFinding(env, card.id, `The rebuild asked for on ${(row.refresh_requested_at ?? "").slice(0, 10) || "the last reply"} has not reached a preview yet, so BUILD is queued again; the preview already sent is not offered as those changes.`);
  return { finished: false, blocked: false, progressed: true, detail: `${lead}The rebuild asked for after the preview is still owed; BUILD queued for the Mac (${phaseModel(rules, "BUILD")}).` };
}

/** Wait on the same preview, unless a rebuild is still owed: then the rebuild runs and the old preview is never re-offered. */
async function waitOnPreview(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, rules: Record<string, string>, lead = ""): Promise<RunOutcome> {
  if (row.refresh_intent) return parkOwedRebuild(env, card, row, rules, lead);
  const why = await blockOnPreview(env, card, row);
  return { finished: false, blocked: true, progressed: false, detail: `${lead}${why}` };
}

/**
 * ONE PREVIEW EMAIL PER ROUND OF THE PARTNER'S CHANGES, NOT ONE PER REBUILD (13 Nov 2026). A build
 * that went green for the developer's instruction (herself or her tail repairing the job) while the
 * partner already holds an unanswered preview email for the same link is recorded and waits on him
 * exactly as before, and is not mailed: the notice for this green is written to the ledger unsent, so
 * the sweep's "once per cause" finds it told. Every email he gets next (a reminder, an answer, the
 * next preview) is composed from the row, so it describes this build. A first preview, a new link, a
 * rebuild for his own words or one that finished his original ask is mailed as always.
 */
async function blockOnNewPreview(env: Env, card: WebPropertyChangeCard, before: WebPropertyChangeRow, fresh: WebPropertyChangeRow): Promise<string> {
  const cause = await rebuildWords(env, card.id, fresh);
  if (cause.developer && cause.partnerHoldsPreview) {
    const hosts = pagesHostsOf(fresh.property_host ?? null, await loadRegistry(env));
    const link = cleanPreviewUrls(fresh.preview_url, hosts, fresh.branch ?? "");
    const mailed = await env.WP_OS_DB.prepare("SELECT 1 AS one FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'PREVIEW' AND sent = 1 AND cause NOT LIKE ?2 LIMIT 1").bind(card.id, `${PREVIEW_FYI_PREFIX}%`).first<{ one: number }>();
    // A STAGED rebuild (its branch is the old one + "-next") has its own link on purpose: the one he holds stays as it was.
    const staged = Boolean(fresh.branch && before.branch && fresh.branch === `${before.branch}${STAGE_SUFFIX}`);
    if (mailed && link && (staged || link === cleanPreviewUrls(before.preview_url, hosts, before.branch ?? ""))) {
      await recordNotice(env, { cardId: card.id, kind: "PREVIEW", cause: previewCause(fresh), to: (card.requested_by_email ?? "").trim().toLowerCase(), messageId: null, sent: false, detail: `${QUIET_PREVIEW}: rebuilt on the developer's instruction; ${staged ? "staged on its own preview, the one already waiting on the partner is unchanged" : "the preview email already waiting on the partner carries the same link"}`, firmScope: card.firm_scope });
      await appendFinding(env, card.id, staged
        ? `No new preview email for this build: it was rebuilt on the developer's instruction and staged on its own preview (${link}); ${card.requested_by_email ?? "the partner"} still holds the earlier preview, which is unchanged. The next email he gets carries the new link.`
        : `No new preview email for this build: it was rebuilt on the developer's instruction, and ${card.requested_by_email ?? "the partner"} already holds a preview email for the same link and has not answered it. The link shows this build; the next email describes it.`);
    }
  }
  return blockOnPreview(env, card, fresh);
}

/**
 * WHAT THE BLOCKED EMAIL SAYS: the asks with their defaults, then the WHOLE PLAN, readable in the
 * mail. Read from `plan_text` — the row's own column since 0231 — never from the card's capped
 * `description`. `plan_deliverable_id` is read only for a card planned before 0231, whose plan
 * still lives in the deliverable that PLAN filed back then. The sweep calls this for a BLOCKED
 * card of this kind before it emails the requester.
 */
export async function blockedEmailDetail(env: Env, cardId: string): Promise<string | null> {
  const row = await readWebPropertyChange(env, cardId);
  if (!row || !row.plan_filed_at) return null;
  if ((await env.WP_OS_DB.prepare("SELECT block_context FROM work_card WHERE id = ?1").bind(cardId).first<{ block_context: string | null }>())?.block_context === LANDING_UNCLEAR_CONTEXT) return null;
  const plan = row.plan_text
    ? row.plan_text
    : row.plan_deliverable_id
      ? (await env.WP_OS_DB.prepare("SELECT body FROM deliverable WHERE id = ?1").bind(row.plan_deliverable_id).first<{ body: string }>())?.body ?? null
      : null;
  // THE PREVIEW EMAIL: the link, the PR, the placeholders and the proof — the second question.
  if (row.pr_url && row.check_state === "GREEN" && needsPreview(row) && !row.land_approved_at && !row.forced_by) {
    // The proof of a build the developer directed describes her instruction: it stays on the card, out of his email.
    const cause = await rebuildWords(env, cardId, row);
    const said = (await env.WP_OS_DB.prepare("SELECT block_answer FROM work_card WHERE id = ?1").bind(cardId).first<{ block_answer: string | null }>())?.block_answer ?? null;
    return [
      previewBlockText({ ...row, rebuilt_for: cause.forPartner }, await readParts(env, cardId), { noApprovalAsk: noApprovalYet(row, said) }),
      ...(cause.developer || !row.build_answers ? [] : ["", "WHAT YOU ASKED, ANSWERED:", "", row.build_answers]),
      ...(cause.developer ? [] : ["", "WHAT WAS PROVEN BEFORE THE PR:", "", row.build_proof ?? "(no proof text came back with the build)"]),
    ].join("\n");
  }
  // Only the PLAN email carries the plan; any other question (land it? stop? "you said no") is
  // the card's own words, which the sweep already holds.
  const blocked = await env.WP_OS_DB.prepare("SELECT block_needed FROM work_card WHERE id = ?1").bind(cardId).first<{ block_needed: string | null }>();
  if (row.plan_approved_at || !/The plan is in this email|NOT PUBLISH-READY/.test(blocked?.block_needed ?? "")) return null;
  const asks = asksOf(row);
  return [
    askBlockText(asks, { publishReady: row.publish_ready !== 0, placeholders: list(row.placeholders_json) }),
    "",
    "THE PLAN, in full:",
    "",
    plan ?? "(the plan document could not be read back — open it on the card)",
  ].join("\n");
}

/** The plan's missing materials: its own list, else each named placeholder as an item to send. Pure. */
export function missingFromPlan(report: Pick<LocalJobReport, "missing_materials" | "placeholders">): MissingMaterial[] {
  if (report.missing_materials && report.missing_materials.length) return report.missing_materials;
  return (report.placeholders ?? []).map((p) => ({ item: p, where: "the site, where the plan marks its placeholder" }));
}

/** What the DONE email says: the proof, not the process. A multi-repo job names every repo and its proof. */
export function doneSummary(row: WebPropertyChangeRow, parts: readonly WebPropertyChangePart[] = [], opts: { withoutBuildProof?: boolean } = {}): string {
  // A build the developer directed: its proof describes her instruction, so the partner's finished summary leaves it on the card.
  if (opts.withoutBuildProof) row = { ...row, build_proof: null };
  if (parts.length) {
    return [
      forcedLine(row) ?? "",
      `Landed ${parts.length} PRs in ${parts.length} repos, together:`,
      ...parts.map((p) =>
        [
          `• ${p.repo} (${p.property_host}): ${p.pr_url ?? "the PR"}${p.merge_sha ? ` as ${p.merge_sha.slice(0, 10)}` : ""}`,
          p.live_proof ? `  Live proof:\n${p.live_proof}` : "",
        ]
          .filter((l) => l.length > 0)
          .join("\n"),
      ),
      row.live_proof ? `Live proof:\n${row.live_proof}` : "",
      row.build_proof ? `Build proof:\n${row.build_proof}` : "",
      list(row.decided_json).length ? `Decided without asking: ${list(row.decided_json).join("; ")}` : "",
    ]
      .filter((l) => l.length > 0)
      .join("\n\n");
  }
  return [
    forcedLine(row) ?? "",
    `Landed ${row.pr_url ?? "the PR"}${row.merge_sha ? ` as ${row.merge_sha.slice(0, 10)}` : ""} on ${row.property_host ?? row.target_repo}.`,
    row.live_proof ? `Live proof:\n${row.live_proof}` : "",
    row.build_proof ? `Build proof:\n${row.build_proof}` : "",
    list(row.decided_json).length ? `Decided without asking: ${list(row.decided_json).join("; ")}` : "",
  ]
    .filter((l) => l.length > 0)
    .join("\n\n");
}

async function finishCard(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow): Promise<string> {
  const finding = doneSummary(row, await readParts(env, card.id), { withoutBuildProof: (await rebuildWords(env, card.id, row)).developer });
  await appendFinding(env, card.id, finding);
  let deliverableId: string | null = null;
  try {
    const filed = await deliver(
      env,
      { type: "SYSTEM", roles: [], firmScopes: [card.firm_scope] },
      {
        kind: "employee_finding",
        title: card.title,
        body: finding,
        preparedBy: PORTER_NAME,
        preparedFor: (card.requested_by_email ? partnerByEmail(card.requested_by_email)?.firmUserId : null) ?? PREVIEW_PARTNER.firmUserId,
        sourceType: "work_card",
        sourceId: card.id,
      },
    );
    deliverableId = filed.id;
  } catch (err) {
    await appendEvent(env, {
      eventType: "deliverable.not_filed",
      actorType: "system",
      actorId: "web_property_change",
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { detail: String(err).slice(0, 300) },
    });
  }
  await handOver(env, { ...card, kind: WEB_PROPERTY_CHANGE_KIND, preview_first: card.preview_first ?? null, preview_owner_id: card.preview_owner_id ?? null, result_recipient: card.result_recipient ?? null, requested_by_email: card.requested_by_email ?? null }, { employee: PORTER_NAME, finding, deliverableId });
  /*
   * A FORCED LANDING IS TOLD TO BOTH PARTNERS. The requester gets the DONE reply on their thread
   * (the sweep's `announceOutcome`); the OTHER partner gets the same top line through the lane,
   * so the one who did not force it knows what shipped with placeholders and on whose word.
   */
  if (row.forced_by) {
    const requester = card.requested_by_email ? partnerByEmail(card.requested_by_email) : null;
    for (const other of PARTNERS.filter((p) => p.firmUserId !== (requester?.firmUserId ?? row.forced_by))) {
      try {
        await sendOrPreview(env, {
          kind: "relay",
          to: other.email,
          email: {
            employee: PORTER_NAME,
            what: `landed to production with placeholders — ${card.title.replace(/^From [^:]+@[^:]+:\s*/i, "").slice(0, 60)}`,
            tldr: forcedLine(row)!,
            sections: [
              { label: "What shipped", bullets: [`${row.pr_url ?? "the PR"}${row.merge_sha ? ` as ${row.merge_sha.slice(0, 10)}` : ""} on ${row.property_host ?? row.target_repo}`] },
              { label: "Your call", bullets: ["Nothing — this is so you know. The card carries the placeholder list and the proof."] },
            ],
            details: finding,
          },
          objectType: "work_card",
          objectId: card.id,
          firmScope: card.firm_scope,
          cardKind: WEB_PROPERTY_CHANGE_KIND,
          workCardId: card.id,
          cardAsked: null,
          tickedByFirmUserId: null,
          requestedByEmail: other.email,
          what: card.title,
        });
      } catch (err) {
        await appendEvent(env, { eventType: "work_card.handover_failed", actorType: "system", actorId: "web_property_change", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { to: other.email, detail: String(err).slice(0, 300) } });
      }
    }
  }
  await update(env, card.id, { phase: "DONE" });
  // The 0219 trigger checks pr_url, check_green_at and merge_sha on the row before this succeeds.
  await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE', next_action = NULL WHERE id = ?1").bind(card.id).run();
  return finding;
}

/**
 * BOTH SEATS SPENT: WAIT FOR THE RESET (1 Oct 2026). Claude Code and Codex both said their plan is out of usage, so
 * nobody can run this phase until one resets. That is not the phase's failure and not a question for anybody:
 * no attempt is charged (the sweep hands the claim's attempt back for a `progressed` outcome), nobody is emailed
 * and the card is not blocked. It is leased until the earlier reset, says so on its face, and the next tick
 * after that parks the same phase again — by itself. A plan still spent at that moment simply holds it again.
 */
export async function holdUntilAPlanResets(env: Env, card: { id: string; firm_scope: string }, phase: string, waitSeconds: number, said: string, now = new Date()): Promise<RunOutcome> {
  const seconds = Math.min(Math.max(Math.round(waitSeconds), 60), 7 * 24 * 60 * 60);
  const until = new Date(now.getTime() + seconds * 1000).toISOString();
  const when = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(until));
  const what = /^NAMED WAIT \[MODEL_MISSING\]/.test(said) ? "The AI program on the Mac could not start" : /NAMED WAIT \[FIRST_RUN_RATE_LIMITED\]/.test(said) ? "The preview's own request limit is used up" : "Both AI plans (Claude Code and Codex) are out of usage";
  const line = `${what} · ${phase.toLowerCase()} starts again by itself at about ${when} Central`;
  await env.WP_OS_DB.prepare("UPDATE work_card SET waiting_until = ?2, waiting_for = ?3, next_action = ?3 WHERE id = ?1").bind(card.id, until, line).run();
  await appendFinding(env, card.id, `${line}. ${said.slice(0, 600)}`);
  await appendEvent(env, {
    eventType: "work_card.waiting_for_reset",
    actorType: "system",
    actorId: "web_property_change",
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { phase, until, seconds },
  });
  return { finished: false, blocked: false, progressed: true, held: true, waitUntil: until, detail: line };
}

/**
 * A run a person or the partner tail stopped deliberately (a known-bad input), as its resolution says.
 * Only an ABANDONED run's resolution is read; the reaper's own closings never say this.
 */
export function stoppedOnPurpose(resolution: string | null | undefined): boolean {
  return /^\s*stopped by (the partner tail|sequoia|the developer|a partner)\b|known-bad input/i.test(resolution ?? "");
}

/** A plan left work in a registered repo the job does not have: that repo joins the job's parts, and the next PLAN is over all of them. */
async function addReposToJob(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, repos: readonly string[]): Promise<void> {
  const ask = readWebPropertyAsk((await env.WP_OS_DB.prepare("SELECT request_json FROM work_card WHERE id = ?1").bind(card.id).first<{ request_json: string | null }>())?.request_json ?? null);
  if (!ask || row.target_repo === UNRESOLVED_REPO) return;
  const registry = await loadRegistry(env);
  const hosts = (row.property_host ?? "").split(",").map((h) => h.trim());
  const now = registry.filter((p) => repoNames(row.target_repo).includes(p.repo) && (hosts.some((h) => holdsHost(p, h)) || !row.property_host));
  const parts = partsFor([...now, ...registry.filter((p) => repos.includes(p.repo))], ask.ask, registry);
  if (parts.length < 2) return;
  await openWebPropertyChange(env, { cardId: card.id, ask: { ...ask, target_repo: parts.map((p) => p.repo).join(" + "), property_host: parts.map((p) => p.property_host).join(", "), site: parts.map((p) => p.site).join(", "), property_unresolved: false, parts }, firmScope: card.firm_scope, assumedFrom: row.property_assumed_from });
  await appendFinding(env, card.id, `The plan left work in ${repos.join(" and ")}, so ${repos.length === 1 ? "that repo is" : "those repos are"} part of this job now: one plan, one PR per repo.`);
}

/**
 * Apply what the Mac reported for the run the row holds. Clears the lease either way.
 */
export async function applyReport(
  env: Env,
  card: WebPropertyChangeCard,
  row: WebPropertyChangeRow,
  run: SeatRunRow,
  rules: Record<string, string>,
  readAgain: SeatRead = PLAN_READER,
): Promise<RunOutcome> {
  await update(env, card.id, { current_run_id: null, last_report: (run.output_text ?? run.error ?? "").slice(0, 16000) });

  if (run.status !== "REPORTED") {
    const why = run.error ?? run.resolution ?? `the run ended ${run.status}`;
    await recordHistory(env, row, { run_id: run.id, phase: row.phase, status: run.status, reason: why.slice(0, 300) });
    await appendFinding(env, card.id, `${row.phase} did not finish on the Mac: ${why}`);
    const stopped = row.phase === "LAND"
      ? (await settleIfAlreadyMerged(env, card, { ...row, current_run_id: null })) ?? (await settleStop(env, card, { ...row, current_run_id: null }, null))
      : null;
    if (stopped) return stopped;
    if (run.status === "ABANDONED" && stoppedOnPurpose(run.resolution)) {
      /*
       * A RUN STOPPED ON PURPOSE IS NOT A FAILED ATTEMPT (15 Nov 2026, wc_c548d043…). The partner tail
       * stopped Porter's BUILD because it was building from Scooter's reply cut at 4,000 characters
       * (her rule, 9 Oct 2026: stop the build first, preview second). The sweep counted that stop as
       * "Attempt 2 of 3 did not get anywhere", so the corrected rebuild ran on its LAST attempt: one
       * sleeping-Mac hiccup and the job would have given up. The stop was a decision, not a failure:
       * the phase is queued again and no attempt is spent.
       *
       * CHECKED BEFORE "NOBODY PICKED IT UP" (18 Nov 2026, wc_c548d043, twice): a tail stops a known-bad BUILD
       * before the Mac claims it, so the run is ABANDONED with no claimer. Read as a sleeping Mac, the card was
       * Blocked on Scooter, "Waiting on: the Mac", with no rebuild queued. A stop on purpose is never a queue ceiling.
       */
      return { finished: false, blocked: false, progressed: true, detail: `${row.phase} stopped on purpose and queued again: ${why.slice(0, 200)}` };
    }
    if (run.status === "ABANDONED" && !run.claimed_by) {
      /*
       * Nobody picked it up inside the queue ceiling (eighteen hours for a website job). A fault to
       * look at, with the lane named — and addressed to the OWNER OF THE MAC, never the requesting
       * partner (28 Sep 2026): a Mac that has been away for eighteen hours is hers to wake, and the
       * partner already heard once that the lane is asleep (`sendAsleep`). They must never be told
       * "Blocked" for a laptop lid.
       */
      // 0253: an infrastructure wait, in the three-part shape; it clears itself and the email says so.
      // Each miss is released by itself when the Mac is back (`releaseMacAsleepBlocks`); the third is not a nap.
      const missed = (await macMissedRuns(env, card.id)).length;
      if (missed >= MAC_ASLEEP_TRIES) {
        const stopped = await blockCard(env, card, {
          reason: "a_question_for_you",
          trying: card.title,
          employee: PORTER_NAME,
          who: whoFor(card),
          detail: waitDetail("TRIED_AND_STOPPED", { what: `${missed} times`, why: "the job was queued for the Mac each time and no machine picked it up, even after the Mac was back" }).slice(0, 900),
        });
        return { finished: false, blocked: true, progressed: false, detail: stopped };
      }
      const why2 = await blockCard(env, card, {
        reason: "a_question_for_you",
        trying: card.title,
        employee: PORTER_NAME,
        who: whoFor(card),
        detail: waitDetail("MAC_ASLEEP", { why: dueLine(readWebPropertyAsk(card.request_json)?.due) }).slice(0, 900),
        // WHY IT IS BLOCKED, AS A FACT (22 Nov 2026): the only block `releaseMacAsleepBlocks` may release. Any later block
        // (a partner's real question, a hold, a key) is written by `blockCard` too, which replaces this with its own.
        context: macAsleepContext(run.id),
      });
      return { finished: false, blocked: true, progressed: false, detail: why2 };
    }
    return { finished: false, blocked: false, progressed: false, detail: `${row.phase} on the Mac: ${why}` };
  }

  const { report, problem } = readLocalJobReport(run.output_text);
  // A partner's stop met this landing on the Mac: what GitHub shows decides who won, before anything else is said.
  // A landing that did not bring back its merge may already be on GitHub (landed by hand): ask before counting it.
  const landedElsewhere = row.phase === "LAND" && !(report?.status === "ok" && (report.merge_sha || report.parts?.length))
    ? await settleIfAlreadyMerged(env, card, { ...row, current_run_id: null })
    : null;
  if (landedElsewhere) return landedElsewhere;
  const stopped = row.phase === "LAND" ? await settleStop(env, card, { ...row, current_run_id: null }, report) : null;
  if (stopped) return stopped;
  if (!report) {
    await recordHistory(env, row, { run_id: run.id, phase: row.phase, status: "UNREADABLE", reason: problem });
    return { finished: false, blocked: false, progressed: false, detail: `${row.phase} reported something the OS could not read: ${problem}` };
  }
  await recordHistory(env, row, { run_id: run.id, phase: report.phase, status: report.status, reason: (report.reason ?? "").slice(0, 300) });

  /*
   * #363: EVERY ASK IS BUILT IN THE JOB OR THE PARTNER IS ASKED (owner ruling, 13 Nov 2026). A plan
   * that leaves an ask unaccounted for, or puts off work the partner did not date, is refused before
   * anything of it is applied: a failed attempt that says why, on the card and to the next PLAN.
   */
  if (report.phase === "PLAN" && report.status === "ok") {
    const shared = await (await import("./driveShares")).driveFilesFor(env, card.id);
    const partnerText = [row.request_text ?? "", row.ask ?? "", ...list(row.answers_json), ...shared.map((f) => f.text ?? "")].join("\n");
    const mine = repoNames(row.target_repo);
    const otherRepos = [...new Set((await loadRegistry(env)).map((p) => p.repo))].filter((r) => !mine.includes(r));
    const problems = planProblems({ partnerText, accounting: report.accounting, asks: report.asks, deferred: report.deferred, placeholders: report.placeholders, otherRepos });
    if (problems.length) {
      const added = [...new Set(placeholdersInOtherRepos(report.placeholders, otherRepos).map((x) => x.repo))];
      if (added.length) await addReposToJob(env, card, row, added);
      const line = refusalLine(problems);
      await recordHistory(env, { ...row, run_history_json: (await readWebPropertyChange(env, card.id))?.run_history_json ?? row.run_history_json }, { run_id: run.id, phase: "PLAN", status: "REFUSED", reason: line.slice(0, 1200) });
      await appendFinding(env, card.id, line);
      return { finished: false, blocked: false, progressed: false, detail: line.slice(0, 600) };
    }
    if (report.accounting?.length) await appendFinding(env, card.id, `Per ask: ${report.accounting.map((a) => `${a.ask.slice(0, 120)} → ${a.how === "build" ? `built in this job, done when: ${(a.done_when ?? []).join(" · ").slice(0, 300)}` : a.how === "question" ? "asked of the partner" : "later, on the partner's own date"}`).join("; ")}`);
  }

  /*
   * THE v1.0 BAR (owner, 13 Nov 2026: "v1.0 final with persistence and veteran UX/UI POV"). An ok BUILD reports every
   * item against the done-when checks its plan set; one not finished, and not ruled held by the fresh-eyes review (nor
   * held by a listed key or file), is REFUSED before any of it is applied: no preview email, a failed attempt that says why, retried on the
   * same branch. A several-repo report that rebuilt nothing (every PR re-observed) carries no items and is not judged again.
   */
  // `other_part` holds only for one of this report's own repos; a single-repo report has none (everyAsk.checkedHolds).
  // A ruling whose item the review reworded is tied back by the check it quotes (everyAsk.boundHolds, 5 Dec 2026).
  if (report.review_holds) report.review_holds = boundHolds(checkedHolds(report.review_holds, (report.parts ?? []).map((p) => String(p.repo ?? ""))), report.items);
  if (report.phase === "BUILD" && report.status === "ok" && !(report.parts?.length && report.items === undefined)) {
    const problems = buildProblems({ items: report.items, missingSecrets: report.missing_secrets?.length ?? 0, missingMaterials: report.missing_materials?.length ?? 0, reviewHolds: report.review_holds });
    if (problems.length) {
      const line = buildRefusalLine(problems);
      await recordHistory(env, { ...row, run_history_json: (await readWebPropertyChange(env, card.id))?.run_history_json ?? row.run_history_json }, { run_id: run.id, phase: "BUILD", status: "REFUSED", reason: line.slice(0, 1200), notes: refusedNotesOf(report) });
      await appendFinding(env, card.id, line);
      return { finished: false, blocked: false, progressed: false, detail: line.slice(0, 600) };
    }
    // An item the review ruled another job's is its own site job, filed now, never dropped — unless an open card the
    // review named already carries it (it is named on this card, and nothing is filed twice).
    for (const s of splitOffItems(report.items, report.review_holds).slice(0, 5)) {
      const owner = s.on_card ? await openCardNamed(env, s.on_card, card.id) : null;
      if (owner) await appendFinding(env, card.id, `"${s.item.slice(0, 200)}" is already on open card ${owner.id}; not filed again. The review: ${s.words}`);
      else await deferWork(env, card, row, { ask: s.item, due_at: new Date().toISOString(), words: `The review: ${s.words}`, site_change: true });
    }
  }

  // 0253: what the repo itself said, the keys the vault lacks (only with the lookup that proves it), the runs.
  const absorbed = await absorbRepoReport(env, card, row, report);
  if (absorbed) return absorbed;

  /*
   * SPENDING IS THE OWNER'S, AND IT EMAILS NOBODY (13 Nov 2026). The Mac turned a result that would cost money (a
   * domain, a paid plan, a store fee, a paid key) into a named stop before anything ran. The card is held on her
   * with what it needs; no partner email, no attempt charged, no retry that could try again to buy it.
   */
  if (report.status === "failed" && (report.reason ?? "").startsWith(SPEND_STOP)) {
    const line = `Needs money spent, which only the owner approves — nothing was bought: ${(report.reason ?? "").slice(SPEND_STOP.length).trim().slice(0, 600)}`;
    await env.WP_OS_DB.prepare("UPDATE work_card SET waiting_until = ?2, waiting_for = ?3, next_action = ?3 WHERE id = ?1").bind(card.id, new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(), line.slice(0, 900)).run();
    await appendFinding(env, card.id, `${SPEND_STOP} ${line}`);
    await appendEvent(env, { eventType: "work_card.spend_needs_owner", actorType: "system", actorId: "web_property_change", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { phase: report.phase, reason: (report.reason ?? "").slice(0, 1200) } });
    return { finished: false, blocked: false, progressed: true, held: true, detail: line.slice(0, 600) };
  }

  if (report.status === "failed" && typeof report.waits_seconds === "number") {
    // The repos of a several-repo BUILD that finished before the wait are recorded, as they are on a failure.
    if (report.phase === "BUILD" && report.parts?.length) await recordPartReports(env, card.id, report.parts, "BUILD");
    return holdUntilAPlanResets(env, card, report.phase, report.waits_seconds, report.reason ?? "");
  }

  if (report.status === "blocked") {
    /*
     * A MAC "BLOCKED" IS NEVER A QUESTION FOR THE PARTNER (21 Sep 2026). The partner's decisions
     * travel as the plan's `asks`, through applyPlan and the plan email. A script that says
     * "blocked" with free text is the LANE unable to proceed — on 21 Sep a stale claimer said
     * "no Drive FOLDER is on the card" (a stop deleted from the repo eight hours earlier), this
     * turned it into "a question for you", emailed Scooter to send a folder link for a photo he
     * had attached, and parked the card for a 24-hour nag. Nothing would have moved it again but
     * a person. So: the first two "blocked" reports are failed attempts (the sweep retries, the
     * claimer may have been fixed or restarted in between); the third is a lane fault addressed
     * to the OWNER, never to the requesting partner, and it says what the Mac said.
     */
    const why = report.reason!.slice(0, 900);
    await appendFinding(env, card.id, `${report.phase} on the Mac could not proceed: ${why}`);
    if (card.work_attempts < 3) {
      return { finished: false, blocked: false, progressed: false, detail: `${report.phase} could not proceed on the Mac (attempt ${card.work_attempts}): ${why}` };
    }
    // 0253: after the bound, ONE email to the partner who asked — what was tried, and the reply that clears it.
    const blocked = await blockCard(env, card, {
      reason: "a_question_for_you",
      trying: card.title,
      employee: PORTER_NAME,
      who: whoFor(card),
      detail: waitDetail("TRIED_AND_STOPPED", { what: `${report.phase} three times`, why }).slice(0, 900),
    });
    return { finished: false, blocked: true, progressed: false, detail: blocked };
  }
  if (report.status === "failed") {
    // A multi-repo BUILD or LAND that stopped part way still reports what it did per repo: PRs
    // opened, or merges that happened before a later repo refused. Recorded, so the next attempt
    // resumes rather than repeats (a merged part is never landed twice).
    if (report.parts?.length && (report.phase === "BUILD" || report.phase === "LAND")) {
      const parts = await recordPartReports(env, card.id, report.parts, report.phase);
      const agg = aggregateParts(parts);
      await update(env, card.id, { pr_url: agg.pr_url, check_state: agg.check_state, check_green_at: agg.check_green_at, preview_url: agg.preview_url, build_proof: agg.build_proof });
    }
    await appendFinding(env, card.id, `${report.phase} failed on the Mac: ${report.reason}`);
    if ((report.reason ?? "").includes(HELD_STUCK_STOP)) await handHeldStuckToChief(env, card);
    // A PRIVACY STOP IS NOT A FAILED ATTEMPT (2 Jan 2027): the same work would stop again. The partner hears which file
    // and what clears it, on the first try. A check that could not run keeps its retries.
    if ((report.reason ?? "").includes(PRIVATE_HELD_STOP)) {
      const blocked = await blockCard(env, card, {
        reason: "a_question_for_you",
        trying: card.title,
        employee: PORTER_NAME,
        who: whoFor(card),
        detail: waitDetail("PRIVATE_HELD", { why: privateHeldWhy(report.reason!) }).slice(0, 900),
      });
      return { finished: false, blocked: true, progressed: false, detail: blocked };
    }
    return { finished: false, blocked: false, progressed: false, detail: `${report.phase} failed: ${report.reason}` };
  }

  if (report.status === "unchanged") return applyUnchanged(env, card, row, report);
  if (report.phase === "PLAN") return applyPlan(env, card, row, report, run.created_at, readAgain);
  /*
   * A REBUILD THAT MOVED NOTHING IS NOT A PREVIEW (0244, 28 Sep 2026). Scooter wrote "I don't know
   * if people know they can scroll on the flyers"; the Mac's BUILD found the branch already had
   * commits, verified them, changed nothing, reported ok — and Porter sent him the same preview
   * email a second time. The script now reports whether the branch head moved; a CHANGES rebuild
   * whose head did not move is a failed attempt: the next BUILD carries the same words, and after
   * three the card is STUCK for the owner. No email goes out for a build that built nothing.
   */
  if (report.phase === "BUILD" && row.refresh_intent === "CHANGES" && report.changed !== true) {
    const asked = (row.rebuilt_for ?? list(row.answers_json).at(-1) ?? "").slice(0, 300);
    await appendFinding(env, card.id, `The rebuild for "${asked}" came back with no new commit on the branch (attempt ${card.work_attempts}) — nothing changed, so no new preview was sent. The next attempt must make the change.`);
    // The detail can become a partner's STUCK email after three attempts: it quotes only what he may read.
    const shown = row.rebuilt_for ? (await rebuildWords(env, card.id, row)).forPartner : asked;
    return { finished: false, blocked: false, progressed: false, detail: `BUILD moved nothing for ${shown ? `the partner's request ("${shown.slice(0, 120)}")` : "the instruction on the card"}: no commit on the branch, so no new preview. It runs again.` };
  }
  if (report.phase === "BUILD" && report.carried_jobs?.length) await foldCarriedJobs(env, card, row, report.carried_jobs);
  // 0240: the material set this build used, and what it filled in since the last preview.
  // 15 Nov 2026 (wc_c548d043): filled ONLY when material for it arrived — never because the build stopped listing it.
  let stillMissing: MissingMaterial[] | null = null;
  if (report.phase === "BUILD") {
    const beforeItems = eachMissingOnce(await missingFor(env, card.id));
    // The builder copies the line it was shown, "item — where": that is the card's own item, never a new one.
    const listed = report.missing_materials ? eachMissingOnce(report.missing_materials, beforeItems) : null;
    const before = beforeItems.map((m) => m.item);
    const after = listed ? listed.map((m) => m.item) : before;
    const since = [row.preview_emailed_at, row.plan_filed_at].filter((x): x is string => Boolean(x)).sort().pop() ?? "";
    const newFiles = (await attachmentsFor(env, card.id)).filter((a) => (a.created_at ?? "") > since).map((a) => a.filename);
    const driveChanged = Boolean(report.materials && row.materials_fingerprint && report.materials !== row.materials_fingerprint);
    const hisWords = [row.rebuilt_for ?? "", card.block_answer ?? ""].join("\n");
    const { filled, refused } = filledByBuild(before, after, (report.filled_materials ?? []).map((c) => ({ ...c, item: knownMissing(c.item, beforeItems)?.item ?? c.item })), { hisWords, newFiles, driveChanged });
    if (refused.length) await appendFinding(env, card.id, `Not counted as filled in (the material named for it did not arrive): ${refused.map((r) => `${r.item} (from "${r.from.slice(0, 80)}")`).join("; ")}.`);
    const kept = beforeItems.filter((m) => !after.includes(m.item) && !filled.includes(m.item));
    const visible = report.visible_placeholders ?? [];
    stillMissing = [...(listed ?? beforeItems.filter((m) => after.includes(m.item))), ...kept];
    // The page itself still shows placeholders the lists omit: they are named, so the count is never 0 over them.
    if (!stillMissing.length && visible.length) stillMissing = [...new Set(visible)].slice(0, 12).map((v) => ({ item: v, where: "on the preview page" }));
    if (kept.length) await appendFinding(env, card.id, `Still missing, though this build stopped listing ${kept.length === 1 ? "it" : "them"} (no material arrived for ${kept.length === 1 ? "it" : "them"}): ${kept.map((m) => m.item).join("; ")}.`);
    // A rebuild for new words that names no change is not called by the last round's name (0328): today's subject instead.
    const change_name = report.change_name ?? (row.refresh_intent === "CHANGES" ? null : (row.change_name ?? null));
    await update(env, card.id, { ...(report.materials ? { materials_fingerprint: report.materials } : {}), filled_json: JSON.stringify(filled), refresh_intent: null, change_name });
    row = { ...row, change_name, ...(report.materials ? { materials_fingerprint: report.materials } : {}), filled_json: JSON.stringify(filled), refresh_intent: null };
    if (filled.length) await appendFinding(env, card.id, `Filled in by this build: ${filled.join("; ")}.`);
  }
  // AFTER A REBUILD (0237): what is STILL missing, re-checked against the re-mapped package, replaces
  // the plan's list — the preview and DONE emails name only what did not arrive. Not reported: stands.
  if (report.phase === "BUILD" && stillMissing && (report.missing_materials || stillMissing.length)) {
    await recordMissing(env, card.id, stillMissing);
    await update(env, card.id, { placeholders_json: JSON.stringify(stillMissing.map((m) => m.item)) });
    row = { ...row, placeholders_json: JSON.stringify(stillMissing.map((m) => m.item)) };
  }
  // Said while the partner looks at the preview, so the review is not first asked for after their yes (31 Dec 2026).
  if (report.phase === "BUILD" && report.review_needed) await appendFinding(env, card.id, `Review needed now, the preview still goes out: ${report.review_needed}`);
  if (report.phase === "BUILD") return applyBuild(env, card, row, report, rules);
  return applyLand(env, card, row, report);
}

/**
 * AN ITEM IS FILLED IN ONLY WHEN THE BUILDER SAYS SO AND THE MATERIAL IT NAMES ARRIVED (#611, 28 Nov 2026).
 * Replaces `filledBy` (15 Nov 2026, #451), which guessed: an item the build stopped listing counted as filled when
 * ANY file arrived or half its words appeared in his reply. On wc_9f7312e4 the build reworded Ila Corcoran's
 * headshot and synopsis, an unrelated give-and-take PDF had arrived, and the preview told Scooter they were
 * "Filled in" while listing them as still missing. Now meaning is the builder's (it read the files), and the OS
 * checks only facts: the item is on the card's list, it is not still listed, and the claimed source is a file
 * that arrived since the last preview, a changed Drive folder, or words he actually wrote. A permission ("the
 * client's OK") is never filled from a file, only from his words. Pure.
 */
const PERMISSION = /\b(?:ok|okay|permission|consent|approv\w*|sign[- ]?off|allowed|cleared)\b/i;
const squash = (t: string): string => t.toLowerCase().replace(/[‘’]/g, "'").replace(/[^a-z0-9'.]+/g, " ").trim();
export function filledByBuild(
  before: readonly string[],
  after: readonly string[],
  claims: ReadonlyArray<{ item: string; from: string }>,
  seen: { hisWords: string; newFiles: readonly string[]; driveChanged: boolean },
): { filled: string[]; refused: Array<{ item: string; from: string }> } {
  const words = squash(seen.hisWords);
  const files = seen.newFiles.map((f) => squash(f)).filter(Boolean);
  const stillListed = new Set(after.map(squash));
  const filled: string[] = [];
  const refused: Array<{ item: string; from: string }> = [];
  for (const claim of claims) {
    const item = before.find((b) => squash(b) === squash(claim.item));
    if (!item || stillListed.has(squash(item)) || filled.includes(item)) continue;
    const from = squash(claim.from).replace(/^"|"$/g, "");
    const quoted = from.length >= 8 && words.includes(from);
    const fileArrived = files.some((f) => from.includes(f) || (from.length >= 6 && f.includes(from)));
    const ok = PERMISSION.test(item) ? quoted && PERMISSION.test(claim.from) : quoted || fileArrived || seen.driveChanged;
    if (ok) filled.push(item);
    else refused.push({ item, from: claim.from });
  }
  return { filled, refused };
}

/**
 * NOTHING NEW ARRIVED (0240). She replied "preview" or "publish", or pressed "I added missing items",
 * and the Mac found the same folder and the same files the last build used — so it built nothing.
 * She is told once, in words; a "publish" approval is withdrawn (it was for new materials, and there
 * are none), and the card waits on the SAME preview, whose approval still binds.
 */
/**
 * WHAT EVERY REPORT MAY CARRY SINCE 0253, read in one place:
 *   · `repo_facts` — the host, Pages project and secret NAMES the duty read from the repo's own
 *     config and RUNBOOK → the registry row (never from the email);
 *   · `missing_secrets` — keys the vault does not hold. REFUSED unless the report also carries the
 *     vault lookup that proves it searched (names only): "we have many api keys in the vault and any
 *     job should always check the vault first" (owner, 6 Oct 2026). A refused report is a failed
 *     attempt, retried, never a question for the partner;
 *   · `runs` — the RUNBOOK-named scripts the script ran for the model, each recorded as a finding.
 * Returns an outcome only when the report is refused.
 */
export async function absorbRepoReport(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, report: LocalJobReport): Promise<RunOutcome | null> {
  // ONLY THE JOB'S OWN REPO IS A NAME WE KNOW: anything else in that field could be any text, and it is put on the card.
  if (report.repo_facts && report.repo_facts.repo === row.target_repo) {
    /*
     * AN UNAPPROVED PREVIEW NEVER CHANGES A SITE'S STORED ADDRESS (#968 review). What a branch declares counts once it
     * has landed, or on the plan of a job with nothing built or approved yet (its branch is then what is live).
     */
    const live =
      ((report.phase === "LAND" && report.status === "ok" && Boolean(report.merge_sha)) || (report.phase === "PLAN" && !row.pr_url && !row.plan_approved_at));
    if (live) await recordRepoFacts(env, report.repo_facts.repo, { host: report.repo_facts.host ?? null, hosts: report.repo_facts.hosts ?? null, pagesHost: report.repo_facts.pages_host ?? null, secretNames: report.repo_facts.secret_names ?? null, githubRepo: report.repo_facts.github_repo ?? null, constraints: report.repo_facts.constraints ?? null });
    // R19 (0254): the partner's constraints are THEIRS, not the repo's — every other employee working for them reads them too.
    if (report.repo_facts.constraints?.length) await recordPartnerConstraints(env, card.requested_by_email ?? null, report.repo_facts.constraints, `repo ${report.repo_facts.repo}`, card.firm_scope);
    if (report.repo_facts.runbook_generated) await appendFinding(env, card.id, `${report.repo_facts.repo} had no RUNBOOK.md; one was generated from its package.json and wrangler config and committed on the job's branch.`);
  }
  if (report.keys_check) await appendFinding(env, card.id, `Keys ${report.keys_check} — nobody was told; the next run checks again.`);
  if (Array.isArray(report.missing_secrets)) {
    const searched = [...new Set([...(report.vault_lookup?.searched ?? []), ...report.missing_secrets.flatMap((m) => m.searched ?? [])])];
    if (report.missing_secrets.length && searched.length === 0) {
      await appendFinding(env, card.id, `${report.phase} named a missing key (${report.missing_secrets.map((m) => m.name).join(", ")}) without a vault lookup — the vault is always checked first; this attempt does not count.`);
      return { finished: false, blocked: false, progressed: false, detail: `${report.phase} reported a missing secret without a vault lookup (names searched) — refused; the vault is checked first` };
    }
    const missing: MissingSecret[] = report.missing_secrets.map((m) => ({ name: String(m.name), vendor_url: m.vendor_url ?? null, searched: (m.searched?.length ? m.searched : searched).map(String) }));
    const before = missingSecretsOf(row).map((m) => m.name).sort().join(",");
    await update(env, card.id, { missing_secrets_json: JSON.stringify(missing) });
    if (missing.length && before !== missing.map((m) => m.name).sort().join(",")) {
      await appendFinding(env, card.id, `Keys the vault does not hold: ${missing.map((m) => m.name).join(", ")} (searched ${searched.join(", ")}). Everything that does not need them goes ahead; the developer is told by name, the partner never asked for one.`);
      await tellDeveloperKeysMissing(env, card, missing);
    }
  }
  if (Array.isArray(report.dns) && report.dns.length) {
    const told = await recordDnsWaits(env, { cardId: card.id, repo: row.target_repo, requestedBy: card.requested_by_email ?? null, firmScope: card.firm_scope, records: report.dns });
    if (told.length) await appendFinding(env, card.id, `A host outside the firm's Cloudflare zones: ${told.join(", ")}. The partner has the exact record to add at their registrar; the site is live on pages.dev meanwhile and I re-check every ${DNS_RECHECK_MINUTES} minutes, day and night, for ${DNS_WAIT_DAYS} days.`);
  }
  // Addendum 5: work the partner dated for later becomes its own card, leased until its week — never lost on close.
  // FROM THE PLAN ONLY (#363): the plan is where the later work is dated and where the partner is told
  // it is "its own card". BUILD and LAND repeat the plan's list; they do not make promises of their own.
  if (report.phase === "PLAN" && Array.isArray(report.deferred) && report.deferred.length) {
    for (const d of report.deferred.slice(0, 5)) await deferWork(env, card, row, d);
  }
  if (Array.isArray(report.items) && report.items.length) {
    // #630: an item's limit is the review's why or the builder's own note, never the canned "limit was not stated".
    const noted = report.items.map((i) => {
      const open = (i.done_when ?? []).find((c) => String(c?.check ?? "").trim() && c.met !== true);
      const ruling = reviewRuling(report.review_holds, i.item, open ? open.check : ITEM_STATE);
      const why = (ruling?.held === true ? `${heldLabel(ruling) ?? ""}: ${String(ruling.why ?? "")}` : "") || String(i.note ?? "").trim() || ((i.done_when ?? []).find((c) => c.met !== true && c.note?.trim())?.note ?? "");
      return { ...i, note: why.trim() || i.note };
    });
    await appendFinding(env, card.id, `Per item: ${doneLines(noted).join("; ")}`);
  }
  if (Array.isArray(report.runs) && report.runs.length) {
    await appendFinding(env, card.id, `Ran for the partner's ask: ${report.runs.map((r) => `${r.script} (${r.env}) → exit ${r.exit}${r.line ? `: ${r.line.slice(0, 160)}` : ""}`).join("; ")}`);
  }
  if (Array.isArray(report.deliverables) && report.deliverables.length) {
    await appendFinding(env, card.id, `Files for the partner: ${report.deliverables.map((d) => `${d.filename} (${d.bytes} bytes, ${d.via})`).join(", ")}.`);
  }
  return null;
}

/**
 * DEFERRED WORK WITH A DATE (0253, addendum 5): "for next week, …" is its own card for the same
 * partner, leased until the date so the sweep leaves it alone until then and then runs it as any
 * other card; the partner hears about it when it runs. Idempotent on (card, ask).
 *
 * TWO RULES FROM 13 Nov 2026 (#363). A partner asked for a website and a dashboard in one email; the
 * plan put the dashboard in `deferred` and told him it was "its own card". No card was made (the
 * report reader dropped the field) and nothing said so.
 *   1 · A DEFERRED ITEM THAT YIELDS NO CARD IS A LOUD FAILURE ON THE SOURCE CARD: a finding on the
 *       card, an event, and a notice to the partners. Never a silent return.
 *   2 · ONLY A CHANGE TO THIS SITE BECOMES A SITE JOB HERE (`site_change: true`). Anything else is a
 *       plain dated card: work that belongs in another system is not built in this site's repo.
 * Returns the card's id (new or already filed), or null when it could not be filed.
 */
export async function deferWork(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, d: { ask: string; due_at: string; words?: string; site_change?: boolean }): Promise<string | null> {
  // R14 / R23 FOR EVERY KIND (0254): the dated card itself is made by the shared door; Porter's part is making it a site job.
  const { deferCard, deferredCardFor } = await import("./deferredWork");
  const ask = String(d?.ask ?? "");
  const dueAt = String(d?.due_at ?? "");
  const siteChange = d?.site_change === true;
  let madeId: string | null = null;
  let why = "";
  try {
    madeId = await deferCard(
      env,
      { id: card.id, title: card.title, owner_id: PORTER_ID, requested_by_email: card.requested_by_email ?? null, firm_scope: card.firm_scope },
      { ask, due_at: dueAt, words: d?.words ?? null },
      siteChange
        ? { where: row.target_repo, nextAction: `Waiting for its week (${dueAt.slice(0, 10)}); then planned, built and previewed like any site job.` }
        : { nextAction: `Waiting for its date (${dueAt.slice(0, 10)}). This is not a change to ${row.property_host ?? row.target_repo}: it is worked as its own card, and the partner hears when it starts.` },
    );
    if (!madeId) {
      const already = ask.trim() ? await deferredCardFor(env, card.id, ask) : null;
      if (already) return already;
      why = !ask.trim() ? "the item had no ask" : !Number.isFinite(Date.parse(dueAt)) ? `its date ("${dueAt.slice(0, 40)}") could not be read` : "no card was made";
    }
  } catch (err) {
    why = err instanceof Error ? err.message : String(err);
  }
  if (!madeId) {
    await deferredNotFiled(env, card, ask, dueAt, why);
    return null;
  }
  if (siteChange) {
    const source = readWebPropertyAsk(card.request_json);
    await env.WP_OS_DB.prepare("UPDATE work_card SET kind = ?2 WHERE id = ?1").bind(madeId, WEB_PROPERTY_CHANGE_KIND).run();
    await openWebPropertyChange(env, { cardId: madeId, ask: { drive_folder_id: row.drive_folder_id, drive_folder_url: row.drive_folder_url, drive_file_url: null, property_host: row.property_host, target_repo: row.target_repo, site: source?.site ?? null, ask, pre_approval: null, force: null, addressee: "Porter", property_unresolved: false }, firmScope: card.firm_scope });
  }
  await appendFinding(env, card.id, `Deferred, as asked: "${ask.slice(0, 160)}" — its own card (${madeId}) runs on ${dueAt.slice(0, 10)}${siteChange ? "" : "; it is not a change to this site, so it is not a site job here"}.`);
  return madeId;
}

/** Rule 0 for deferred work: the promise was made to the partner, so its failure is said where people look. */
async function deferredNotFiled(env: Env, card: WebPropertyChangeCard, ask: string, dueAt: string, why: string): Promise<void> {
  const what = ask.trim() ? `"${ask.slice(0, 160)}"` : "a deferred item";
  const line = `DEFERRED WORK NOT FILED: ${what}${dueAt ? ` (due ${dueAt.slice(0, 10)})` : ""} has NO card — ${why.slice(0, 300)}. The partner may have been told it is its own card; it is tracked nowhere until someone files it.`;
  console.error(`deferWork: ${card.id}: ${why}`);
  await appendFinding(env, card.id, line).catch(() => {});
  await appendEvent(env, { eventType: "work_card.deferred_not_filed", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { due_at: dueAt.slice(0, 40), why: why.slice(0, 300) } }).catch(() => {});
  const { notifyPartners } = await import("./notifications");
  await notifyPartners(env, {
    kind: "PROVIDER_FAILURE",
    severity: "WARNING",
    title: "Later work a partner asked for was not filed",
    body: `On "${card.title.slice(0, 120)}": ${what}${dueAt ? `, due ${dueAt.slice(0, 10)},` : ""} was to become its own card and did not (${why.slice(0, 200)}). Nothing is tracking it.`,
    objectType: "work_card",
    objectId: card.id,
    dedupeKey: `deferred_not_filed:${card.id}:${ask.slice(0, 60)}`,
    firmScope: card.firm_scope,
  }).catch(() => {});
}

/**
 * A KEY ARRIVED BY EMAIL (0253): every open card for that repo — or any card naming that key as
 * missing — drops it from its list and rebuilds, so the feature that needed it ships without a
 * second ask and without a new card. A BLOCKED card is answered the way a follow-up answers it:
 * `block_answer` reads "changes: …", which the runner reads as a CHANGES rebuild at either stage
 * (plan or preview); an open card just carries the intent to its next BUILD. Returns the card ids.
 */
export async function resumeForSecret(env: Env, input: { name: string; repo: string | null; byFirmUserId: string | null }): Promise<string[]> {
  const rows = await env.WP_OS_DB.prepare(
    `SELECT w.work_card_id, w.target_repo, w.missing_secrets_json, w.current_run_id, c.state
       FROM web_property_change w JOIN work_card c ON c.id = w.work_card_id
      WHERE w.phase != 'DONE' AND c.state NOT IN ('DONE', 'CANCELLED')
        AND (w.missing_secrets_json LIKE ?1 OR (?2 IS NOT NULL AND w.target_repo = ?2 AND w.missing_secrets_json != '[]'))`,
  )
    .bind(`%"name":"${input.name}"%`, input.repo)
    .all<{ work_card_id: string; target_repo: string; missing_secrets_json: string; current_run_id: string | null; state: string }>();
  const resumed: string[] = [];
  const now = new Date().toISOString();
  for (const r of rows.results ?? []) {
    const left = missingSecretsOf(r).filter((m) => m.name !== input.name);
    if (left.length === missingSecretsOf(r).length && r.target_repo !== input.repo) continue;
    const words = `changes: the key ${input.name} has arrived in the vault — build and ship the feature that needed it`;
    await update(env, r.work_card_id, { missing_secrets_json: JSON.stringify(left), refresh_intent: "CHANGES", refresh_requested_at: now, rebuilt_for: words });
    await appendFinding(env, r.work_card_id, `${input.name} arrived by email and is in the vault. Rebuilding so what needed it ships; the next email carries the result.`);
    if (r.state === "BLOCKED") {
      await env.WP_OS_DB.prepare(
        `UPDATE work_card SET state = 'OPEN', work_attempts = 0, work_steps = 0, lease_until = NULL, waiting_until = NULL, waiting_for = NULL, block_answer = ?2, block_answered_by = ?3, block_answered_at = ?4, block_nag_at = NULL, updated_at = ?4 WHERE id = ?1`,
      )
        .bind(r.work_card_id, words, input.byFirmUserId ?? "secret_handoff", now)
        .run();
    }
    resumed.push(r.work_card_id);
  }
  // ALL KINDS (owner, 6 Oct 2026): any other employee's card blocked on this key by name is answered the same way.
  // Under an our-side reason `block_needed` is the engineer's line, so the key's name is only in `block_raw`.
  const ours = OUR_SIDE_REASONS.map((_, i) => `?${i + 3}`).join(", ");
  const others = await env.WP_OS_DB.prepare(
    `SELECT id FROM work_card WHERE state = 'BLOCKED' AND (kind IS NULL OR kind != ?2) AND (block_needed LIKE ?1 OR (block_reason IN (${ours}) AND block_raw LIKE ?1))`,
  )
    .bind(`%${input.name}%`, WEB_PROPERTY_CHANGE_KIND, ...OUR_SIDE_REASONS)
    .all<{ id: string }>();
  for (const o of others.results ?? []) {
    const words = `the key ${input.name} has arrived in the vault — carry on with what needed it`;
    await env.WP_OS_DB.prepare(
      `UPDATE work_card SET state = 'OPEN', work_attempts = 0, work_steps = 0, lease_until = NULL, waiting_until = NULL, waiting_for = NULL, block_answer = ?2, block_answered_by = ?3, block_answered_at = ?4, block_nag_at = NULL, updated_at = ?4 WHERE id = ?1`,
    )
      .bind(o.id, words, input.byFirmUserId ?? "secret_handoff", now)
      .run();
    await appendFinding(env, o.id, `${input.name} arrived by email and is in the vault; the card is back in the queue.`);
    resumed.push(o.id);
  }
  return resumed;
}

/** 0253: what a Porter card's finished or waiting email carries besides its words — the files, and the keys still missing. */
export async function porterEmailExtras(env: Env, cardId: string, withFiles: boolean): Promise<{ attachments: Awaited<ReturnType<typeof outboundFilesFor>>["attachments"]; sections: Array<{ label: string; bullets: string[] }> }> {
  const files = withFiles ? await outboundFilesFor(env, cardId) : { attachments: [], section: null };
  const row = await readWebPropertyChange(env, cardId);
  const keys = missingSecretsSection(row ? missingSecretsOf(row) : []);
  return { attachments: files.attachments, sections: [...(files.section ? [{ label: files.section.label, bullets: [...files.section.bullets] }] : []), ...(keys ? [keys] : [])] };
}

async function applyUnchanged(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, report: LocalJobReport): Promise<RunOutcome> {
  const wasPublish = row.refresh_intent === "PUBLISH";
  const patch: Partial<WebPropertyChangeRow> = { refresh_intent: null, ...(report.materials ? { materials_fingerprint: report.materials } : {}) };
  if (wasPublish) Object.assign(patch, { land_approved_at: null, land_approved_by: null, publish_approved_at: null, publish_approved_by: null });
  await update(env, card.id, patch);
  const said = `I didn't find anything new in the folder or attached${wasPublish ? `; reply "approved" to publish as is` : ""}.`;
  await appendFinding(env, card.id, `Materials check: nothing new since the last build. ${wasPublish ? "The \"publish\" approval is withdrawn; nothing lands. " : ""}Told ${card.requested_by_email ?? "the partner"}: "${said}"`);
  await tellRequester(env, card, { kind: "QUESTION", cause: `unchanged:${row.refresh_requested_at ?? new Date().toISOString()}` }, {
    what: stageSubject((await porterContext(env, card.id))?.title ?? "Your site change", STAGE.UNCHANGED),
    tldr: "I didn't find anything new in the folder or attached.",
    ask: { reply: approvalReply(`Reply "approved" to publish the current preview as is, or add the missing items to Drive and reply "preview"`, yourYesIsEnough(card.requested_by_email)), ifSilent: PORTER_IF_SILENT },
    sections: [
      { label: "What I checked", bullets: ["The Drive folder, re-mapped just now, and every file attached on this card."] },
      { label: "Your call", bullets: [`**approved**: publish the current preview as is.`, `Add the missing items to Drive or attach them to a reply, then reply "preview" or "publish".`, `The card: https://os.joinwestpeek.com/#/work (card ${card.id})`] },
    ],
  });
  const fresh = { ...row, ...patch } as WebPropertyChangeRow;
  const why = await blockOnPreview(env, card, fresh);
  return { finished: false, blocked: true, progressed: false, detail: `nothing new in the materials; waiting on the same preview. ${why}` };
}

async function applyPlan(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, report: LocalJobReport, parkedAt: string, readAgain: SeatRead): Promise<RunOutcome> {
  if (!report.document) {
    return { finished: false, blocked: false, progressed: false, detail: "PLAN came back without a plan document" };
  }
  /*
   * A REPLY WRITTEN WHILE THE PLAN WAS BEING WRITTEN IS PLANNED IN, NEVER SENT PAST (27 Nov 2026, wc_9f7312e4, #605).
   * Scooter's correction of the homepage top arrived at 22:18:08; the plan, parked at 22:13 from his first email,
   * reported at 22:18:52. It was approved by the request and mailed to him as "Going ahead" with the top he had just
   * corrected, its own recommendations were taken as his answers, and BUILD started from it; his reply was read only
   * afterwards, as one more answer beside a plan that contradicted it. His notes are read only once a plan is
   * approved, so a note still unread here, written after this PLAN was parked, is words this plan never saw. The plan
   * is not filed, nothing is mailed or approved from it, and it is written again with his words (the PLAN job's
   * request carries every reply so far). Bounded by his replies: each is taken up once.
   */
  const unseen = await notesSince(env, card, parkedAt);
  if (unseen.length) {
    const words = unseen.map((n) => stripLateThreadPrefix(n.body).text.trim()).filter(Boolean);
    for (const n of unseen) await env.WP_OS_DB.prepare("UPDATE work_card_note SET acknowledged_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), response = ?2 WHERE id = ?1 AND acknowledged_at IS NULL").bind(n.id, REPLANNED_WITH_REPLY).run();
    const answers = [...list(row.answers_json), ...words.map((w) => w.slice(0, PARTNER_ANSWER_MAX))];
    await update(env, card.id, { answers_json: JSON.stringify(answers) });
    // Not a spent attempt: the plan came back fine, it was only overtaken (the shape of `rebuildForKeptWords`).
    await env.WP_OS_DB.prepare("UPDATE work_card SET work_attempts = MAX(COALESCE(work_attempts, 1) - 1, 0) WHERE id = ?1").bind(card.id).run();
    const who = (card.requested_by_email ? partnerByEmail(card.requested_by_email)?.firstName : null) ?? "The partner";
    await appendFinding(env, card.id, `The plan came back, but ${who} wrote ${unseen.length === 1 ? "a reply" : `${unseen.length} replies`} while it was being written ("${words.join(" / ").slice(0, 200)}"). Nothing was mailed, approved or built from the plan that missed ${unseen.length === 1 ? "it" : "them"}; it is being written again with ${unseen.length === 1 ? "it" : "them"}.`);
    const rules = await rulesFor(env, WEB_PROPERTY_CHANGE_KIND);
    const parked = await parkPhase(env, card, { ...row, answers_json: JSON.stringify(answers) }, "PLAN", rules);
    if (!parked.parked) return { finished: false, blocked: false, progressed: false, detail: parked.reason };
    return { finished: false, blocked: false, progressed: true, detail: `A reply arrived while the plan was being written; PLAN queued again with it (${phaseModel(rules, "PLAN")}).` };
  }
  /*
   * THE PLAN LIVES ON THE CARD, NOT IN DOCUMENTS (0231, Addendum 4.3, 22 Sep 2026). Her words:
   * "plans for work to be done are not like real documents, like an LP deck or something." It used
   * to be filed through the deliverables road — a Document in Documents, a card on the partner's
   * Home titled "Plan: …" — which read wrong beside a room packet or an LP statement: it is
   * process, not a deliverable. `plan_text` holds the whole thing directly on the row, where the
   * block/ask email and the BUILD job's payload already read every other fact of this phase.
   */
  const now = new Date().toISOString();
  const asks = report.asks ?? [];
  await update(env, card.id, {
    plan_text: report.document,
    plan_filed_at: now,
    change_name: report.change_name ?? null,
    decided_json: JSON.stringify(report.decided ?? []),
    asks_json: JSON.stringify(asks),
    publish_ready: report.publish_ready === false ? 0 : 1,
    placeholders_json: JSON.stringify(report.placeholders ?? []),
    assets_json: JSON.stringify(report.assets ?? []),
  });
  /*
   * THE MISSING MATERIALS GO ON THE CARD (0237): the plan's own list, or — from a plan that named
   * placeholders but no list — each placeholder as an item to send. The plan email (and every later
   * email about this card) renders it through the one shared section, asking for each and saying how.
   */
  await recordMissing(env, card.id, missingFromPlan(report));
  const decided = report.decided ?? [];
  if (report.publish_ready === false) {
    await appendFinding(env, card.id, `NOT publish-ready: would ship ${(report.placeholders ?? []).length} placeholder(s) — ${(report.placeholders ?? []).join("; ")}. It will preview first; landing needs a second approval.`);
  }
  await appendFinding(
    env,
    card.id,
    `Plan filed on the card. Decided (${decided.length}): ${decided.join("; ") || "nothing"}. Asking (${asks.length}): ${askLines(asks).join("; ") || "nothing"}.`,
  );
  /*
   * THE ROW AS WRITTEN, NOT A HAND-BUILT COPY (27 Sep 2026). The three filing-time approvers below
   * park BUILD from this row, and the job's `plan.assets` (0237: BUILD fetches exactly these) come
   * from `assets_json` — which the copy this used to assemble by hand left out, so a build parked at
   * filing carried no assets. Read back what was just written; nothing is re-typed.
   */
  const fresh: WebPropertyChangeRow = (await readWebPropertyChange(env, card.id)) ?? { ...row, plan_text: report.document, plan_filed_at: now, publish_ready: report.publish_ready === false ? 0 : 1, placeholders_json: JSON.stringify(report.placeholders ?? []), assets_json: JSON.stringify(report.assets ?? []), decided_json: JSON.stringify(report.decided ?? []), asks_json: JSON.stringify(asks) };
  if (row.pre_approved_phrase) return approveAtFiling(env, card, fresh, asks, report.document);
  /*
   * NO PARTNER DECISIONS IN THIS CHANGE → BUILT WITHOUT ASKING (owner, 21 Sep 2026: "why does
   * scooter need to pre-approve anything?"). The plan email exists to carry the decisions that
   * are the partner's under the policy. When there are none and the plan is publish-ready, there
   * is nothing to ask; the card proceeds to BUILD and lands on green, and the partner hears
   * RECEIVED then DONE. A single ask, or a plan that is not ready, still sends the email.
   * `validate:no-land-without-approval` pins that this branch is entered only on both facts.
   */
  /*
   * HE ASKED TO SEE THE PLAN FIRST (19 Nov 2026, wc_59ef2d40): "Flag any questions before turning an assumption into
   * a fixed rule … Please confirm the plan and remaining gaps." The plan was taken as approved by his email anyway,
   * and he wrote back: "The card says I approved the plan and answered the three decisions. I haven't." When his
   * own words ask for the plan or the questions before the build, the plan waits for his word, asks or none.
   */
  if (await planWaitsForHim(env, card, `${fresh.request_text ?? ""}\n${fresh.ask ?? ""}`, new Date().toISOString(), readAgain)) {
    const why = await blockWithAsks(env, card, fresh, asks);
    return { finished: false, blocked: true, progressed: false, detail: why };
  }
  if (asks.length === 0 && fresh.publish_ready === 1) return proceedWithoutAsking(env, card, fresh);
  /*
   * EVERY ASK CARRIES A RECOMMENDATION → THE PLAN NEVER WAITS (owner, 27 Sep 2026). A partner's
   * instructive email IS the plan approval; the card should not need more approvals. The
   * recommendations are taken, the plan is approved by the request, BUILD parks now, and the PLAN
   * email is an FYI ("Going ahead with these; reply 'changes: …' to steer"). The PREVIEW before
   * going live stays: nothing lands without a partner's "approved" on the preview.
   */
  if (everyAskRecommended(asks)) return approveByRequest(env, card, fresh, asks);
  const why = await blockWithAsks(env, card, fresh, asks);
  return { finished: false, blocked: true, progressed: false, detail: why };
}

/** The partner's own words asking to see the plan, or the open questions, before anything is built (19 Nov 2026). */
const PLAN_FIRST = /\b(?:confirm the plan|(?:send|show) me (?:the|a) plan|plan (?:to me )?first|flag (?:any|the|your) questions(?: first| before)|ask me (?:first|before)|check with me (?:first|before)|before (?:you )?(?:start|build)(?:ing)?,? (?:send|show|ask|check))/i;
/**
 * Judged by its whole sentence (wholeSentence.ts): "you don't need to confirm the plan" and "last time he said send me
 * the plan first" do not wait. Waiting is the cautious reading, so a question ("can you send me the plan first?") or a
 * condition ("if anything is unclear, ask me first") still waits: each still asks for the plan before the build.
 */
export function planFirstIn(ask: string): boolean {
  return stands(ask, PLAN_FIRST, ["NEGATES", "REPORTS"]);
}

/** How `plan_approved_by` reads when the request itself approved the plan. Never a partner's id or email: 0329 accepts it as exactly this card's own request, never as a person. */
export function requestApprover(cardId: string): string {
  return `request:${cardId} (every decision carried a recommendation; taken as the plan was filed)`;
}

/**
 * APPROVED BY THE REQUEST (owner, 27 Sep 2026). Every ask the PLAN raised carried Porter's
 * recommendation, so there is nothing a partner must decide from scratch: each recommendation is
 * the answer, the plan is approved in the request's own name (never a partner's — 0241's trigger
 * holds that a plan approval recorded against a partner must be the card's primary, and this is
 * neither), the card goes straight to BUILD, and the partner hears an FYI rather than a question.
 * NOT a landing approval: a change that previews first still stops at the preview link.
 *
 * Reached from two places, deliberately: `applyPlan` the moment the plan is filed, and the PLAN
 * branch of the runner for a card that was BLOCKED at this stage before the rule existed (the sweep
 * releases those — `releasePlansNobodyNeedsToAnswer`).
 */
async function approveByRequest(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, asks: readonly Ask[]): Promise<RunOutcome> {
  const now = new Date().toISOString();
  const approvedBy = requestApprover(card.id);
  const answers = [...list(row.answers_json), ...approvedAnswers(asks)];
  await update(env, card.id, { answers_json: JSON.stringify(answers), plan_approved_at: now, plan_approved_by: approvedBy, phase: "BUILD" });
  const requester = card.requested_by_email ? partnerByEmail(card.requested_by_email) : null;
  await appendFinding(
    env,
    card.id,
    `Approved by the request: ${asks.length === 0 ? "the plan raised no decisions" : `every decision (${asks.length}) carried Porter's recommendation`}, so ${asks.length === 0 ? "it" : asks.length === 1 ? "it was taken" : "each was taken"} and the plan went straight to BUILD without waiting on ${requester?.firstName ?? "the partner"} (owner's rule, 27 Sep 2026: a partner's instructive email is the plan approval). ${needsPreview(row) && !row.forced_by ? "It stops at a preview link before anything lands." : "It lands on green."} A reply "changes: …" steers it.`,
  );
  await appendEvent(env, {
    eventType: "web_property_change.plan_approved",
    actorType: "system",
    actorId: "web_property_change",
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { reading: "REQUEST", asks: asks.length, approved_by: approvedBy },
  });
  const fresh: WebPropertyChangeRow = { ...row, answers_json: JSON.stringify(answers), plan_approved_at: now, plan_approved_by: approvedBy, phase: "BUILD" };
  // THE FYI, once per plan filing: the same PLAN notice, in its "going ahead" form. `fyi:` in the
  // cause so a card whose asking form already went out (blocked before this rule) still hears that
  // it is moving — one email, never the question twice.
  const email = await porterNoticeEmail(env, card.id, "PLAN", "", { fyi: true });
  if (email) await tellRequester(env, card, { kind: "PLAN", cause: `fyi:${row.plan_filed_at ?? now}` }, { what: email.what, tldr: email.tldr, tldrBullets: email.tldrBullets, sections: email.sections, ask: email.ask ?? null });
  const rules = await rulesFor(env, WEB_PROPERTY_CHANGE_KIND);
  const parked = await parkPhase(env, card, fresh, "BUILD", rules);
  if (!parked.parked) return { finished: false, blocked: false, progressed: true, detail: parked.reason };
  return { finished: false, blocked: false, progressed: true, detail: `Plan approved by the request (every decision carried a recommendation); BUILD queued for the Mac (${phaseModel(rules, "BUILD")}).` };
}

/**
 * A CARD BLOCKED AT THE PLAN WITH NOTHING TO DECIDE IS RELEASED (owner, 27 Sep 2026). Cards that
 * were parked "waiting for approved" before the rule above existed — wc_77f52b33 on the night of
 * the Sensori announcement, one ask, one recommendation — are put back in the sweep's hands: the
 * block is cleared, the card is OPEN, and the very next tick runs the PLAN branch, which approves
 * by the request and parks BUILD. Called by the sweep every tick; a no-op when nothing qualifies.
 * A card a partner has HELD, or one whose asks include a real question, is left exactly as it is.
 */
export async function releasePlansNobodyNeedsToAnswer(env: Env): Promise<string[]> {
  const rows = (
    await env.WP_OS_DB.prepare(
      `SELECT c.id, c.firm_scope, w.asks_json, w.ask, w.request_text, w.plan_filed_at FROM work_card c JOIN web_property_change w ON w.work_card_id = c.id
        WHERE c.kind = ?1 AND c.state = 'BLOCKED' AND c.held_at IS NULL AND c.block_reason = 'a_question_for_you'
          AND w.phase = 'PLAN' AND w.plan_filed_at IS NOT NULL AND w.plan_approved_at IS NULL
          AND c.block_answered_at IS NULL`,
    )
      .bind(WEB_PROPERTY_CHANGE_KIND)
      .all<{ id: string; firm_scope: string; asks_json: string | null; ask: string | null; request_text: string | null; plan_filed_at: string | null }>()
  ).results ?? [];
  const released: string[] = [];
  for (const r of rows) {
    let asks: Ask[] = [];
    try {
      asks = readAsks(JSON.parse(r.asks_json || "[]"));
    } catch {
      asks = [];
    }
    if (!everyAskRecommended(asks) || (await planWaitsForHim(env, r, `${r.request_text ?? ""}\n${r.ask ?? ""}`, r.plan_filed_at, null))) continue;
    await env.WP_OS_DB.prepare(
      `UPDATE work_card
          SET state = 'OPEN', work_attempts = 0, work_steps = 0, lease_until = NULL,
              block_reason = NULL, block_trying = NULL, block_stopped = NULL, block_needed = NULL, block_who = NULL, block_actions_json = NULL,
              blocked_at = NULL, block_nag_at = NULL,
              next_action = 'Every decision carried a recommendation, so the plan needs no answer: it is approved by the request and moves to BUILD on the next tick.',
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ?1 AND state = 'BLOCKED'`,
    )
      .bind(r.id)
      .run();
    await appendFinding(env, r.id, `Released from the plan wait: every decision carried a recommendation, so nobody has to answer it (owner's rule, 27 Sep 2026). The plan is approved by the request on the next tick and BUILD starts.`);
    await appendEvent(env, {
      eventType: "web_property_change.plan_wait_released",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_card",
      objectId: r.id,
      firmScope: "west-peek",
      payload: { asks: asks.length },
    });
    released.push(r.id);
  }
  return released;
}

/**
 * HOW MANY TIMES THE MAC MAY MISS ONE CARD'S JOB before Porter stops promising it resumes by itself (22 Nov 2026,
 * review of #577). The third queue ceiling with nobody claiming is not a sleeping laptop; it is a lane that is not
 * picking this job up, and the card says so and asks for "try again" (TRIED_AND_STOPPED) instead of looping.
 */
export const MAC_ASLEEP_TRIES = 3;

/** The `block_context` of a card blocked because the Mac never claimed run `runId` (see `macAsleepContext` readers). */
export function macAsleepContext(runId: string): string {
  return JSON.stringify({ wait: "MAC_ASLEEP", run: runId });
}

/**
 * Is the card blocked now BECAUSE the Mac never claimed `runId`? Read from the block's own record, never from its words
 * or from the runs alone: a card whose last job the Mac missed may since have stopped on a partner's real question,
 * and that question is his to answer. No record, an unreadable one or another cause → false: the card stays blocked.
 */
export function blockedOnMacFor(blockContext: string | null, runId: string): boolean {
  try {
    const c = JSON.parse(blockContext ?? "null") as { wait?: unknown; run?: unknown } | null;
    return !!c && c.wait === "MAC_ASLEEP" && c.run === runId;
  } catch {
    return false;
  }
}

/** The LOCAL_JOB runs of a card that ran out their queue ceiling with no machine claiming them (not stopped on purpose). */
async function macMissedRuns(env: Env, cardId: string): Promise<Array<{ id: string; created_at: string }>> {
  const rows =
    (
      await env.WP_OS_DB.prepare(
        `SELECT id, created_at, resolution FROM subscription_seat_run
          WHERE work_card_id = ?1 AND run_kind = 'LOCAL_JOB' AND status = 'ABANDONED' AND claimed_by IS NULL
          ORDER BY created_at DESC`,
      )
        .bind(cardId)
        .all<{ id: string; created_at: string; resolution: string | null }>()
    ).results ?? [];
  return rows.filter((r) => !stoppedOnPurpose(r.resolution));
}

/**
 * A CARD THE SLEEPING MAC STOPPED RESUMES BY ITSELF WHEN THE MAC IS BACK (22 Nov 2026, review of #577). The MAC_ASLEEP
 * wait tells the partner "it resumes by itself the next time the Mac is open"; until now nothing did that, so two
 * real cards sat BLOCKED for two Mac days on that promise. Each sweep tick, a card blocked
 * because its newest LOCAL_JOB ran out its queue ceiling unclaimed goes back in the queue once a claimer has said
 * hello (subscription_seat_device) since it was blocked; the next tick parks the same phase again. WHY IT IS BLOCKED
 * DECIDES, not only its last job (22 Nov 2026): the block must be the one the missed run wrote (`block_context`, see
 * `blockedOnMacFor`). A card that has since stopped on a partner's real question, or whose block someone has answered
 * or escalated, keeps its block, words and answer exactly as they are; so does one blocked before the record existed
 * (its cause is unknown, and unknown never releases). Bounded: a card the
 * Mac has missed MAC_ASLEEP_TRIES times is never released here (it was blocked as TRIED_AND_STOPPED instead).
 * Shape of `releaseSpendSettingBlocks`. A held card is left exactly as it is.
 */
export async function releaseMacAsleepBlocks(env: Env, now: Date = new Date()): Promise<string[]> {
  const { isFresh } = await import("../ai/subscriptionSeats");
  const seen = await env.WP_OS_DB.prepare("SELECT MAX(last_seen_at) AS at FROM subscription_seat_device").first<{ at: string | null }>();
  if (!seen?.at || !isFresh(seen.at, now)) return [];
  const rows =
    (
      await env.WP_OS_DB.prepare(
        `SELECT c.id, c.firm_scope, c.blocked_at, c.block_context FROM work_card c
          WHERE c.kind = ?1 AND c.state = 'BLOCKED' AND c.held_at IS NULL AND c.block_reason = 'a_question_for_you'
            AND c.block_answered_at IS NULL
            AND c.blocked_at IS NOT NULL AND c.blocked_at < ?2
          LIMIT 50`,
      )
        .bind(WEB_PROPERTY_CHANGE_KIND, seen.at)
        .all<{ id: string; firm_scope: string; blocked_at: string; block_context: string | null }>()
    ).results ?? [];
  const released: string[] = [];
  for (const r of rows) {
    const newest = await env.WP_OS_DB.prepare(
      "SELECT id, status, claimed_by, resolution FROM subscription_seat_run WHERE work_card_id = ?1 AND run_kind = 'LOCAL_JOB' ORDER BY created_at DESC LIMIT 1",
    )
      .bind(r.id)
      .first<{ id: string; status: string; claimed_by: string | null; resolution: string | null }>();
    // Only a block whose cause is the unclaimed run: any other block on this card is someone's question, not the Mac's.
    if (!newest || newest.status !== "ABANDONED" || newest.claimed_by || stoppedOnPurpose(newest.resolution)) continue;
    // WHY IT IS BLOCKED, not only what its last job did (22 Nov 2026): blocked on anything but this missed run → held.
    if (!blockedOnMacFor(r.block_context, newest.id)) continue;
    if ((await macMissedRuns(env, r.id)).length >= MAC_ASLEEP_TRIES) continue;
    const res = await env.WP_OS_DB.prepare(
      `UPDATE work_card
          SET state = 'OPEN', work_attempts = 0, work_steps = 0, lease_until = NULL,
              work_last_failure = NULL, work_last_failure_at = NULL,
              next_action = 'Back in the queue: the Mac is open again, so this is being tried again.',
              block_answer = 'AUTO-RETRY: the Mac is open again', block_answered_by = 'work_sweep', block_answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              block_nag_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ?1 AND state = 'BLOCKED' AND held_at IS NULL AND block_answered_at IS NULL AND block_context IS ?2`,
    )
      .bind(r.id, r.block_context)
      .run();
    if ((res.meta?.changes ?? 0) === 0) continue;
    await appendFinding(env, r.id, `Back in the queue by itself: the Mac checked in at ${seen.at}, after this stopped for want of it.`);
    await appendEvent(env, {
      eventType: "work_card.auto_released",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_card",
      objectId: r.id,
      firmScope: r.firm_scope,
      payload: { reason: "mac_back", run: newest.id, seen: seen.at },
    });
    released.push(r.id);
  }
  return released;
}

/**
 * CAN THE RECORD TAKE A MERGE? The database refuses a merge on a change that is seen before it lands, or not
 * publish-ready, until a partner's yes (or force) is on the row (migration 0220). Such a card is never re-opened
 * for the sweep to finish: the write would be refused and the sweep would build a merged change again.
 */
export function recordCanTakeMerge(row: Pick<WebPropertyChangeRow, "land_approved_at" | "forced_by" | "publish_ready" | "preview_only">): boolean {
  return Boolean(row.land_approved_at || row.forced_by) || (row.publish_ready === 1 && row.preview_only !== 1);
}

/**
 * A MERGE MADE OUTSIDE THE CARD, CLOSED ON THE RECORD (27 Dec 2026). A website job waiting for a preview answer whose
 * PR was merged by hand stayed blocked for good: the merged-landing paths read phase LAND only, and nothing else could
 * close it. The Worker cannot see whether a change shows on a live site, so it never finishes one by itself: the
 * developer reads the live site and says what she saw. Every PR must read as merged on GitHub. No approval is written,
 * no partner is emailed, and a job the database will not record as merged without a yes (0220) stays open.
 */
export async function closeMergedOutside(
  env: Env,
  cardId: string,
  verified: string,
  by: string,
): Promise<{ ok: true; merge_sha: string | null } | { ok: false; detail: string }> {
  const card = await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1 AND state = 'BLOCKED' AND held_at IS NULL")
    .bind(cardId)
    .first<WebPropertyChangeCard & { kind: string | null }>();
  if (!card || card.kind !== WEB_PROPERTY_CHANGE_KIND) return { ok: false, detail: "only a blocked website job can be closed this way" };
  const row = await readWebPropertyChange(env, cardId);
  if (!row || row.phase !== "BUILD" || row.check_state !== "GREEN" || !row.pr_url) return { ok: false, detail: "this job is not waiting on a built preview" };
  const parts = await readParts(env, cardId);
  const merged = await mergedOnGitHub(env, row, parts);
  if (!merged) return { ok: false, detail: "not every PR of this job reads as merged on GitHub (or one could not be read)" };
  if (!recordCanTakeMerge(row)) return { ok: false, detail: "this job previews first and no partner yes is recorded, so it cannot be marked finished (0220). It stays open." };
  const now = new Date().toISOString();
  const mergeSha = parts.length ? aggregateParts(await recordPartReports(env, cardId, merged as LocalJobPartReport[], "LAND")).merge_sha : (merged[0]?.merge_sha ?? null);
  await update(env, cardId, { current_run_id: null, merge_sha: mergeSha, landed_at: now, live_proof: `Read on the live site by ${by}: ${verified}` });
  await appendFinding(env, cardId, `Merged outside this card's approval step, and no partner approval is recorded here. ${by} read the live site: ${verified} Closed with no email to anyone.`);
  await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE', next_action = NULL, updated_at = ?2 WHERE id = ?1").bind(cardId, now).run();
  await appendEvent(env, {
    eventType: "work_card.closed_merged_outside",
    actorType: "system",
    actorId: "web_property_change",
    objectType: "work_card",
    objectId: cardId,
    firmScope: card.firm_scope,
    payload: { by, verified, merge_sha: mergeSha },
  });
  return { ok: true, merge_sha: mergeSha };
}

const MERGED_WHY = "the pull request is already merged, so there is nothing left to approve";

/**
 * THE YES A CHIEF LANDED ON IS THE CARD'S YES (27 Dec 2026). A partner told their chief of staff to land the pull
 * request; the chief's `land_pr` merged it, and the card stayed at its preview because that yes was never on it. The
 * door wrote down whose words they were, after checking they wrote them that turn (`chief.land_requested`). It counts
 * only for this pull request, and only when it came after the build and the preview it would approve; a job over several
 * repos needs one for each. Anything else is still "no yes on record" and goes to a person.
 */
async function recordYesFromChiefsLand(env: Env, cardId: string, row: WebPropertyChangeRow, parts: readonly WebPropertyChangePart[]): Promise<boolean> {
  const since = [row.check_green_at, row.preview_emailed_at].filter((at): at is string => Boolean(at)).sort().pop();
  if (!since) return false;
  let yes: { at: string; partner: string; words: string } | null = null;
  for (const url of parts.length ? parts.filter((p) => !p.merge_sha).map((p) => p.pr_url) : [row.pr_url]) {
    const pr = /^https:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/pull\/(\d+)$/.exec(url ?? "");
    const said = pr && (await env.WP_OS_DB.prepare(
      `SELECT created_at AS at, json_extract(payload_json, '$.partner') AS partner, json_extract(payload_json, '$.words') AS words FROM event_record
        WHERE event_type = 'chief.land_requested' AND json_extract(payload_json, '$.repo') = ?1 AND json_extract(payload_json, '$.pr') = ?2
          AND json_extract(payload_json, '$.partner') IS NOT NULL AND created_at > ?3
        ORDER BY created_at DESC LIMIT 1`,
    ).bind(pr[1]!, Number(pr[2]), since).first<{ at: string; partner: string; words: string }>());
    if (!said) return false;
    // The earliest of them is the time of the approval: it is never dated later than any one yes.
    if (!yes || said.at < yes.at) yes = said;
  }
  if (!yes || !approvingPartner(yes.partner)) return false;
  await update(env, cardId, { land_approved_at: yes.at, land_approved_by: yes.partner, phase: "LAND" });
  await appendFinding(env, cardId, `${approvingPartner(yes.partner)!.firstName} told their chief of staff to land this ("${yes.words.slice(0, 200)}"), and it is merged: that yes is recorded here.`);
  return true;
}

/**
 * A MERGED PR RELEASES ITS BLOCKED CARD, IN ANY PHASE (26 Dec 2026). Only LAND-phase cards were looked at, so a
 * change merged by hand while its card waited in BUILD stayed blocked. BLOCKED cards are not swept, so nothing else
 * would ever look at GitHub for them. Where the record can take the merge, the card is re-opened and the sweep
 * finishes it (settleIfAlreadyMerged). Where it cannot (no partner's yes on record), no yes is made up: the chief
 * of staff is handed it once, to check it is live and close it through a hand-back that names whose word took it live.
 */
export async function releaseMergedLandings(env: Env, now: Date = new Date()): Promise<string[]> {
  const { results } = await env.WP_OS_DB.prepare(
    `SELECT c.id, c.firm_scope FROM work_card c JOIN web_property_change w ON w.work_card_id = c.id
      WHERE c.kind = ?1 AND c.state = 'BLOCKED' AND c.held_at IS NULL AND w.phase <> 'DONE' AND w.pr_url IS NOT NULL AND w.check_state = 'GREEN'
        AND (w.phase = 'LAND' OR w.refresh_intent IS NULL)
      -- A card left waiting is never rewritten, so "oldest first" would look at the same 50 for ever.
      ORDER BY w.phase <> 'LAND', RANDOM() LIMIT 50`,
  )
    .bind(WEB_PROPERTY_CHANGE_KIND)
    .all<{ id: string; firm_scope: string }>();
  const released: string[] = [];
  for (const card of results ?? []) {
    const row = await readWebPropertyChange(env, card.id);
    const merged = row ? await mergedOnGitHub(env, row, await readParts(env, card.id)) : null;
    if (!row || !merged) continue;
    if (!recordCanTakeMerge(row) && !(await recordYesFromChiefsLand(env, card.id, row, await readParts(env, card.id)))) {
      await handMergedToChief(env, card.id, merged, row.pr_url!, now);
      continue;
    }
    // RE-OPENED ONCE (26 Dec 2026, every card since 27 Dec). A merge alone does not finish it, only a reported live check
    // does, so a card whose check never reports would be re-opened after every block, for ever. After the second block it
    // stays blocked, with the chief of staff the block rang. `land_now_reopened` is the older name of the same record.
    if (await env.WP_OS_DB.prepare("SELECT 1 AS x FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type IN ('web_property_change.merged_reopened', 'web_property_change.land_now_reopened') LIMIT 1").bind(card.id).first()) continue;
    const changed = await env.WP_OS_DB.prepare(
      `UPDATE work_card SET state = 'OPEN', work_attempts = 0, work_steps = 0, lease_until = NULL, work_last_failure = NULL, work_last_failure_at = NULL,
              next_action = 'Already merged on GitHub: reading the live site.', block_answer = 'AUTO-RETRY: the PR is merged on GitHub', block_answered_by = 'work_sweep',
              block_answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), block_nag_at = NULL, updated_at = ?2
        WHERE id = ?1 AND state = 'BLOCKED' AND held_at IS NULL`,
    )
      .bind(card.id, now.toISOString())
      .run();
    if (!changed.meta.changes) continue;
    await appendEvent(env, { eventType: "web_property_change.merged_reopened", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: {} });
    await appendFinding(env, card.id, "The PR is merged on GitHub, so this is no longer blocked.");
    await appendEvent(env, { eventType: "work_card.auto_released", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { why: "pr_already_merged" } });
    released.push(card.id);
  }
  return released;
}

/**
 * Once per card, so a later turn is not noise. A chief's own hand_back cannot close it: only the developer's
 * hand-back records a merge with whose words took it live, and a model is never the one to assert that.
 */
async function handMergedToChief(env: Env, cardId: string, merged: readonly { merge_sha: string }[], prUrl: string, now: Date): Promise<void> {
  const told = await env.WP_OS_DB.prepare("SELECT 1 AS x FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'web_property_change.merged_without_yes' LIMIT 1").bind(cardId).first();
  if (told) return;
  const card = await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1 AND state = 'BLOCKED' AND held_at IS NULL").bind(cardId).first<SweepCard>();
  if (!card) return;
  const { handStuckToChief } = await import("./workSweep");
  const shas = merged.map((m) => m.merge_sha.slice(0, 7)).join(", ");
  const detail = `The change is merged on GitHub (${prUrl}, ${shas}) but no partner's yes is on its record, so the database will not take the merge. Check it is live. Your own hand_back cannot close this card. Tell the developer (tell_partner) the card ${cardId}, the pull request, the merge commit and, only if you can quote them, whose own words took it live: the developer closes it with a take-over and a hand-back carrying that proof (scripts/ops/developer-takeover.mjs). Send nothing about a preview.`;
  if (!(await handStuckToChief(env, card, { employee: "Porter", why: MERGED_WHY, detail, refusal: null }, now))) return;
  await appendFinding(env, card.id, "The PR is merged on GitHub, but no partner's yes is on record: handed to the chief of staff, who checks it is live and asks the developer to close it.");
  await appendEvent(env, { eventType: "web_property_change.merged_without_yes", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { merge: shas } });
}

async function proceedWithoutAsking(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow): Promise<RunOutcome> {
  const now = new Date().toISOString();
  const approvedBy = `${PORTER_ID} (no partner decisions in this change; built without asking)`;
  await update(env, card.id, { plan_approved_at: now, plan_approved_by: approvedBy, phase: "BUILD" });
  await appendFinding(env, card.id, `No partner decisions in this change; built without asking. The plan is publish-ready and every decision was structure, CSS, validators, redirects, assets or build wiring — Porter's to make. ${needsPreview(row) && !row.forced_by ? "On green it stops at a preview link; it lands when the partner approves the preview." : "It lands on green; the partner hears when it is done."}`);
  const fresh: WebPropertyChangeRow = { ...row, plan_approved_at: now, plan_approved_by: approvedBy, phase: "BUILD" };
  const rules = await rulesFor(env, WEB_PROPERTY_CHANGE_KIND);
  const parked = await parkPhase(env, card, fresh, "BUILD", rules);
  if (!parked.parked) return { finished: false, blocked: false, progressed: true, detail: parked.reason };
  return { finished: false, blocked: false, progressed: true, detail: `Plan filed with nothing to ask; BUILD queued for the Mac (${phaseModel(rules, "BUILD")}).` };
}

/**
 * PRE-APPROVED IN THE REQUEST (21 Sep 2026). The partner said "your call": every ask becomes the
 * decision Porter recommended, the plan is approved AT FILING in the requesting partner's name,
 * the email is an FYI, and BUILD parks at once. NOT a landing approval: a plan that is not
 * publish-ready still stops at the preview — unless the same request carried a force phrase, in
 * which case it is forced, named, exactly as a reply would have.
 */
async function approveAtFiling(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, asks: readonly Ask[], planText: string): Promise<RunOutcome> {
  const requester = card.requested_by_email ? partnerByEmail(card.requested_by_email) : null;
  const now = new Date().toISOString();
  const decided = [...list(row.decided_json), ...decidedFromAsks(asks)];
  const approvedBy = `${requester?.firmUserId ?? card.requested_by_email ?? "the requesting partner"} (pre-approved in the request)`;
  await update(env, card.id, {
    decided_json: JSON.stringify(decided),
    asks_json: "[]",
    answers_json: JSON.stringify(approvedAnswers(asks)),
    plan_approved_at: now,
    plan_approved_by: approvedBy,
    phase: "BUILD",
  });
  await appendFinding(env, card.id, `Pre-approved in the request by ${requester?.fullName ?? card.requested_by_email ?? "the partner"} ("${row.pre_approved_phrase}"): every decision is Porter's recommendation, no options offered; the plan is approved as filed.`);
  let fresh: WebPropertyChangeRow = { ...row, decided_json: JSON.stringify(decided), asks_json: "[]", plan_approved_at: now, plan_approved_by: approvedBy, phase: "BUILD" };
  if (row.force_phrase && requester) {
    await appendFinding(env, card.id, `The same request said "${row.force_phrase}": ${row.publish_ready === 0 ? "a plan that is not publish-ready lands anyway" : "the preview is skipped and it lands on green"}, named as forced by ${requester.fullName}.`);
    if (needsPreview(fresh)) fresh = await recordForce(env, card, fresh, requester.firmUserId);
  }
  // NO EMAIL (her rule, 21 Sep 2026: "I don't see why Scooter should get an email at all until
  // it's done"). The plan is on the card for anyone who looks; the partner hears DONE, or a
  // question if something only they can supply is missing.
  const rules = await rulesFor(env, WEB_PROPERTY_CHANGE_KIND);
  const parked = await parkPhase(env, card, fresh, "BUILD", rules);
  if (!parked.parked) return { finished: false, blocked: false, progressed: true, detail: parked.reason };
  return { finished: false, blocked: false, progressed: true, detail: `Plan filed and pre-approved ("${row.pre_approved_phrase}"); BUILD queued for the Mac (${phaseModel(rules, "BUILD")}).` };
}

/**
 * "STOP" FROM EITHER PARTNER HOLDS THE CARD AT ANY POINT BEFORE IT IS LIVE (21 Sep 2026; either, 13 Dec 2026). A reply
 * to the FYI email lands as a note (the card is not blocked, so `steerFromReply` files it there);
 * an answer to a block lands on `block_answer`. Both are read here, only from the two partners, only
 * words that read REFUSED. A queued run is closed so the Mac does not build what she stopped; a run
 * already on the Mac finishes and its report waits on the held card.
 */
/**
 * A CHANGE SAID WHILE A BUILD RUNS IS KEPT FOR THE NEXT BUILD, NEVER DROPPED (15 Nov 2026, wc_c548d043). Scooter's
 * second reply (dashboard UX) arrived while the build for his first (the inquiry email) was on the Mac. The note was
 * acknowledged "Rebuilding the preview with your changes" and its words were discarded, because a rebuild cannot be
 * queued while a run is current; the retry rebuilt his first reply only and the preview went out without the second.
 * Such a note is now acknowledged with this marker (read, so the sweep does not spin on it) and its words are taken
 * up the moment the run clears: by the next tick, or by the finished build itself, which rebuilds for them instead of
 * mailing a preview that leaves them out.
 */
export const KEPT_FOR_NEXT_BUILD = "Kept for the next build: the build running now started before you wrote this. Your changes are built next, and the new preview carries them.";
const KEPT_AFTER_CURRENT_PREVIEW = "Kept for the next build: you asked to see the current preview first. Your added changes are built next.";

/** A stop read while the Mac may be merging: what is true, and nothing more (13 Dec 2026). */
export const STOP_AT_LANDING = "Read while this was already on its way live. It stops if there is still time; you both hear which by email.";

/** How a reply the plan never saw is acknowledged: it is planned in (see `applyPlan`). */
export const REPLANNED_WITH_REPLY = "Planned in: the plan being written started before you wrote this, so it is being written again with your words. Nothing was sent or built from the one that missed them.";

/** How a reply that came while the plan waited to start is acknowledged (see `jobAsClaimed`). */
export const PLANNED_IN = "Planned in: this came before the plan was started, so the plan is being written from it too.";

/** The heading the PLAN job's request puts over his replies, when a plan is written again. */
export const HIS_REPLIES_SINCE = "HIS REPLIES SINCE THIS REQUEST, oldest first. Where a reply changes or corrects the request, the reply wins; plan from both:";

/** Either partner's unread notes written after `since` (the plan never saw them). Anybody else's note is not a steer. */
async function notesSince(env: Env, card: WebPropertyChangeCard, since: string): Promise<Array<{ id: string; body: string }>> {
  const rows =
    (
      await env.WP_OS_DB.prepare("SELECT id, author_id, body FROM work_card_note WHERE work_card_id = ?1 AND acknowledged_at IS NULL AND created_at > ?2 ORDER BY created_at ASC")
        .bind(card.id, since)
        .all<{ id: string; author_id: string; body: string }>()
    ).results ?? [];
  return rows.filter((n) => approvingPartner(n.author_id) && !n.body.startsWith("You asked what to do.") && !isOnlyACc(n.body));
}

/** The partners' words kept while a run was current, oldest first, and a way to mark them taken up. */
async function keptForNextBuild(env: Env, cardId: string): Promise<{ words: string | null; by: Partner | null; previewFirst: boolean; take: (response: string) => Promise<void> }> {
  const kept = (
    await env.WP_OS_DB.prepare("SELECT id, author_id, body, response FROM work_card_note WHERE work_card_id = ?1 AND response IN (?2, ?3) ORDER BY created_at ASC").bind(cardId, KEPT_FOR_NEXT_BUILD, KEPT_AFTER_CURRENT_PREVIEW).all<{ id: string; author_id: string; body: string; response: string }>()
  ).results ?? [];
  const words = kept.map((n) => stripLateThreadPrefix(n.body).text.trim()).filter(Boolean).join("\n\n") || null;
  return {
    words,
    by: approvingPartner(kept.at(-1)?.author_id),
    previewFirst: kept.length > 0 && kept.every((note) => note.response === KEPT_AFTER_CURRENT_PREVIEW),
    take: async (response: string) => {
      for (const n of kept) await env.WP_OS_DB.prepare("UPDATE work_card_note SET response = ?2 WHERE id = ?1 AND response = ?3").bind(n.id, response, n.response).run();
    },
  };
}

/** Words kept while a run was current, joined to anything said this tick: one rebuild for all of them. */
const joinWords = (a: string | null, b: string | null): string | null => [a, b].filter((x): x is string => Boolean(x && x.trim())).join("\n\n") || null;

/**
 * A finished green build's preview link ALWAYS goes out at once, then the kept changes rebuild (her words 1 Jan 2027:
 * "make sure u fix that friction all links get sent"). Holding a finished link until the next build is done is the
 * friction she ruled out: Scooter waited hours on NYE for a preview that was ready.
 */
async function rebuildForKeptWords(env: Env, card: WebPropertyChangeCard, fresh: WebPropertyChangeRow, rules: Record<string, string>): Promise<RunOutcome | null> {
  const kept = await keptForNextBuild(env, card.id);
  if (!kept.words) return null;
  const previewed = needsPreview(fresh)
    ? await sendPreviewBeforeRebuild(env, card, fresh)
    : false;
  await kept.take("Rebuilding the preview with your changes.");
  // The round is not finished, so this build is not a spent attempt (15 Nov 2026): the next one has the same budget.
  await env.WP_OS_DB.prepare("UPDATE work_card SET work_attempts = MAX(COALESCE(work_attempts, 1) - 1, 0) WHERE id = ?1").bind(card.id).run();
  // If the finished build reached no preview, its changes stay owed beside the kept ones.
  return requestRebuild(env, card, { ...fresh, current_run_id: null, refresh_intent: !previewed && fresh.rebuilt_for ? "CHANGES" : fresh.refresh_intent }, "CHANGES", kept.words, rules, { by: kept.by });
}

/** The job's own name from the usual preview subject ("ACTION REQUIRED: <job>: Preview ready"), so two jobs' early links differ. */
function oneLineTitle(what: string): string {
  const job = what.replace(/^ACTION REQUIRED:\s*/i, "").replace(/:?\s*(New )?preview ready\s*$/i, "").trim();
  return job ? `${job}: ` : "";
}

async function sendPreviewBeforeRebuild(env: Env, card: WebPropertyChangeCard, fresh: WebPropertyChangeRow): Promise<boolean> {
  const hosts = pagesHostsOf(fresh.property_host, await loadRegistry(env));
  if (!cleanPreviewUrls(fresh.preview_url, hosts, fresh.branch ?? "")) return false;
  const cause = `${PREVIEW_FYI_PREFIX}${previewCause(fresh)}`;
  if (await alreadyTold(env, card.id, "PREVIEW", cause)) return true;
  const email = await porterNoticeEmail(env, card.id, "PREVIEW");
  if (!email) return false;
  const result = await tellRequester(env, card, { kind: "PREVIEW", cause }, {
    ...email,
    // No ask, so no action flag: the subject says what it is (reviewer must-fix, 1 Jan 2027).
    what: `${oneLineTitle(email.what)}Preview ready, update coming`,
    tldr: "The current preview is ready. The added change is next, and a new preview follows.",
    ask: null,
    tldrBullets: [],
  });
  return result.sent;
}

/** What the partners' unread words did this tick: a hold, and/or changes to rebuild the preview with, and whose they were. */
interface PartnerWords {
  held: string | null;
  heldBy: Partner | null;
  /** At the preview stage: instructions from a note (or a late reply on an earlier thread) to rebuild with. */
  rebuildWith: string | null;
  rebuildBy: Partner | null;
}

/** What the partner wants instead of the landing: hold it, change it first, or see it first. */
type TakenBack = "STOP" | "CHANGES" | "PREVIEW";
/** A stop that reached a landing the Mac had already been handed: whether it beat the merge is not known yet. */
const STOP_WHILE_LANDING = "web_property_change.stop_while_landing";
const LANDING_STOP_SETTLED = "web_property_change.landing_stop_settled";

/** Who took it back: a managing partner, or whoever else the button's own door already lets close or hold the card. */
type Stopper = Pick<Partner, "firmUserId" | "firstName" | "email">;

/**
 * WHERE A BUTTON SENT THE CARD. It travels on the recorded stop, and the card goes there only when nothing can still
 * land: until then it reads as landing, so its report is read. KEEP is a card some other door had already closed or held
 * (`reopenClosedLandings`): it goes back exactly as it was. A partner's written stop carries none, and the card waits on them.
 */
export type AfterStop =
  | { to: "CANCEL" }
  | { to: "HOLD"; reason: string }
  | { to: "MERGE"; into: string; reason: string | null }
  | { to: "KEEP"; state: string; held_reason: string | null; held_by: string | null; held_at: string | null; merged_into_card_id: string | null };

interface PendingStop {
  by: Stopper;
  what: TakenBack;
  said: string;
  then: AfterStop | null;
}

const readSiteCard = (env: Env, cardId: string): Promise<WebPropertyChangeCard | null> =>
  env.WP_OS_DB.prepare(
    "SELECT id, title, kind, owner_id, state, COALESCE(work_attempts,0) AS work_attempts, firm_scope, requested_by_email, preview_first, result_recipient, preview_owner_id, request_json, description, block_answer, block_answered_at, block_answered_by, assigned_from_card_id FROM work_card WHERE id = ?1",
  )
    .bind(cardId)
    .first<WebPropertyChangeCard>();

/**
 * The partner's stop this landing still has to answer (a STOP outranks a change said beside it), and whether the last
 * one was already answered "it is live". Unreadable throws: the tick and the Mac both treat that as not known.
 */
async function pendingStop(env: Env, cardId: string): Promise<{ stop: PendingStop | null; toldItIsLive: boolean; provenLive: boolean }> {
  const rows =
    (
      await env.WP_OS_DB.prepare(
        `SELECT event_type, actor_id, payload_json FROM event_record
          WHERE object_type = 'work_card' AND object_id = ?1 AND event_type IN (?2, ?3) ORDER BY rowid DESC LIMIT 20`,
      )
        .bind(cardId, STOP_WHILE_LANDING, LANDING_STOP_SETTLED)
        .all<{ event_type: string; actor_id: string | null; payload_json: string }>()
    ).results ?? [];
  const open: PendingStop[] = [];
  const last = rows[0]?.event_type === LANDING_STOP_SETTLED ? (JSON.parse(rows[0].payload_json) as { merged?: string; proven?: boolean }) : null;
  // `toldItIsLive`: the stop came too late. `provenLive`: and production was read, so "live" may be said.
  const toldItIsLive = last?.merged === "YES";
  for (const r of rows) {
    if (r.event_type === LANDING_STOP_SETTLED) break;
    const p = JSON.parse(r.payload_json) as { what?: TakenBack; said?: string; then?: AfterStop | null; by_name?: string };
    const by: Stopper | null = approvingPartner(r.actor_id) ?? (p.by_name ? { firmUserId: r.actor_id ?? "", firstName: p.by_name, email: p.by_name } : null);
    if (by && p.what) open.push({ by, what: p.what, said: p.said ?? "", then: p.then ?? null });
  }
  return { stop: open.find((x) => x.what === "STOP") ?? open[0] ?? null, toldItIsLive, provenLive: toldItIsLive && last?.proven === true };
}

/**
 * COULD AN EARLIER LANDING OF THIS CARD HAVE MERGED? Read from the last LAND job a machine was handed. Only the Mac's own
 * reading of GitHub ("merged": "NO") says it did not; a job that failed, went quiet or said nothing is not a no.
 */
async function mergeMayHaveHappened(env: Env, cardId: string): Promise<boolean> {
  if ((await readParts(env, cardId)).some((p) => p.merge_sha)) return true;
  const last = await env.WP_OS_DB.prepare(
    `SELECT status, output_text FROM subscription_seat_run
      WHERE work_card_id = ?1 AND run_kind = 'LOCAL_JOB' AND attempt_count > 0 AND json_extract(job_json, '$.phase') = 'LAND'
      ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  )
    .bind(cardId)
    .first<{ status: string; output_text: string | null }>();
  if (!last) return false;
  return last.status !== "REPORTED" || readLocalJobReport(last.output_text).report?.merged !== "NO";
}

const yesOf = (row: WebPropertyChangeRow): string => {
  const yesBy = approvingPartner(row.forced_by ?? row.land_approved_by ?? row.plan_approved_by);
  return yesBy ? `${yesBy.firstName}'s` : "the";
};

/** One line to both partners, on the card and by email. A send that fails is logged and never undoes the stop. */
async function tellBoth(env: Env, card: WebPropertyChangeCard, by: Stopper, label: string, subjectTail: string, line: string, said: string): Promise<void> {
  await appendFinding(env, card.id, `${line} The words: "${said.slice(0, 300)}"`);
  const { tellPartner } = await import("./handOff");
  for (const to of PARTNERS) {
    await tellPartner(env, { kind: "progress", cardId: card.id, to, label, line, subjectTail }).catch((err) => console.error("stop or change: not told", to.firmUserId, err));
  }
}

/** The yes comes off the record and the job goes back to its build. Only ever called once nothing can still land on it. */
async function clearTheYes(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, by: Stopper, what: TakenBack, said: string): Promise<WebPropertyChangeRow> {
  const patch: Partial<WebPropertyChangeRow> = {
    land_approved_at: null, land_approved_by: null, publish_approved_at: null, publish_approved_by: null, forced_by: null, forced_at: null, forced_placeholders_json: null,
    // A change is seen before it lands, whatever was said before it; a stop leaves the preview to be approved again.
    preview_only: 1,
    ...(row.phase === "LAND" ? { phase: "BUILD" as const, current_run_id: null } : {}),
  };
  await update(env, card.id, patch);
  await appendEvent(env, {
    eventType: "web_property_change.yes_taken_back",
    actorType: "firm_user",
    actorId: by.firmUserId,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { by: by.firmUserId, what, yes_was: approvingPartner(row.forced_by ?? row.land_approved_by)?.firmUserId ?? null, phase: row.phase, said: said.slice(0, 300) },
  });
  return { ...row, ...patch };
}

const WHAT_NEXT: Record<TakenBack, string> = {
  STOP: "It waits until one of you says go.",
  CHANGES: "I'm building the change, and a new preview follows.",
  PREVIEW: "You see the preview first, and it goes live only on a new yes.",
};
const WHAT_SAID: Record<TakenBack, string> = { STOP: "said stop", CHANGES: "asked for a change", PREVIEW: "asked to see a preview first" };
/** What a button said and what happens next, in the same two halves. */
const BUTTON_SAID: Record<"CANCEL" | "HOLD" | "MERGE", string> = { CANCEL: "pressed stop", HOLD: "put it on hold", MERGE: "folded it into another job" };
const BUTTON_NEXT: Record<"CANCEL" | "HOLD" | "MERGE", string> = {
  CANCEL: "The job is cancelled. To start it again, reopen the card.",
  HOLD: "The card is held, and nothing runs until it is released.",
  MERGE: "The work carries on in the other job.",
};
const whatSaid = ({ what, then }: { what: TakenBack; then?: AfterStop | null }): string =>
  !then ? WHAT_SAID[what] : then.to === "KEEP" ? (then.held_at ? "held the card" : "closed the card") : BUTTON_SAID[then.to];
const whatNext = ({ what, then }: { what: TakenBack; then?: AfterStop | null }): string =>
  !then ? WHAT_NEXT[what] : then.to === "KEEP" ? (then.held_at ? BUTTON_NEXT.HOLD : "The card stays closed.") : BUTTON_NEXT[then.to];
const WHAT_LABEL: Record<TakenBack, [string, string]> = { STOP: ["Stopped", "stopped"], CHANGES: ["Changed", "changing first"], PREVIEW: ["Preview first", "preview first"] };

/**
 * A STOP OR A CHANGE FROM EITHER PARTNER BEATS AN EARLIER YES, UNTIL IT IS LIVE (her ruling, 13 Dec 2026). BOTH partners
 * are told, in one line each, and the line is only ever what is certain:
 *
 *   CERTAIN   — no machine was ever handed a landing of it. The queued landing is withdrawn in one conditional write
 *               (`withdrawUntouchedRun`), the yes comes off the record, and "nothing goes live" is true.
 *   LANDING   — the Mac holds the landing, or held one that never said whether it merged. Nothing is promised. The stop is
 *               recorded (STOP_WHILE_LANDING), the Mac asks `mayMergeNow` in the second before the merge and is refused,
 *               and its report settles it (`settleStop`): stopped in time, or already live with how to undo it. The yes
 *               stays on the record until then, because if the merge won it landed on that yes (trigger 0220).
 *
 * `landing` true means the second, and `live` that both were already told it won. Null when there was no yes to take back.
 * A button (`then`, see `pressStop`) is the same stop: its door writes the card in the first case and tells both after
 * (`tell`); in the second nothing is written until the landing answers.
 */
async function takeBackTheYes(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, by: Stopper, what: TakenBack, said: string, then: AfterStop | null = null): Promise<{ row: WebPropertyChangeRow; landing: boolean; live?: boolean; tell?: () => Promise<void> } | null> {
  if (!row.land_approved_at && !row.forced_by && row.phase !== "LAND") return null;
  if (row.phase === "LAND") {
    const untouched = !(await mergeMayHaveHappened(env, card.id)) && (!row.current_run_id || (await withdrawUntouchedRun(env, row.current_run_id, `${by.firstName} ${whatSaid({ what, then })} before any machine took this landing; it will not run.`)));
    if (!untouched) {
      const { stop: already, toldItIsLive } = await pendingStop(env, card.id);
      // Said again while the Mac still has it: nothing new to record or to email, unless a change became a stop. The same
      // once both were told it is live: the landing only finishes its checks, and the undo is theirs to ask for.
      if (toldItIsLive) return { row, landing: true, live: true };
      const again = Boolean(already && (already.what === what || already.what === "STOP"));
      // A later button changes only where the card ends (hold, then cancel): recorded, and nobody is warned twice.
      if (again && (!then || JSON.stringify(already!.then) === JSON.stringify(then))) return { row, landing: true };
      await appendEvent(env, {
        eventType: STOP_WHILE_LANDING,
        actorType: "firm_user",
        actorId: by.firmUserId,
        objectType: "work_card",
        objectId: card.id,
        firmScope: card.firm_scope,
        payload: { what, said: said.slice(0, 300), run_id: row.current_run_id, ...(then ? { then, by_name: by.firstName } : {}) },
      });
      if (!again) await tellBoth(env, card, by, "Landing now", "trying to stop", `${by.firstName} ${whatSaid({ what, then })} while this was already on its way live. It stops if there is still time. I can't promise that yet: you both hear which as soon as I know.`, said);
      return { row, landing: true };
    }
  }
  const line = `${by.firstName} ${whatSaid({ what, then })} before it was live, so ${yesOf(row)} earlier yes no longer counts and nothing goes live on it. ${whatNext({ what, then })}`;
  const open = await clearTheYes(env, card, row, by, what, said);
  const tell = () => tellBoth(env, card, by, ...WHAT_LABEL[what], line, said);
  if (then) return { row: open, landing: false, tell };
  await tell();
  return { row: open, landing: false };
}

/** Who pressed it, by name. The door has already decided they may. */
async function whoPressed(env: Env, id: string | null): Promise<Stopper> {
  const partner = approvingPartner(id);
  if (partner) return partner;
  const named = id?.startsWith("tail:")
    ? "The developer"
    : (await env.WP_OS_DB.prepare("SELECT full_name AS name FROM firm_user WHERE id = ?1 UNION ALL SELECT name FROM ai_employee WHERE id = ?1 LIMIT 1").bind(id ?? "").first<{ name: string }>())?.name.trim().split(/\s+/)[0];
  const firstName = named || "West Peek OS";
  return { firmUserId: id ?? "work_sweep", firstName, email: firstName };
}

/** What the screen may say about a button press, and the email that goes with it once the door has written the card. */
export interface PressedStop {
  /** The landing is on the Mac, or may have merged: the door writes NOTHING, and the settlement takes the card there. */
  landing: boolean;
  said: string;
  tell: () => Promise<void>;
}

const STOPPED_BY_BUTTON: Record<"CANCEL" | "HOLD" | "MERGE", string> = {
  CANCEL: "Cancelled before it was live, so nothing goes live. You will both get an email saying so.",
  HOLD: "Held before it was live, so nothing goes live. Nothing works this card until you release it. You will both get an email saying so.",
  MERGE: "Folded in before it was live, so nothing goes live from this card. You will both get an email saying so.",
};

/**
 * A CANCEL, HOLD, DROP OR MERGE BUTTON IS A PARTNER'S "STOP" (13 Dec 2026). Each of those doors asks this first, after
 * its own check that the person may press it. Null: nothing was approved or landing, and the door does what it always did.
 */
export async function pressStop(env: Env, cardId: string, pressedBy: string, then: Exclude<AfterStop, { to: "KEEP" }>, words: string): Promise<PressedStop | null> {
  const card = await readSiteCard(env, cardId);
  const row = card?.kind === WEB_PROPERTY_CHANGE_KIND ? await readWebPropertyChange(env, cardId) : null;
  if (!card || !row || (row.phase === "DONE" && card.state !== "DONE")) return null;
  const where = row.property_host ?? row.target_repo;
  const undo = `To undo it, email os@joinwestpeek.com "undo this change on ${where}".`;
  const silent = async () => undefined;
  const read = Boolean(row.live_proof?.trim()) || (await pendingStop(env, cardId)).provenLive;
  const tooLate: PressedStop = { landing: true, said: `This is already ${read ? "live on" : "merged for"} ${where}, so it can't be stopped. ${undo}`, tell: silent };
  // It finished between the door reading the card and this: a live job is never written cancelled or held.
  if (row.phase === "DONE") return tooLate;
  // Both were told it is live and nothing is running any more: the card may be put away, and the screen says what stays true.
  const settledStop = row.phase === "LAND" && !row.current_run_id ? await pendingStop(env, cardId) : null;
  if (settledStop?.toldItIsLive) {
    return { landing: false, said: `Done, but the change itself is already ${settledStop.provenLive ? "live" : "merged"} on ${where}. ${undo}`, tell: silent };
  }
  const taken = await takeBackTheYes(env, card, row, await whoPressed(env, pressedBy), "STOP", words, then);
  if (!taken) return null;
  if (!taken.landing) return { landing: false, said: STOPPED_BY_BUTTON[then.to], tell: taken.tell ?? silent };
  if (taken.live) return tooLate;
  // The sweep must be able to read the Mac's answer, or ask for one: a card waiting on somebody goes back in its line.
  const stopping = "Stopping: this was already on its way live. It stops if there is still time.";
  await env.WP_OS_DB.prepare("UPDATE work_card SET next_action = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1 AND state IN ('OPEN', 'IN_PROGRESS')").bind(card.id, stopping).run();
  await env.WP_OS_DB.prepare(
    "UPDATE work_card SET state = 'OPEN', next_action = ?2, work_attempts = 0, work_steps = 0, lease_until = NULL, block_nag_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1 AND state = 'BLOCKED'",
  ).bind(card.id, stopping).run();
  return { landing: true, said: "This is already on its way live. It stops if there is still time, and you will both hear which by email.", tell: silent };
}

/** Is this card's landing on the Mac, or could it have merged without anybody saying so? */
export async function landingInHand(env: Env, cardId: string): Promise<boolean> {
  return (await readWebPropertyChange(env, cardId))?.phase === "LAND" && (await mergeMayHaveHappened(env, cardId));
}

/** The landing stopped in time: the card goes where the button sent it. False when it cannot (the other job closed meanwhile). */
async function endWhereSent(env: Env, card: WebPropertyChangeCard, by: Stopper, then: AfterStop): Promise<boolean> {
  if (then.to === "MERGE") {
    const { mergeCard } = await import("./mergeCards");
    return (await mergeCard(env, { fromCardId: card.id, intoCardId: then.into, actor: by.firmUserId, reason: then.reason })).ok;
  }
  if (then.to === "HOLD") {
    await (await import("./workCards")).writeHold(env, card, by.firmUserId, then.reason);
    return true;
  }
  const end = then.to === "KEEP" ? then : { state: "CANCELLED", held_reason: null, held_by: null, held_at: null, merged_into_card_id: null };
  await env.WP_OS_DB.prepare(
    `UPDATE work_card SET state = ?2, held_reason = ?3, held_by = ?4, held_at = ?5, merged_into_card_id = ?6, next_action = NULL, block_nag_at = NULL, lease_until = NULL,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1`,
  ).bind(card.id, end.state, end.held_reason, end.held_by, end.held_at, end.merged_into_card_id).run();
  if (then.to === "CANCEL") {
    await appendEvent(env, { eventType: "work_card.state_changed", actorType: "firm_user", actorId: by.firmUserId, objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { from_state: card.state, to_state: "CANCELLED", after: "the landing stopped in time" } });
  }
  return true;
}

/**
 * A CARD CLOSED OR HELD WHILE THE MAC LANDED IT STILL HAS A REPORT TO READ (13 Dec 2026). The sweep never works a
 * cancelled or held card, so a landing under one that no button recorded (a developer's takeover, Wren's, a re-read that
 * superseded it) was read by nobody, merged or not. The card goes back in the line with a stop on it that remembers how
 * it was, and the ordinary settlement puts it back there or says it is live.
 */
export async function reopenClosedLandings(env: Env): Promise<string[]> {
  const rows =
    (
      await env.WP_OS_DB.prepare(
        `SELECT c.id, c.state, c.held_reason, c.held_by, c.held_at, c.merged_into_card_id, c.firm_scope, c.updated_at, r.id AS run_id,
                (SELECT e.actor_id FROM event_record e WHERE e.object_type = 'work_card' AND e.object_id = c.id AND e.event_type = 'work_card.state_changed' ORDER BY e.rowid DESC LIMIT 1) AS closed_by
           FROM web_property_change w JOIN work_card c ON c.id = w.work_card_id JOIN subscription_seat_run r ON r.id = w.current_run_id
          WHERE w.phase = 'LAND' AND (c.state = 'CANCELLED' OR c.held_at IS NOT NULL)
            AND r.attempt_count > 0 AND r.status NOT IN ('QUEUED', 'CLAIMED') LIMIT 20`,
      ).all<{ id: string; state: string; held_reason: string | null; held_by: string | null; held_at: string | null; merged_into_card_id: string | null; firm_scope: string; updated_at: string; run_id: string; closed_by: string | null }>()
    ).results ?? [];
  const reopened: string[] = [];
  for (const c of rows) {
    const reopen = env.WP_OS_DB.prepare(
      `UPDATE work_card SET state = 'OPEN', held_reason = NULL, held_by = NULL, held_at = NULL, merged_into_card_id = NULL, work_attempts = 0, work_steps = 0, lease_until = NULL,
              next_action = 'Reading whether this went live before it was stopped.', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ?1 AND state = ?2 AND updated_at = ?3 AND held_at IS ?4 AND held_by IS ?5 AND held_reason IS ?6 AND merged_into_card_id IS ?7
          AND EXISTS (SELECT 1 FROM web_property_change w JOIN subscription_seat_run r ON r.id = w.current_run_id
                       WHERE w.work_card_id = ?1 AND w.phase = 'LAND' AND r.id = ?8
                         AND r.attempt_count > 0 AND r.status NOT IN ('QUEUED', 'CLAIMED'))`,
    ).bind(c.id, c.state, c.updated_at, c.held_at, c.held_by, c.held_reason, c.merged_into_card_id, c.run_id);
    const { stop, toldItIsLive } = await pendingStop(env, c.id);
    const statements = [reopen];
    if (!toldItIsLive) {
      const by = stop?.by ?? (await whoPressed(env, c.held_by ?? c.closed_by));
      const then: AfterStop = { to: "KEEP", state: c.state, held_reason: c.held_reason, held_by: c.held_by, held_at: c.held_at, merged_into_card_id: c.merged_into_card_id };
      // D1 runs this event immediately after the guarded update in the same transaction.
      statements.push(eventStatement(env, {
        eventType: STOP_WHILE_LANDING, actorType: "system", actorId: by.firmUserId, objectType: "work_card", objectId: c.id, firmScope: c.firm_scope,
        payload: { what: "STOP", said: stop?.said || c.held_reason || "The card was closed.", run_id: c.run_id, then, by_name: by.firstName },
      }, { afterChange: true }).statement);
    }
    const [result] = await env.WP_OS_DB.batch(statements);
    if (result && result.meta.changes > 0) reopened.push(c.id);
  }
  return reopened;
}

/**
 * MAY THE MAC MERGE, RIGHT NOW? Asked by the Mac in the second before `gh pr merge` (scripts/duties/lib/merge-gate.mjs), after
 * minutes of checks in which a partner may have written. YES only when this run is still the card's landing and no
 * partner's stop stands against it. WAIT while a partner's words on the card are unread: they may be a stop, and the
 * sweep reads them within minutes. A read that fails throws, and the Mac treats anything but a yes as a no.
 */
export async function mayMergeNow(env: Env, runId: string): Promise<{ answer: "YES" | "WAIT" | "NO"; why: string }> {
  const at = await env.WP_OS_DB.prepare(
    `SELECT c.id, c.state, c.held_at, c.merged_into_card_id, r.status, w.phase, w.current_run_id
       FROM subscription_seat_run r JOIN work_card c ON c.id = r.work_card_id JOIN web_property_change w ON w.work_card_id = c.id
      WHERE r.id = ?1`,
  )
    .bind(runId)
    .first<{ id: string; state: string; held_at: string | null; merged_into_card_id: string | null; status: string; phase: string; current_run_id: string | null }>();
  if (!at) return { answer: "NO", why: "this run belongs to no website job" };
  if (at.status !== "CLAIMED" || at.phase !== "LAND" || at.current_run_id !== runId) return { answer: "NO", why: "this is no longer the card's landing" };
  if (at.held_at || at.merged_into_card_id || !["OPEN", "IN_PROGRESS"].includes(at.state)) return { answer: "NO", why: `the card is ${at.held_at ? "held" : at.merged_into_card_id ? "merged into another" : at.state.toLowerCase()}` };
  const { stop } = await pendingStop(env, at.id);
  if (stop) return { answer: "NO", why: `${stop.by.firstName} ${whatSaid(stop)}: "${stop.said.slice(0, 120)}"` };
  const unread = (await env.WP_OS_DB.prepare("SELECT author_id FROM work_card_note WHERE work_card_id = ?1 AND acknowledged_at IS NULL").bind(at.id).all<{ author_id: string }>()).results ?? [];
  const writer = unread.map((n) => approvingPartner(n.author_id)).find(Boolean);
  if (writer) return { answer: "WAIT", why: `${writer.firstName} wrote on this card and it has not been read yet` };
  return { answer: "YES", why: "the yes stands" };
}

/** How many sweeps may try to learn whether a stopped landing merged before both partners are told it is not known. */
const SETTLE_TRIES = 3;

/**
 * THE LANDING ANSWERED: DID THE STOP WIN? Read from what the Mac saw on GitHub, never from the fact that the run failed.
 * Null when no stop stands, or when the report's ordinary handling goes on (it is live; or not known yet, so the landing
 * is asked again and the Mac looks at GitHub before anything else).
 */
async function settleStop(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, report: LocalJobReport | null): Promise<RunOutcome | null> {
  const { stop } = await pendingStop(env, card.id);
  if (!stop) return null;
  const { by, what, said, then } = stop;
  if (report?.parts?.length) await recordPartReports(env, card.id, report.parts, "LAND");
  const parts = await readParts(env, card.id);
  const live = parts.filter((p) => p.merge_sha).map((p) => p.repo);
  // Several repos: each part's own merge. One repo: the merge it reports, or what the Mac read on GitHub.
  const whole = parts.length ? live.length === parts.length : Boolean(report?.merge_sha) || report?.merged === "YES";
  const merged = whole ? "YES" : live.length ? "PART" : report?.merged === "NO" ? "NO" : "UNKNOWN";
  if (merged === "UNKNOWN" && card.work_attempts < SETTLE_TRIES) return null;
  // "Merged" is GitHub's answer; "live" is only ever production's.
  const proven = report?.status === "ok" && Boolean(report.live_proof?.trim());
  const settled = (): Promise<void> =>
    appendEvent(env, {
      eventType: LANDING_STOP_SETTLED,
      actorType: "system",
      actorId: "web_property_change",
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { by: by.firmUserId, what, merged, live_repos: live, proven },
    }).then(() => undefined);
  const where = row.property_host ?? row.target_repo;

  if (merged === "YES") {
    await settled();
    const words = what === "CHANGES" ? (await keptForNextBuild(env, card.id)) : null;
    const next = words?.words ? await deferWork(env, card, row, { ask: words.words, due_at: new Date().toISOString(), words: words.words, site_change: true }) : null;
    if (next) await words!.take(`This was ${proven ? "live" : "merged"} before your change reached it. Your change is its own job now (${next}).`);
    const change = what !== "CHANGES" ? "" : next ? " The change is not in it: I've started it as its own job, and a preview follows." : ` The change is not in it: email it to me as a new request and it is built on top.`;
    await tellBoth(
      env, card, by, proven ? "It is live" : "Already merged", proven ? "live already" : "merged already",
      `${by.firstName} ${whatSaid(stop)}, but too late: this job on ${where} was already merged${proven ? ", so it is live" : ". I have not read the live site yet"}. It went on ${yesOf(row)} yes.${change} To undo it, email me "undo this change on ${where}" and I'll build the undo for either of you to approve.`,
      said,
    );
    return null;
  }

  await settled();
  const yes = yesOf(row);
  const open = await clearTheYes(env, card, row, by, what, said);
  if (merged === "NO") {
    const ended = then ? await endWhereSent(env, card, by, then) : false;
    await tellBoth(env, card, by, ...WHAT_LABEL[what], `Stopped in time: nothing went live. ${by.firstName} ${whatSaid(stop)}, so ${yes} earlier yes no longer counts. ${ended ? whatNext(stop) : WHAT_NEXT[what]}`, said);
    if (ended) return { finished: false, blocked: false, progressed: true, detail: `The landing was stopped before the merge: ${by.firstName} ${whatSaid(stop)}.` };
    if (what !== "STOP") return { finished: false, blocked: false, progressed: true, detail: `The landing was stopped before the merge: ${by.firstName} ${WHAT_SAID[what]}.` };
    return blockHeld(env, card, said, by);
  }
  const line =
    merged === "PART"
      ? `Only part of this stopped in time. Already merged: ${live.join(", ")}. Not merged: ${parts.filter((p) => !p.merge_sha).map((p) => p.repo).join(", ")}. The rest waits until one of you says go.`
      : `I could not confirm whether this went live before ${by.firstName}'s stop, so please look at ${where}. Nothing more happens on it until one of you says go.`;
  await tellBoth(env, card, by, merged === "PART" ? "Partly merged" : "Not sure", merged === "PART" ? "partly merged" : "please look", line, said);
  const detail = await blockCard(env, { ...card, ...open, id: card.id }, {
    reason: "a_question_for_you",
    trying: card.title,
    employee: PORTER_NAME,
    who: whoFor(card),
    detail: waitDetail("LANDING_UNCLEAR", { what: where, why: line.replace(/\.$/, "") }).slice(0, 900),
    context: LANDING_UNCLEAR_CONTEXT,
  });
  return { finished: false, blocked: true, progressed: false, detail };
}

async function heldByPartner(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, deps: { readIntent: ReplyIntentReader; answerQuestion?: QuestionAnswerer }): Promise<PartnerWords> {
  const requester = card.requested_by_email ? partnerByEmail(card.requested_by_email) : null;
  const since = [row.plan_approved_at, row.preview_emailed_at, row.forced_at, row.land_approved_at].filter((x): x is string => Boolean(x)).sort().pop() ?? null;
  // 1 · An answer to a block, from either partner, that reads as an explicit STOP. Free text at the
  //     preview is read for its intent by the preview branch itself (once, not twice).
  const answer = answerSince(card, since);
  /*
   * THE FIRST BUILD IS ON THE MAC (27 Nov 2026, wc_9f7312e4, #605). Scooter's change at 22:38 ("a Give and Take ask
   * adds nobody to the network list; leave the privacy page alone") arrived while the first BUILD was claimed. It was
   * "carried into the build" as an answer on the row, which a claimed job never reads again: that build would have
   * mailed a preview without it. Changes said while any BUILD is on the Mac are kept, the same as at the preview, and
   * the finished build rebuilds before a preview unless the partner asked to see it first (`rebuildForKeptWords`).
   */
  /*
   * ONE TEST FOR "A BUILD IS CURRENT, SO HIS CHANGES WAIT FOR IT" (28 Nov 2026, wc_9f7312e4). At the preview a rebuild
   * may be queued (a retry, an owed round): its job is `rebuild.changes`, fixed when it was parked. Scooter's 12:48
   * reply asked a question AND gave seven changes while one sat queued; the question branch tested `buildOnMac` only,
   * so his changes went onto the row as an answer ("carried into the build") that the queued job never builds. Every
   * branch below asks this one question, so a question with changes and changes alone are kept the same way.
   */
  const where = async (r: WebPropertyChangeRow) => {
    const atPreview = r.phase === "BUILD" && r.check_state === "GREEN" && needsPreview(r) && !r.land_approved_at && !r.forced_by;
    const buildOnMac = !atPreview && r.phase === "BUILD" && !!r.current_run_id && (await readRun(env, r.current_run_id))?.status === "CLAIMED";
    return { atPreview, runCurrent: buildOnMac || (atPreview && !!r.current_run_id) };
  };
  let { atPreview, runCurrent } = await where(row);
  const answeredByPartner = answerer(card);
  // Only a person's words are read: a retry note the sweep wrote in the answer slot is not a partner reply.
  const answerRead = answer && answeredByPartner ? await readReplyIntent(env, { cardId: card.id, firmScope: card.firm_scope, text: answer, from: answeredByPartner.email, where: JOB_REPLY }, deps.readIntent) : null;
  const reading = answerRead?.reading ?? null;
  let rebuildWith: string | null = null;
  let rebuildBy: Partner | null = null;
  if (answer && answeredByPartner && reading?.kind === "REFUSED") {
    return { held: answer, heldBy: answeredByPartner, rebuildWith, rebuildBy };
  }
  // A card that stopped on its way live, answered with a change (13 Dec 2026): the next landing would have shipped without it.
  const changesAtLanding = answer && answeredByPartner && row.phase === "LAND" ? answerRead?.changes : null;
  if (changesAtLanding && answeredByPartner) {
    const open = await takeBackTheYes(env, card, row, answeredByPartner, "CHANGES", answer!);
    if (open?.landing) {
      await env.WP_OS_DB.prepare(
        `INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope, acknowledged_at, response)
         SELECT ?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?6
          WHERE NOT EXISTS (SELECT 1 FROM work_card_note WHERE work_card_id = ?2 AND author_id = ?3 AND body = ?4)`,
      )
        .bind(`wcn_${crypto.randomUUID()}`, card.id, answeredByPartner.firmUserId, changesAtLanding, card.firm_scope, KEPT_FOR_NEXT_BUILD)
        .run();
    } else if (open) {
      row = open.row;
      ({ atPreview, runCurrent } = await where(row));
      rebuildWith = changesAtLanding;
      rebuildBy = answeredByPartner;
    }
  }
  // 2 · Notes nobody has read yet. EVERY unread note is acknowledged here (the sweep takes a held
  //     card only while one is unread, so an unread note left behind would spin it): the
  //     "stop" of either partner holds the card; any other word of theirs is carried to the next
  //     phase as an answer; a note from anybody else is kept and named, not acted on.
  const notes = (
    await env.WP_OS_DB.prepare("SELECT id, author_id, body FROM work_card_note WHERE work_card_id = ?1 AND acknowledged_at IS NULL ORDER BY created_at ASC")
      .bind(card.id)
      .all<{ id: string; author_id: string; body: string }>()
  ).results ?? [];
  let held: string | null = null;
  let heldBy: Partner | null = null;
  for (const n of notes) {
    const ack = async (response: string) =>
      env.WP_OS_DB.prepare("UPDATE work_card_note SET acknowledged_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), response = ?2 WHERE id = ?1").bind(n.id, response).run();
    if (n.body.startsWith("You asked what to do.")) {
      await ack("Read as the answer to the block.");
      continue;
    }
    // Either partner's note steers (her ruling, 13 Dec 2026); anybody else's is kept on the card and does nothing.
    const writer = approvingPartner(n.author_id);
    if (!writer) {
      await ack("Kept, not acted on: only Sequoia or Scooter steers this card.");
      continue;
    }
    /*
     * "CC SCOOTER" (0239). Recorded when the note arrived (`recordCcFrom`, at the door it came
     * through); acknowledged here in the same words. A note that says nothing BUT the cc is not an
     * answer for the next phase and is not carried as one.
     */
    const ccSaid = ccAck(resolveCc(ccAsksIn(n.body), requester?.email ?? null), true, requester?.firstName ?? null);
    if (ccSaid && isOnlyACc(n.body)) {
      await ack(ccSaid);
      continue;
    }
    /*
     * A REPLY ON AN EARLIER THREAD (27 Sep 2026): the email door keeps it as a note with a prefix
     * when the card has moved on (it answered the PLAN email while the PREVIEW waits). Its words are
     * read below like any note; its "approved" can never land — a note never does — and says so.
     */
    const late = stripLateThreadPrefix(n.body);
    const earlierPreview = n.body.startsWith(EARLIER_PREVIEW_NOTE_PREFIX);
    const earlierEmail = earlierPreview ? "earlier preview" : "plan email";
    const body = late.text;
    const read = await readReplyIntent(env, { cardId: card.id, firmScope: card.firm_scope, text: body, from: writer.email, where: JOB_REPLY }, deps.readIntent);
    const keyword = read.reading;
    if (!held && keyword.kind === "REFUSED") {
      await ack(row.phase === "LAND" ? STOP_AT_LANDING : "Held: nothing is built or landed until you say otherwise.");
      held = body;
      heldBy = writer;
      continue;
    }
    /*
     * "APPROVED TO PRODUCTION" BY NOTE OR REPLY TO THE FYI (27 Sep 2026). Since a plan whose every ask
     * carries a recommendation is approved by the request, the requester's named bypass now arrives
     * as a note on an OPEN card rather than as the answer to a block. It is the same word with the
     * same weight from either partner: recorded as the force, in the writer's name, so green lands without the preview stop.
     * A LATE reply on an earlier thread is the one exception: it never forces a preview it did not see.
     */
    if (keyword.kind === "FORCED" && !late.late && !row.forced_by && row.phase !== "LAND") {
      await ack(`Forced to production in your name: it lands on green${row.publish_ready === 0 ? ", placeholders and all" : ""}; no preview stop.`);
      await recordForce(env, card, row, writer.firmUserId);
      continue;
    }
    if (keyword.kind === "PREVIEW" && (row.phase === "LAND" || row.forced_by || row.land_approved_at)) {
      // Already on its way live: "show me first" takes the yes back like any change, and promises only what is certain.
      const open = await takeBackTheYes(env, card, row, writer, "PREVIEW", body);
      await ack(open?.landing ? STOP_AT_LANDING : "Noted: it goes back to its preview and waits for a yes before it lands.");
      row = open?.row ?? row;
      ({ atPreview, runCurrent } = await where(row));
      continue;
    }
    if (keyword.kind === "PREVIEW") {
      // "preview" at any point before landing: see it on a preview link first.
      await ack("Noted: it will stop at a preview link and ask you before it lands.");
      await update(env, card.id, { preview_only: 1 });
      await appendFinding(env, card.id, `${writer.email} asked for a preview first ("${body.slice(0, 40)}").`);
      continue;
    }
    if (late.copied && (keyword.kind === "APPROVED" || keyword.kind === "FORCED" || keyword.kind === "PUBLISH")) {
      await ack("Noted — written to someone else with this system copied. Nothing lands from it.");
      continue;
    }
    if (late.late && (keyword.kind === "APPROVED" || keyword.kind === "FORCED" || keyword.kind === "PUBLISH")) {
      // THE APPROVAL BINDS TO THE LATEST PREVIEW (#194). "approved" on the plan email, after the plan
      // was approved and while the preview waits, is recorded and acknowledged — and lands nothing.
      await ack(atPreview ? `Noted — this answered the ${earlierEmail}. The preview still waits for your approval of it: reply to the preview email.` : `Noted — this answered the ${earlierPreview ? "earlier preview" : "plan email, which is already approved"}; the build carries on.`);
      const thread = earlierPreview ? "earlier preview email thread" : "PLAN email thread after the plan was approved";
      await appendFinding(env, card.id, `${writer.firstName} replied "${body.slice(0, 60)}" on the ${thread}${atPreview ? "; the preview it did not answer still waits for its own approval" : ""}. Nothing landed from it.`);
      continue;
    }
    /*
     * FREE TEXT IS READ FOR ITS INTENT (27 Sep 2026: a partner's reply is permission to continue).
     * CONTINUE with changes at the preview → rebuild with them; a QUESTION → Porter answers it now;
     * an explicit STOP said in more words → held; anything else is carried as the answer.
     */
    const intent = keyword.kind === "ANSWERS" || keyword.kind === "CHANGES" ? read : null;
    const keptResponse = intent?.source === "MODEL" && intent.previewBeforeRebuild ? KEPT_AFTER_CURRENT_PREVIEW : KEPT_FOR_NEXT_BUILD;
    /*
     * A CHANGE AFTER A YES (13 Dec 2026): the yes was for a site without it. It is taken back, both partners are told,
     * and the change is built and previewed. A landing already queued or on the Mac is closed first.
     */
    if (!held && intent?.changes && intent.kind !== "STOP" && (row.land_approved_at || row.forced_by || row.phase === "LAND")) {
      const open = await takeBackTheYes(env, card, row, writer, "CHANGES", body);
      if (open) {
        row = open.row;
        // From here the change goes the way any change goes: kept while a build is current, else a rebuild and a new preview.
        // While the Mac is landing it is kept too: a landing that stops rebuilds with it, one that won starts it as its own job.
        ({ atPreview, runCurrent } = await where(row));
        runCurrent ||= open.landing;
      }
    }
    if (intent?.kind === "STOP" && !held) {
      await ack(row.phase === "LAND" ? STOP_AT_LANDING : "Held: nothing is built or landed until you say otherwise.");
      held = body;
      heldBy = writer;
      continue;
    }
    if (intent?.kind === "QUESTION" || intent?.question) {
      const answered = await answerMidFlowQuestion(env, card, intent.question ?? body, deps.answerQuestion, writer, Boolean(intent.changes));
      if (runCurrent && intent.changes) {
        // Answered by email just now; his changes wait for the build that is current, never vanish beside it.
        await ack(keptResponse);
        continue;
      }
      await ack(`${isStillOpen(answered) ? "Told by email" : "Answered by email"}: ${answered.slice(0, 200)}${intent.changes ? " Your instructions are carried into the build." : " The work carries on with the recommendations."}`);
      if (intent.changes) await update(env, card.id, { answers_json: JSON.stringify([...list(row.answers_json), intent.changes.slice(0, PARTNER_ANSWER_MAX)]) });
      if (atPreview && intent.changes) {
        rebuildWith = joinWords(rebuildWith, intent.changes);
        rebuildBy = writer;
      }
      continue;
    }
    const carried = intent?.changes ?? body;
    if (runCurrent && intent && intent.changes) {
      // A build is on the Mac: a rebuild cannot be queued now, so his words wait for it, never vanish.
      await ack(keptResponse);
      continue;
    }
    if (atPreview && intent && intent.changes) {
      await ack(`Rebuilding the preview with your changes.${ccSaid ? ` ${ccSaid}` : ""}`);
      rebuildWith = joinWords(rebuildWith, carried);
      rebuildBy = writer;
      continue;
    }
    if (atPreview && intent && !intent.changes) {
      await ack(late.copied ? "Noted — written to someone else with this system copied. The preview still waits for a yes." : late.late ? `Noted — this answered the ${earlierEmail}. The preview still waits for your approval of it: reply to the preview email.` : "Noted. The preview still waits for your word on it: reply to the preview email to land it.");
      continue;
    }
    await ack(`Carried into the next phase as your answer.${ccSaid ? ` ${ccSaid}` : ""}`);
    await update(env, card.id, { answers_json: JSON.stringify([...list(row.answers_json), carried.slice(0, PARTNER_ANSWER_MAX)]) });
  }
  // Words kept while a run was current are taken up once it has cleared, with anything said this tick.
  if (!held && atPreview && !row.current_run_id) {
    const kept = await keptForNextBuild(env, card.id);
    if (kept.words) {
      await kept.take("Rebuilding the preview with your changes.");
      rebuildWith = joinWords(kept.words, rebuildWith);
      rebuildBy ??= kept.by;
    }
  } else if (!held && row.phase === "BUILD" && !row.current_run_id && !atPreview) {
    // A first build that ended without a preview (failed, stopped): the BUILD parked next carries his kept words as answers.
    const kept = await keptForNextBuild(env, card.id);
    if (kept.words) {
      await kept.take("Carried into the build as your answer.");
      await update(env, card.id, { answers_json: JSON.stringify([...list(((await readWebPropertyChange(env, card.id)) ?? row).answers_json), kept.words.slice(0, PARTNER_ANSWER_MAX)]) });
    }
  }
  return { held, heldBy, rebuildWith, rebuildBy };
}

/**
 * PORTER ANSWERS A QUESTION IN HIS NEXT EMAIL, AND THE WORK CONTINUES (27 Sep 2026). A partner's
 * reply that asks something is a QUESTION intent: the owning employee tries to answer it with real
 * confidence (`answerQuestionForCard`, the same seam Addendum 12 uses) and the answer goes out on
 * the card's thread now — it never blocks the card. Not confident → Porter says so honestly in the
 * same email and Sequoia is told quietly; the work still carries on with the recommendations.
 */
/**
 * WHERE THE JOB STANDS, FROM THE CARD ITSELF (13 Nov 2026). A partner asked on his job's thread "Do you
 * have a link to the dashboard yet?". The preview link and the build in flight were on the card; he was
 * told "I don't know that one for certain" and "Nothing is being built for this". A question on a job's
 * thread is answered from the card's own state first: the preview, what is being built now, what the
 * last build was for, what is still to come. Empty only when the card truly records none of it.
 */
const PAGES_BUILT = "web_property_change.pages_built";
/** Every page of its own site this job has built, across all its builds: the record on the event spine, plus the latest build's list on the row. */
async function pagesBuilt(env: Env, cardId: string, row: Pick<WebPropertyChangeRow, "changed_pages_json">): Promise<string[]> {
  const rows = await env.WP_OS_DB.prepare("SELECT payload_json FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = ?2").bind(cardId, PAGES_BUILT).all<{ payload_json: string }>();
  const all = new Set(list(row.changed_pages_json));
  for (const r of rows.results ?? []) {
    try {
      for (const p of (JSON.parse(r.payload_json) as { pages?: unknown[] }).pages ?? []) all.add(String(p));
    } catch {
      /* an unreadable payload adds nothing */
    }
  }
  return [...all];
}

/**
 * WHERE IT GOES LIVE (18 Nov 2026, wc_c548d043). Scooter asked "what's needed on your side to point that domain at the
 * new site?"; the answerer knew no more than the preview, so Porter passed it to Sequoia. For a site whose live address
 * is CONFIRMED as its Pages project's custom domain (the built-in list, never a host registered by email), landing IS
 * publishing there: nothing needs pointing. A fact for the answerer only, never the card's standing (a question about
 * anything else is not answered with it). Pure.
 */
export function liveAddressLine(row: Pick<WebPropertyChangeRow, "property_host"> | null): string | null {
  const served = (row?.property_host ?? "").split(/,\s*/).map((h) => h.trim().toLowerCase()).filter((h) => WEB_PROPERTIES.some((w) => w.host === h && w.pagesHost));
  if (!served.length) return null;
  return `Approving the preview lands it and it goes live at ${served.join(" and ")}: ${served.length === 1 ? "that address is" : "those addresses are"} already served by the site's own Cloudflare Pages project, so nothing needs pointing on anyone's side.`;
}

export async function cardStandingLines(env: Env, cardId: string, row: WebPropertyChangeRow | null, question: string | null = null): Promise<string[]> {
  if (!row) return [];
  const lines: string[] = [];
  const live = await env.WP_OS_DB.prepare("SELECT status FROM subscription_seat_run WHERE work_card_id = ?1 AND run_kind = 'LOCAL_JOB' AND status IN ('QUEUED', 'CLAIMED') LIMIT 1").bind(cardId).first<{ status: string }>();
  const link = cleanPreviewUrls(row.preview_url, pagesHostsOf(row.property_host ?? null, await loadRegistry(env)), row.branch ?? "");
  // What the build was for, in words the partner may read: his own, never a developer's instruction (`rebuildWords`).
  const cause = await rebuildWords(env, cardId, row);
  const forWords = cause.forPartner ? cause.forPartner.replace(/^changes\s*:\s*/i, "").replace(/\s+/g, " ").slice(0, 240) : null;
  const sameLink = cause.developer && cause.partnerHoldsPreview && link;
  if (live) lines.push(`Being built right now${forWords ? `: ${forWords}` : row.phase === "PLAN" ? ": the plan" : ""}. ${sameLink ? "The preview link stays the same and shows the new build when it is ready." : "You get a fresh preview email the moment it is ready."}`);
  if (link) lines.push(`${live ? "The preview from the last build" : "The preview"} is at ${link}.`);
  if (!live && forWords) lines.push(`The last build was for: ${forWords}`);
  if (!live && row.phase === "BUILD" && row.check_state === "GREEN" && link && !row.land_approved_at) lines.push("Nothing goes live until you approve that preview.");
  const placeholders = list(row.placeholders_json).length;
  if (placeholders) lines.push(`Still to come: ${placeholders} placeholder${placeholders === 1 ? "" : "s"} waiting on real material.`);
  /*
   * THE PAGE HE ASKED ABOUT, WHEN THE BUILD RECORDED IT (13 Nov 2026). "Do you have a link to the dashboard
   * yet?" was answered with the site's root. A page the build recorded as changed whose path names a word
   * of his question is linked first; a page the card has no record of is never guessed at.
   */
  if (question && link && /^https?:\/\/\S+$/.test(link)) {
    const asked = new Set(question.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
    const named = (seg: string) => asked.has(seg) || asked.has(`${seg}s`) || (seg.endsWith("s") && asked.has(seg.slice(0, -1)));
    const pages = (await pagesBuilt(env, cardId, row))
      .filter((p) => p.startsWith("/") && p !== "/")
      .map((p) => ({ p, hit: p.toLowerCase().split(/[\/_.-]+/).filter((seg) => seg.length >= 4 && named(seg)) }))
      .filter((x) => x.hit.length)
      .sort((a, b) => a.p.length - b.p.length)
      .slice(0, 3);
    if (pages.length) lines.unshift(...pages.map((x) => `The ${x.hit[0]} page on the preview is at ${link.replace(/\/+$/, "")}${x.p}.`));
  }
  return lines;
}

/**
 * A JOB ALWAYS HAS A STANDING (13 Nov 2026). A question on a job's thread with no link or build on
 * record was told "Nothing is being built for this — it was a question, not a job": wrong, it is a job.
 * The card's phase says where it is, in one line. Pure. It is never an answer: it only fills
 * "Where things stand" when the card records nothing more.
 */
export function jobPhaseLine(row: Pick<WebPropertyChangeRow, "phase" | "check_state" | "land_approved_at" | "plan_approved_at"> & { land_approved_by?: string | null }): string {
  if (row.land_approved_at) return `${approvingPartner(row.land_approved_by)?.firstName ?? "A partner"} approved it; it is going live, and the live link comes by email.`;
  if (row.phase === "BUILD" && row.check_state === "GREEN") return "The build is done and waits on your word on the preview email; nothing goes live until you approve it.";
  if (row.phase === "BUILD" || row.plan_approved_at) return "It is being built; you get a preview email the moment it is ready.";
  return "The plan is being worked out; you get it by email, and nothing is built until it is settled.";
}

/*
 * ONE ANSWER PER REPLY (partner tail, 19 Nov 2026, wc_76e6d7ff). At the preview, his reply is re-read on every tick
 * that finds no run in flight, so each refused or stopped rebuild answered "which song should I use?" again: three
 * identical "Porter: answered" emails in two hours. The rebuild may be queued again; the answer is sent once for the
 * reply that asked it (the same question, answered since that reply arrived).
 */
async function alreadyAnswered(env: Env, card: WebPropertyChangeCard, question: string): Promise<boolean> {
  const since = card.block_answered_at ?? null;
  if (!since) return false;
  const r = await env.WP_OS_DB.prepare(
    "SELECT 1 AS hit FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.question_answered_mid_flow' AND json_extract(payload_json, '$.question') = ?2 AND json_extract(payload_json, '$.sent') = 1 AND created_at >= ?3 LIMIT 1",
  )
    .bind(card.id, question.slice(0, 400), since)
    .first<{ hit: number }>()
    .catch(() => null);
  return Boolean(r?.hit);
}

/** A question nobody has answered yet: what the partner is told, and how the card's records tell it from an answer. */
export const QUESTION_STILL_OPEN = "I don't have a sure answer to that yet, so your question is still open. I'll answer it with the next preview.";
/** The same open question when no further build is coming: no preview will answer it, so a chief of staff does, by email. */
export const QUESTION_OPEN_NO_BUILD = "I don't have a sure answer to that yet, so your question is still open. We are finding out, and the answer will come to you by email.";
export const isStillOpen = (answered: string): boolean => answered === QUESTION_STILL_OPEN || answered === QUESTION_OPEN_NO_BUILD;
/**
 * WILL A BUILD STILL CARRY HIS QUESTION? (27 Dec 2026) A plan still to be built, a queued build (its job is refreshed)
 * or an owed rebuild does. A build the Mac already claimed, a preview that waits, or a landing does not.
 */
async function buildStillComing(env: Env, row: WebPropertyChangeRow | null): Promise<boolean> {
  if (!row || row.phase === "PLAN") return true;
  if (row.phase !== "BUILD") return false;
  if (row.refresh_intent) return true;
  const run = row.current_run_id ? await readRun(env, row.current_run_id) : null;
  return run?.status === "QUEUED" || (run?.status !== "CLAIMED" && !row.preview_url);
}

/**
 * A QUESTION NO BUILD WILL ANSWER GOES TO A NAMED OWNER (27 Dec 2026): his chief of staff (Walker, then Wren for
 * Scooter; Wren for Sequoia), with his exact words. A hand-off turn may answer him and change nothing: no approval, no
 * landing. Once per question per reply. False when nobody can take it.
 */
export async function handQuestionToChief(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow | null, question: string): Promise<boolean> {
  const asked = question.slice(0, 400);
  const had = await env.WP_OS_DB.prepare(
    "SELECT 1 AS hit FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.question_handed_to_chief' AND json_extract(payload_json, '$.question') = ?2 AND created_at >= ?3 LIMIT 1",
  ).bind(card.id, asked, card.block_answered_at ?? "").first<{ hit: number }>();
  if (had) return true;
  const who = (card.requested_by_email ? partnerByEmail(card.requested_by_email)?.firstName : null) ?? "A partner";
  const words = [
    `A PARTNER'S QUESTION NOBODY HAS ANSWERED, yours to answer. ${who} asked on "${card.title.slice(0, 120)}" (${card.id}). The exact words:`,
    `"${question.slice(0, 2000)}"`,
    `Porter had no sure answer and said the answer comes by email. No further build is coming, so no preview will carry it.${row?.preview_url ? ` The preview: ${row.preview_url}` : ""}`,
    `Do this: find the answer (the card, its pull request, the preview), then send it to ${who} with tell_partner, saying only what you have checked. If you cannot answer it, tell the developer. This approves nothing: the job and its preview stay as they are.`,
  ].join("\n\n");
  const handed = await fileCardTurn(env, card, words, `Answer a question: ${card.title}`);
  if (!handed) return false;
  await appendEvent(env, { eventType: "work_card.question_handed_to_chief", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { question: asked, to: handed.chief, chief_card: handed.card } });
  return true;
}

/** Held work the Mac could not move off its branch: the chief of staff is told, once for the card. */
async function handHeldStuckToChief(env: Env, card: WebPropertyChangeCard): Promise<void> {
  const had = await env.WP_OS_DB.prepare(
    "SELECT 1 AS hit FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.held_stuck_handed_to_chief' LIMIT 1",
  ).bind(card.id).first<{ hit: number }>();
  if (had) return;
  const words = `Porter held work back from the change on "${card.title.slice(0, 120)}" (${card.id}) because of a private document, and could not move it off its branch on the Mac. Porter tries again before the next build. If the card stops again, this is why. This approves nothing.`;
  // Nobody to hand it to leaves no record, so the next report tries again; the finding on the card says it either way.
  const handed = await fileCardTurn(env, card, words, `Held work is stuck: ${card.title}`);
  if (!handed) return;
  await appendEvent(env, { eventType: "work_card.held_stuck_handed_to_chief", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { to: handed.chief, chief_card: handed.card } });
}

/** A turn for the chief of staff who takes this card's partner: Walker then Wren, or Wren. Null when neither can be filed. */
async function fileCardTurn(env: Env, card: WebPropertyChangeCard, words: string, title: string): Promise<{ chief: string; card: unknown } | null> {
  const { stuckChiefFor, sweepIdentity } = await import("./workSweep");
  const { fileChiefTurn } = await import("./partnerSession");
  const first = stuckChiefFor({ kind: card.kind, requested_by_email: card.requested_by_email });
  for (const chief of first === "aie_walker" ? ["aie_walker", "aie_wren"] : ["aie_wren"]) {
    try {
      const turn = await fileChiefTurn(env, sweepIdentity(card.firm_scope), chief, "SCHEDULE", words.slice(0, 4000), card.firm_scope, title.slice(0, 120), { from: PORTER_ID, fromCard: null, askedBy: null });
      return { chief, card: turn.card };
    } catch (err) {
      console.error("open question: not handed", chief, err);
    }
  }
  return null;
}

/** How the owed question is handed to the next build, whose `answers` lead the next preview. */
export const OWED_QUESTION = "A QUESTION STILL OWED TO HIM (answer it in `answers`): ";
/** THE FALLBACK ONLY, when no model read the question: does it ask where the work stands or where to see it? Pure. */
export function asksWhereItStands(question: string): boolean {
  return /\bwhere\b[^.?!]{0,60}\b(?:is|are)\s*(?=\?|$)|\b(?:where (?:is|are|can|do|does|did|will|should|would)|links?|urls?|see (?:it|this|that|them)|status|progress|eta|how far|how (?:is|'s) (?:it|this|that) (?:going|coming)|(?:is|are|was) (?:it|this|that|they|everything|the \w+(?: \w+)?) (?:ready|done|finished|live|up|built|published)|when (?:is|are|will|can|do|does) (?:it|this|that|they|we|i|you|the (?:site|page|preview|build|change|changes))|(?:any|an) update)\b/i.test(question);
}
async function answerMidFlowQuestion(env: Env, card: WebPropertyChangeCard, question: string, answerQuestion: QuestionAnswerer | undefined, asker: Partner | null = answerer(card), changesRide = false): Promise<string> {
  // The answer goes to the partner who asked the question, whoever asked for the job (13 Dec 2026).
  if (asker) card = { ...card, requested_by_email: asker.email };
  if (await alreadyAnswered(env, card, question)) return "Already answered by email on this job's thread.";
  const jobRow = await readWebPropertyChange(env, card.id);
  const standing = await cardStandingLines(env, card.id, jobRow, question);
  const live = liveAddressLine(jobRow);
  const routed = await answerQuestionForCard(
    env,
    { cardId: card.id, firmScope: card.firm_scope, kind: card.kind ?? WEB_PROPERTY_CHANGE_KIND, cardTitle: card.title, question, facts: live ? [...standing, live] : standing },
    answerQuestion,
  );
  const known = Boolean(routed.confident && routed.answer);
  // The card answers before anyone is asked: what it records is the answer when Porter has none of his own.
  // It is the answer to a question about where the work stands, and to one naming a built page (27 Dec 2026): "How would you recognise a returning visitor?" was answered
  // with the preview link. Any other question stays open, said so, and is owed; where things stand is printed below it.
  const page = Boolean(standing[0]?.includes(" page on the preview is at "));
  // Whether he asked where it stands is the model's reading. Words are read only when no model reading exists (the model
  // is down or its reply unreadable), so "where can I see it?" still gets the card's link and never "still open".
  const fromCard = !known && standing.length > 0 && (page || (routed.asksWhereItStands ?? asksWhereItStands(question)));
  const open = !known && !fromCard && standing.length > 0;
  const row = await readWebPropertyChange(env, card.id);
  const noBuild = open && !changesRide && !(await buildStillComing(env, row));
  const handed = noBuild && (await handQuestionToChief(env, card, row, question));
  const answer = known
    ? routed.answer!
    : fromCard
      ? `Here is where it stands. ${standing[0]}`
      : open
      ? noBuild ? QUESTION_OPEN_NO_BUILD : QUESTION_STILL_OPEN
      : "Good question — I don't know that one for certain, so I've passed it to Sequoia rather than guess. The work carries on with my recommendations in the meantime; nothing goes live until you approve the preview.";
  const toSend = { ...routed, employeeName: routed.employeeName ?? PORTER_NAME, answer };
  const mail = await answerMail(env, card, question, toSend, standing.length || !row ? standing : [jobPhaseLine(row)], open);
  // The job never waits on this email: one that does not go is kept and tried by the sweep.
  const sent: AnswerSent = mail ? await sendOwedNow(env, card, { question, routed: toSend, mail, asker: mail.to, closesCard: false, ...(open ? { stillOpen: true } : {}) }) : NO_ADDRESS;
  // What is recorded follows what left: an email held for the Notifications page, or refused, told nobody by email.
  const emailed = sent.sent && !sent.held;
  let flagged = "";
  if (!known && !fromCard && (!open || (noBuild && !handed))) {
    // "PASSED TO SEQUOIA" MEANS SHE IS TOLD WHERE SHE READS: an email on the card, not only a line in the app
    // (13 Nov 2026: the in-app notice alone reached nobody). The partner named by the registry, never typed here.
    const out = await tellPartner(env, {
      kind: "question",
      cardId: card.id,
      to: PREVIEW_PARTNER,
      label: "A question Porter could not answer",
      line: `${(card.requested_by_email ? partnerByEmail(card.requested_by_email)?.firstName : null) ?? "A partner"} asked on this job: "${question.replace(/\s+/g, " ").slice(0, 300)}". Porter did not know${emailed ? ` and told him ${open ? "the answer would come by email" : "it was passed to you"}` : sent.unknown ? ", and whether an email has told him so is not known" : ", and no email has told him so"}. Nobody has answered it yet: please answer him directly. The work carries on meanwhile.`,
      subjectTail: "question",
    });
    flagged = out.held ? "it is on Sequoia's Notifications page" : out.sent ? "Sequoia was told" : "the email to Sequoia did not go";
    await notifyQuietly(env, {
      kind: "MEETING",
      severity: "INFO",
      title: `A question from ${card.requested_by_email ?? "a partner"} Porter could not answer`,
      body: `On "${card.title.slice(0, 80)}": "${question.slice(0, 300)}". ${emailed ? "Porter told them he would pass it to you" : sent.unknown ? "Whether an email told them it is with you is not known" : "No email has told them it is with you"}; the work carries on with the recommendations.`,
      objectType: "work_card",
      objectId: card.id,
      firmUserId: PREVIEW_PARTNER.firmUserId,
      dedupeKey: `work_card:${card.id}:question:${question.slice(0, 40)}`,
    });
  }
  await appendFinding(env, card.id, `${card.requested_by_email ?? "The partner"} asked: "${question.slice(0, 300)}" — ${routed.confident && routed.answer ? `answered by ${routed.employeeName}` : fromCard ? "answered with where the job stands" : open ? `not answered: ${emailed ? "told it is still open" : "still open, and no email has told them that"}, ${handed ? "handed to the chief of staff to answer" : noBuild ? flagged : "it comes with the next preview"}` : `Porter could not answer with confidence; ${flagged}`}${sent.held ? " (on the Notifications page, not emailed)" : sent.sent ? ", by email on the card's thread" : sent.previewed ? " (waiting for approval before it is emailed)" : sent.unknown ? ` (whether the email went is not known: ${sent.reason}; it is tried again without sending twice)` : ` (the email did not go: ${sent.reason}; it is tried again)`}. The work continues.`);
  await appendEvent(env, {
    eventType: "work_card.question_answered_mid_flow",
    actorType: "ai_employee",
    actorId: routed.employeeId ?? PORTER_ID,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { question: question.slice(0, 400), confident: routed.confident, ...(open ? { still_open: true } : {}), sent: sent.sent, sent_reason: sent.reason, ai_run_id: routed.aiRunId },
  });
  return answer;
}

/** The card holds on a partner's stop. A stop that met a landing never comes here until the landing has answered (the tick). */
async function holdCard(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, said: string, by: Partner | null = answerer(card)): Promise<RunOutcome> {
  // A yes given before this stop no longer counts (13 Dec 2026).
  if (by) row = (await takeBackTheYes(env, card, row, by, "STOP", said))?.row ?? row;
  if (row.current_run_id) {
    const run = await readRun(env, row.current_run_id);
    if (run?.status === "QUEUED") {
      await abandonRun(env, run.id, `${by?.email ?? "a partner"} said "${said.slice(0, 60)}" — the card is held and this phase will not run.`);
      await update(env, card.id, { current_run_id: null });
    }
  }
  return blockHeld(env, card, said, by);
}

/** The card waits on the partners because one of them said stop, and nothing can still land. */
async function blockHeld(env: Env, card: WebPropertyChangeCard, said: string, by: Stopper | null): Promise<RunOutcome> {
  await appendFinding(env, card.id, `Held by ${by?.email ?? "a partner"}: "${said.slice(0, 400)}". Nothing is built or landed until they say otherwise.`);
  const why = await blockCard(env, card, {
    reason: "a_question_for_you",
    trying: card.title,
    employee: PORTER_NAME,
    who: whoFor(card),
    detail: waitDetail("HELD_BY_YOU", { what: said, by: by && by.email !== card.requested_by_email?.trim().toLowerCase() ? by.firstName : null }).slice(0, 900),
  });
  return { finished: false, blocked: true, progressed: false, detail: why };
}

async function applyBuild(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, report: LocalJobReport, rules: Record<string, string>): Promise<RunOutcome> {
  if ((await readParts(env, card.id)).length) return applyBuildOfParts(env, card, row, report, rules);
  if (!report.pr_url) return { finished: false, blocked: false, progressed: false, detail: "BUILD came back without a PR link" };
  const state = report.check_state ?? "PENDING";
  const now = new Date().toISOString();
  // 0257: the pages the PR changed, so the preview links /entry and /rules, not only the root.
  const changedPages = report.changed_files ? JSON.stringify(pagePathsFrom(report.changed_files, 8, sitesOf(row.property_host))) : (row.changed_pages_json ?? null);
  await update(env, card.id, {
    pr_url: report.pr_url,
    pr_number: report.pr_number ?? null,
    branch: report.branch ?? null,
    check_state: state,
    check_url: report.check_url ?? null,
    check_green_at: state === "GREEN" ? now : null,
    head_sha: report.head_sha ?? null,
    change_name: report.change_name ?? row.change_name ?? null,
    build_proof: (report.proof ?? "").slice(0, 8000) || null,
    build_answers: await answersWithRefused(env, card.id, report),
    preview_url: report.preview_url ?? null,
    changed_pages_json: changedPages,
  });
  await appendFinding(env, card.id, `PR opened: ${report.pr_url} — checks ${state}${report.check_url ? ` (${report.check_url})` : ""}.${report.proof ? `\n${report.proof.slice(0, 1500)}` : ""}`);
  /*
   * EVERY PAGE THE JOB HAS BUILT, KEPT (13 Nov 2026). `changed_pages_json` is the eight links the
   * preview email shows for the latest build; a partner asking "where is the dashboard?" two builds
   * later needs the page an earlier build made. Each build's own-site pages go on the event spine,
   * uncapped, and `pagesBuilt` reads them all.
   */
  const built = report.changed_files ? pagePathsFrom(report.changed_files, 500, sitesOf(row.property_host)) : [];
  if (built.length) await appendEvent(env, { eventType: PAGES_BUILT, actorType: "system", actorId: "web_property_change", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { pages: built } });
  if (state !== "GREEN") {
    // The script watched the checks and they are not green. That is a failed attempt: the next
    // BUILD run resumes the same branch and fixes it. Never landed, never asked to be.
    return { finished: false, blocked: false, progressed: false, detail: `the PR's checks are ${state}: ${report.reason ?? "the build must fix them before anything lands"}` };
  }
  /*
   * THE ROW THE NEXT PHASE IS PARKED FROM CARRIES EVERYTHING THE REPORT WROTE (21 Sep 2026). The
   * first real newsletter job built PR #14 green and then landed "#null": `fresh` copied the URL
   * and the check state from the report but not the number or the branch, so the LAND job ran
   * `land ""` and `gh pr view null`. What the update wrote to the row and what the next phase read
   * from memory were two different rows. One object, every field the report carries.
   */
  // "Just that part" bought a PR holding only that part (`landNow.ts`). Wider, or unreadable: a preview, not a merge.
  const { holdWidePart } = await import("./landNow");
  const wide = await holdWidePart(env, card.id, report.pr_url);
  if (wide) await update(env, card.id, { preview_only: 1 });
  const fresh: WebPropertyChangeRow = { ...row, pr_url: report.pr_url, pr_number: report.pr_number ?? row.pr_number ?? null, branch: report.branch ?? row.branch ?? null, check_state: "GREEN", check_green_at: now, head_sha: report.head_sha ?? null, check_url: report.check_url ?? row.check_url ?? null, preview_url: report.preview_url ?? null, changed_pages_json: changedPages, build_proof: (report.proof ?? "").slice(0, 8000) || null, build_answers: (await readWebPropertyChange(env, card.id))?.build_answers ?? buildAnswersText(report), ...(wide ? { preview_only: 1, land_approved_at: null, land_approved_by: null } : {}) };
  /*
   * A CHANGE THAT PREVIEWS FIRST STOPS HERE (21 Sep 2026). Not publish-ready, or the partner said
   * "preview": the second email carries the preview link, the PR, the placeholders and the proof,
   * and the card waits for the second "approved". Land-on-green does not apply to this row.
   */
  if (needsPreview(fresh) && !fresh.land_approved_at && !fresh.forced_by) {
    // EVERY PREVIEW ON THE CARD'S TIMELINE (0240), with what it reflects.
    const again = await rebuildForKeptWords(env, card, fresh, rules);
    if (again) return again;
    await appendFinding(env, card.id, `Preview ready — ${currentPreviewLine(fresh, [], { pagesHosts: pagesHostsOf(fresh.property_host), branch: fresh.branch }) ?? report.pr_url}.`);
    const why = await blockOnNewPreview(env, card, row, fresh);
    return { finished: false, blocked: true, progressed: false, detail: why };
  }
  if (isOn(rules.land_on_green)) {
    // Words he said while this build ran are built before anything lands (#605), never landed past.
    if (!fresh.land_approved_at && !fresh.forced_by) {
      const again = await rebuildForKeptWords(env, card, fresh, rules);
      if (again) return again;
    }
    const parked = await parkPhase(env, card, fresh, "LAND", rules);
    if (!parked.parked) return { finished: false, blocked: false, progressed: false, detail: `green, but LAND could not be queued: ${parked.reason}` };
    return { finished: false, blocked: false, progressed: true, detail: `PR ${report.pr_url} is green; landing is queued for the Mac (${fresh.publish_approved_at ? "published with the new materials, as she asked — no further preview" : "land on green is on"}).` };
  }
  const why = await blockCard(env, card, {
    reason: "a_question_for_you",
    trying: card.title,
    employee: PORTER_NAME,
    who: whoFor(card),
    detail: waitDetail("LAND_WORD", { what: report.pr_url ?? "the PR" }).slice(0, 900),
    context: LAND_WORD_CONTEXT,
  });
  return { finished: false, blocked: true, progressed: false, detail: why };
}

/**
 * A MULTI-REPO BUILD (0236): one PR per repo, each with its own checks and preview. The parent row
 * takes the aggregate, and from there the job takes the same road a single PR does — the preview
 * stop, land on green — because every gate reads the parent. Any part not GREEN is a failed
 * attempt that names the repo; the next BUILD resumes only what is not green yet.
 */
async function applyBuildOfParts(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, report: LocalJobReport, rules: Record<string, string>): Promise<RunOutcome> {
  if (!report.parts?.length) return { finished: false, blocked: false, progressed: false, detail: "BUILD came back without a PR for each repo" };
  const parts = await recordPartReports(env, card.id, report.parts, "BUILD");
  const agg = aggregateParts(parts);
  // 28 Nov 2026 (#610): a several-repo BUILD carries his questions' answers as one repo's does. Only a build that
  // rebuilt something reports items or answers; one that re-observed earlier PRs keeps the answers already stored.
  const answered: { build_answers?: string | null } = report.items?.length || report.answers?.length ? { build_answers: await answersWithRefused(env, card.id, report) } : {};
  await update(env, card.id, { pr_url: agg.pr_url, pr_number: null, branch: null, check_state: agg.check_state, check_green_at: agg.check_green_at, head_sha: agg.head_sha, preview_url: agg.preview_url, build_proof: agg.build_proof, change_name: report.change_name ?? row.change_name ?? null, check_url: null, ...("build_answers" in answered ? { build_answers: answered.build_answers ?? null } : {}) });
  await appendFinding(env, card.id, `PRs opened: ${parts.map((p) => `${p.repo} ${p.pr_url ?? "(none yet)"} — checks ${p.check_state ?? "PENDING"}`).join("; ")}.`);
  const blocking = notGreenParts(parts);
  if (agg.check_state !== "GREEN" || blocking.length) {
    // ONE RED PR HOLDS THEM ALL. Nothing lands, and the card says which repo is holding it.
    await appendFinding(env, card.id, `Not every PR is green, so nothing lands: ${blocking.join("; ")}.`);
    return { finished: false, blocked: false, progressed: false, detail: `not every PR is green, so none lands: ${blocking.join("; ")}` };
  }
  const fresh: WebPropertyChangeRow = { ...row, pr_url: agg.pr_url, pr_number: null, branch: null, check_state: "GREEN", check_green_at: agg.check_green_at, head_sha: agg.head_sha, preview_url: agg.preview_url, build_proof: agg.build_proof, ...answered };
  if (needsPreview(fresh) && !fresh.land_approved_at && !fresh.forced_by) {
    const again = await rebuildForKeptWords(env, card, fresh, rules);
    if (again) return again;
    const why = await blockOnNewPreview(env, card, row, fresh);
    return { finished: false, blocked: true, progressed: false, detail: why };
  }
  if (isOn(rules.land_on_green)) {
    const parked = await parkPhase(env, card, fresh, "LAND", rules);
    if (!parked.parked) return { finished: false, blocked: false, progressed: false, detail: `green, but LAND could not be queued: ${parked.reason}` };
    return { finished: false, blocked: false, progressed: true, detail: `All ${parts.length} PRs are green; landing all of them is queued for the Mac (land on green is on).` };
  }
  const why = await blockCard(env, card, {
    reason: "a_question_for_you",
    trying: card.title,
    employee: PORTER_NAME,
    who: whoFor(card),
    detail: waitDetail("LAND_WORD", { what: `all ${parts.length} PRs (${agg.pr_url})` }).slice(0, 900),
    context: LAND_WORD_CONTEXT,
  });
  return { finished: false, blocked: true, progressed: false, detail: why };
}

async function applyLand(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, report: LocalJobReport): Promise<RunOutcome> {
  if ((await readParts(env, card.id)).length) {
    // EVERY REPO MERGED, OR THE CARD IS NOT DONE (0236). What merged is recorded either way.
    const parts = await recordPartReports(env, card.id, report.parts ?? [], "LAND");
    const unmerged = parts.filter((p) => !p.merge_sha).map((p) => p.repo);
    if (unmerged.length) return { finished: false, blocked: false, progressed: false, detail: `LAND came back without a merge for ${unmerged.join(", ")} — the card is not done until every repo has landed` };
    const agg = aggregateParts(parts);
    const now = new Date().toISOString();
    if (!report.live_proof?.trim()) return { finished: false, blocked: false, progressed: false, detail: "merged, but the live check has not reported — not confirmed to anyone yet" };
    await update(env, card.id, { merge_sha: agg.merge_sha, landed_at: now, live_proof: (report.live_proof ?? "").slice(0, 8000) || null });
    const fresh: WebPropertyChangeRow = { ...row, merge_sha: agg.merge_sha, landed_at: now, live_proof: report.live_proof ?? null };
    const finding = await finishCard(env, card, fresh);
    return { finished: true, blocked: false, progressed: false, detail: finding };
  }
  if (!report.merge_sha) return { finished: false, blocked: false, progressed: false, detail: "LAND came back without a merge SHA — nothing is recorded as landed" };
  const now = new Date().toISOString();
  if (!report.live_proof?.trim()) return { finished: false, blocked: false, progressed: false, detail: "merged, but the live check has not reported — not confirmed to anyone yet" };
  await update(env, card.id, { merge_sha: report.merge_sha, landed_at: now, live_proof: (report.live_proof ?? "").slice(0, 8000) || null });
  const fresh: WebPropertyChangeRow = { ...row, merge_sha: report.merge_sha, landed_at: now, live_proof: report.live_proof ?? null };
  const finding = await finishCard(env, card, fresh);
  return { finished: true, blocked: false, progressed: false, detail: finding };
}

/**
 * THE PR AS GITHUB HAS IT, when every unmerged one of this card's is already MERGED; else null. An unread answer is
 * never "merged".
 */
async function mergedOnGitHub(env: Env, row: WebPropertyChangeRow, parts: readonly WebPropertyChangePart[]): Promise<{ repo: string; merge_sha: string }[] | null> {
  // Any phase but DONE: merged is merged. Outside LAND a change a partner asked for is still to be built, so the old
  // merge says nothing about it.
  if (row.phase === "DONE" || (row.phase !== "LAND" && row.refresh_intent) || row.check_state !== "GREEN" || !row.check_green_at) return null;
  if (parts.some((p) => !p.merge_sha && !(p.pr_url && p.check_state === "GREEN"))) return null;
  const open = parts.length ? parts.filter((p) => !p.merge_sha) : [{ repo: "", pr_url: row.pr_url }];
  const out: { repo: string; merge_sha: string }[] = [];
  for (const p of open) {
    const pr = p.pr_url ? await pullRead(env.WP_OS_RUNNER_DISPATCH_TOKEN, p.pr_url) : null;
    if (pr?.state !== "MERGED" || !pr.mergeSha) return null;
    out.push({ repo: p.repo, merge_sha: pr.mergeSha });
  }
  return out;
}

/**
 * A MERGE IS NOT PROOF IT IS LIVE (27 Dec 2026, note 51 of #826). A PR merged by hand, or a landing that stopped on a
 * failed Cloudflare build after the merge, was finished as DONE and the partner told "your change is published". Only a
 * landing whose live check read production finishes a card, so a merged PR is queued for one (`land` merges nothing
 * twice). A merged PR is never built again: a live check that fails is retried, then blocks and rings like any
 * landing, and one the Mac never picked up waits for the Mac.
 */
async function settleIfAlreadyMerged(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow): Promise<RunOutcome | null> {
  const parts = await readParts(env, card.id);
  const merged = await mergedOnGitHub(env, row, parts);
  if (!merged) return null;
  const sha = parts.length ? null : (merged[0]?.merge_sha ?? null);
  // A partner's "stop" that arrived too late is still answered.
  const stopped = await settleStop(env, card, row, { merge_sha: sha, parts: parts.length ? merged : undefined } as unknown as LocalJobReport);
  if (stopped) return stopped;
  // Already in LAND: the landing in hand (or the next one) is what reads production.
  if (row.phase === "LAND") return null;
  await update(env, card.id, { phase: "LAND", current_run_id: null });
  await appendFinding(env, card.id, "GitHub says this is already merged. That is not proof it is live, so the live site is read before anyone is told.");
  return { finished: false, blocked: false, progressed: true, detail: "Already merged on GitHub: the next turn reads the live site before anyone is told." };
}

// ── Catching banter and plain questions before they reach the Mac (Addendum 10, 22 Sep 2026) ────

/**
 * THE INCIDENT THIS EXISTS FOR. Scooter replied to a thread with pure banter — "'on our side' —
 * we're all one team :)" — a joke, not a request. `dealIntake.ts`'s capture principle is "ONLY THE
 * ADDRESS IS AUTHORITY, NEVER THE CONTENT": every authenticated partner email still opens a card,
 * unconditionally, so a real ask is never silently guessed away. That is untouched. What was
 * missing is a step AFTER capture and BEFORE the card's first PLAN ever dispatches to her Mac — the
 * Mac tried to fulfil it literally: "I can't find 'on our side' anywhere on joinwestpeek.com. I
 * searched every page." A wasted Claude Code invocation on nothing.
 *
 * THREE-WAY, NOT TWO (her follow-up). A plain question — "what are you asking of me?" — is neither
 * actionable work nor banter: it has real content but nothing to build, so dispatching it for a
 * PLAN attempt wastes a cycle exactly like a joke would, just differently. `ACTIONABLE_WORK`
 * proceeds to PLAN exactly as today; `QUESTION_NEEDS_REPLY` skips the Mac and reuses the existing
 * `a_question_for_you` block reason (services/blocks.ts) — the same "needs a reply" state a partner
 * already answers elsewhere in this system, so nothing new has to be built for it to resolve;
 * `BANTER_NO_ACTION` auto-resolves the card (see `autoResolveNoAction` below).
 *
 * BIAS HARD TOWARD `ACTIONABLE_WORK`. Any real ambiguity at either boundary — work-vs-question or
 * question-vs-banter — must default to `ACTIONABLE_WORK`. Only a near-certain non-ask is ever
 * caught, and the prompt says so explicitly rather than leaving it implicit in a model's mood.
 */
export const ACTIONABILITY_VERDICTS = ["ACTIONABLE_WORK", "QUESTION_NEEDS_REPLY", "BANTER_NO_ACTION"] as const;
export type ActionabilityVerdict = (typeof ACTIONABILITY_VERDICTS)[number];

export interface ActionabilityClassification {
  verdict: ActionabilityVerdict;
  /** Brief, one sentence — this is what lands on the card and in the event_record audit row. */
  reason: string;
  aiRunId: string | null;
}

export type ActionabilityClassifier = (
  env: Env,
  input: { cardId: string; firmScope: string; text: string },
) => Promise<ActionabilityClassification>;

/** Read from the classifier's fixed answer format. Any failure to parse defaults to ACTIONABLE_WORK. */
export function parseActionabilityVerdict(outputText: string | null | undefined): { verdict: ActionabilityVerdict; reason: string } {
  const text = (outputText ?? "").trim();
  const verdictMatch = /VERDICT:\s*(ACTIONABLE_WORK|QUESTION_NEEDS_REPLY|BANTER_NO_ACTION)/i.exec(text);
  const reasonMatch = /REASON:\s*(.+)/i.exec(text);
  if (!verdictMatch) {
    return {
      verdict: "ACTIONABLE_WORK",
      reason: text ? `could not read the classifier's answer — defaulting to actionable. Raw: "${text.slice(0, 200)}"` : "the classifier returned nothing — defaulting to actionable",
    };
  }
  const verdict = verdictMatch[1]!.toUpperCase() as ActionabilityVerdict;
  return { verdict, reason: (reasonMatch?.[1] ?? text).trim().slice(0, 400) || "(no reason given)" };
}

/**
 * THE DEFAULT CLASSIFIER — one fast, cheap model call. NOT `judgement: true`: "mechanical steps
 * leave it off and stay cheap" (runAi.ts), and catching only near-certain banter or a near-certain
 * plain question is the mechanical end of "does this need an employee" rather than the drafting or
 * deciding end. Injectable so tests can prove the ROUTING (three verdicts → three outcomes) without
 * a model — see `defaultInterpreter`/`Interpreter` in instruction.ts and `Synthesise` in
 * dailyIntelligence.ts for the same shape used elsewhere in this repo.
 */
export const defaultClassifyActionability: ActionabilityClassifier = async (env, input) => {
  /*
   * THE ONE PLAIN-WORDS READER (13 Nov 2026). This used to be its own prompt; it is now the same read
   * every partner's words get (replyIntent.ts), so a new email and a reply are never read two ways.
   * NOTHING → banter; a QUESTION whose door is ANSWER and carries no instructions → a plain question;
   * everything else, and any reader that cannot run, → real work.
   */
  const read = await defaultReadReplyIntent(env, { ...input, where: "a new email to the firm's intake address, asking for something; nothing has been built for it yet" });
  const verdict: ActionabilityVerdict = read.source !== "MODEL" ? "ACTIONABLE_WORK" : read.nothing ? "BANTER_NO_ACTION" : read.kind === "QUESTION" && read.door === "ANSWER" && !read.changes ? "QUESTION_NEEDS_REPLY" : "ACTIONABLE_WORK";
  return { verdict, reason: read.source === "MODEL" ? read.reason : `classification unavailable (${read.reason}) — defaulting to actionable`, aiRunId: read.aiRunId };
};

/**
 * A CAUGHT CARD IS RECOVERABLE, NEVER A SILENT DROP. `state = 'CANCELLED'` — the existing
 * terminal, put-back-able state — carries a new `auto_resolution = 'NO_ACTION_NEEDED'` so Record
 * (and the purge job, see noActionPurge.ts) can tell an auto-caught card apart from both a real
 * DONE and a person's own Drop. Never `DONE`: no real work happened, and rendering it as if it did
 * would corrupt completion stats and Record's history of what the firm actually built.
 *
 * ALONGSIDE THE RESOLUTION, NOT INSTEAD OF IT (Addendum 11): the sender's own chief of staff
 * banters back before the card goes terminal — see `replyToBanter`. The reply step never blocks the
 * resolution; a reply that fails to send still leaves the card correctly auto-resolved.
 */
async function autoResolveNoAction(
  env: Env,
  card: WebPropertyChangeCard,
  classification: ActionabilityClassification,
  senderMessage: string,
  generateReply: BanterReplyGenerator = defaultGenerateBanterReply,
): Promise<RunOutcome> {
  await appendFinding(env, card.id, `Classified as banter/acknowledgment — auto-resolved without reaching the Mac. ${classification.reason}`);
  await env.WP_OS_DB.prepare(
    "UPDATE work_card SET state = 'CANCELLED', auto_resolution = 'NO_ACTION_NEEDED', next_action = NULL, lease_until = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1",
  )
    .bind(card.id)
    .run();
  await appendEvent(env, {
    eventType: "work_card.auto_resolved_no_action",
    actorType: "ai_employee",
    actorId: PORTER_ID,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { reason: classification.reason, ai_run_id: classification.aiRunId },
  });
  await replyToBanter(env, card, senderMessage, generateReply);
  return {
    finished: false,
    blocked: false,
    progressed: false,
    autoResolved: true,
    detail: `No actionable request found — auto-resolved without reaching the Mac. ${classification.reason}`.slice(0, 900),
  };
}

/**
 * A PLAIN QUESTION REUSES THE EXISTING "NEEDS A REPLY" BLOCK, rather than inventing a new state.
 * `a_question_for_you` already has a catalogue entry (shared/work/blocks.ts), already resurfaces if
 * nobody answers (`resurfaceStaleBlocks`), and already reopens through `answerBlock` exactly the
 * way a partner clears any other question on this card kind — see `blockWithAsks` above for the
 * same reason used for a plan's own asks.
 */
async function blockAsQuestion(env: Env, card: WebPropertyChangeCard, classification: ActionabilityClassification, routed?: QuestionAnswerResult | null, unsent: "retry" | "no_address" | null = null): Promise<RunOutcome> {
  // A TRIED-AND-DECLINED ROUTING ATTEMPT GETS A HONEST LINE, NOT SILENCE (Addendum 12). She still
  // sees the question, but she also sees that it was tried first and why nobody could answer it
  // with real confidence — the same transparency the escalation event carries for the audit trail.
  // `unsent` is an answer somebody WAS confident of whose email did not go: the card says that and waits for the retry.
  const triedNote = routed?.employeeName ? ` ${routed.employeeName} looked at it first and did not have a confident answer (${routed.reason}).` : "";
  const stop = { reason: "a_question_for_you" as const, trying: card.title, employee: PORTER_NAME, who: whoFor(card) };
  // Two stops, each naming its own wait kind at the call, where validate:open-repo-door reads it.
  const why = unsent
    ? await blockCard(env, card, {
        ...stop,
        detail: waitDetail("ANSWER_NOT_SENT", { what: unsent === "no_address" ? unsent : null }).slice(0, 900),
        ...(unsent === "retry" ? { context: ANSWER_UNSENT_CONTEXT } : {}),
      })
    : await blockCard(env, card, {
        ...stop,
        detail: waitDetail("QUESTION_NOT_A_JOB", { why: `${classification.reason}${triedNote}` }).slice(0, 900),
      });
  await appendEvent(env, {
    eventType: "work_card.classified_as_question",
    actorType: "ai_employee",
    actorId: PORTER_ID,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { reason: classification.reason, ai_run_id: classification.aiRunId },
  });
  return { finished: false, blocked: true, progressed: false, detail: why, ...(unsent === "retry" ? { answerOwed: true } : {}) };
}

/**
 * A question is closed only here: its answer was emailed, shown on the Notifications page, or put up for approval.
 * Statements, not writes: they commit in one batch with the record that the answer went (`tryOwed`).
 */
function answeredQuestionStatements(env: Env, card: WebPropertyChangeCard, routed: QuestionAnswerResult, sent: { sent: boolean; previewed?: boolean; reason: string }): D1PreparedStatement[] {
  const finish = env.WP_OS_DB.prepare(
    `UPDATE work_card
        SET state = 'CANCELLED', next_action = NULL, lease_until = NULL, block_nag_at = NULL,
            question_auto_answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?1`,
  ).bind(card.id);
  const { statement: event } = eventStatement(env, {
    eventType: "work_card.question_auto_answered",
    actorType: "ai_employee",
    actorId: routed.employeeId ?? PORTER_ID,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { employee: routed.employeeName, reason: routed.reason, ai_run_id: routed.aiRunId, sent: sent.sent, ...(sent.previewed ? { waiting_for_approval: true } : {}), sent_reason: sent.reason },
  });
  return [finish, event];
}

/** The answer's email, built once: every try sends this, on the same thread. */
interface AnswerMail { to: string; email: ExecEmailInput; what: string; replyOnThread: string | null }
type AnswerSent = { sent: boolean; held?: boolean; previewed?: boolean; unknown?: boolean; expired?: boolean; reason: string };
/** `closesCard`: the card is the question itself and closes when the answer goes. Otherwise it is a job that runs on. */
interface OwedAnswer { question: string; routed: QuestionAnswerResult; asker: string; closesCard: boolean; stillOpen?: boolean; mail?: AnswerMail }
interface OwedRow { id: string; card_id: string; payload_json: string; tried: number; unsure_since: string | null }

const NO_ADDRESS: AnswerSent = { sent: false, reason: "no authenticated partner address to answer, or nothing to send" };

async function openOwed(env: Env, cardId: string, question: string): Promise<OwedRow | null> {
  return env.WP_OS_DB.prepare("SELECT id, card_id, payload_json, tried, unsure_since FROM unsent_answer WHERE card_id = ?1 AND question = ?2 AND closed_at IS NULL LIMIT 1")
    .bind(cardId, question)
    .first<OwedRow>();
}

/** The first send: the answer is written down before it goes, and tried by the same step as every later try. */
async function sendOwedNow(env: Env, card: WebPropertyChangeCard, owed: OwedAnswer): Promise<AnswerSent> {
  const now = new Date();
  let row = await openOwed(env, card.id, owed.question);
  if (!row) {
    // A card waits on one answer at a time: an older question's owed one is let go.
    if (owed.closesCard) await env.WP_OS_DB.prepare("UPDATE unsent_answer SET closed_at = ?2 WHERE card_id = ?1 AND closes_card = 1 AND closed_at IS NULL").bind(card.id, now.toISOString()).run();
    const before = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM unsent_answer WHERE card_id = ?1 AND question = ?2").bind(card.id, owed.question).first<{ n: number }>();
    // The provider's idempotency key, from the card and the answer (at most 256 characters).
    const key = `answer/${card.id}/${await sha256Hex(JSON.stringify([card.block_answered_at ?? "", owed.question, owed.routed.answer, before?.n ?? 0]))}`;
    await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO unsent_answer (id, card_id, firm_scope, question, closes_card, payload_json, next_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
      .bind(key, card.id, card.firm_scope, owed.question, owed.closesCard ? 1 : 0, JSON.stringify(owed), answerRetryAt(now, 0))
      .run();
    row = await openOwed(env, card.id, owed.question);
  }
  const sent = row ? await tryOwed(env, card, row, now) : null;
  return sent ?? { sent: false, unknown: true, reason: "another run is sending it" };
}

/** One try. Null: another tick took this one. `expired`: it may already have gone and the provider has forgotten the key. */
async function tryOwed(env: Env, card: WebPropertyChangeCard, row: OwedRow, now: Date): Promise<AnswerSent | null> {
  // Cloudflare's binding takes no key, so an unsure send is never repeated on it.
  const window = isCloudflareEmailEnabled(env) ? 0 : UNSURE_RESEND_MS;
  if (row.unsure_since && now.getTime() - Date.parse(row.unsure_since) >= window) {
    return { sent: false, unknown: true, expired: true, reason: "an earlier try may have gone, and the provider can no longer tell a second one from it" };
  }
  const tried = row.tried + 1;
  // Taken before it is made, and marked unsure until the provider says otherwise: a try that dies may have gone.
  const claim = await env.WP_OS_DB.prepare("UPDATE unsent_answer SET tried = ?2, next_at = ?3, unsure_since = COALESCE(unsure_since, ?4) WHERE id = ?1 AND tried = ?5 AND closed_at IS NULL")
    .bind(row.id, tried, answerRetryAt(now, row.tried), now.toISOString(), row.tried)
    .run();
  if (!claim.meta.changes) return null;
  const owed = JSON.parse(row.payload_json) as OwedAnswer;
  const mail = owed.mail ?? (await answerMail(env, { ...card, requested_by_email: owed.asker }, owed.question, owed.routed));
  const sent = mail ? await postAnswer(env, card, mail, owed.routed, row.id) : NO_ADDRESS;
  if (sent.sent || sent.held || sent.previewed) {
    const record = env.WP_OS_DB.prepare("UPDATE unsent_answer SET closed_at = ?2 WHERE id = ?1").bind(row.id, now.toISOString());
    // 27 Dec 2026: the record and the card waiting on it finish together. Recorded first and alone, a crash in
    // between left the card waiting for good: the sweep reads open records only, and a rerun wrote a second answer.
    if (owed.closesCard) await env.WP_OS_DB.batch([record, ...answeredQuestionStatements(env, card, owed.routed, sent)]);
    else await record.run();
  } else if (!sent.unknown) {
    // Plainly not sent: this try adds no doubt.
    await env.WP_OS_DB.prepare("UPDATE unsent_answer SET unsure_since = ?2 WHERE id = ?1").bind(row.id, row.unsure_since).run();
  } else {
    // Never left to wait past the moment a person has to look.
    const limit = new Date(Date.parse(row.unsure_since ?? now.toISOString()) + window).toISOString();
    await env.WP_OS_DB.prepare("UPDATE unsent_answer SET next_at = MIN(next_at, ?2) WHERE id = ?1").bind(row.id, limit).run();
  }
  return sent;
}

/**
 * THE SAME ANSWER, TRIED AGAIN (27 Dec 2026), for a card that waits on it and for a job that runs on: the reminder
 * sweep calls this. A card that is the question closes when it goes; a job is only told on its record.
 */
export async function resendUnsentAnswers(env: Env, now: Date): Promise<void> {
  const rows = (
    await env.WP_OS_DB.prepare("SELECT id, card_id, payload_json, tried, unsure_since FROM unsent_answer WHERE closed_at IS NULL AND next_at <= ?1 ORDER BY next_at ASC LIMIT 10")
      .bind(now.toISOString())
      .all<OwedRow>()
  ).results ?? [];
  for (const row of rows) {
    await resendUnsentAnswer(env, row, now).catch((err) => console.error("unsent answer: not tried", row.card_id, err));
  }
}

async function resendUnsentAnswer(env: Env, row: OwedRow, now: Date): Promise<void> {
  const card = await env.WP_OS_DB.prepare("SELECT id, title, kind, firm_scope, requested_by_email, preview_first, preview_owner_id, assigned_from_card_id, state, block_context, held_at, block_answered_at FROM work_card WHERE id = ?1").bind(row.card_id).first<WebPropertyChangeCard & { state: string; held_at: string | null; block_context: string | null }>();
  if (!card) return;
  const owed = JSON.parse(row.payload_json) as OwedAnswer;
  const later = () => env.WP_OS_DB.prepare("UPDATE unsent_answer SET next_at = ?2 WHERE id = ?1").bind(row.id, answerRetryAt(now, 0)).run();
  if (owed.closesCard) {
    if (card.state === "DONE" || card.state === "CANCELLED") {
      await env.WP_OS_DB.prepare("UPDATE unsent_answer SET closed_at = ?2 WHERE id = ?1").bind(row.id, now.toISOString()).run();
      return;
    }
    // Held, or moved on by a reply: it waits, and the card's own next read of the question finds it.
    if (card.state !== "BLOCKED" || card.block_context !== ANSWER_UNSENT_CONTEXT || card.held_at) {
      await later();
      return;
    }
  }
  const sent = await tryOwed(env, card, row, now);
  if (!sent) return;
  if (sent.expired) {
    if (!(await handUnsureAnswer(env, card, row, owed, now))) await later();
    return;
  }
  if (!sent.sent && !sent.held && !sent.previewed) {
    await appendEvent(env, { eventType: "work_card.reask_not_emailed", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { nag: row.tried + 1, reason: sent.reason, will_retry: true } });
    return;
  }
  if (owed.closesCard) return;
  await appendFinding(env, card.id, `The answer to "${owed.question.slice(0, 300)}" ${sent.held ? "is on the Notifications page (not emailed)" : sent.previewed ? "is waiting for approval before it is emailed" : "has now gone by email on the card's thread"}. The work continued meanwhile.`);
  await appendEvent(env, {
    eventType: "work_card.question_answered_mid_flow",
    actorType: "ai_employee",
    actorId: owed.routed.employeeId ?? PORTER_ID,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { question: owed.question.slice(0, 400), confident: owed.routed.confident, ...(owed.stillOpen ? { still_open: true } : {}), sent: sent.sent, sent_reason: sent.reason, ai_run_id: owed.routed.aiRunId },
  });
}

/** No further try: a chief of staff checks whether it went, and sends it once if it did not. False: nobody could take it yet. */
async function handUnsureAnswer(env: Env, card: WebPropertyChangeCard, row: OwedRow, owed: OwedAnswer, now: Date): Promise<boolean> {
  const who = partnerByEmail(owed.asker)?.firstName ?? "the partner";
  const words = [
    `AN ANSWER THAT MAY OR MAY NOT HAVE BEEN EMAILED, yours to check. ${who} asked on "${card.title.slice(0, 120)}" (${card.id}):`,
    `"${owed.question.slice(0, 1000)}"`,
    `The answer: "${(owed.routed.answer ?? "").slice(0, 1800)}"`,
    `The send broke off, so it was not tried again: a second copy could reach ${who}. Do this: check this card's thread and record for whether it arrived; only if it did not, send it to ${who} with tell_partner. If you cannot tell, tell the developer. This approves nothing.`,
  ].join("\n\n");
  const handed = await fileCardTurn(env, card, words, `Check an answer went: ${card.title}`);
  if (!handed) return false;
  await env.WP_OS_DB.prepare("UPDATE unsent_answer SET gave_up_at = ?2, closed_at = ?2 WHERE id = ?1").bind(row.id, now.toISOString()).run();
  await appendEvent(env, { eventType: "work_card.question_answer_maybe_sent", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { question: owed.question.slice(0, 400), to: handed.chief, chief_card: handed.card } });
  await appendFinding(env, card.id, `Whether the answer to "${owed.question.slice(0, 300)}" was emailed is not known. It is not sent again by itself; ${handed.chief === "aie_walker" ? "Walker" : "Wren"} is checking.`);
  if (owed.closesCard) {
    await blockCard(env, card, {
      reason: "a_question_for_you",
      trying: card.title,
      employee: PORTER_NAME,
      who: whoFor(card),
      detail: waitDetail("ANSWER_NOT_SENT", { what: "maybe_sent" }).slice(0, 900),
      context: ANSWER_UNSENT_CONTEXT,
    });
  }
  return true;
}

/**
 * BEFORE ESCALATING TO HER, TRY WHOEVER OWNS THIS CARD'S KIND (Addendum 12, 22 Sep 2026).
 *
 * `QUESTION_NEEDS_REPLY` used to route straight to `blockAsQuestion` — a plain question landing on
 * her, every time, even when the answer is one the owning employee already knows. This is the step
 * in front of that: `answerQuestionForCard` looks up the kind's registered host
 * (`shared/work/kindHosts.ts`), asks them in their own grounded voice
 * (`services/questionRouting.ts`, the `askRoom`/`askLiveHelp` shape lifted out of the meeting
 * room), and only when they answer with real, self-reported confidence does the partner ever hear
 * from anyone but her.
 *
 * ESCALATION IS THE DEFAULT, NOT THE EXCEPTION. No kind host, an inactive employee, or a
 * not-confident answer all fall through to the EXACT SAME `blockAsQuestion` this file always
 * called — nothing about that path changes. The only new thing a partner can experience is a
 * confident, grounded answer arriving instead of a wait for her; nothing about the safety net
 * changes shape.
 */
async function handleQuestionNeedsReply(
  env: Env,
  card: WebPropertyChangeCard,
  classification: ActionabilityClassification,
  senderMessage: string,
  answerQuestion: QuestionAnswerer | undefined,
): Promise<RunOutcome> {
  // A run that died between the send and the record finds its own answer and sends that one, never a fresh one.
  const owed = await openOwed(env, card.id, senderMessage);
  const routed = owed
    ? (JSON.parse(owed.payload_json) as OwedAnswer).routed
    : await answerQuestionForCard(
        env,
        { cardId: card.id, firmScope: card.firm_scope, kind: card.kind ?? WEB_PROPERTY_CHANGE_KIND, cardTitle: card.title, question: senderMessage },
        answerQuestion,
      );

  if (!routed.confident || !routed.answer) {
    await appendEvent(env, {
      eventType: "work_card.question_answer_escalated",
      actorType: "system",
      actorId: routed.employeeId ?? "work_sweep",
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { tried_employee: routed.employeeName, reason: routed.reason, ai_run_id: routed.aiRunId },
    });
    return blockAsQuestion(env, card, classification, routed);
  }

  const mail = await answerMail(env, card, senderMessage, routed);
  const sent: AnswerSent = mail ? await sendOwedNow(env, card, { question: senderMessage, routed, mail, asker: mail.to, closesCard: true }) : NO_ADDRESS;
  // 27 Dec 2026: not sent, not on the Notifications page and not waiting for approval means nobody has the answer.
  const unsent = !sent.sent && !sent.held && !sent.previewed;
  const answered = sent.held
    ? "answered your question on the Notifications page (not emailed)"
    : sent.sent
      ? "answered your question directly, without reaching the Mac"
      : sent.previewed
        ? "has an answer to your question waiting for approval before it is emailed, so it has not reached you yet"
        : sent.unknown
          ? `has an answer to your question, but whether its email went is not known (${sent.reason})`
          : `has an answer to your question, but no email went (${sent.reason}), so it has not reached you`;
  await appendFinding(env, card.id, `${routed.employeeName} ${answered}: "${routed.answer.slice(0, 300)}"`);
  if (unsent) {
    // The card stays open on the block an unsure answer takes, and the answer is kept whole for the retry.
    await appendEvent(env, {
      eventType: "work_card.question_answer_unsent",
      actorType: "ai_employee",
      actorId: routed.employeeId ?? PORTER_ID,
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { question: senderMessage, answer: routed.answer, employee: routed.employeeName, employee_id: routed.employeeId, reason: routed.reason, ai_run_id: routed.aiRunId, sent_reason: sent.reason },
    });
    // With no partner address there is no email to try again: the card waits on a person instead.
    return blockAsQuestion(env, card, classification, routed, card.requested_by_email && partnerByEmail(card.requested_by_email) ? "retry" : "no_address");
  }
  return {
    finished: false,
    blocked: false,
    progressed: false,
    questionAnswered: true,
    detail: `${routed.employeeName} ${sent.previewed ? "has an answer waiting for approval before it is emailed" : "answered directly, with real confidence"}: ${routed.reason}`.slice(0, 900),
  };
}

/**
 * THE ANSWER REACHES THE PARTNER THE SAME WAY ANY FINISHED WORK DOES (Addendum 12/8, 22 Sep 2026).
 * No exception was carved out for this the way banter's reply got one (Addendum 11.1) — this is a
 * partner-facing email with real content, so it goes through `sendOrPreview`
 * (`scripts/validate/every-employee-takes-the-lane.mjs`'s one door) exactly like every other notice
 * this file sends, gated by the card's own "show me first?" tick and Addendum 8's firm-wide
 * "preview every partner-facing email" dial (0228) — the two her decision named. Deliberately NOT
 * chained through this kind's own `done_reply_preview_first` override (`doneReplyLaneFor`'s other
 * input): that rule is Porter's for a real finished DONE reply specifically, a different kind of
 * email than a question he answered directly, and Addendum 12 names only "Addendum 8's firm-wide
 * dial" as the gate this owes — not whatever per-kind override a DONE reply happens to carry.
 *
 * Never recorded as a `work_card_notice` row: those six kinds (`requestReply.ts`'s `NoticeKind`)
 * are the lifecycle of a card that is still being WORKED; an auto-answered question never enters
 * that lifecycle at all, so it is not one of them.
 */
async function answerMail(
  env: Env,
  card: WebPropertyChangeCard,
  senderMessage: string,
  routed: QuestionAnswerResult,
  standing: readonly string[] = [],
  stillOpen = false,
): Promise<AnswerMail | null> {
  const to = (card.requested_by_email ?? "").trim().toLowerCase();
  const partner = to ? partnerByEmail(to) : null;
  if (!partner || !routed.employeeName || !routed.answer) return null;

  const asked = card.title.replace(/^From [^:]+@[^:]+:\s*/i, "").trim() || card.title;
  const routedBy = await routedByFor(env, card.assigned_from_card_id, routed.employeeName);
  const replyOnThread = await threadRootFor(env, card.id);
  const subject = `${stillOpen ? "your question is still open" : "answered"} — ${asked.slice(0, 60)}`;
  return {
    to,
    what: subject,
    replyOnThread,
    email: {
      employee: routed.employeeName,
      what: subject,
      tldr: routed.answer.slice(0, 300),
      sections: [
        { label: "What you asked", bullets: [senderMessage.replace(/\s+/g, " ").trim().slice(0, 300) || asked] },
        // A question on a JOB's thread gets the job's own state; only a question that is not a job gets the plain line.
        { label: "Where things stand", bullets: standing.length ? [...standing] : ["Nothing is being built for this — it was a question, not a job. Reply if you'd like something done."] },
      ],
      details: routed.answer,
      routedBy,
    },
  };
}

async function postAnswer(env: Env, card: WebPropertyChangeCard, mail: AnswerMail, routed: QuestionAnswerResult, idempotencyKey: string): Promise<AnswerSent> {
  // The card's own tick, OR'd with the firm-wide dial — the same asymmetry `doneReplyLaneFor` uses:
  // either one can ADD a preview, neither can remove one the other already asked for.
  const cardOwnTick = card.preview_first === 1 ? true : card.preview_first === 0 ? false : null;
  const cardAsked = (await previewAllPartnerEmailsIsOn(env)) ? true : cardOwnTick;
  /*
   * WHO APPROVES IT, NOT DERIVED FROM THE REQUESTER (the same fix `doneReplyLaneFor` already made
   * for a real DONE reply). The requester here IS the recipient — the partner whose question this
   * answers — so falling back to `previewOwnerFor`'s `requestedByEmail` tier would have the
   * partner approve sending mail to themselves. Whoever explicitly ticked the card's own box still
   * owns their preview; anyone else defaults to her, exactly like every other rule-forced preview.
   */
  const tickedByFirmUserId = card.preview_owner_id ?? PREVIEW_PARTNER.firmUserId;

  const out = await sendOrPreview(env, {
    kind: "request_result",
    to: mail.to,
    email: mail.email,
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    actorId: routed.employeeId ?? undefined,
    cardKind: card.kind ?? WEB_PROPERTY_CHANGE_KIND,
    workCardId: card.id,
    cardAsked: cardAsked,
    tickedByFirmUserId: tickedByFirmUserId,
    requestedByEmail: mail.to,
    what: mail.what,
    replyOnThread: mail.replyOnThread,
    idempotencyKey,
  });
  return { sent: out.sent, held: out.held === true, previewed: out.previewed, reason: out.reason, ...(out.unknown ? { unknown: true } : {}) };
}

// ── The runner ────────────────────────────────────────────────────────────────────────────────

/**
 * WHO REALLY ANSWERED THIS CARD (her ruling, 13 Dec 2026: one yes from either partner is enough). The partner named on
 * the answer itself, never the one who asked. Null when nobody, the sweep, the tail or anyone but the two partners wrote
 * it: their words approve, publish, force and stop nothing.
 */
const answerer = (card: Pick<WebPropertyChangeCard, "block_answered_by">): Partner | null => approvingPartner(card.block_answered_by);
/** What the reply reader is told a partner's words here arrive on; with `from`, their own chief reads them. */
const JOB_REPLY = "a reply on Porter's website job";

/**
 * AN ANSWER COUNTS FOR THE PREVIEW HE WAS LAST SHOWN, NEVER FOR ONE FROM BEFORE HIS LAST REBUILD WAS ASKED FOR (13 Dec
 * 2026). "approved", then a change, then a rebuild that failed: the old "approved" was still newer than the old preview's
 * email, so the old preview landed without the change. An answer is read only if it came after both.
 */
const previewShownAt = (row: Pick<WebPropertyChangeRow, "check_green_at" | "preview_emailed_at" | "refresh_requested_at">): string | null => {
  // A blank stamp only (no preview email ever recorded: waiting to be released, failed or held): the card still shows
  // the preview, so what he writes on it counts from the moment the build went green. A stamp on record is never
  // overridden: an answer after the email still counts, however the check's time sits.
  const shown = row.preview_emailed_at ?? row.check_green_at;
  return shown && row.refresh_requested_at && row.refresh_requested_at > shown ? row.refresh_requested_at : shown;
};

/** Has the partner answered since the plan (or the green) was recorded? */
function answerSince(card: WebPropertyChangeCard, since: string | null): string | null {
  if (!card.block_answered_at || !since) return null;
  if (card.block_answered_at <= since) return null;
  const text = (card.block_answer ?? "").trim();
  return text.length > 0 ? text : null;
}

// ── THE FIRST READ DECIDES (owner ruling, 19 Nov 2026; services/firstReadDecides.ts) ─────────────────────────────

/** When his reply answered the card, with the door's slack: the newest partner email up to then is the reply. */
function answeredBy(card: WebPropertyChangeCard): string | null {
  return card.block_answered_at ?? null;
}

/** The reply reader's reading of a reply to a preview, in one word, for the record beside the first read's. */
function previewReadingWord(answer: string, r: ApprovalReading): string {
  const k = r.kind;
  if (k === "FORCED" || k === "APPROVED") return "approve";
  if (k === "REFUSED") return "stop";
  const rebuild = rebuildIntentFor(answer, r);
  if (rebuild === "PUBLISH") return "approve";
  if (rebuild) return "change";
  return "free text (read for its intent)";
}

/**
 * HIS REPLY TO A PREVIEW, DECIDED BY THE FIRST READ (19 Nov 2026, #531: "Hey Porter! Approved. Please publish …" was
 * rebuilt instead of landed). approve → lands the preview he is looking at; change → rebuilds with his words and a
 * fresh preview follows; question → answered, the preview waits; stop → held; nothing → the preview waits. Null when
 * the keyword path is to carry on: the named force or "publish" with an approval (both land), or a "decision N:" line.
 */
async function previewByFirstRead(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, answer: string, read: Extract<FirstRead, { state: "READ" }>, rules: Record<string, string>, answerQuestion: QuestionAnswerer | undefined, reply: ApprovalReading, by: Partner): Promise<RunOutcome | null> {
  const d = read.decision;
  /*
   * CHANGES BESIDE AN APPROVAL OR A QUESTION ARE STILL CHANGES (1 Dec 2026, wc_e1d13d5c). His eleven numbered changes
   * with four questions were read "question" (answered, nothing rebuilt), and "Two more for the list" was read
   * "approve" (LAND queued on a preview he had refused). The read's own `changes` says he asked for something to be
   * built: it rebuilds with his words and a new preview follows; an approval riding beside them never lands unseen
   * work. Every question the read found is answered beside the rebuild, never instead of it.
   */
  const kind = d.changes === true && (d.kind === "approve" || d.kind === "question") ? "change" : d.kind;
  await appendFinding(env, card.id, await logDecision(env, card, { what: "the reply to the preview", read, firstRead: kind === d.kind ? d.kind : `${kind} (read ${d.kind}, with changes asked)`, keyword: null }));
  const k = reply.kind;
  if (kind === "stop") return holdCard(env, card, row, answer);
  if (kind === "approve") {
    if (k === "FORCED" || k === "APPROVED" || rebuildIntentFor(answer, reply) === "PUBLISH") return null;
    const now = new Date().toISOString();
    await update(env, card.id, { land_approved_at: now, land_approved_by: by.firmUserId });
    await appendFinding(env, card.id, `Landing approved after the preview by ${by.email} — the first read of his email read it as approval: "${answer.slice(0, 200)}".`);
    const parked = await parkPhase(env, card, { ...row, land_approved_at: now }, "LAND", rules);
    if (!parked.parked) return { finished: false, blocked: false, progressed: true, detail: parked.reason };
    return { finished: false, blocked: false, progressed: true, detail: `Landing approved after the preview; LAND queued for the Mac (${phaseModel(rules, "LAND")}).` };
  }
  const questions = read.messageId ? await firstReadQuestions(env, read.messageId) : [];
  if (kind === "change") {
    if (decisionResolutionIn(answer)) return null;
    if (questions.length) await answerMidFlowQuestion(env, card, questions.join("\n"), answerQuestion, undefined, true);
    return requestRebuild(env, card, row, "CHANGES", answer, rules);
  }
  if (kind === "question") {
    const open = isStillOpen(await answerMidFlowQuestion(env, card, questions.length ? questions.join("\n") : answer, answerQuestion));
    await appendFinding(env, card.id, `After the preview, ${by?.email ?? "a partner"} asked a question; ${open ? "it is still open" : "answered by email"}. The same preview waits for a positive reply — nothing lands until then.`);
    return waitOnPreview(env, card, row, rules, open ? "Question still open. " : "Question answered. ");
  }
  await appendFinding(env, card.id, `After the preview: "${answer.slice(0, 200)}" — the first read found nothing asked; nothing lands.`);
  return waitOnPreview(env, card, row, rules);
}

/**
 * DOES THE PLAN WAIT FOR HIS WORD? (19 Nov 2026, #546: "Please confirm the plan" was taken as approved.) The first read
 * of his request says so (`planApproved: false` waits, `true` does not); with no first read, or one that left it open,
 * the keywords (`planFirstIn`) decide. The request's first read always exists by now or never will: the sweep waited
 * for it before the PLAN was ever parked (`claimNextCard`).
 */
async function planWaitsForHim(env: Env, card: { id: string; firm_scope: string }, requestText: string, before: string | null, readAgain: SeatRead | null): Promise<boolean> {
  const read = await firstReadOf(env, card.id, { until: before });
  const said = read.state === "READ" ? read.decision.planApproved : null;
  // Left open by the first read: the model reads it again before any keyword. The release loop passes no reader and
  // only reuses that answer, so both reach the same one.
  const again = typeof said === "boolean" ? null : await planReadAgain(env, card, { messageId: read.messageId, text: requestText, read: readAgain });
  const keyword = planFirstIn(requestText);
  const by = typeof said === "boolean" ? "FIRST_READ" : again ? "READ_AGAIN" : "KEYWORD";
  const waits = typeof said === "boolean" ? !said : again ? again.waitForHim : keyword;
  if (readAgain) {
    const words = (w: boolean) => (w ? "waits for him" : "approved");
    const line = await logDecision(env, card, { what: "whether the plan waits for him", read, firstRead: by === "KEYWORD" ? null : words(waits), keyword: words(keyword), by });
    if (waits || keyword) await appendFinding(env, card.id, line);
  }
  return waits;
}

/**
 * WHICH SITE, BY THE FIRST READ (19 Nov 2026, #542: "the Productions dashboard, separate from Top Barz" was filed under
 * Top Barz). Before the first PLAN is parked, the property the first read named re-targets a single-repo job the door
 * filed elsewhere (or could not place). Null when nothing changes; a wait outcome while the read is still due.
 */
async function retargetByFirstRead(env: Env, card: WebPropertyChangeCard, row: WebPropertyChangeRow, readAgain: SeatRead): Promise<WebPropertyChangeRow> {
  if (row.phase !== "PLAN" || row.plan_filed_at || row.current_run_id) return row;
  if ((await readParts(env, card.id)).length > 0) return row;
  const read = await firstReadOf(env, card.id);
  const registry = await loadRegistry(env);
  const sites = (list: readonly string[]) => [...new Set(list.map((s) => propertyNamed(s, registry)))];
  const first = read.state === "READ" && read.decision.sites ? sites(read.decision.sites) : null;
  // THE SITES ARE OPEN when no first read gave a list every entry of which is a site we have (25 Dec 2026, D9).
  const again = !first || first.includes(null) ? await planReadAgain(env, card, { messageId: read.messageId, text: `${row.request_text ?? ""}\n${row.ask ?? ""}`, read: readAgain }) : null;
  const chosen = (again ? sites(again.sites) : (first ?? [])).filter((p) => p !== null);
  // With no second read, a site he named that we do not have is left out of the plan: said on the card, never in silence.
  const leftOut = !again && read.state === "READ" ? (read.decision.sites ?? []).filter((s) => propertyNamed(s, registry) === null) : [];
  if (leftOut.length) {
    const line = `Left out of this plan, because it is no site on the registry: ${leftOut.join(", ").slice(0, 200)}. No model could read the email again to settle it.`;
    const said = await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE id = ?1").bind(card.id).first<string>("description");
    if (!String(said ?? "").includes(line)) await appendFinding(env, card.id, line);
  }
  const current = row.target_repo === UNRESOLVED_REPO ? "unresolved" : `${row.property_host ?? row.target_repo}`;
  const property = read.state === "READ" ? read.decision.property : null;
  const many = new Set(chosen.map((p) => p.repo)).size > 1;
  const named = many ? null : property ? propertyNamed(property, registry) : again && chosen.length === 1 ? chosen[0]! : null;
  const by = again && (many || !property) ? "READ_AGAIN" : undefined;
  if (!many && (!named || (named.repo === row.target_repo && named.host === row.property_host))) {
    if (named) await logDecision(env, card, { what: "the site", read, firstRead: named.host, keyword: current, by });
    else if (!again && read.state === "ABSENT" && read.messageId) await logDecision(env, card, { what: "the site", read, firstRead: null, keyword: current });
    return row;
  }
  const ask = readWebPropertyAsk(card.request_json) ?? null;
  if (!ask) return row;
  // SEVERAL SITES → ONE PART EACH, the shape the door writes when it reads two.
  const parts = many ? partsFor(chosen, ask.ask, registry) : [];
  const target = many
    ? { repo: parts.map((p) => p.repo).join(" + "), host: parts.map((p) => p.property_host).join(", "), site: parts.map((p) => p.site).join(", ") }
    : named!;
  await openWebPropertyChange(env, { cardId: card.id, ask: { ...ask, target_repo: target.repo, property_host: target.host, site: target.site, property_unresolved: false, parts: many ? parts : undefined }, firmScope: card.firm_scope });
  // The card's title named the door's site ("Change westpeek.ventures: …"); it names the ones he meant now.
  if (row.property_host && card.title.startsWith(`Change ${row.property_host}:`)) {
    await env.WP_OS_DB.prepare("UPDATE work_card SET title = ?2 WHERE id = ?1").bind(card.id, `Change ${target.host}:${card.title.slice(`Change ${row.property_host}:`.length)}`).run();
  }
  await appendFinding(env, card.id, await logDecision(env, card, { what: "the site", read, firstRead: target.host, keyword: current, by }));
  return (await readWebPropertyChange(env, card.id)) ?? row;
}

export async function runWebPropertyChangeCard(
  env: Env,
  sweepCard: SweepCard,
  classify: ActionabilityClassifier = defaultClassifyActionability,
  generateBanterReply: BanterReplyGenerator = defaultGenerateBanterReply,
  answerQuestion?: QuestionAnswerer,
  readIntent: ReplyIntentReader = defaultReadReplyIntent,
  readAgain: SeatRead = PLAN_READER,
): Promise<RunOutcome> {
  const card: WebPropertyChangeCard = (await readSiteCard(env, sweepCard.id)) ?? sweepCard;
  let row = await readWebPropertyChange(env, card.id);
  if (!row) {
    // A card marked with the kind but never opened at the door: try the stored request.
    const ask = readWebPropertyAsk((card as WebPropertyChangeCard).request_json);
    if (ask?.target_repo) {
      await openWebPropertyChange(env, { cardId: card.id, ask, firmScope: card.firm_scope });
      row = await readWebPropertyChange(env, card.id);
    }
  }
  if (!row) {
    const why = await blockCard(env, card, {
      reason: "a_question_for_you",
      trying: card.title,
      employee: PORTER_NAME,
      who: whoFor(card),
      detail: waitDetail("WHICH_SITE", { hosts: hostsSentence(await loadRegistry(env)) }).slice(0, 900),
    });
    return { finished: false, blocked: true, progressed: false, detail: why };
  }
  if (row.phase === "DONE") return { finished: true, blocked: false, progressed: false, detail: doneSummary(row, await readParts(env, card.id)) };
  // WHICH SITE IS THE FIRST READ'S (19 Nov 2026, #542): before the first PLAN, the property it named re-targets the job.
  row = await retargetByFirstRead(env, card, row, readAgain);
  if (row.target_repo === UNRESOLVED_REPO) {
    // "the site", and nothing recent to infer it from: the one question only they can answer.
    const why = await blockCard(env, card, {
      reason: "a_question_for_you",
      trying: card.title,
      employee: PORTER_NAME,
      who: whoFor(card),
      detail: waitDetail("WHICH_SITE", { hosts: hostsSentence(await loadRegistry(env)) }).slice(0, 900),
    });
    return { finished: false, blocked: true, progressed: false, detail: why };
  }
  const rules = await rulesFor(env, WEB_PROPERTY_CHANGE_KIND);

  // 0 · "STOP" OR A CHANGE FROM EITHER PARTNER, at any point after the plan was approved and before it is live.
  if (row.plan_approved_at) {
    const words = await heldByPartner(env, card, row, { readIntent, answerQuestion });
    if (words.held) {
      const taken = words.heldBy ? await takeBackTheYes(env, card, row, words.heldBy, "STOP", words.held) : null;
      // A stop that met the landing on the Mac: the tick carries on, so the landing's report is read, or the Mac is asked.
      if (!taken?.landing) return holdCard(env, card, taken?.row ?? row, words.held, words.heldBy);
    }
    // A note may have changed the row (a force, "preview first", an answer): read it back.
    row = (await readWebPropertyChange(env, card.id)) ?? row;
    // Changes said in a note (or a late reply on an earlier thread) while the preview waits: rebuild with them.
    if (words.rebuildWith && row.phase === "BUILD" && row.check_state === "GREEN" && needsPreview(row) && !row.land_approved_at && !row.forced_by && !row.current_run_id) {
      return requestRebuild(env, card, row, "CHANGES", words.rebuildWith, rules, { by: words.rebuildBy });
    }
  }

  // 1 · The lease. A run the Mac holds is the whole answer for this tick.
  if (row.current_run_id) {
    const run = await readRun(env, row.current_run_id);
    if (run && (run.status === "QUEUED" || run.status === "CLAIMED")) {
      // A QUEUED job stays current with what arrived since it was parked (27 Sep 2026): since a plan
      // whose every ask carries a recommendation parks BUILD at filing, a file or an answer the
      // partner sends afterwards must still reach the run the Mac has not claimed yet.
      if (run.status === "QUEUED") await refreshQueuedJob(env, card, row, run);
      const where = run.status === "CLAIMED" ? `on ${run.claimed_by ?? "the Mac"}${run.progress_note ? ` — ${run.progress_note}` : ""}` : "queued, waiting for the Mac to claim it";
      /*
       * IDLE PAST THE CEILING, INSIDE THE WINDOW → "I'm stuck", once (her decision, 21 Sep 2026).
       * A job nobody has claimed for `stuck_after_minutes` during `stuck_window_ct` is a Mac that
       * is asleep or a launchd job that is not running; the partner hears it once, with what
       * happens next. A run returned and re-claimed inside the ceiling says nothing.
       */
      const now = new Date();
      // The Mac takes work at any hour it is on (her words, 14 Dec 2026), so idle counts from the queueing, day or night.
      const idleFrom = Date.parse(run.status === "QUEUED" ? run.created_at : (run.progressed_at ?? run.claimed_at ?? run.created_at));
      const ceilingMs = Math.max(5, Number(rules.stuck_after_minutes ?? "45") || 45) * 60_000;
      const idleMs = now.getTime() - idleFrom;
      if (run.status === "QUEUED" && idleMs > ceilingMs && stuckWindowOpen(rules.stuck_window_ct, now)) {
        /*
         * A MAC THAT IS ASLEEP IS NOT A BLOCK (28 Sep 2026). Whether the job was never claimed
         * (the Mac was away when it was parked) or was claimed and then the Mac slept mid-run (the
         * reaper put it back with `isWaitingForMac` on the row), the partner hears the same thing
         * once: the lane is closed because the Mac is asleep, Porter starts when it wakes, and the
         * owner of the Mac can be asked to open it. Never "Blocked", never an attempt spent.
         */
        await sendAsleep(
          env,
          card,
          `asleep:${run.id}`,
          isWaitingForMac(run.resolution)
            ? `the Mac went to sleep part-way through the ${row.phase.toLowerCase()}; the job is back in the queue and has been waiting ${Math.round(idleMs / 60_000)} minutes for it to wake`
            : `the ${row.phase.toLowerCase()} has been waiting ${Math.round(idleMs / 60_000)} minutes for the Mac to pick it up, and it has not — the Mac is asleep or the local-jobs job is not running`,
        );
      }
      return { finished: false, blocked: false, progressed: true, held: true, detail: `${row.phase} is ${where}.` };
    }
    if (run) {
      const out = await applyReport(env, card, row, run, rules, readAgain);
      return out;
    }
    await update(env, card.id, { current_run_id: null });
  }

  // 2 · No live run. Decide the next phase from the row.
  if (row.phase === "LAND" || recordCanTakeMerge(row)) {
    const landedElsewhere = await settleIfAlreadyMerged(env, card, row);
    if (landedElsewhere) return landedElsewhere;
  }
  if (row.phase === "PLAN") {
    if (!row.plan_filed_at) {
      /*
       * ADDENDUM 10 (22 Sep 2026): CATCH BANTER AND PLAIN QUESTIONS RIGHT HERE, BEFORE THE FIRST
       * PLAN EVER DISPATCHES TO THE MAC. This is the singular gate — `!row.plan_filed_at` is only
       * ever true before PLAN has run once for this card, so the classification runs at most once
       * per card in the ordinary path (a park failure that leaves plan_filed_at unset re-runs it
       * next tick, which is harmless and idempotent).
       */
      const senderMessage = row.request_text ?? row.ask;
      const classification = await classify(env, { cardId: card.id, firmScope: card.firm_scope, text: senderMessage });
      if (classification.verdict === "BANTER_NO_ACTION") return autoResolveNoAction(env, card, classification, senderMessage, generateBanterReply);
      if (classification.verdict === "QUESTION_NEEDS_REPLY") return handleQuestionNeedsReply(env, card, classification, senderMessage, answerQuestion);
      // A Drive folder is OPTIONAL (21 Sep 2026): the request is the specification; Porter reads it
      // and asks only when something it references did not arrive.
      const parked = await parkPhase(env, card, row, "PLAN", rules);
      if (!parked.parked) return { finished: false, blocked: false, progressed: true, detail: parked.reason };
      return { finished: false, blocked: false, progressed: true, detail: `PLAN queued for the Mac (${phaseModel(rules, "PLAN")}).` };
    }
    // The plan is filed. Was it approved?
    const answer = answerSince(card, row.plan_approved_at ?? row.plan_filed_at);
    const asks = asksOf(row);
    if (!answer) {
      // Back here without an answer — released by the sweep because nothing needs deciding, reopened
      // by a person by another door, or the block was cleared some other way. Every ask recommended
      // → approved by the request (27 Sep 2026); a real question → ask again rather than build on nothing.
      if (everyAskRecommended(asks)) return approveByRequest(env, card, row, asks);
      const why = await blockWithAsks(env, card, row, asks);
      return { finished: false, blocked: true, progressed: false, detail: why };
    }
    /*
     * EITHER PARTNER APPROVES THE PLAN, WHOEVER ASKED (her ruling, 13 Dec 2026). The card door lets any person type an
     * answer and the sweep writes its own, so whose word it is comes first: anybody but the two partners is kept as a
     * finding and the question stands.
     */
    const approver = answerer(card);
    if (!approver) {
      await appendFinding(env, card.id, `An answer from ${card.block_answered_by ?? "nobody named"} was recorded but not acted on — only Sequoia or Scooter can approve this plan: "${answer.slice(0, 300)}"`);
      const why = await blockWithAsks(env, card, row, asks);
      return { finished: false, blocked: true, progressed: false, detail: why };
    }
    /*
     * FILES ALONE ARE NOT AN APPROVAL (0237). A reply that only carried attachments ("Attached: …",
     * written by the thread door) delivered materials; it did not approve the plan. The files are on
     * the card and reach BUILD; the plan still waits for the word.
     */
    if (/^Attached: [^\n]+$/.test(answer.trim())) {
      await appendFinding(env, card.id, `Files arrived with a reply (${answer.trim().slice(10, 300)}); they are on the card for the build. The plan still waits for "approved".`);
      const why = await blockWithAsks(env, card, row, asks);
      return { finished: false, blocked: true, progressed: false, detail: why };
    }
    /*
     * THE FIRST READ DECIDES (owner ruling, 19 Nov 2026). His reply's first read, when it exists, says whether this is
     * a stop or a plan he has not approved (a hand-off, refused or not, is the first read's at the door: firstReadDecides.ts#decideReplyWords) ("Please confirm the plan"); before it is in, nothing
     * moves (the sweep's wait, `claimNextCard`); past the ten minutes with none, the keywords below decide, logged.
     */
    const planRead = await firstReadOf(env, card.id, { after: row.plan_filed_at, until: answeredBy(card), from: approver.email });
    /*
     * A REPLY OF ANY KIND EXCEPT STOP APPROVES THE PLAN (owner, 27 Sep 2026). Every reply is read for its intent, the
     * model first: CONTINUE (with or without instructions) approves, a QUESTION approves on the recommendations and is
     * answered by email, only STOP holds.
     */
    const intent: ReplyIntent = await readReplyIntent(env, { cardId: card.id, firmScope: card.firm_scope, text: answer, from: approver.email, where: JOB_REPLY }, readIntent);
    const reading = intent.reading;
    const planSaid = planRead.state === "READ" ? planRead.decision : null;
    const keywordPlan = intent.kind === "STOP" ? "stop" : "plan approved";
    const firstReadPlan = !planSaid ? null : planSaid.kind === "stop" ? "stop" : planSaid.planApproved === false ? "plan not approved yet" : "plan approved";
    const planLine = await logDecision(env, card, { what: "the reply to the plan", read: planRead, firstRead: firstReadPlan, keyword: planRead.state === "READ" ? null : keywordPlan });
    if (firstReadPlan && firstReadPlan !== keywordPlan) await appendFinding(env, card.id, planLine);
    if (firstReadPlan === "plan not approved yet") {
      // He asked about the plan, or to confirm it, and did not approve it: answered when he asked, and it waits for him.
      if (planSaid!.kind === "question" || intent.question) await answerMidFlowQuestion(env, card, intent.question ?? answer, answerQuestion);
      const why = await blockWithAsks(env, card, row, asks);
      return { finished: false, blocked: true, progressed: false, detail: `Not an approval of the plan (the first read of his reply); it waits for his word. ${why}` };
    }
    // A STOP HOLDS: the first read's stop, or with no first read the keywords' (validate:no-land-without-approval).
    const planStop = (firstReadPlan ?? keywordPlan) === "stop";
    if (planStop) {
      // "no" / "hold off" HOLDS THE CARD. The text is on the record; the plan stands; nothing is built.
      await appendFinding(env, card.id, `Not approved by ${approver.email}: "${answer.slice(0, 600)}". The plan stands as written until they say what changes, or drop it.`);
      const why = await blockCard(env, card, {
        reason: "a_question_for_you",
        trying: card.title,
        employee: PORTER_NAME,
        who: whoFor(card),
        detail: waitDetail("HELD_BY_YOU", { what: answer }).slice(0, 900),
      });
      return { finished: false, blocked: true, progressed: false, detail: why };
    }
    // "publish" before any preview exists reads as "approved": build the preview (every change previews first).
    const oneWord = reading.kind === "APPROVED" || reading.kind === "PREVIEW" || reading.kind === "FORCED" || reading.kind === "PUBLISH";
    // Free text: a plain go-ahead takes every recommendation; instructions ride along as the answers.
    const newAnswers = oneWord || (intent.source !== "KEYWORD" && !intent.changes) ? approvedAnswers(asks) : [intent.changes ?? (reading.kind === "CHANGES" || reading.kind === "ANSWERS" ? reading.text : answer)];
    const answers = [...list(row.answers_json), ...newAnswers];
    const now = new Date().toISOString();
    await update(env, card.id, {
      answers_json: JSON.stringify(answers),
      plan_approved_at: now,
      plan_approved_by: approver.firmUserId,
      phase: "BUILD",
      // "preview" approves the plan AND asks to see it before it lands. Never a landing approval.
      ...(reading.kind === "PREVIEW" ? { preview_only: 1 } : {}),
    });
    let forcedRow: WebPropertyChangeRow = row;
    if (reading.kind === "FORCED") {
      // THE NAMED BYPASS. Recorded now, so BUILD → green lands without the preview stop.
      forcedRow = await recordForce(env, card, row, approver.firmUserId);
    }
    await appendFinding(
      env,
      card.id,
      reading.kind === "PREVIEW"
        ? `Plan approved by ${approver.email} for a PREVIEW first: every recommendation taken; the card will ask again with the preview link before anything lands.`
        : reading.kind === "APPROVED"
          ? `Plan approved by ${approver.email} with one word ("${answer.slice(0, 40)}"): every recommendation taken.`
          : intent.source !== "KEYWORD"
            ? `Plan approved by ${approver.email} — their reply read as ${intent.kind === "QUESTION" ? "a question" : "go ahead"}${intent.changes ? " with instructions" : ", every recommendation taken"} (${intent.reason}): "${answer.slice(0, 400)}"`
            : `Plan approved by ${approver.email} with answers: "${answer.slice(0, 400)}"`,
    );
    if (intent.kind === "QUESTION" || intent.question) await answerMidFlowQuestion(env, card, intent.question ?? answer, answerQuestion);
    await appendEvent(env, {
      eventType: "web_property_change.plan_approved",
      actorType: "firm_user",
      actorId: approver.firmUserId,
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { reading: reading.kind, intent: intent.kind, intent_source: intent.source, answer: answer.slice(0, 400) },
    });
    const fresh: WebPropertyChangeRow = { ...forcedRow, answers_json: JSON.stringify(answers), plan_approved_at: now, phase: "BUILD", preview_only: reading.kind === "PREVIEW" ? 1 : row.preview_only };
    const parked = await parkPhase(env, card, fresh, "BUILD", rules);
    if (!parked.parked) return { finished: false, blocked: false, progressed: true, detail: parked.reason };
    return { finished: false, blocked: false, progressed: true, detail: `Plan approved; BUILD queued for the Mac (${phaseModel(rules, "BUILD")}).` };
  }

  if (row.phase === "BUILD") {
    if (!row.pr_url || row.check_state !== "GREEN") {
      const parked = await parkPhase(env, card, row, "BUILD", rules);
      if (!parked.parked) return { finished: false, blocked: false, progressed: true, detail: parked.reason };
      return { finished: false, blocked: false, progressed: true, detail: `BUILD queued for the Mac (${phaseModel(rules, "BUILD")})${row.pr_url ? ` to fix ${row.pr_url}` : ""}.` };
    }
    // Green, and back here. A change that previews first needs the SECOND "approved" from
    // either partner, read against the time the preview email went out.
    /*
     * A REBUILD THAT NEVER REACHED A PREVIEW IS STILL OWED (23 Nov 2026, wc_59ef2d40). Scooter's seven redesign changes
     * (20 Nov) queued a BUILD the Mac never claimed; each time the card came back (the Mac-back release, his status
     * question) the runner found the OLD green PR and asked him to approve the old preview, "changed since the last
     * preview, as you asked", for three days. `refresh_intent` is the fact: set when a rebuild is asked, cleared only
     * when a BUILD reports it built (or found nothing new). Owed and nobody has written since → BUILD again, never the
     * old preview. Replaces the special case for the system's "finish the original request" reopening (#363), which
     * was this rule for one kind of words. A partner's new reply is read first (below) and joins the owed words.
     */
    if (row.refresh_intent && !personAnswered(card, previewShownAt(row))) return parkOwedRebuild(env, card, row, rules);
    if (needsPreview(row) && !row.land_approved_at && !row.forced_by) {
      const answer = answerSince(card, previewShownAt(row));
      const requester = card.requested_by_email ? partnerByEmail(card.requested_by_email) : null;
      // EITHER PARTNER'S WORD COUNTS (her ruling, 13 Dec 2026): `by` is the one who wrote it, null for anybody else.
      const by = answerer(card);
      const fromPartner = by !== null;
      /*
       * THE DEVELOPER DIRECTS ANY JOB (owner ruling, 13 Nov 2026, #363; services/developerDirection.ts).
       * A "changes: …" from the developer, herself or through her tail, rebuilds this job though she
       * is not the partner who asked. ONLY the literal CHANGES intent: her
       * approvals, stops and free words are read below as any partner's (13 Dec 2026).
       */
      if (answer && by?.firmUserId !== requester?.firmUserId && isWorkInstruction(answer)) {
        const director = await developerDirector(env, card.block_answered_by);
        if (director) {
          await appendFinding(env, card.id, `Directed by ${director.label}: "${answer.slice(0, 600)}". Rebuilding with it; the preview still goes to ${requester?.firstName ?? "the partner who asked"}.`);
          /*
           * TAKEN UP, ON THE RECORD (13 Nov 2026), with the one fact the preview email turns on: does the
           * partner hold a preview email for the build he is looking at, with nothing of his own still
           * unbuilt? Then this rebuild is not his round and its preview is not mailed (`blockOnNewPreview`).
           * A rebuild still owed to him, or to an earlier instruction that itself owed him one, is mailed.
           */
          const told = await env.WP_OS_DB.prepare("SELECT sent, detail FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'PREVIEW' AND cause = ?2").bind(card.id, previewCause(row)).first<{ sent: number; detail: string | null }>();
          const owed = row.refresh_intent ? await rebuildWords(env, card.id, row) : null;
          const ownJob = director.partner.firmUserId === requester?.firmUserId;
          const holds = !ownJob && (owed ? owed.developer && owed.partnerHoldsPreview : Boolean(told && (told.sent === 1 || (told.detail ?? "").startsWith(QUIET_PREVIEW))));
          await appendEvent(env, {
            eventType: "work_card.directed_by_developer",
            actorType: "system",
            actorId: "web_property_change",
            objectType: "work_card",
            objectId: card.id,
            firmScope: card.firm_scope,
            payload: { for: director.partner.firmUserId, via: director.viaTail ? "partner tail (Claude)" : "her own answer", taken_up: true, words: answer.slice(0, PARTNER_ANSWER_MAX), partner_holds_preview: holds, own_job: ownJob },
          });
          return requestRebuild(env, card, row, "CHANGES", answer, rules, { directedBy: ownJob ? null : director.label });
        }
      }
      // His reply, read once by the reply reader (the model ladder; the word lists only when no reader answered).
      const replyRead = answer && fromPartner ? await readReplyIntent(env, { cardId: card.id, firmScope: card.firm_scope, text: answer, from: by.email, where: JOB_REPLY }, readIntent) : null;
      const landReading = replyRead?.reading ?? null;
      /*
       * THE FIRST READ DECIDES HIS REPLY TO THE PREVIEW (owner ruling, 19 Nov 2026). Land, rebuild, hold or wait is the
       * first read's call when it exists; before it is in the sweep does not start the card; past the wait with none, the keyword path
       * below decides and that is logged. The read is of the mail from the partner who answered, never the other one's.
       */
      if (answer && by && answer !== MATERIALS_ADDED_PHRASE) {
        const previewRead = await firstReadOf(env, card.id, { after: previewShownAt(row), until: answeredBy(card), from: by.email });
        /*
         * ONE PART, NOW (26 Dec 2026): his yes is for that part only, so this preview is never approved by it. The part
         * is its own job (`landNow.ts`); the same reply read twice opens one.
         */
        const read = previewRead.state === "READ" ? previewRead.decision : null;
        const part = read?.kind === "stop" ? null : (read?.landNow?.part ?? (replyRead?.source === "MODEL" ? replyRead.landNow?.part : null))?.trim();
        if (part) {
          const { takeLandNow } = await import("./landNow");
          await takeLandNow(env, { partnerEmail: by.email, words: answer, part, messageKey: previewRead.state === "READ" ? previewRead.messageId : `card:${card.id}:${card.block_answered_at}`, cardId: card.id });
          if (read ? read.changes === true : replyRead?.changes) return requestRebuild(env, card, row, "CHANGES", answer, rules);
          return waitOnPreview(env, card, row, rules, "One part is landing as its own job; the rest waits here. ");
        }
        if (previewRead.state === "READ") {
          const decided = await previewByFirstRead(env, card, row, answer, previewRead, rules, answerQuestion, landReading!, by);
          if (decided) return decided;
        } else {
          await logDecision(env, card, { what: "the reply to the preview", read: previewRead, firstRead: null, keyword: previewReadingWord(answer, landReading!) });
        }
      }
      if (landReading?.kind === "FORCED" && by) {
        const forced = await recordForce(env, card, row, by.firmUserId);
        const parked = await parkPhase(env, card, forced, "LAND", rules);
        if (!parked.parked) return { finished: false, blocked: false, progressed: true, detail: parked.reason };
        return { finished: false, blocked: false, progressed: true, detail: `Forced to production after the preview; LAND queued for the Mac (${phaseModel(rules, "LAND")}).` };
      }
      /*
       * A PREVIEW AT EVERY STOPPING POINT (0240). Her reply to a preview — or "I added missing items"
       * since it went out — is the ONLY thing that re-checks the materials; nothing polls. "changes:
       * …" (and any answer in her own words) rebuilds with them; "preview" and "publish" rebuild only
       * if the Drive folder or her files actually changed. "approved" and "no"/"stop" are below.
       */
      // "decision 6: …" SETTLES ONE DECISION — recorded as its answer, no rebuild, the same preview waits.
      const resolution = fromPartner && answer ? decisionResolutionIn(answer) : null;
      if (resolution && resolution.n >= 1 && resolution.n <= asksOf(row).length) {
        const who = by!.firstName;
        const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" }).format(new Date());
        const entry = `${resolution.n}. ${resolution.chosen} (solved: ${who} confirmed ${resolution.why ?? "it"} (${day}))`;
        await update(env, card.id, { answers_json: JSON.stringify([...list(row.answers_json), entry]) });
        await appendFinding(env, card.id, `Decision ${resolution.n} settled by ${who}: ${resolution.chosen}${resolution.why ? ` — ${resolution.why}` : ""}. No rebuild: the preview already reflects it; the same preview waits for "approved".`);
        return waitOnPreview(env, card, { ...row, answers_json: JSON.stringify([...list(row.answers_json), entry]) }, rules, `Decision ${resolution.n} recorded. `);
      }
      // The "I added missing items" button answers the block with exactly that phrase (handleMaterialsAdded).
      // A rebuild by the reading's own word: "preview", "publish", the doors' phrases, or (when no reader answered) "changes: …".
      // A reader's changes go through his intent below, where a question beside them is answered and an approval rides.
      const wordRebuild = landReading?.kind === "APPROVED" || !fromPartner || !answer || !landReading ? null : rebuildIntentFor(answer, landReading);
      const keywordRebuild = wordRebuild === "CHANGES" && replyRead?.source === "MODEL" ? null : wordRebuild;
      if (keywordRebuild) return requestRebuild(env, card, row, keywordRebuild, answer, rules);
      /*
       * FREE TEXT TO A PREVIEW, READ FOR ITS INTENT (owner's decision, 27 Sep 2026). CONTINUE with no
       * changes lands it — the same as "approved" — while `free_reply_lands_preview` is on. CONTINUE
       * WITH changes → make them and send a fresh preview; the next positive reply of any wording
       * lands. STOP holds. QUESTION → answered by email now; the preview stays up and nothing lands
       * until a positive reply. The keyword forms above keep working exactly as before.
       */
      let landsByIntent = false;
      let freeIntent: ReplyIntent | null = null;
      if (answer && fromPartner && replyRead && (landReading?.kind === "ANSWERS" || (landReading?.kind === "CHANGES" && !keywordRebuild))) {
        freeIntent = replyRead;
        // The approval that rides beside his words is the reader's; the opening-word list only when no reader answered.
        const approves = freeIntent.source === "MODEL" ? Boolean(freeIntent.approves) : opensWithApproval(answer);
        if (freeIntent.kind === "STOP") return holdCard(env, card, row, answer);
        if (freeIntent.kind === "QUESTION") {
          const open = isStillOpen(await answerMidFlowQuestion(env, card, freeIntent.question ?? answer, answerQuestion, undefined, Boolean(freeIntent.changes)));
          if (freeIntent.changes) return requestRebuild(env, card, row, "CHANGES", freeIntent.changes, rules, { approvedToLand: approves });
          await appendFinding(env, card.id, `After the preview, ${by?.email ?? "a partner"} asked a question; ${open ? "it is still open" : "answered by email"}. The same preview waits for a positive reply — nothing lands until then.`);
          return waitOnPreview(env, card, row, rules, open ? "Question still open. " : "Question answered. ");
        }
        /*
         * A QUESTION RIDING ON CHANGES IS STILL ANSWERED (18 Nov 2026, wc_c548d043). Scooter sent case studies to add
         * and asked "what's needed on your side to point that domain at the new site?"; the reader read it CONTINUE
         * with the question beside the changes, and only a QUESTION reply was ever answered: his question was dropped.
         */
        if (freeIntent.question) await answerMidFlowQuestion(env, card, freeIntent.question, answerQuestion, undefined, Boolean(freeIntent.changes));
        /*
         * "APPROVED. PLEASE PUBLISH …" IS HIS LANDING APPROVAL (19 Nov 2026, wc_c548d043). Scooter approved the preview
         * and restated what to publish; the reader carried that as changes, the approved preview was rebuilt, and the
         * finished build would have mailed him the same preview to approve a second time. An approval word opening the
         * reply approves the landing now: his words are still built (the run's job, as any changes), and that build
         * lands on green with the live links, never another preview — the "publish" precedent (23 Sep 2026, option 3).
         */
        if (freeIntent.changes) return requestRebuild(env, card, row, "CHANGES", freeIntent.changes, rules, { approvedToLand: approves });
        landsByIntent = freeReplyLandsPreview(rules);
        if (!landsByIntent) await appendFinding(env, card.id, `After the preview, ${by!.email} wrote "${answer.slice(0, 200)}" — read as go-ahead, but ${FREE_REPLY_LANDS_PREVIEW} is off for this kind, so the preview waits for "approved".`);
      }
      if (!by || (landReading?.kind !== "APPROVED" && !landsByIntent)) {
        if (answer && !freeIntent) {
          await appendFinding(env, card.id, `${by ? `After the preview, ${by.email}` : `An answer from ${card.block_answered_by ?? "nobody named"} (not Sequoia or Scooter)`}: "${answer.slice(0, 400)}" — not a landing approval; nothing lands.`);
        }
        return waitOnPreview(env, card, row, rules);
      }
      const now = new Date().toISOString();
      await update(env, card.id, { land_approved_at: now, land_approved_by: by.firmUserId });
      await appendFinding(
        env,
        card.id,
        landsByIntent
          ? `Landing approved after the preview by ${by.email} — their reply read as go ahead (${freeIntent?.reason ?? "free text"}): "${answer!.slice(0, 200)}".`
          : `Landing approved after the preview by ${by.email} ("${answer!.slice(0, 40)}").`,
      );
      const fresh: WebPropertyChangeRow = { ...row, land_approved_at: now };
      const parked = await parkPhase(env, card, fresh, "LAND", rules);
      if (!parked.parked) return { finished: false, blocked: false, progressed: true, detail: parked.reason };
      return { finished: false, blocked: false, progressed: true, detail: `Landing approved after the preview; LAND queued for the Mac (${phaseModel(rules, "LAND")}).` };
    }
    // Land on green, or wait for the word.
    if (!isOn(rules.land_on_green)) {
      const answer = answerSince(card, row.check_green_at);
      if (!answer) {
        const why = await blockCard(env, card, {
          reason: "a_question_for_you",
          trying: card.title,
          employee: PORTER_NAME,
          who: whoFor(card),
          detail: waitDetail("LAND_WORD", { what: row.pr_url ?? "the PR" }).slice(0, 900),
          context: LAND_WORD_CONTEXT,
        });
        return { finished: false, blocked: true, progressed: false, detail: why };
      }
      await appendFinding(env, card.id, `Landing approved: "${answer.slice(0, 300)}"`);
    }
    const parked = await parkPhase(env, card, row, "LAND", rules);
    if (!parked.parked) return { finished: false, blocked: false, progressed: true, detail: parked.reason };
    return { finished: false, blocked: false, progressed: true, detail: `LAND queued for the Mac (${phaseModel(rules, "LAND")}).` };
  }

  // LAND with no live run: the previous LAND run ended without a merge. Try once more; the
  // attempt count decides when to stop. The gate inside parkPhase still applies.
  const parked = await parkPhase(env, card, row, "LAND", rules);
  if (!parked.parked) {
    const why = await blockCard(env, card, {
      reason: "a_question_for_you",
      trying: card.title,
      employee: PORTER_NAME,
      who: whoFor(card),
      detail: waitDetail("TRIED_AND_STOPPED", { what: "to land it", why: parked.reason }).slice(0, 900),
    });
    return { finished: false, blocked: true, progressed: false, detail: why };
  }
  return { finished: false, blocked: false, progressed: true, detail: `LAND queued for the Mac (${phaseModel(rules, "LAND")}).` };
}

// ── HTTP: the rules, and the row for the page ────────────────────────────────────────────────

// ── "I added missing items", and the preview re-sent in the new template (0240) ──────────────

/** Either managing partner, from the signed-in identity, or the refusal (her ruling, 13 Dec 2026: whoever asked). */
async function partnerOnly(ctx: RouteContext): Promise<{ card: WebPropertyChangeCard & { kind: string | null; state: string }; partner: NonNullable<ReturnType<typeof partnerByEmail>> } | Response> {
  const id = ctx.params.id ?? "";
  const card = await ctx.env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<WebPropertyChangeCard & { kind: string | null; state: string }>();
  if (!card) return json({ error: "not_found" }, { status: 404 });
  const partner = approvingPartner(ctx.identity?.id);
  if (!partner) return json({ error: "forbidden", detail: "Only a Managing Partner can do this." }, { status: 403 });
  return { card, partner };
}

/**
 * POST /api/work-cards/:id/materials-added — the "I added missing items" button (owner, 23 Sep 2026;
 * the label is hers, exactly). Pressing it is the same as replying with those words: waiting on a
 * preview, the card re-checks the Drive folder and its files and rebuilds only if something changed
 * (and says so if nothing did); anywhere else it is noted for the next run, which re-maps the folder
 * and reads every file on the card anyway. Never a plan approval. Either partner.
 */
export async function handleMaterialsAdded(ctx: RouteContext): Promise<Response> {
  const who = await partnerOnly(ctx);
  if (who instanceof Response) return who;
  const { card, partner } = who;
  const out = await materialsAdded(ctx.env, card, partner.firmUserId, `${partner.firstName} pressed "${MATERIALS_ADDED_PHRASE}".`);
  if (!out.ok) return json({ error: "not_answered", detail: out.said }, { status: 409 });
  return json({ ok: true, said: out.said });
}

/**
 * THE MATERIALS ARRIVED — the button, or the Drive watch seeing files land in a folder the ask named
 * (R21, 0254). One behaviour for both: waiting on a preview, the card re-checks the Drive folder and
 * its files and rebuilds only if something changed; any other kind's blocked card is answered with the
 * same words; anywhere else a note is left for the next run, which re-maps the folder. Never a plan approval.
 */
export async function materialsAdded(
  env: Env,
  card: { id: string; kind: string | null; state: string; firm_scope: string },
  byFirmUserId: string,
  why: string,
  arrived?: string,
): Promise<{ ok: boolean; said: string }> {
  const noteFor = arrived ?? `${MATERIALS_ADDED_PHRASE} — look again at the Drive folder and the files on this card.`;
  const row = card.kind === WEB_PROPERTY_CHANGE_KIND ? await readWebPropertyChange(env, card.id) : null;
  const atPreview = Boolean(row && card.state === "BLOCKED" && row.check_state === "GREEN" && needsPreview(row) && !row.land_approved_at && !row.forced_by);
  if (atPreview || (card.state === "BLOCKED" && card.kind !== WEB_PROPERTY_CHANGE_KIND)) {
    const out = await answerBlock(env, card.id, byFirmUserId, { action: "ANSWER", text: card.kind === WEB_PROPERTY_CHANGE_KIND || !arrived ? MATERIALS_ADDED_PHRASE : arrived });
    if (!out.ok) return { ok: false, said: out.said };
    return { ok: true, said: `${MATERIALS_ADDED_PHRASE} — noted. I'll check the Drive folder and the files on the card; if anything is new you'll get a new preview, and if not I'll say so.` };
  }
  await env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(`wcn_${crypto.randomUUID()}`, card.id, byFirmUserId, noteFor.slice(0, 3900), card.firm_scope)
    .run();
  if (row) await appendFinding(env, card.id, `${why} The next build re-maps the Drive folder and reads every file on the card, so they are used from then on.`);
  return { ok: true, said: `${MATERIALS_ADDED_PHRASE} — noted. The next run picks them up from the Drive folder and the card.` };
}

/**
 * POST /api/work-cards/:id/resend-preview — the preview email again, in the current template, on the
 * same thread with the same link (23 Sep 2026: a preview that went out in the old format before the
 * rewrite shipped). Through the normal notice path, so it is recorded in `work_card_notice`; once
 * per preview (`resend:<preview_emailed_at>`), so a double press sends nothing twice. Either partner.
 */
export async function handleResendPreview(ctx: RouteContext): Promise<Response> {
  const who = await partnerOnly(ctx);
  if (who instanceof Response) return who;
  const { card } = who;
  const row = await readWebPropertyChange(ctx.env, card.id);
  if (!row || !(row.check_state === "GREEN" && needsPreview(row) && !row.land_approved_at && !row.forced_by)) {
    return json({ error: "no_preview_waiting", detail: "This card is not waiting on a preview, so there is nothing to re-send." }, { status: 409 });
  }
  const email = await porterNoticeEmail(ctx.env, card.id, "PREVIEW", "", { resend: true });
  if (!email) return json({ error: "no_preview_waiting" }, { status: 409 });
  const out = await tellRequester(ctx.env, card, { kind: "PREVIEW", cause: `resend:${row.preview_emailed_at ?? row.check_green_at ?? ""}` }, { what: email.what, tldr: email.tldr, tldrBullets: email.tldrBullets, sections: email.sections, ask: email.ask ?? null });
  const notice = await ctx.env.WP_OS_DB.prepare("SELECT message_id, sent FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'PREVIEW' AND cause = ?2").bind(card.id, `resend:${row.preview_emailed_at ?? row.check_green_at ?? ""}`).first<{ message_id: string | null; sent: number }>();
  return json({ ok: out.sent, detail: out.reason, message_id: notice?.message_id ?? null });
}

/** GET /api/work-kinds/:kind/rules */
export async function handleWorkKindRules(ctx: RouteContext): Promise<Response> {
  const kind = ctx.params.kind ?? "";
  const rows = (await ctx.env.WP_OS_DB.prepare("SELECT * FROM work_kind_rule WHERE kind = ?1 ORDER BY editable DESC, rule_key").bind(kind).all<KindRule>()).results ?? [];
  return json({ kind, rules: rows, model_aliases: CLAUDE_MODEL_ALIASES });
}

/** PATCH /api/work-kinds/:kind/rules/:key — a Managing Partner flips an editable rule. */
export async function handleSetWorkKindRule(ctx: RouteContext): Promise<Response> {
  const kind = ctx.params.kind ?? "";
  const key = ctx.params.key ?? "";
  const actor = actorFromIdentity(ctx.identity!);
  if (actor.type !== "HUMAN" || !actor.roles.includes("MANAGING_PARTNER")) {
    return json({ error: "forbidden", detail: "A standing rule is a Managing Partner's to change." }, { status: 403 });
  }
  const body = (await ctx.request.json().catch(() => null)) as { value?: unknown } | null;
  const value = typeof body?.value === "string" ? body.value.trim().toLowerCase() : "";
  if (!value || value.length > 40) return json({ error: "invalid_input", detail: "Say the value." }, { status: 400 });
  const row = await ctx.env.WP_OS_DB.prepare("SELECT * FROM work_kind_rule WHERE kind = ?1 AND rule_key = ?2").bind(kind, key).first<KindRule>();
  if (!row) return json({ error: "not_found" }, { status: 404 });
  if (row.editable !== 1) return json({ error: "not_editable", detail: `"${row.label}" is a fact about how this kind runs; it changes in a commit, not here.` }, { status: 409 });
  if (key.startsWith("model_") && !(CLAUDE_MODEL_ALIASES as readonly string[]).includes(value)) {
    return json({ error: "invalid_input", detail: `A model is one of: ${CLAUDE_MODEL_ALIASES.join(", ")}.` }, { status: 400 });
  }
  /*
   * A SWITCH IS ON OR OFF, AND THE LIST OF SWITCHES IS ONE LIST (22 Sep 2026). This used to name
   * `land_on_green` and only `land_on_green`, so 0223's `done_reply_preview_first` would have
   * accepted any forty-character string here while the Work page — which had the same name typed
   * into it separately — rendered it as a read-only badge. `ON_OFF_RULE_KEYS` is the one list both
   * sides read, and `validate:kind-rule-switches` fails the build if they ever disagree again.
   */
  if (ON_OFF_RULE_KEYS.includes(key) && !["on", "off"].includes(value)) {
    return json({ error: "invalid_input", detail: `"${row.label}" is on or off.` }, { status: 400 });
  }
  await ctx.env.WP_OS_DB.prepare("UPDATE work_kind_rule SET value = ?3, set_by = ?4, set_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE kind = ?1 AND rule_key = ?2")
    .bind(kind, key, value, ctx.identity!.id)
    .run();
  await appendEvent(ctx.env, {
    eventType: "work_kind_rule.changed",
    actorType: "firm_user",
    actorId: ctx.identity!.id,
    objectType: "work_kind_rule",
    objectId: `${kind}:${key}`,
    firmScope: actor.firmScopes[0] ?? "west-peek",
    payload: { from: row.value, to: value },
  });
  return json({ ok: true, kind, rule_key: key, value });
}

/**
 * Her words on the card, with the author resolved to a first name (0224). Served with the panel's
 * own row rather than from a second route: it is the same card and the same question — what is
 * going to leave the firm about this piece of work.
 */
async function requesterNotesOf(env: Env, cardId: string): Promise<{ requester_notes: string | null; requester_notes_by_name: string | null; requester_notes_at: string | null }> {
  const row = await env.WP_OS_DB.prepare("SELECT requester_notes, requester_notes_by, requester_notes_at FROM work_card WHERE id = ?1")
    .bind(cardId)
    .first<{ requester_notes: string | null; requester_notes_by: string | null; requester_notes_at: string | null }>();
  return {
    requester_notes: row?.requester_notes ?? null,
    requester_notes_by_name: row?.requester_notes_by ? (PARTNERS.find((p) => p.firmUserId === row.requester_notes_by)?.firstName ?? row.requester_notes_by) : null,
    requester_notes_at: row?.requester_notes_at ?? null,
  };
}

/** GET /api/work-cards/:id/web-property-change — the row, for the card on the Work page. */
export async function handleGetWebPropertyChange(ctx: RouteContext): Promise<Response> {
  const id = ctx.params.id ?? "";
  const row = await readWebPropertyChange(ctx.env, id);
  if (!row) return json({ error: "not_found" }, { status: 404 });
  const run = row.current_run_id ? await readRun(ctx.env, row.current_run_id) : null;
  return json({
    ...row,
    // 0236: a multi-repo job's repos, each with its own PR, check, preview and merge — and, since the
    // work-card follow-up (23 Sep 2026), each with its ONE clean preview link for its own site.
    parts: (await readParts(ctx.env, id)).map((p) => ({ ...p, preview_link: cleanPreviewUrls(p.preview_url, pagesHostsOf(p.property_host), row.branch ?? "") })),
    /**
     * THE ONE PREVIEW LINK FOR THIS CARD'S SITE (owner review of #193, 23 Sep 2026): the branch alias
     * under the site's own Pages project, from `cleanPreviewUrls` — the same strict reading the
     * emails use. The card never shows `preview_url` raw: on wc_c9e36e8b it held six URLs, two of
     * them other sites' previews, with ' and </a fragments.
     */
    preview_link: cleanPreviewUrls(row.preview_url, pagesHostsOf(row.property_host), row.branch ?? ""),
    decided: list(row.decided_json),
    asks: askLines(asksOf(row)),
    answers: list(row.answers_json),
    placeholders: list(row.placeholders_json),
    needs_preview: needsPreview(row),
    plan_approved_by_name: approverName(row.plan_approved_by),
    land_approved_by_name: approverName(row.land_approved_by),
    forced_by_name: row.forced_by ? (PARTNERS.find((p) => p.firmUserId === row.forced_by)?.fullName ?? row.forced_by) : null,
    forced_placeholders: list(row.forced_placeholders_json),
    attachments: (await attachmentsFor(ctx.env, id)).map((a) => ({ id: a.id, filename: a.filename, media_type: a.media_type, bytes: a.bytes })),
    notices: ((await ctx.env.WP_OS_DB.prepare("SELECT kind, cause, sent, sent_at FROM work_card_notice WHERE work_card_id = ?1 ORDER BY sent_at").bind(id).all<{ kind: string; cause: string; sent: number; sent_at: string }>()).results ?? []),
    current_run: run ? { id: run.id, status: run.status, claimed_by: run.claimed_by, claimed_at: run.claimed_at, progressed_at: run.progressed_at, progress_note: run.progress_note } : null,
    // 0224: her words for the finished email, served with the card's own facts so the panel does
    // not need a second fetch to show a field the partner is expected to fill in.
    ...(await requesterNotesOf(ctx.env, id)),
  });
}

/** The Mac's claimer, or a Managing Partner — the two who may fetch a request's files. */
/**
 * THE JOB LEFT OUT PART OF THE ORIGINAL REQUEST → THE SYSTEM REOPENS IT TO FINISH IT (owner, 13 Nov
 * 2026, #363). A partner asked for a website and a dashboard; the plan built the website and put
 * the dashboard off. Her ruling: finishing what was asked needs nobody's permission; permission
 * is for dropping, deferring or moving an ask. So this is the OS correcting its own incomplete
 * job, the way `resumeForSecret` resumes one when a key arrives: recorded as the system, never as
 * a partner, and never as an answer to the block.
 *
 *   · ONLY AN ORIGINAL ASK. `ask` must be the partner's own words, found in the stored request
 *     (`partnerWrote`). Words the partner never wrote are refused: this path cannot add work.
 *   · ONLY WORK. Instructions that read as an approval, a publish, a preview request or a force
 *     are refused. Nothing here approves, lands, publishes or sends: the rebuild ends at a fresh
 *     preview that waits for the requesting partner exactly as every preview does.
 *   · ONLY A JOB PAST ITS PLAN AND NOT LANDING. A plan that leaves an ask out is refused when it
 *     reports (`planProblems`), so before BUILD this never needs calling.
 */
export const FINISH_ORIGINAL_ASK = "Finish the original request:";

export async function finishOriginalAsk(env: Env, cardId: string, input: { ask: string; instruction: string; enteredBy: string }): Promise<{ ok: true; ask: string } | { ok: false; status: number; reason: string }> {
  const card = await env.WP_OS_DB.prepare("SELECT id, kind, state, firm_scope FROM work_card WHERE id = ?1").bind(cardId).first<{ id: string; kind: string | null; state: string; firm_scope: string }>();
  const row = card ? await readWebPropertyChange(env, cardId) : null;
  if (!card || !row || card.kind !== WEB_PROPERTY_CHANGE_KIND) return { ok: false, status: 404, reason: "no website job with that id" };
  if (card.state === "DONE" || card.state === "CANCELLED") return { ok: false, status: 409, reason: `the job is ${card.state}` };
  if (row.phase !== "BUILD" || !row.plan_approved_at) return { ok: false, status: 409, reason: `the job is at ${row.phase}: a plan that leaves an ask out is refused when it reports; this reopens a job that is past its plan` };
  if (row.land_approved_at || row.forced_by) return { ok: false, status: 409, reason: "the job is approved to land; it is not reopened under the partner's approval" };
  if (row.current_run_id) return { ok: false, status: 409, reason: "a run is in flight on the Mac; try again when it reports" };
  const ask = input.ask.trim().slice(0, 300);
  if (!partnerWrote(ask, `${row.request_text ?? ""}\n${row.ask ?? ""}`)) return { ok: false, status: 400, reason: "those words are not in the partner's request: this path finishes what was asked and adds nothing" };
  const instruction = input.instruction.trim().replace(/^finish the original request\s*:\s*/i, "");
  if (instruction.length < 10) return { ok: false, status: 400, reason: "say what to build, in a sentence or more" };
  for (const t of [instruction, input.instruction.trim()]) {
    const kind = readApprovalReply(t).kind;
    if (kind === "APPROVED" || kind === "FORCED" || kind === "PUBLISH" || kind === "PREVIEW") return { ok: false, status: 400, reason: `those words read as ${kind.toLowerCase()}: approving, publishing and forcing take the partner who asked, never this path` };
  }
  const now = new Date().toISOString();
  const words = `${FINISH_ORIGINAL_ASK} ${instruction}`.slice(0, PARTNER_ANSWER_MAX);
  await update(env, cardId, { refresh_intent: "CHANGES", refresh_requested_at: now, rebuilt_for: words });
  await appendFinding(env, cardId, `The system reopened this job to finish the original request: "${ask}" was asked for and left out. Rebuilding in the same job and preview; nothing is approved or published by this, and the fresh preview waits for the partner who asked.`);
  await env.WP_OS_DB.prepare(
    "UPDATE work_card SET state = 'OPEN', work_attempts = 0, work_steps = 0, lease_until = NULL, waiting_until = NULL, waiting_for = NULL, block_nag_at = NULL, updated_at = ?2 WHERE id = ?1 AND state NOT IN ('DONE', 'CANCELLED')",
  )
    .bind(cardId, now)
    .run();
  await appendEvent(env, {
    eventType: "web_property_change.original_ask_reopened",
    actorType: "system",
    actorId: "finish_original_ask",
    objectType: "work_card",
    objectId: cardId,
    firmScope: card.firm_scope,
    payload: { ask, instruction: words, entered_by: input.enteredBy, at: now },
  });
  return { ok: true, ask };
}

/** POST /api/work-cards/:id/finish-original-ask { ask, instruction } — the Mac's own identity or a Managing Partner. */
export async function handleFinishOriginalAsk(ctx: RouteContext): Promise<Response> {
  if (!mayFetch(ctx)) return json({ error: "forbidden" }, { status: 403 });
  const body = (await ctx.request.json().catch(() => null)) as { ask?: unknown; instruction?: unknown } | null;
  if (typeof body?.ask !== "string" || typeof body?.instruction !== "string") return json({ error: "invalid_input", detail: "ask (the partner's own words) and instruction are required" }, { status: 400 });
  const out = await finishOriginalAsk(ctx.env, ctx.params.id ?? "", { ask: body.ask, instruction: body.instruction, enteredBy: ctx.identity!.email });
  if (!out.ok) return json({ error: "refused", detail: out.reason }, { status: out.status });
  return json({ ok: true, card_id: ctx.params.id, reopened_for: out.ask });
}

function mayFetch(ctx: RouteContext): boolean {
  const identity = ctx.identity;
  if (!identity) return false;
  if (identity.email.toLowerCase() === SUBSCRIPTION_CLAIMER_EMAIL) return true;
  return identity.roles.includes("MANAGING_PARTNER");
}

/**
 * GET /api/work-cards/:id/attachments/:attId — one attached file, by name, extracted from the
 * stored message on demand (0221). The bytes never sit in D1; the Mac fetches them into the
 * package's attachments directory before the PLAN runs.
 */
export async function handleGetRequestAttachment(ctx: RouteContext): Promise<Response> {
  if (!mayFetch(ctx)) return json({ error: "forbidden", detail: "A request's files are fetched by the Mac's claimer or a Managing Partner." }, { status: 403 });
  const cardId = ctx.params.id ?? "";
  const attId = ctx.params.attId ?? "";
  const row = await ctx.env.WP_OS_DB.prepare("SELECT id, filename, media_type, bytes, eml_key FROM request_attachment WHERE id = ?1 AND work_card_id = ?2")
    .bind(attId, cardId)
    .first<RequestAttachment>();
  if (!row) return json({ error: "not_found" }, { status: 404 });
  const bucket = ctx.env.WP_OS_DOCUMENTS;
  if (!bucket) return json({ error: "no_store", detail: "the document store is not bound" }, { status: 503 });
  const obj = await bucket.get(row.eml_key);
  if (!obj) return json({ error: "not_found", detail: `the stored message ${row.eml_key} is gone` }, { status: 404 });
  // A file read from a Drive link (driveShares.readLinkedDriveFiles) or unpacked from a ZIP (requestMaterials.fileZipContents) is stored as itself, not in a message.
  if (row.eml_key.startsWith("drive-file/") || row.eml_key.startsWith("zip-file/")) {
    return new Response(obj.body, {
      headers: { "content-type": row.media_type || "application/octet-stream", "content-disposition": `attachment; filename="${row.filename.replace(/"/g, "")}"`, "cache-control": "private, no-store" },
    });
  }
  const extracted = attachmentBytes(await readMail(await obj.text()), row.filename);
  if (!extracted) return json({ error: "not_found", detail: `${row.filename} is not in the stored message` }, { status: 404 });
  return new Response(new Blob([extracted.bytes as BlobPart]), {
    headers: {
      "content-type": row.media_type || extracted.mediaType || "application/octet-stream",
      "content-disposition": `attachment; filename="${row.filename.replace(/"/g, "")}"`,
      "cache-control": "private, no-store",
    },
  });
}

/**
 * POST /api/inbound-email/reingest { object_key } — read a stored message through the door again
 * (21 Sep 2026: the photo email that became a "Deck" card before the door could read a partner's
 * request). Managing Partner or the Mac's claimer. The message's own dedupe key is bypassed on
 * purpose — that is what "again" means — and the event says so.
 */
export async function handleReingestStoredEmail(ctx: RouteContext): Promise<Response> {
  if (!mayFetch(ctx)) return json({ error: "forbidden" }, { status: 403 });
  const body = (await ctx.request.json().catch(() => null)) as { object_key?: unknown; received_tldr?: unknown; reply_on_thread?: unknown; dry_run?: unknown; inbound_message_id?: unknown; correction?: unknown } | null;
  let key = typeof body?.object_key === "string" ? body.object_key.trim() : "";
  /*
   * DRY RUN (15 Nov 2026): the full read of a stored message, returned and not applied. Nothing is claimed, cleared,
   * steered, filed or sent; see `dryReadMessage`. By `inbound_message_id` or by `object_key`.
   */
  if (body?.dry_run === true) {
    if (!key && typeof body.inbound_message_id === "string") {
      key = (await ctx.env.WP_OS_DB.prepare("SELECT r2_key FROM inbound_message WHERE id = ?1").bind(body.inbound_message_id).first<{ r2_key: string }>())?.r2_key ?? "";
    }
    if (!/^inbound-email\/[\w./-]+\.eml$/.test(key)) return json({ error: "invalid_input", detail: "object_key (or inbound_message_id) must name a stored inbound-email/….eml" }, { status: 400 });
    const stored = await ctx.env.WP_OS_DOCUMENTS?.get(key);
    if (!stored) return json({ error: "not_found" }, { status: 404 });
    const { dryReadMessage } = await import("../effects/inboundEmail");
    return json({ ok: true, dry_run: true, object_key: key, would: await dryReadMessage(ctx.env, await stored.text()) });
  }
  const receivedTldr = typeof body?.received_tldr === "string" ? body.received_tldr.trim().slice(0, 600) : null;
  const replyOnThread = typeof body?.reply_on_thread === "string" && /^wpt_[a-f0-9]{32}$/.test(body.reply_on_thread) ? body.reply_on_thread : null;
  if (!/^inbound-email\/[\w./-]+\.eml$/.test(key)) return json({ error: "invalid_input", detail: "object_key must be a stored inbound-email/….eml" }, { status: 400 });
  const bucket = ctx.env.WP_OS_DOCUMENTS;
  if (!bucket) return json({ error: "no_store" }, { status: 503 });
  const obj = await bucket.get(key);
  if (!obj) return json({ error: "not_found" }, { status: 404 });
  const raw = await obj.text();
  const headerEnd = raw.search(/\r?\n\r?\n/);
  const headText = (headerEnd === -1 ? raw : raw.slice(0, headerEnd)).replace(/\r?\n[ \t]+/g, " ");
  const headers = new Headers();
  for (const line of headText.split(/\r?\n/)) {
    const m = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (m) {
      try {
        headers.append(m[1]!, m[2]!);
      } catch {
        /* an unrepresentable header is skipped */
      }
    }
  }
  const msgId = (headers.get("message-id") ?? "").replace(/^<|>$/g, "").trim();
  const from = ((headers.get("from") ?? "").match(/<([^>]+)>/)?.[1] ?? headers.get("from") ?? "").trim().toLowerCase();
  const subject = decodeHeader(headers.get("subject") ?? "");
  /*
   * A WRONG-THREAD CORRECTION (24 Nov 2026): the employee answered this email in another thread. Only a partner's own
   * email with a Message-ID can be corrected; anything else is refused before anything is cleared or re-read.
   */
  let correction: import("./mailCorrection").WrongThreadCorrection | null = null;
  if (body?.correction === "wrong_thread") {
    const { partnerByEmail } = await import("../../shared/registry/partners");
    const { messageReference } = await import("../../shared/email/thread");
    const partner = partnerByEmail(from);
    const messageId = messageReference(headers.get("message-id"));
    if (!partner || !messageId) {
      return json({ error: "invalid_input", detail: "a wrong-thread correction needs a partner's own email with a Message-ID" }, { status: 400 });
    }
    correction = { messageId, references: headers.get("references"), subject, partnerFirstName: partner.firstName };
  } else if (body?.correction !== undefined) {
    return json({ error: "invalid_input", detail: 'correction must be "wrong_thread"' }, { status: 400 });
  }
  /*
   * ONE RE-READ AT A TIME PER MESSAGE (9 Oct 2026). Two re-reads of Scooter's "New site build" two
   * seconds apart (a person and the partner tail) both cleared the dedupe row and both ran the door:
   * two cards, two "Got it" emails. A re-read now claims the message for five minutes in one atomic
   * statement; the second is refused with the first one's time, and changes nothing.
   */
  const claimKey = key;
  const claimNow = new Date();
  const claim = await ctx.env.WP_OS_DB.prepare(
    `INSERT INTO inbound_reingest_claim (object_key, claimed_at) VALUES (?1, ?2)
     ON CONFLICT (object_key) DO UPDATE SET claimed_at = excluded.claimed_at WHERE inbound_reingest_claim.claimed_at < ?3`,
  )
    .bind(claimKey, claimNow.toISOString(), new Date(claimNow.getTime() - 5 * 60_000).toISOString())
    .run();
  if ((claim.meta?.changes ?? 0) === 0) {
    const held = await ctx.env.WP_OS_DB.prepare("SELECT claimed_at FROM inbound_reingest_claim WHERE object_key = ?1").bind(claimKey).first<{ claimed_at: string }>();
    return json({ ok: false, error: "already_rereading", object_key: key, detail: `this message was re-read at ${held?.claimed_at ?? "a moment ago"}; one re-read per message per five minutes, so nothing was done twice` }, { status: 409 });
  }

  /*
   * "AGAIN" SUPERSEDES (21 Sep 2026). The first re-read of Scooter's newsletter email created
   * NOTHING: `createWorkCardInternal` joined the new assignment into the still-BLOCKED old card
   * with the same owner and title ("runs but inert"). So every live card this message produced
   * before — the chief's assignment card by its title, and any web-property card carrying this
   * message's subject for this partner — is CANCELLED first, with the superseding key on it.
   */
  const assignmentTitle = `From ${from}: ${strippedSubject(subject) || "(no subject)"}`;
  /*
   * A REPLY SUPERSEDES NOTHING (27 Sep 2026, learned in production). The re-read of Scooter's reply to
   * the PLAN email — through the fixed door, so it steered wc_77f52b33 — first CANCELLED wc_77f52b33
   * itself: this step used to match any live website card whose DESCRIPTION contained the subject,
   * and the merge of the stray card had just written that stray's title ("From scooter@…: Porter:
   * Porter: Plan ready") into the survivor's trail. A description is prose about the card, never its
   * identity. So: a message that is a reply to one of our threads supersedes nothing (the card it is
   * about is the card it steers), and the website card a request produced is found through the
   * intake card it was handed on from — an exact title, never a LIKE.
   */
  const isReply = await isReplyToOurs(ctx.env, { from, subject, inReplyTo: headers.get("in-reply-to"), references: headers.get("references") });
  const live = isReply
    ? []
    : ((
        await ctx.env.WP_OS_DB.prepare(
          `SELECT c.id FROM work_card c
            WHERE c.state IN ('OPEN', 'IN_PROGRESS', 'BLOCKED')
              AND lower(c.requested_by_email) = ?1
              AND (lower(trim(c.title)) = lower(trim(?2))
                   OR (c.kind = 'WEB_PROPERTY_CHANGE' AND c.assigned_from_card_id IN (SELECT i.id FROM work_card i WHERE lower(trim(i.title)) = lower(trim(?2)))))`,
        )
          .bind(from, assignmentTitle)
          .all<{ id: string }>()
      ).results ?? []);
  /*
   * AND EVERY LIVE CARD THE EARLIER READ OF THIS SAME MESSAGE OPENED, hand-offs included (7 Oct
   * 2026). The match above is the partner-request title only, so a deal forward that went to Porter
   * and was handed to Wyatt left Wyatt's BLOCKED card — the one that emailed her — standing after
   * the fixed door read the message again and put the company in the funnel.
   */
  const earlier = isReply
    ? []
    : ((
        await ctx.env.WP_OS_DB.prepare(
          /*
           * ONLY CARDS THE MESSAGE OPENED (9 Oct 2026). `inbound_message.work_card_id` is also the card a
           * message STEERED — and a mis-steer is exactly what a re-read is for. The re-read of Scooter's
           * "New site build: voting.topbarz.xyz/entry", which the door had wrongly joined to the
           * westpeek.ventures spam fix, CANCELLED that spam fix while it waited on his preview. A card
           * the message opened is created after the message was stored (the index row is written
           * first, in server time); a card it steered already existed. The minute of slack is clock
           * skew between isolates, never a real card.
           */
          `SELECT c.id FROM work_card c
            WHERE c.state IN ('OPEN', 'IN_PROGRESS', 'BLOCKED')
              AND (c.id IN (SELECT work_card_id FROM inbound_message WHERE r2_key = ?1)
                   OR c.assigned_from_card_id IN (SELECT work_card_id FROM inbound_message WHERE r2_key = ?1))
              AND c.created_at >= (SELECT strftime('%Y-%m-%dT%H:%M:%fZ', julianday(MIN(received_at)) - 60.0 / 86400) FROM inbound_message WHERE r2_key = ?1)`,
        )
          .bind(key)
          .all<{ id: string }>()
      ).results ?? []);
  for (const c of earlier) if (!live.some((l) => l.id === c.id)) live.push(c);
  const superseded: string[] = [];
  for (const c of live) {
    await ctx.env.WP_OS_DB.prepare(
      `UPDATE work_card SET state = 'CANCELLED', next_action = ?2, block_nag_at = NULL, lease_until = NULL,
              description = substr(COALESCE(description, '') || char(10) || '• Superseded: this message was read through the door again from ' || ?3 || ' (21 Sep 2026 door fix); the new card carries the request.', 1, 16000)
        WHERE id = ?1`,
    )
      .bind(c.id, `Superseded by a re-read of the stored message ${key}.`, key)
      .run();
    superseded.push(c.id);
  }
  /*
   * A CARD THE MESSAGE WAS WRONGLY ATTACHED TO GETS ITS BLOCK BACK (9 Oct 2026, rules 2 and 3). A NEW
   * email (not a reply) is never the answer to a block (rule 1b). If the door once recorded this message
   * as the answer to a card that existed before it arrived, that card is not cancelled (#234) — it is put
   * back exactly as it was: BLOCKED on its own question, the recorded "answer" gone, and its reminder
   * clock set again (`restoreBlock`), so the re-read can place the message where it belongs.
   */
  const restored: string[] = [];
  if (!isReply) {
    const attached =
      (
        await ctx.env.WP_OS_DB.prepare(
          `SELECT c.id FROM work_card c
            WHERE c.id IN (SELECT work_card_id FROM inbound_message WHERE r2_key = ?1)
              AND c.created_at < (SELECT MIN(received_at) FROM inbound_message WHERE r2_key = ?1)
              AND c.block_answered_at >= (SELECT strftime('%Y-%m-%dT%H:%M:%fZ', julianday(MIN(received_at)) - 60.0 / 86400) FROM inbound_message WHERE r2_key = ?1)`,
        )
          .bind(key)
          .all<{ id: string }>()
      ).results ?? [];
    for (const c of attached) {
      if (await restoreBlock(ctx.env, c.id, `a new email (${subject.slice(0, 80)}) had been recorded as its answer; a new email never answers a block, and the re-read of ${key} put the block back.`)) restored.push(c.id);
    }
    // The message is no longer that card's: the re-read links it to wherever it now lands.
    if (restored.length) await ctx.env.WP_OS_DB.prepare("UPDATE inbound_message SET work_card_id = NULL WHERE r2_key = ?1").bind(key).run();
  }
  // A superseded card no longer holds the message: the re-read links it to wherever it lands now.
  for (const id of superseded) await ctx.env.WP_OS_DB.prepare("UPDATE inbound_message SET work_card_id = NULL WHERE r2_key = ?1 AND work_card_id = ?2").bind(key, id).run();
  if (msgId) await ctx.env.WP_OS_DB.prepare("DELETE FROM inbound_email_seen WHERE message_id = ?1").bind(msgId).run();
  // Where the message lived before this read (after the links above were cleared): a link written by THIS
  // read is where it landed; an unchanged old link says nothing about this read.
  const linkBefore = (await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM inbound_message WHERE r2_key = ?1").bind(key).first<{ work_card_id: string | null }>())?.work_card_id ?? null;
  const startedAt = new Date().toISOString();
  const { handleInboundEmail, firmMailboxMark } = await import("../effects/inboundEmail");
  const bytes = new TextEncoder().encode(raw);
  // What a non-card handler did with the message (a TLC drafts reply that approved and sent, a packet decision).
  const handledBy: import("../effects/inboundEmail").DoorHandled[] = [];
  const door = () => handleInboundEmail({ from, to: headers.get("to") ?? "os@joinwestpeek.com", headers, raw: new Blob([bytes as BlobPart]).stream(), rawSize: bytes.byteLength }, ctx.env, { receivedTldr, replyOnThread, ...firmMailboxMark(obj), onHandled: (h) => handledBy.push(h) });
  // "wrong_thread" (24 Nov 2026): every partner email this read sends goes under the partner's own email, to both, with an apology.
  if (correction) {
    const { withWrongThreadCorrection } = await import("./mailCorrection");
    await withWrongThreadCorrection(correction, door);
  } else await door();
  // THE NEW CARD, not "the newest card of the kind": created by this read, for this partner.
  const created = (
    await ctx.env.WP_OS_DB.prepare(
      // 7 Oct 2026: a non-reply the door read as DEAL FLOW opens the analyst's card with no requester,
      // and this route then reported it as "a reply that steered" — so the door's own cards count too.
      `SELECT id, kind, owner_id, title FROM work_card
        WHERE created_at >= ?2 AND (lower(requested_by_email) = ?1 OR (?3 = 0 AND created_by LIKE 'system:%'))
        ORDER BY (kind = 'WEB_PROPERTY_CHANGE') DESC, (lower(COALESCE(requested_by_email, '')) = ?1) DESC, created_at DESC`,
    )
      .bind(from, startedAt, isReply ? 1 : 0)
      .all<{ id: string; kind: string | null; owner_id: string | null; title: string }>()
  ).results ?? [];
  const card = created[0] ?? null;
  /*
   * RULE 1a (9 Oct 2026): A SUPERSEDED CARD POINTS AT ITS REPLACEMENT, so a reply to the old card's
   * thread steers the card that carries the request now — never a CANCELLED row.
   */
  /*
   * THE CARD THE MESSAGE NOW LIVES ON IS THE SUCCESSOR (10 Dec 2026, #700). The door opens a card with no kind yet when
   * the first read decides the work later, so the same-kind match found no twin: her "try again" on the superseded
   * Wren card's thread landed on the CANCELLED card and got no answer. The stored message's index row names the card
   * this read put it on; that card carries the request now. The same-kind twin is kept for a read that linked nothing.
   */
  const linkedNow = (await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM inbound_message WHERE r2_key = ?1 AND work_card_id IS NOT NULL ORDER BY received_at DESC LIMIT 1").bind(key)
    .first<{ work_card_id: string }>())?.work_card_id ?? null;
  for (const old of superseded) {
    const oldKind = (await ctx.env.WP_OS_DB.prepare("SELECT kind FROM work_card WHERE id = ?1").bind(old).first<{ kind: string | null }>())?.kind ?? null;
    const twin = created.filter((c) => (c.kind ?? null) === oldKind);
    const successor = created.find((c) => c.id === linkedNow && c.id !== old) ?? (twin.length === 1 ? twin[0]! : null);
    if (successor) await ctx.env.WP_OS_DB.prepare("UPDATE work_card SET merged_into_card_id = ?2 WHERE id = ?1 AND state = 'CANCELLED' AND merged_into_card_id IS NULL").bind(old, successor.id).run();
  }
  /*
   * A RE-READ THAT STEERED (27 Sep 2026). Since the oversize branch runs the same reply check as a
   * small message, a stored reply read again lands on the card it answers and opens nothing — which
   * this route used to report as a 409 "no card". The stored message's index row names the card the
   * door steered (`linkStoredMessage`), and that is the answer.
   */
  const steered = card
    ? null
    : ((await ctx.env.WP_OS_DB.prepare("SELECT work_card_id FROM inbound_message WHERE r2_key = ?1 OR (?2 <> '' AND message_id = ?2) ORDER BY (r2_key = ?1) DESC, received_at DESC LIMIT 1").bind(key, msgId).first<{ work_card_id: string | null }>())?.work_card_id ?? null);
  // …and when the re-read opened nothing but landed on an existing card (a follow-up, a shared file
  // attached to its job), the superseded card points at THAT card (rule 1a).
  if (!card && steered) {
    for (const old of superseded) {
      if (old !== steered) await ctx.env.WP_OS_DB.prepare("UPDATE work_card SET merged_into_card_id = ?2 WHERE id = ?1 AND state = 'CANCELLED' AND merged_into_card_id IS NULL").bind(old, steered).run();
    }
  }
  /*
   * THE QUESTION THE MIS-READ ASKED IS ANSWERED BY THE RE-READ (18 Nov 2026). The door asked Scooter
   * "which job?" about a reply it could not place; replayed through the fixed door, the reply steered
   * its card — and the open question would still have opened a NEW card from the same email 24 hours
   * later (`resolveStaleClarifications`), or rerouted it if he answered. Placed now, so it is closed.
   */
  const placedOn = card?.id ?? steered;
  if (placedOn && msgId) {
    await ctx.env.WP_OS_DB.prepare(
      `UPDATE inbound_clarification SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'CARD', resolved_card_id = ?2, resolved_by = 'reingest'
        WHERE message_id = ?1 AND resolved_at IS NULL`,
    )
      .bind(msgId, placedOn)
      .run();
  }
  await appendEvent(ctx.env, {
    eventType: "inbound_email.reingested",
    actorType: "firm_user",
    actorId: ctx.identity!.id,
    objectType: "inbound_email",
    objectId: key,
    firmScope: "west-peek",
    payload: { message_id: msgId, superseded, restored_blocks: restored, created: created.map((c) => c.id), new_card: card?.id ?? null, new_card_kind: card?.kind ?? null, steered_card: steered, handled_by: handledBy },
  });
  /*
   * A RE-READ THAT LANDED ON AN EXISTING CARD (9 Oct 2026): a reply steering its card, or a new email /
   * shared file the fixed door placed on the open job it belongs to (the Top Barz rules doc). The latter
   * counts only when THIS read wrote the link — never a stale link from the mis-read being corrected.
   */
  if (!card && steered && (isReply || (linkBefore === null && !superseded.includes(steered)))) {
    const target = await ctx.env.WP_OS_DB.prepare("SELECT id, kind, owner_id, title, state FROM work_card WHERE id = ?1").bind(steered).first<{ id: string; kind: string | null; owner_id: string | null; title: string; state: string }>();
    return json({ ok: true, object_key: key, superseded, steered_card: steered, steered_card_state: target?.state ?? null, new_card: null, new_card_kind: null, owner_id: target?.owner_id ?? null, title: target?.title ?? null, detail: isReply ? "the message is a reply: it steered the card it answers and opened no card" : "the message landed on the open card it belongs to and opened no card" });
  }
  /*
   * A RE-READ THAT WAS HANDLED WITHOUT A CARD (24 Oct 2026, learned in production). A replay of her reply to the
   * TLC drafts email approved and sent the drafts, and this route answered 409 "no card" — so the replay script
   * reported a failure for work that was done. A handler that reports success is the answer; 409 is kept for a
   * read that did nothing at all.
   */
  if (!card && handledBy.length) {
    const h = handledBy[handledBy.length - 1]!;
    return json({ ok: true, object_key: key, superseded, new_card: null, new_card_kind: null, handled_by: h.by, handled_ref: h.ref, detail: h.detail });
  }
  if (!card) return json({ ok: false, object_key: key, superseded, detail: "the door produced no card for this partner from this message — see inbound_email events" }, { status: 409 });
  return json({ ok: true, object_key: key, superseded, new_card: card.id, new_card_kind: card.kind, owner_id: card.owner_id, title: card.title });
}


/** Open website jobs on the same repo as this card, with their PR and branch (18 Nov 2026). Never throws. */
/**
 * #510 (19 Nov 2026, wc_c548d043): A JOB THIS BUILD CARRIES IS FOLDED IN. Scooter asked for the GA tags and the
 * privacy pages to ship together with the new Productions site, and to close the older analytics-only update
 * without publishing it. The build merged their branches into this PR, yet each card kept its own preview, its
 * own reminder and its own "approved?" ask. Each card the Mac proved carried (its branch head is in this PR) and
 * that is still one of this repo's open jobs for the same partner is merged into this card through the one merge
 * writer: cancelled, its emails and threads moved here, its queued run abandoned. Nothing is emailed.
 */
export async function foldCarriedJobs(env: Env, card: { id: string; requested_by_email?: string | null }, row: Pick<WebPropertyChangeRow, "target_repo" | "pr_url">, carried: readonly string[]): Promise<string[]> {
  // Only a job on exactly this card's repo(s) is folded: folding a several-repo card into a one-repo card would drop
  // its other repo's part, so a card that only SHARES a repo is named to the builder but never merged here.
  const open = new Map((await otherOpenJobsOnRepo(env, card.id, row.target_repo)).filter((j) => j.target_repo === row.target_repo).map((j) => [j.card_id, j]));
  const mine = (card.requested_by_email ?? "").trim().toLowerCase();
  const { mergeCard, CARRIED_BY_BUILD_ACTOR } = await import("./mergeCards");
  const folded: string[] = [];
  for (const id of [...new Set(carried)]) {
    const job = open.get(id);
    if (!job) continue;
    const by = await env.WP_OS_DB.prepare("SELECT requested_by_email FROM work_card WHERE id = ?1").bind(id).first<{ requested_by_email: string | null }>();
    if (!mine || (by?.requested_by_email ?? "").trim().toLowerCase() !== mine) continue;
    const out = await mergeCard(env, { fromCardId: id, intoCardId: card.id, actor: CARRIED_BY_BUILD_ACTOR, reason: `its branch ${job.branch ?? ""} ships inside ${row.pr_url ?? "this card's PR"}, so it is approved and published with this card, never on its own` });
    if (out.ok) folded.push(id);
  }
  return folded;
}

/**
 * THE OTHER OPEN JOBS THAT SHARE A REPO WITH THIS CARD (#622/#625 not working, 4 Dec 2026). A several-repo job stores
 * its repos as "a + b" and each repo in web_property_change_part, so the old exact `target_repo = ?` never listed
 * Scooter's Network OS card (join-west-peek-main + west-peek-network-os) to the homepage build on join-west-peek-main:
 * the review could not name the card that already carried 8h and 8i, and a duplicate card was filed for each. Every
 * repo of this card is matched against every repo of the others (the row's own, or a part's); a shared repo's part
 * gives the PR and branch for that repo.
 */
export async function otherOpenJobsOnRepo(env: Env, cardId: string, targetRepo: string | null): Promise<Array<{ card_id: string; title: string; pr_url: string | null; branch: string | null; target_repo: string }>> {
  const repos = repoNames(targetRepo);
  if (!repos.length) return [];
  try {
    const rows =
      (
        await env.WP_OS_DB.prepare(
          `SELECT c.id AS card_id, c.title, COALESCE(p.pr_url, w.pr_url) AS pr_url, COALESCE(p.branch, w.branch) AS branch, w.target_repo
             FROM web_property_change w JOIN work_card c ON c.id = w.work_card_id
             LEFT JOIN web_property_change_part p ON p.work_card_id = w.work_card_id AND p.repo IN (SELECT value FROM json_each(?2))
            WHERE (w.target_repo IN (SELECT value FROM json_each(?2)) OR w.target_repo = ?3 OR p.repo IS NOT NULL)
              AND c.id <> ?1 AND c.state NOT IN ('DONE', 'CANCELLED') AND c.merged_into_card_id IS NULL
            ORDER BY c.created_at DESC, p.position`,
        )
          .bind(cardId, JSON.stringify(repos), targetRepo)
          .all<{ card_id: string; title: string; pr_url: string | null; branch: string | null; target_repo: string }>()
      ).results ?? [];
    const seen = new Set<string>();
    return rows.filter((r) => !seen.has(r.card_id) && Boolean(seen.add(r.card_id))).slice(0, 5);
  } catch {
    return [];
  }
}

/** The repos of a card's `target_repo` ("a" or "a + b"). Pure. */
export function repoNames(targetRepo: string | null | undefined): string[] {
  return [...new Set(String(targetRepo ?? "").split("+").map((r) => r.trim()).filter(Boolean))];
}

/**
 * The open card the review named as already carrying an item, by its full id or the short `wc_xxxxxxxx` everyone
 * writes (the RUNBOOK on PR #44 names "card wc_e1d13d5c"); a short id must match exactly one card. Never this card,
 * a finished one or one merged away; a failed read is no card, so the item is filed rather than dropped.
 */
export async function openCardNamed(env: Env, named: string, selfId: string): Promise<{ id: string } | null> {
  if (!/^wc_[A-Za-z0-9-]+$/.test(named)) return null;
  const rows = await env.WP_OS_DB.prepare(
    `SELECT id FROM work_card WHERE (id = ?1 OR substr(id, 1, length(?1) + 1) = ?1 || '-') AND id <> ?2
        AND state NOT IN ('DONE', 'CANCELLED') AND merged_into_card_id IS NULL LIMIT 2`,
  )
    .bind(named, selfId)
    .all<{ id: string }>()
    .then((r) => r.results ?? [], () => []);
  return rows.length === 1 ? rows[0]! : null;
}
