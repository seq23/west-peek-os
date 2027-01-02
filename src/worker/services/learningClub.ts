import { SEND_UNCONFIRMED } from "../../shared/email/sendUnconfirmed";
import { withBrandFooter } from "../../shared/tlc/brandFooter";
import { FOLLOW_UPS_WAIT } from "../../shared/tlc/approvalEmail";
import { HANDS_OFF_SETTING } from "../../shared/tlc/handsOff";
import { recordFloor } from "./floorLog";
import { z } from "zod";
import type { Env } from "../env";
import { appendEvent } from "../events";
import { json, type RouteContext } from "../router";
import { runAi } from "../ai/runAi";
import { actorFromIdentity, authorize, type Actor } from "./authorize";
import { SEARCH_MODEL, servedBySearchLane } from "./liveSearch";
import { blockCard } from "./blocks";
import { cannotDetail, steerFor, type Interpreter } from "./instruction";
import { steeredPrompt } from "../../shared/work/instruction";
import { applyNames, buildNamesPrompt, holdForName, holdUnnamed, NAMES_ASK, namesWanted } from "./tlcNamedPerson";
import { isPilot, pilotHeldBack, PILOT_GUESTS, PILOT_TAKES_SPONSORS, PILOT_WORDS, withPilotLine } from "../../shared/tlc/pilot";
import { checkLink, pageTextOf, urlIsLive, type LinkCheck } from "../effects/urlLiveness";
import { createWorkCardInternal } from "./workCards";
import { sweepIdentity, type SweepCard } from "./workSweep";
import { sendOrPreview } from "./previewApproval";
import { isoWeekOf } from "./jobs";
import { PARTNERS } from "../../shared/registry/partners";
import { personaPrompt } from "../../shared/registry/aiEmployeePersonas";
import { isProviderOutage } from "../../shared/ai/providerFailure";
import { APPROVED_SEND_ENV_KEY, type ApprovedSendMarker, type EmailAttachment } from "../effects/emailTransport";
import { renderHtmlPdf, type PdfRenderer } from "../effects/htmlPdf";
import { renderedPdfProblem } from "../../shared/pdf/renderedPdf";
import { renderBrandPitch, renderInternalOnePager, sponsorOf, type TlcClubView, type TlcInternalView } from "../../shared/tlc/pitch";

const dripRules = async (env: Env, firmScope: string): Promise<Array<{ code: string | null }>> =>
  (await env.WP_OS_DB.prepare("SELECT code FROM tlc_wynn_rule WHERE active = 1 AND firm_scope = ?1").bind(firmScope).all<{ code: string | null }>().catch(() => ({ results: [] as Array<{ code: string | null }> }))).results ?? [];
import { INTAKE_MAILBOX } from "../../shared/intake/emailTriggers";
import { TLC_BRAND_SALES_JOB } from "../../shared/policy/outsideEmail";
import { companyQuiet, dealWords, firstEmailWait, isPlanDeal, planLoaded, WHY_FOLLOW_UP_WAITS, WHY_OLD_PLAN, takeBack, withdrawChangedWords } from "./tlcWords";
import { seatFor } from "./tlcSeatHold";
import { brandYesFloor, WHY_YES_TOO_OLD, yesTooOld } from "./tlcSendGuard";
import { BrandThreadError, followUpThread, type BrandThreading, type ThreadFinder } from "./tlcBrandThread";
import { outsideEmailAllowed } from "./outsideEmail";
import { brandDomain, pickAddress } from "./tlcAddressGuess";
import { approvedDayZeroFor, contactReadOffPage, handleMustPitch, liveMustPitch, ownerContactedBrands, mustPitchToSearch, OWNER_SUPPLIED_SOURCE, queueDeal, type MustPitchFinding } from "./tlcMustPitch";
import { brandKey } from "../../shared/tlc/mustPitch";
import { TLC_BENCH_LOW, TLC_NEW_BRANDS_PER_EVENT_WEEK } from "../../shared/tlc/volume";
import { ACTION_REQUIRED, type ExecEmailInput } from "../../shared/email/execEmail";
import { COMMITTED_STAGES, dayWords, DROPPED_NO_SPONSOR, goNoGoDate, goNoGoOf, goNoGoReached } from "../../shared/tlc/goNoGo";
import { addWorkingDays, type Work } from "../../shared/work/owed";
import {
  BOOKING_PACK_SHAPE,
  BRAND_SEND_SETTING,
  PITCH_APPROVAL_HASH_SETTING,
  partnerChoseStop,
  PITCH_TEMPLATE_APPROVAL_HASH_SETTING,
  APPROVED_WORDS_SETTING,
  pitchApprovalState,
  clubWordsNamePrice,
  type ContentHashes,
  PLAYBOOK_APPROVAL_HASH_SETTING,
  TLC_DECIDER_IDS,
  TLC_OWNER,
  TLC_RECIPIENTS,
  TLC_SIGNATURE,
  TLC_TIERS,
  approvalState,
  brandDisplayName,
  competingCategories,
  creditForQuote,
  isTlcTier,
  seatsOf,
  seatsWords,
  ideaEligibility,
  aiRuleProblems,
  frontierConflict,
  isAiTopic,
  doNotRun,
  switchVerdict,
  isBettingCategory,
  sponsorMixProblems,
  TLC_NO_BETTING_THROUGH,
  type TlcBackup,
  replyLooksLikeNo,
  TLC_BOOKING_HOURS,
  TLC_BOOKING_PACK_DAYS,
  TLC_CITY,
  TLC_DRIP_DAYS,
  TLC_PLAYBOOK,
  TLC_PRE_LAUNCH_PROOF,
  TLC_SEATS,
  BRAND_ROOM_WORDS,
  TLC_SPONSOR_CATEGORIES,
  PLAYBOOK_DOCUMENT_SETTING,
  TLC_ALTERNATIVES,
  TLC_IDEA_ORIGIN_LABEL,
  TLC_TOPIC_CRITERIA,
  TLC_TOPIC_SEEDS,
  TLC_VETO_DAYS,
  bookingPackProblems,
  bookingPackTotals,
  brandSendGate,
  classifyBrandMail,
  dripWindowClosed,
  SPAM_COMPLAINT_WORDS,
  daysUntil,
  decisionEmail,
  defaultEventDate,
  TLC_FIRST_MONTH,
  dripEmail,
  FOLLOW_UPS_OFF,
  approvedDayZeroEmail,
  eventEconomics,
  goAheadCheck,
  invoiceNote,
  isTlcKind,
  monthWords,
  needsSwap,
  nextDripAt,
  TLC_BRANDS_PER_CLUB,
  TLC_BRANDS_PER_SEARCH,
  TLC_SEARCH_MONTHS_AHEAD,
  addMonths,
  monthOf,
  parseDecisionReply,
  quarterOf,
  rollingTopicMonths,
  runOfShowLines,
  EVENT_PHOTO_NOTICE,
  sponsorshipAgreement,
  stageMoveProblem,
  isIdeaOrigin,
  sameTopic,
  topicName,
  topicKey,
  topicsEmail,
  type TlcIdeaOrigin,
  type TlcIdeaStatus,
  type TopicsEmailAlternative,
  ticketVerdict,
  vetoUntil,
  vetoedMonths,
  warmupDailyCap,
  type BookingPack,
  type Citation,
  type DealStage,
  type EventEconomics,
} from "../../shared/tlc/learningClub";
import { clubDateWords, isSigned, spendBudgetUsd } from "../../shared/tlc/sponsorPlan";
import { planMoney, signingRefusalFor } from "./tlcSponsorPlan";
import type { OwnerMailKind } from "../../shared/email/ownerMail";

/**
 * THE LEARNING CLUB, worker half (owner-approved 22 Oct 2026). The rules are in
 * `shared/tlc/learningClub.ts`; this file opens the cards, works them, and keeps the books.
 *
 * WHO DOES WHAT, ON WHAT CLOCK:
 *   tlc_topics       (1st of the month)  → Parker picks topics for the three months ahead, emails
 *                                          both partners the packets; picks PROCEED after 3 days
 *                                          unless either partner replies no.
 *   tlc_trend_story  (1st, quarterly)    → Wynn's trend story, on at least three opened, stored pages.
 *   tlc_brand_batch  (Mondays)           → Wynn finds brands for every future club with a topic, nearest
 *                                          first: open clubs' brands are deals, later clubs' wait on
 *                                          Parker's list.
 *   tlc_daily        (every day)         → booking packs at 6 weeks, swap flags, the go-ahead at
 *                                          21 and 14 days, and the drip (held while the switch is off).
 *   tlc_drip         (every 30 minutes)  → the drip alone, plus the first batch for a club with no brand.
 *
 * WHAT NEVER HAPPENS HERE: a booking, a purchase, a payment out. A brand email that has not passed
 * `brandSendGate` AND an approved `effect.email.send` receipt. A sponsor name or amount written
 * anywhere but these tables.
 */

/**
 * WHERE A BRAND'S REPLY GOES: to Sequoia, who signs every brand email, and to the intake mailbox so
 * the OS still sees it and stops the sequence (a reply that only reached her inbox would let the
 * next email go). The send path cannot send AS her for an employee-filed email (employee mail never
 * uses westpeek.ventures; see shared/registry/employeeMail.ts), so Reply-To carries her instead.
 */
export const BRAND_REPLY_TO: readonly string[] = [TLC_OWNER.email, INTAKE_MAILBOX];

const PARKER = "aie_parker";
/** The six-weeks-out topic swap is off (25 Dec 2026), see runTlcDaily. */
const SWAP_CHECK_ON = false as boolean;
const WYNN = "aie_wynn";
const actorFor = (id: string, firmScope: string): Actor => ({ type: "AI", aiEmployeeId: id, roles: [], firmScopes: [firmScope] });

// ── Rows ────────────────────────────────────────────────────────────────────────────────────────

export interface TlcEventRow {
  /** Set only once a room is booked (migration lockEvent); until then the club has no date. */
  confirmed_date?: string | null;
  id: string;
  month: string;
  event_date: string;
  slot: string;
  topic: string | null;
  angle: string | null;
  status: string;
  veto_until: string | null;
  topic_card_id: string | null;
  vetoed_topics_json: string | null;
  packet_json: string | null;
  sponsor_categories_json: string | null;
  booking_pack_json: string | null;
  booking_pack_at: string | null;
  ticket_url: string | null;
  sponsor_payment_url: string | null;
  committed_costs_usd: number;
  swap_flagged_at: string | null;
  go_checks_json: string | null;
  recap: string | null;
  pitch_token?: string | null;
  seats_min?: number | null;
  seats_max?: number | null;
  sponsor_goal_usd?: number | null;
  backup_json?: string | null;
  switch_deadline?: string | null;
  go_no_go_date?: string | null;
  dropped_at?: string | null;
  dropped_reason?: string | null;
  /** 1: a free pilot club (0331, shared/tlc/pilot.ts): no sponsor target, switch, go/no-go or pitching. */
  pilot?: number | null;
  firm_scope: string;
}

export interface TlcDealRow {
  id: string;
  event_id: string;
  brand: string;
  category: string | null;
  contact_name: string | null;
  contact_email: string;
  contact_source_url: string;
  why_fit: string | null;
  stage: DealStage;
  cash_offer_usd: number | null;
  in_kind_offer: string | null;
  in_kind_value_usd: number | null;
  wants: string | null;
  decision: string | null;
  counter_usd: number | null;
  drip_step: number;
  next_send_at: string | null;
  first_sent_at: string | null;
  last_sent_at?: string | null;
  replied_at: string | null;
  stop_reason: string | null;
  decision_card_id: string | null;
  tier?: string | null;
  yes_at?: string | null;
  /** Her framing for this brand, from her email (0284). */
  owner_angle?: string | null;
  /** Research marks the brand as large enough to fund a whole room (1), or not (0); NULL is unknown (0291). */
  large_brand?: number | null;
  /** A partner-set offer (0297), per-brand series prices and the people on the thread (0298). */
  offer_json?: string | null;
  series_json?: string | null;
  /** The brand's own lines on its one-pager: {build: [...], asks: [...]} (migration 0311). */
  sheet_json?: string | null;
  people_json?: string | null;
  /** Set while the brand's emails are held (NEEDS_NAME, services/tlcNamedPerson.ts). */
  hold_reason?: string | null;
  firm_scope: string;
}

const list = <T>(raw: string | null | undefined): T[] => {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
};

export async function tlcSettings(env: Env): Promise<Record<string, string | null>> {
  const rows = (await env.WP_OS_DB.prepare("SELECT key, value FROM tlc_setting").all<{ key: string; value: string | null }>()).results ?? [];
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

async function eventsFrom(env: Env, sql: string, ...binds: unknown[]): Promise<TlcEventRow[]> {
  return (await env.WP_OS_DB.prepare(sql).bind(...binds).all<TlcEventRow>()).results ?? [];
}

async function dealsFor(env: Env, eventId: string): Promise<TlcDealRow[]> {
  return (await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE event_id = ?1").bind(eventId).all<TlcDealRow>()).results ?? [];
}

/** The club's money, from the books: sponsor cash agreed or better, booked costs, paid tickets. */
export async function economicsFor(env: Env, ev: TlcEventRow): Promise<EventEconomics> {
  const signed = (await dealsFor(env, ev.id)).filter((d) => isSigned(d.stage));
  const cash = signed.reduce((s, d) => s + (d.cash_offer_usd ?? 0), 0);
  const inKind = signed.reduce((s, d) => s + (d.in_kind_value_usd ?? 0), 0);
  return eventEconomics({ sponsorCashUsd: cash, signedSponsors: signed.length, committedCostsUsd: ev.committed_costs_usd ?? 0, budgetUsd: spendBudgetUsd(cash, await planMoney(env)), inKindValueUsd: inKind });
}

/** The month as it would be if its backup took over (for the backup's own documents). */
export function backupRow(ev: TlcEventRow, b: TlcBackup): TlcEventRow {
  return { ...ev, topic: b.topic, angle: b.angle, packet_json: JSON.stringify(b.packet), sponsor_categories_json: JSON.stringify(b.categories), seats_min: b.seats_min ?? ev.seats_min, seats_max: b.seats_max ?? ev.seats_max, backup_json: null };
}

/** The backup club stored on a month, or null. */
export function backupOf(ev: Pick<TlcEventRow, "backup_json">): TlcBackup | null {
  if (!ev.backup_json) return null;
  try { return JSON.parse(ev.backup_json) as TlcBackup; } catch { return null; }
}

/**
 * THE ONE SWITCH (owner, 22 Oct 2026), for every month. Returns what it did, or null when nothing
 * was due. Counts cash yeses (any tier but Product) and whether a Title partner said yes.
 */
export async function applyBackupSwitch(env: Env, ev: TlcEventRow, now: Date, firmScope = "west-peek"): Promise<"SWITCHED" | "KEPT" | null> {
  const backup = backupOf(ev);
  const yes = (await dealsFor(env, ev.id)).filter((d) => !["DECLINED", "STOPPED"].includes(d.stage) && (d.yes_at || ["CALL", "WAITING_ON_OWNERS", "AGREED", "PAID", "DELIVERED"].includes(d.stage)));
  const said = { cashYes: yes.filter((d) => d.tier !== "PRODUCT").length, titleYes: yes.some((d) => d.tier === "TITLE") };
  const verdict = switchVerdict(backup, ev.switch_deadline ?? null, now, said);
  if (!backup || verdict === "NO_BACKUP" || verdict === "NOT_DUE" || verdict === "DONE") return null;
  if (verdict === "KEEP") {
    await env.WP_OS_DB.prepare("UPDATE tlc_event SET backup_json = ?2, updated_at = ?3 WHERE id = ?1").bind(ev.id, JSON.stringify({ ...backup, kept_at: now.toISOString(), said }), now.toISOString()).run();
    return "KEPT";
  }
  const was = ev.topic ?? "";
  await env.WP_OS_DB.prepare(
    "UPDATE tlc_event SET topic = ?2, angle = ?3, packet_json = ?4, sponsor_categories_json = ?5, seats_min = COALESCE(?6, seats_min), seats_max = COALESCE(?7, seats_max), backup_json = ?8, updated_at = ?9 WHERE id = ?1",
  ).bind(ev.id, backup.topic, backup.angle, JSON.stringify(backup.packet), JSON.stringify(backup.categories), backup.seats_min ?? null, backup.seats_max ?? null, JSON.stringify({ ...backup, applied_at: now.toISOString(), switched_from: was, said }), now.toISOString()).run();
  await env.WP_OS_DB.prepare("UPDATE tlc_idea SET status = 'ALTERNATIVE', status_month = NULL, updated_at = ?2 WHERE topic_key = ?1 AND status = 'PICKED'").bind(topicKey(was), now.toISOString()).run();
  await upsertIdea(env, { topic: backup.topic, origin: "BRANDS_SPENDING", suggestedBy: "Backup topic", suggestedAt: now.toISOString(), status: "PICKED", month: ev.month, firmScope });
  const deadline = (ev.switch_deadline ?? "").slice(0, 10);
  // Her own rule made the switch, and the new pitch needs no approval while its template is approved (hands-off mode):
  // nothing is asked of her, so with hands-off mode on she is not emailed; the roundup shows the club's new topic.
  if (await quietForHer(env)) return "SWITCHED";
  await emailOwner(env, {
    kind: "progress",
    employee: "Wynn",
    email: {
      what: `TLC ${monthWords(ev.month)}: switched to the backup`,
      tldr: `${monthWords(ev.month)} switched from ${was} to ${backup.topic}: by ${deadline}, no sponsor had said yes; one is enough to keep the topic.`,
      sections: [
        { label: "What switched", bullets: [`From: ${was}`, `To: ${backup.topic}`, `Same date: ${ev.event_date}`] },
        { label: "Why", bullets: [`Your rule: no sponsor has said yes by the deadline (${deadline}), so the month switches to its backup.`] },
        { label: "What happens next", bullets: ["Wynn starts on the backup slate this week. Its brand pitch needs your approval before any brand sees it."] },
      ],
    },
    objectType: "tlc_event",
    objectId: ev.id,
    cardId: null,
    cardKind: null,
    firmScope,
  });
  return "SWITCHED";
}

// ── Email to the owner (Sequoia only: TLC_RECIPIENTS) ──────────────────────────────────────────

/**
 * Every TLC email to a partner leaves through here, to `TLC_RECIPIENTS` (Sequoia, owner's ruling
 * 22 Oct 2026) and nobody else; the partner-mail door enforces the same list again.
 */
export async function emailOwner(
  env: Env,
  input: { kind: OwnerMailKind; employee: "Parker" | "Wynn"; email: Omit<ExecEmailInput, "employee">; objectType: string; objectId: string; cardId: string | null; cardKind: string | null; firmScope: string; attachments?: readonly EmailAttachment[]; replyOnThread?: string | null; cc?: readonly string[]; to?: readonly string[]; externalEmailApproval?: import("../../shared/email/execEmail").ExternalEmailApprovalSpec | null },
): Promise<string[]> {
  const sent: string[] = [];
  // `to`: a reminder goes only to the partner(s) still to answer (tlcApprovalReminder.ts); the door still decides who may be addressed.
  for (const address of input.to?.length ? input.to : TLC_RECIPIENTS) {
    const out = await sendOrPreview(env, {
      kind: input.kind,
      to: address,
      ...(input.cc?.length ? { cc: input.cc } : {}),
      email: { employee: input.employee, ...input.email },
      objectType: input.objectType,
      objectId: input.objectId,
      workCardId: input.cardId,
      cardKind: input.cardKind,
      firmScope: input.firmScope,
      actorId: input.employee === "Parker" ? PARKER : WYNN,
      // A scheduled duty: nobody ticked "show me first" on it, and saying so is the honest answer.
      cardAsked: null,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(input.replyOnThread ? { replyOnThread: input.replyOnThread } : {}),
      ...(input.externalEmailApproval ? { externalEmailApproval: input.externalEmailApproval } : {}),
    });
    if (out.sent || out.previewed) sent.push(address);
  }
  return sent;
}

// ── Cards the jobs open ─────────────────────────────────────────────────────────────────────────

export async function openCard(
  env: Env,
  input: { title: string; kind: string; owner: string; description: string; nextAction: string; firmScope: string },
): Promise<{ opened: boolean; cardId: string; title: string }> {
  const existing = await env.WP_OS_DB.prepare("SELECT id FROM work_card WHERE title = ?1 AND firm_scope = ?2 AND state != 'CANCELLED' LIMIT 1")
    .bind(input.title, input.firmScope)
    .first<{ id: string }>();
  if (existing) return { opened: false, cardId: existing.id, title: input.title };
  const card = await createWorkCardInternal(env, sweepIdentity(input.firmScope), {
    title: input.title,
    description: input.description,
    owner_type: "AI",
    owner_id: input.owner,
    priority: "NORMAL",
    firm_scope: input.firmScope,
    next_action: input.nextAction,
  });
  await env.WP_OS_DB.prepare("UPDATE work_card SET kind = ?2 WHERE id = ?1").bind(card.id, input.kind).run();
  await appendEvent(env, {
    eventType: "tlc.card_opened",
    actorType: "system",
    actorId: "scheduled_job",
    objectType: "work_card",
    objectId: card.id,
    firmScope: input.firmScope,
    payload: { kind: input.kind, title: input.title },
  });
  return { opened: true, cardId: card.id, title: input.title };
}

/** The clubs Parker holds a topic for: three months ahead, created on first sight. */
export async function ensureRollingEvents(env: Env, now: Date, firmScope = "west-peek"): Promise<string[]> {
  const months = rollingTopicMonths(now);
  for (const m of months) {
    await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO tlc_event (id, month, event_date, firm_scope, pitch_token, go_no_go_date) VALUES (?1, ?2, ?3, ?4, lower(hex(randomblob(16))), ?5)")
      .bind(`tlc_${m}`, m, defaultEventDate(m), firmScope, goNoGoDate(defaultEventDate(m)))
      .run();
  }
  // Every club carries its go/no-go date as data (0282), whoever created the row.
  const missing = (await env.WP_OS_DB.prepare("SELECT id, event_date FROM tlc_event WHERE firm_scope = ?1 AND go_no_go_date IS NULL").bind(firmScope).all<{ id: string; event_date: string }>()).results ?? [];
  for (const r of missing) await env.WP_OS_DB.prepare("UPDATE tlc_event SET go_no_go_date = ?2 WHERE id = ?1 AND go_no_go_date IS NULL").bind(r.id, goNoGoDate(r.event_date)).run();
  return months;
}

/**
 * Months that need Parker: no topic yet, flagged for swap, or a topic already CHOSEN (status PLANNING
 * with a topic but no packet yet — e.g. picks a partner or Parker made outside this card) that still
 * needs its packet, one-sheet and the partners' email. A chosen topic is kept exactly; it is never re-picked.
 */
async function monthsNeedingTopics(env: Env, firmScope: string): Promise<TlcEventRow[]> {
  return eventsFrom(env, "SELECT * FROM tlc_event WHERE firm_scope = ?1 AND (status = 'SWAP_FLAGGED' OR (status = 'PLANNING' AND (topic IS NULL OR packet_json IS NULL))) ORDER BY month", firmScope);
}

/** A topic already chosen for this month, which Parker keeps. Null when the month is his to pick. */
const chosenTopic = (e: TlcEventRow): string | null => (e.status === "PLANNING" && e.topic ? e.topic : null);

export async function openTopicsCard(env: Env, now: Date, firmScope = "west-peek"): Promise<{ opened: boolean; cardId: string | null; title: string; detail: string }> {
  await ensureRollingEvents(env, now, firmScope);
  const need = await monthsNeedingTopics(env, firmScope);
  if (need.length === 0) return { opened: false, cardId: null, title: "", detail: "every club in the next three months already has a topic proposed or agreed" };
  /*
   * ONE TOPICS CARD AT A TIME (22 Oct 2026). Titles name the months, so the title check in `openCard` let a
   * second card open for months a live one already holds. A card that is still open, held, or blocked owns them.
   */
  const live = await env.WP_OS_DB.prepare("SELECT id FROM work_card WHERE kind = 'TLC_TOPICS' AND firm_scope = ?1 AND state NOT IN ('DONE','CANCELLED') LIMIT 1")
    .bind(firmScope)
    .first<{ id: string }>();
  if (live) return { opened: false, cardId: live.id, title: "", detail: `topics card ${live.id} already holds these months` };
  const months = need.map((e) => e.month);
  const out = await openCard(env, {
    title: `Parker: TLC topics for ${months.map(monthWords).join(", ")}`,
    kind: "TLC_TOPICS",
    owner: PARKER,
    description: [
      "THE LEARNING CLUB (TLC). Parker CHOOSES the topic for each month below, writes the Rooms packet for it, names 5–10 sponsor categories, and emails Sequoia.",
      "His picks PROCEED unless either partner replies no within 3 days. Nothing waits on the owners.",
      `Months: ${months.join(", ")}.`,
    ].join("\n"),
    nextAction: "Pick against the four criteria, check every source page, write the packets, email both partners, then wait out the 3-day veto window.",
    firmScope,
  });
  return { ...out, detail: out.opened ? `opened "${out.title}"` : `"${out.title}" is already open` };
}

export async function openBrandBatchCard(env: Env, now: Date, firmScope = "west-peek"): Promise<{ opened: boolean; cardId: string | null; title: string; detail: string }> {
  const clubs = await researchEvents(env, now, firmScope);
  if (clubs.length === 0) {
    return { opened: false, cardId: null, title: "", detail: `no club in the next ${TLC_SEARCH_MONTHS_AHEAD} months has a topic yet, so there is nothing to find brands for this week (named stop: waits for Parker's picks)` };
  }
  const out = await openCard(env, {
    title: `Wynn: TLC brand batch ${isoWeekOf(now)}`,
    kind: "TLC_BRAND_BATCH",
    owner: WYNN,
    description: `This week's new brands for the clubs ahead: ${clubs.map((e) => `${monthWords(e.month)} (${e.topic})`).join("; ")}. A named person shown with their role on a live page, at their own address (never a shared inbox), for each, or the brand is left out.`,
    nextAction: "Search each club, nearest first: brands for an open club are queued for the four-email sequence, brands for a later club go to Parker's list and wait for it to open.",
    firmScope,
  });
  return { ...out, detail: out.opened ? `opened "${out.title}"` : `"${out.title}" is already open` };
}

/**
 * THE LISTED BRANDS WITH NOBODY NAMED GO BACK TO RESEARCH AT ONCE (13 Dec 2026), not on the next Monday: one card a week,
 * names only, and only while some brand has never been looked for. The Monday batch does the same search in its turn.
 */
export const NAMES_CARD_PREFIX = "Wynn: named contacts for the brand list";
async function openNamesCard(env: Env, now: Date, firmScope: string): Promise<string | null> {
  for (const e of await sellableEvents(env, now, firmScope)) {
    const fresh = await env.WP_OS_DB.prepare(`SELECT 1 FROM tlc_prospect p WHERE p.event_id = ?1 AND p.promoted_at IS NULL AND p.dropped_reason IS NULL AND p.name_checked_at IS NULL AND TRIM(COALESCE(p.contact_name, '')) = '' LIMIT 1`).bind(e.id).first();
    if (!fresh) continue;
    const c = await openCard(env, {
      title: `${NAMES_CARD_PREFIX} ${isoWeekOf(now)}`,
      kind: "TLC_BRAND_BATCH",
      owner: WYNN,
      description: "Brands on the list with no named person. Wynn finds who runs partnerships, brand marketing, community or events at each one, with the public page that shows the name and the address. A brand with no one found stays on the list.",
      nextAction: "Search a few brands at a time, check each page shows the person and the address, and put the name on the brand.",
      firmScope,
    });
    return c.opened ? `opened "${c.title}"` : null;
  }
  return null;
}

export async function openTrendStoryCard(env: Env, now: Date, firmScope = "west-peek"): Promise<{ opened: boolean; cardId: string | null; title: string; detail: string }> {
  const quarter = quarterOf(now);
  const have = await env.WP_OS_DB.prepare("SELECT id FROM tlc_story WHERE quarter = ?1").bind(quarter).first<{ id: string }>();
  if (have) return { opened: false, cardId: null, title: "", detail: `the ${quarter} trend story is already written; it refreshes next quarter` };
  const out = await openCard(env, {
    title: `Wynn: TLC trend story ${quarter}`,
    kind: "TLC_TREND_STORY",
    owner: WYNN,
    description: "The story of in-person learning clubs in coastal cities, built from real sources, each stored with the claim it supports. It needs three pages our check opened; a page that would not open to us is marked as not opened. No invented fact. Refreshed every quarter.",
    nextAction: "Search, check each page, store the ones that open, write the story, add it to the Research library.",
    firmScope,
  });
  return { ...out, detail: out.opened ? `opened "${out.title}"` : `"${out.title}" is already open` };
}

/** The clubs Wynn pitches brands for: the open ones (a free pilot too since 16 Dec 2026, shared/tlc/pilot.ts PILOT_TAKES_SPONSORS). */
export async function sellableEvents(env: Env, now: Date, firmScope: string): Promise<TlcEventRow[]> {
  return (await openClubs(env, now, firmScope)).filter((e) => !pilotHeldBack(e)).slice(0, 3);
}

/**
 * THE CLUBS WYNN FINDS BRANDS FOR (owner, 25 Dec 2026: "make sure wynn also finds brands for april and beyond"): every
 * future club with a topic, TLC_SEARCH_MONTHS_AHEAD months out, nearest first, whether or not it is open for selling yet.
 * Finding is not selling: a brand found for a club that is not in sellableEvents goes to Parker's list and nothing is
 * drafted or sent for it until promoteProspects moves it in. A swapped-out or cancelled club is not searched.
 */
export async function researchEvents(env: Env, now: Date, firmScope: string): Promise<TlcEventRow[]> {
  const rows = await eventsFrom(env, "SELECT * FROM tlc_event WHERE firm_scope = ?1 AND status IN ('TOPIC_PROPOSED','PLANNING','TOPIC_READY','GO','ESCALATED') ORDER BY month", firmScope);
  const last = addMonths(monthOf(now), TLC_SEARCH_MONTHS_AHEAD);
  return rows.filter((e) => Boolean((e.topic ?? "").trim()) && e.month <= last && daysUntil(e.event_date, now) > 0 && !pilotHeldBack(e));
}

/** Open clubs, nearest three: a topic past its veto window (or further along) and still in the future. */
export async function openEvents(env: Env, now: Date, firmScope: string): Promise<TlcEventRow[]> {
  return (await openClubs(env, now, firmScope)).slice(0, 3);
}

async function openClubs(env: Env, now: Date, firmScope: string): Promise<TlcEventRow[]> {
  const rows = await eventsFrom(env, "SELECT * FROM tlc_event WHERE firm_scope = ?1 AND status IN ('TOPIC_READY','GO','ESCALATED') ORDER BY month", firmScope);
  return rows.filter((e) => daysUntil(e.event_date, now) > 0);
}

// ── The drip pass, every half hour ──────────────────────────────────────────────────────────────

/**
 * THE DRIP DOES NOT WAIT FOR TOMORROW (owner, 24 Oct 2026: "get them going now today"). Before this the
 * brand emails moved only on the 13:30 UTC daily pass, so a brand queued on Monday got its draft the next
 * day and an email she approved waited up to a day more; and a club ready to sell waited for the next
 * Monday before Wynn looked for a single brand. Every 30 minutes now:
 *   1 · a club that is open for selling and has NO brand at all gets this week's batch card at once
 *       (the first batch never waits for Monday; the Monday batch still adds new brands weekly);
 *   2 · the drip runs: approved emails go, due ones are drafted for her approval, and she is emailed the list.
 */
export async function runDripPass(env: Env, now: Date, firmScope = "west-peek"): Promise<{ batch: string | null; drip: DripResult; notice: string; prospects: import("./tlcVolume").PromoteResult }> {
  const passStartedAt = Date.now();
  const open = await sellableEvents(env, now, firmScope);
  let batch: string | null = null;
  if (open.length > 0) {
    const deals = await env.WP_OS_DB.prepare(`SELECT COUNT(*) AS n FROM tlc_deal WHERE event_id IN (${open.map(() => "?").join(",")})`).bind(...open.map((e) => e.id)).first<{ n: number }>();
    const batchOpen = await env.WP_OS_DB.prepare("SELECT 1 FROM work_card WHERE kind = 'TLC_BRAND_BATCH' AND firm_scope = ?1 AND state NOT IN ('DONE','CANCELLED') LIMIT 1").bind(firmScope).first();
    if ((deals?.n ?? 0) === 0 && !batchOpen) batch = (await openBrandBatchCard(env, now, firmScope)).detail;
    else if (!batchOpen) batch = await openNamesCard(env, now, firmScope);
  }
  const { recomposeBrandNames, recomposeGuestCounts, repairLeakedDrafts } = await import("./tlcDraftNotice");
  // Before the drip, so a draft still waiting for a partner carries the brand's clean name.
  await recomposeBrandNames(env, firmScope);
  // And every undecided draft tells the brand rooms of 25+ guests (owner, 1 Nov 2026) and ends with the mailing address.
  await recomposeGuestCounts(env, firmScope);
  // Samples planned ahead of time are rendered, so the PDF is ready the moment the brand says yes (sends nothing).
  const { renderPlannedSamples } = await import("./tlcSamples");
  const samples = await renderPlannedSamples(env, firmScope).catch((err) => [`the sample pages were not rendered this pass: ${err instanceof Error ? err.message : String(err)}`]);
  // WYNN'S TEN A WEEK (owner, 26 Oct 2026): up to 10 new brands per open club from Parker's list, nearest club
  // first, none for a club that reached its goal. They join the drip here and are drafted on this same pass.
  const { promoteProspects } = await import("./tlcVolume");
  const prospects = await promoteProspects(env, now, firmScope);
  // Her own first emails get their follow-up date (B, 31 Oct 2026) before the drip drafts what is due.
  await armOwnerFollowUps(env, now, firmScope);
  // The budget counts from the start of the pass: the replies, sheets and prospects above spend it too.
  const drip = await runDrip(env, now, firmScope, {}, undefined, { composeBudgetMs: Math.max(0, DRIP_COMPOSE_BUDGET_MS - (Date.now() - passStartedAt)) });
  const repaired = await repairLeakedDrafts(env, now, firmScope);
  // Legacy email-reply approval digests (TLC-*) and their reminders (TLR-*) are retired: pending TLC drafts are
  // reviewed and approved in the #/learning-club Drafts Queue. Monday's roundup asks for no reply and still goes; it
  // was dropped with them on 14 Dec 2026 (#733), so the week of 21 Dec had none.
  const { sendWeeklyRoundup } = await import("./tlcRoundup");
  const roundup = await sendWeeklyRoundup(env, now, firmScope).catch((err) => `roundup failed: ${err instanceof Error ? err.message : String(err)}`);
  const said = [
    roundup.startsWith("not Monday") || roundup.includes("already went") ? "" : roundup,
    "drafts queued in #/learning-club (email-reply digests retired)",
    repaired.startsWith("no draft") ? "" : repaired,
    ...samples.filter((line) => !line.endsWith(": ready")),
  ].filter(Boolean).join("; ");
  return { batch, drip, prospects, notice: said };
}

/*
 * A BRAND SHE EMAILED HERSELF GETS ITS FOLLOW-UP (31 Oct 2026). ElevenLabs' two contacts were entered as sent on 23 Oct
 * from her own mailbox with no next send date, and the drip skipped every owner-contacted brand at every step, so no
 * follow-up would ever be drafted. A deal whose first email went (drip_step ≥ 1), still pitched, no reply, no date and
 * no draft for its next step gets the date the sequence gives it; the drip then drafts it for her approval. A draft she
 * skipped exists (HELD), so it is never re-armed.
 */
export async function armOwnerFollowUps(env: Env, now: Date, firmScope = "west-peek"): Promise<string[]> {
  const mine = await ownerContactedBrands(env, firmScope);
  if (mine.size === 0) return [];
  const rows = (await env.WP_OS_DB.prepare(
    `SELECT d.* FROM tlc_deal d
      WHERE d.firm_scope = ?1 AND d.stage = 'PITCHED' AND d.stop_reason IS NULL AND d.replied_at IS NULL AND d.next_send_at IS NULL AND d.hold_reason IS NULL
        AND d.first_sent_at IS NOT NULL AND d.drip_step >= 1 AND d.drip_step < ?2
        AND NOT EXISTS (SELECT 1 FROM tlc_drip_message m WHERE m.deal_id = d.id AND m.step = d.drip_step)`,
  ).bind(firmScope, TLC_DRIP_DAYS.length).all<TlcDealRow>()).results ?? [];
  const armed: string[] = [];
  for (const d of rows) {
    if (!mine.has(brandKey(d.brand))) continue;
    const at = nextDripAt(d.drip_step, d.first_sent_at ?? null, now, null, d.last_sent_at ?? null);
    if (!at) continue;
    await env.WP_OS_DB.prepare("UPDATE tlc_deal SET next_send_at = ?2, updated_at = ?3 WHERE id = ?1 AND next_send_at IS NULL").bind(d.id, at, now.toISOString()).run();
    armed.push(brandDisplayName(d.brand));
  }
  if (armed.length) await appendEvent(env, { eventType: "tlc.owner_follow_up_armed", actorType: "system", actorId: "tlc_drip", objectType: "tlc_deal", objectId: armed.join(",").slice(0, 200), firmScope, payload: { armed } });
  return armed;
}

// ── The daily pass ──────────────────────────────────────────────────────────────────────────────

export interface DailyResult {
  bookingPacksOpened: string[];
  swapFlagged: string[];
  goChecks: Array<{ month: string; checkpoint: number; verdict: string }>;
  drip: DripResult;
  failures: string[];
  /** Clubs dropped today at their go/no-go date (no sponsor committed in writing). */
  dropped?: string[];
}

/**
 * THE GO / NO-GO RULE (shared/tlc/goNoGo.ts). On or after the club's date, with no deal at AGREED or beyond, the club is
 * DROPPED: CANCELLED with dropped_at and the reason (never deleted), its waiting brand drafts are held so nothing more
 * goes for it, and its topic goes back on the ideas list. Wynn says so in the Monday roundup. Returns true when dropped.
 */
/** The stage a club takes when its topic is ready: SPONSOR_SEARCH, unless it is already further on (or a pilot Wynn does not pitch). */
export const OPEN_FOR_SPONSORS_SQL = PILOT_TAKES_SPONSORS
  ? "CASE WHEN stage IS NULL OR stage = 'IDEA' THEN 'SPONSOR_SEARCH' ELSE stage END"
  : "CASE WHEN COALESCE(pilot, 0) = 1 THEN stage WHEN stage IS NULL OR stage = 'IDEA' THEN 'SPONSOR_SEARCH' ELSE stage END";

/**
 * ROOMS WAIT FOR A SPONSOR (owner, 16 Dec 2026: "we dont need rooms until we have sponsors"; "Pilot waits too").
 * True when a sponsor has committed in writing to this club (a deal at AGREED or beyond, the go/no-go rule's own test).
 */
export async function sponsorCommitted(env: Env, eventId: string): Promise<boolean> {
  return Boolean(await env.WP_OS_DB.prepare(`SELECT 1 FROM tlc_deal WHERE event_id = ?1 AND stage IN (${COMMITTED_STAGES.map((x) => `'${x}'`).join(",")}) LIMIT 1`).bind(eventId).first());
}

export async function applyGoNoGo(env: Env, ev: TlcEventRow, now: Date, firmScope = "west-peek"): Promise<boolean> {
  if (isPilot(ev) || ev.dropped_at || ["DONE", "CANCELLED"].includes(ev.status)) return false;
  // THE DROP RUNS ON THE PLANNED DATE (owner, 25 Dec 2026: "if they a certain date no brands have replied yes and
  // nothing is set up that potential month is dropped and we move forward"). Rooms wait for a sponsor (16 Dec), so a
  // room-confirmed date cannot exist before one signs: waiting for it meant no club was ever dropped. "No date until
  // confirmed" (24 Dec) still governs what brands are told and what is booked; it never holds the go/no-go drop.
  if (!goNoGoReached(ev, now)) return false;
  if (await sponsorCommitted(env, ev.id)) return false;
  const at = now.toISOString();
  await env.WP_OS_DB.prepare("UPDATE tlc_event SET status = 'CANCELLED', stage = 'CANCELLED', locked_at = NULL, dropped_at = ?2, dropped_reason = ?3, updated_at = ?2 WHERE id = ?1 AND dropped_at IS NULL").bind(ev.id, at, DROPPED_NO_SPONSOR).run();
  await finishDrop(env, ev, now, firmScope);
  return true;
}

/** How far back the daily run looks for a drop that stopped part way. */
const UNFINISHED_DROP_DAYS = 30;

/**
 * THE REST OF A DROP. Every step may run twice, and `tlc.club_dropped`, written last, is the finish mark: a club dropped
 * without it is taken up again by the next daily run, so a failure part way never leaves a brand or a draft behind.
 */
async function finishDrop(env: Env, ev: TlcEventRow, now: Date, firmScope: string): Promise<void> {
  const at = now.toISOString();
  await env.WP_OS_DB.prepare("UPDATE tlc_deal SET next_send_at = NULL, updated_at = ?2 WHERE event_id = ?1 AND stage IN ('PROSPECT','PITCHED')").bind(ev.id, at).run();
  // THE BRANDS HEAR NOTHING FROM A DROP (owner, 25 Dec 2026): an email still waiting for a yes loses its card and its
  // request, so nothing naming the dropped month can go later; a brand that moves on gets a fresh first email.
  const unsent = (await env.WP_OS_DB.prepare(
    `SELECT 'drip' AS kind, m.id, m.effect_request_id, m.approval_card_id FROM tlc_drip_message m
       JOIN tlc_deal d ON d.id = m.deal_id WHERE d.event_id = ?1 AND m.state IN ('AWAITING_APPROVAL','FAILED')
     UNION ALL
     SELECT 'pitch', f.deal_id, f.effect_request_id, f.approval_card_id FROM tlc_pitch_followup f
       JOIN tlc_deal d ON d.id = f.deal_id WHERE d.event_id = ?1 AND f.state IN ('AWAITING_APPROVAL','FAILED')`,
  ).bind(ev.id).all<{ kind: "drip" | "pitch"; id: string; effect_request_id: string; approval_card_id: string | null }>()).results ?? [];
  for (const r of unsent) await takeBack(env, r.kind === "drip" ? { drip: r.id } : { pitch: r.id }, r, "the club was dropped at its go/no-go date", now);
  const next = (await sellableEvents(env, now, firmScope)).find((e) => e.id !== ev.id && e.month > ev.month && !goNoGoReached(e, now)) ?? null;
  const { handOverDroppedClub } = await import("./tlcEscalation");
  const handOver = await handOverDroppedClub(env, ev, next, now);
  if (ev.topic) {
    await env.WP_OS_DB.prepare("UPDATE tlc_idea SET status = 'LATER', status_month = NULL, updated_at = ?2 WHERE firm_scope = ?3 AND topic_key = ?1 AND status IN ('PICKED','ALTERNATIVE')").bind(topicKey(ev.topic), at, firmScope).run();
    await upsertIdea(env, { topic: ev.topic, origin: "SUGGESTED_LIST", suggestedBy: `Dropped club, ${monthWords(ev.month)}`, suggestedAt: at, status: "LATER", month: null, firmScope });
  }
  await appendEvent(env, { eventType: "tlc.club_dropped", actorType: "system", actorId: "tlc_daily", objectType: "tlc_event", objectId: ev.id, firmScope, payload: { month: ev.month, topic: ev.topic, go_no_go_date: goNoGoOf(ev), reason: DROPPED_NO_SPONSOR, next_month: next?.month ?? null, ...handOver } });
}

/** Hands-off mode is on: emails that ask nothing of her are not sent (16 Dec 2026). Read fresh each time. */
export async function quietForHer(env: Env): Promise<boolean> {
  const { handsOffOn } = await import("./tlcHandsOff");
  return handsOffOn(env);
}

export async function runTlcDaily(env: Env, now: Date, firmScope = "west-peek"): Promise<DailyResult> {
  const out: DailyResult = { bookingPacksOpened: [], swapFlagged: [], goChecks: [], drip: emptyDrip(), failures: [] };
  const events = await eventsFrom(env, "SELECT * FROM tlc_event WHERE firm_scope = ?1 AND status NOT IN ('DONE','CANCELLED') ORDER BY month", firmScope);
  // Only the go/no-go's own drops: a club a partner cancelled by hand has its own reason and is not finished from here.
  const unfinished = await eventsFrom(env, `SELECT * FROM tlc_event e WHERE e.firm_scope = ?1 AND e.dropped_reason = ?2 AND e.dropped_at >= ?3
      AND NOT EXISTS (SELECT 1 FROM event_record r WHERE r.object_id = e.id AND r.event_type = 'tlc.club_dropped') ORDER BY e.month`,
  firmScope, DROPPED_NO_SPONSOR, new Date(now.getTime() - UNFINISHED_DROP_DAYS * 86_400_000).toISOString());
  for (const ev of unfinished) {
    await finishDrop(env, ev, now, firmScope).catch((err) => out.failures.push(`${ev.month}, finishing its drop: ${err instanceof Error ? err.message : String(err)}`));
  }
  for (const ev of events) {
    try {
      const days = daysUntil(ev.event_date, now);
      if (days <= 0) continue;
      // GO / NO-GO (31 Oct 2026): seven weeks out with no sponsor committed in writing, the club is dropped.
      if (await applyGoNoGo(env, ev, now, firmScope)) { out.dropped = [...(out.dropped ?? []), ev.month]; continue; }
      // Every brand that answered has a card a person can see (25 Dec 2026); one without gets it here.
      const { inConversation, ensureEscalationCard } = await import("./tlcEscalation");
      for (const d of await dealsFor(env, ev.id)) if (inConversation(d)) await ensureEscalationCard(env, d, ev);
      const hasTopic = Boolean(ev.topic) && ["TOPIC_READY", "GO", "ESCALATED"].includes(ev.status);
      // A FREE PILOT (13 Dec 2026) has no sponsor target, so none of the money and topic rules below are for it. It needs
      // one thing: a free room. Parker looks for one, once, and books nothing. Since 16 Dec 2026 that search waits, like
      // every club's rooms, until a sponsor has committed in writing (owner: "Pilot waits too").
      if (isPilot(ev)) {
        if (hasTopic && (await sponsorCommitted(env, ev.id))) {
          const c = await openCard(env, {
            title: `Parker: free room for the pilot, ${monthWords(ev.month)}`,
            kind: "TLC_BOOKING_PACK",
            owner: PARKER,
            description: `Find a free or donated room in ${TLC_CITY} for about ${PILOT_GUESTS} people, ${clubDateWords(ev)}: "${ev.topic}", ${PILOT_WORDS}. List what is free and what is not. Parker books nothing.`,
            nextAction: "Search rooms that are free to use, check each page, and say for each what is free and what is not.",
            firmScope,
          });
          if (c.opened) out.bookingPacksOpened.push(ev.month);
        }
        continue;
      }
      // SIX WEEKS OUT: the booking pack, options only.
      // Rooms wait for a sponsor (owner, 16 Dec 2026: "we dont need rooms until we have sponsors"): go/no-go already drops
      // a club with none at seven weeks, and this says it where the pack is opened, so no path reaches it without one.
      if (hasTopic && !ev.booking_pack_at && days <= TLC_BOOKING_PACK_DAYS && (await sponsorCommitted(env, ev.id))) {
        const c = await openCard(env, {
          title: `Parker: TLC booking pack ${monthWords(ev.month)}`,
          kind: "TLC_BOOKING_PACK",
          owner: PARKER,
          description: `Options for the partners to book and pay for the ${ev.topic} club, ${clubDateWords(ev)}. Parker never books anything.`,
          nextAction: "Search NYC hosts, venues, teachers, food, materials and photographers for a 4-hour club; price each, give a book-by date, total it against the sponsor cash.",
          firmScope,
        });
        if (c.opened) out.bookingPacksOpened.push(ev.month);
      }
      // SIX WEEKS OUT WITH NOBODY INTERESTED: swap the topic. SWITCHED OFF (25 Dec 2026), not deleted: it could only
      // fire 42 days or less before a club, and go/no-go drops a club with no sponsor 49 days out, one line above.
      if (SWAP_CHECK_ON && hasTopic && !ev.swap_flagged_at && needsSwap(days, await dealsFor(env, ev.id))) {
        const vetoed = [...list<string>(ev.vetoed_topics_json), ev.topic!];
        await env.WP_OS_DB.prepare(
          "UPDATE tlc_event SET status = 'SWAP_FLAGGED', swap_flagged_at = ?2, vetoed_topics_json = ?3, updated_at = ?2 WHERE id = ?1",
        ).bind(ev.id, now.toISOString(), JSON.stringify(vetoed)).run();
        out.swapFlagged.push(ev.month);
      }
      // PRIMARY OR BACKUP: on the month's switch deadline, too few yeses hand the month to its backup, and Sequoia is told.
      if (hasTopic) {
        const r = await applyBackupSwitch(env, ev, now, firmScope);
        if (r) out.goChecks.push({ month: ev.month, checkpoint: 0, verdict: r });
      }
      // 21 AND 14 DAYS OUT: go, or escalate to Sequoia.
      if (hasTopic && ev.confirmed_date) {
        const econNow = await economicsFor(env, ev);
        const check = goAheadCheck({ daysOut: days, economics: econNow });
        const done = list<{ checkpoint: number }>(ev.go_checks_json);
        if (check.checkpoint !== null && !done.some((d) => d.checkpoint === check.checkpoint)) {
          const econ = await economicsFor(env, ev);
          await env.WP_OS_DB.prepare("UPDATE tlc_event SET status = ?2, go_checks_json = ?3, updated_at = ?4 WHERE id = ?1")
            .bind(ev.id, check.verdict === "GO" ? "GO" : "ESCALATED", JSON.stringify([...done, { checkpoint: check.checkpoint, verdict: check.verdict, at: now.toISOString(), reasons: check.reasons }]), now.toISOString())
            .run();
          // A go-ahead asks nothing of her: with hands-off mode on only a club short of it (after a sponsor said yes,
          // so hers to decide: add a sponsor, cut cost or move the date) is emailed.
          if (check.verdict !== "GO" || !(await quietForHer(env))) await emailOwner(env, {
            kind: check.verdict === "GO" ? "progress" : "money_decision",
            employee: "Wynn",
            email: {
              what: `${check.verdict === "GO" ? "" : ACTION_REQUIRED}TLC ${monthWords(ev.month)}: ${check.verdict === "GO" ? "go-ahead" : "short of the go-ahead"}, ${check.checkpoint} days out`,
              tldr:
                check.verdict === "GO"
                  ? `The ${ev.topic} club clears the go-ahead ${check.checkpoint} days out: ${econ.signedSponsors} sponsor${econ.signedSponsors === 1 ? "" : "s"} signed and costs inside the budget.`
                  : `The ${ev.topic} club is short ${check.checkpoint} days out. ${check.reasons.join(" ")}`,
              tldrBullets: check.verdict === "GO" ? undefined : ['Reply "add sponsor", "cut cost" or "move date"'],
              sections: [
                { label: "Where it stands", bullets: [`Sponsors signed: ${econ.signedSponsors}`, `Booked costs: $${(ev.committed_costs_usd ?? 0).toLocaleString("en-US")}${econ.budgetUsd === null ? " (no budget is loaded)" : ` of a $${econ.budgetUsd.toLocaleString("en-US")} budget`}`] },
                check.options.length ? { label: "The three ways out", bullets: check.options } : { label: "What happens next", bullets: ["Nothing needed from you. Wynn keeps working the sponsors and the club goes ahead."] },
              ],
            },
            objectType: "tlc_event",
            objectId: ev.id,
            cardId: null,
            cardKind: null,
            firmScope,
          });
          out.goChecks.push({ month: ev.month, checkpoint: check.checkpoint, verdict: check.verdict });
        }
      }
    } catch (err) {
      out.failures.push(`${ev.month}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // A SWAPPED MONTH GOES STRAIGHT BACK TO PARKER.
  if (out.swapFlagged.length) await openTopicsCard(env, now, firmScope);
  // NO DRIP HERE (TLC fix 4): the daily run sent brand email too, outside the drip pass's one-at-a-time claim, so the
  // two could execute the same approved email at once. Brand email goes only on the drip pass (tlc_drip, every 30 minutes).
  return out;
}

// ── The drip ────────────────────────────────────────────────────────────────────────────────────

export interface DripResult {
  due: number;
  held: number;
  awaitingApproval: number;
  sent: number;
  gate: { open: boolean; reasons: string[] };
  /** The approval cards this pass opened (brand, club, card id) — the list she is emailed. */
  newDrafts: Array<{ brand: string; month: string; step: number; cardId: string }>;
  /** Brands whose approved email went on this pass. */
  sentBrands: string[];
  /** Approved emails over today's warm-up allowance: they go on the next pass with room. */
  waitingForAllowance: number;
  /** First pitches held because another brand in the same category for the same club is live (owner, 26 Oct 2026). */
  heldForCategory?: string[];
  /** What Wynn did with brand replies this pass (tlcBrandReply), in words. */
  replies?: string;
  /** Clubs whose agreed sponsor cash reached the goal: no first pitch and no follow-up went for them (26 Oct 2026). */
  goalStopped?: string[];
  /** Brands whose address failed NeverBounce (or bounced before): never written to. */
  addressRefused?: string[];
  /** First emails waiting because NeverBounce could not be asked yet; the next pass asks again. */
  addressWaiting?: number;
  /** Follow-ups not written because the database does not hold their words. */
  followUpsOff?: string[];
  /** Follow-ups not filed because their conversation could not be found in her mailbox (NAMED STOP, nothing sent). */
  threadHeld?: string[];
  /** Emails held by the Dec 14 rules on the real send path (services/tlcSendChecks.ts): stage, pilot or a shared inbox. */
  ruleHeld?: string[];
  /** First emails waiting because their club already has ten brands in play; each goes when a slot frees up. */
  capWaiting?: string[];
  /** Email 1s filed while the samples PDF could not be made yet (never held for it; made again on the next pass). */
  samplesPending?: string[];
  /** Follow-ups approved ahead this pass. Nothing approves one ahead today: each waits for its own yes. */
  followUpsQueued?: number;
  /** Follow-ups that never went: the sequence passed day 14 (owner, 6 Nov 2026). Each has a HELD row saying so and counts in `held`. */
  sequenceEnded?: string[];
  /** Due brands whose club has no topic yet: nothing can be written; they stay due. */
  noTopic?: string[];
  /** Due first emails to brands she contacted herself: Wynn never writes those, so the date is cleared. */
  ownerWrites?: string[];
  /** NAMED STOP [DRIP_DUE_UNACCOUNTED]: due deals that ended the pass with no message row and no named wait (deal ids). */
  unaccounted?: string[];
  /** Brands held this pass: nobody is named, so nothing more goes to them until someone is. */
  heldForName?: string[];
  /** Due brands whose contact's name could not be checked yet; tried again next pass. */
  nameWaiting?: string[];
  /** Deals re-timed to a new sequence, once per change of TLC_DRIP_DAYS. */
  retimed?: string[];
  spamPauseCleared?: string;
  /** What the send-pause notice did this pass (services/tlcSendPause.ts). */
  pause?: string;
  /** Due brands not drafted this pass because its time budget ran out (DRIP_COMPOSE_BUDGET_MS); the next pass drafts them. */
  leftForNextPass?: string[];
  /** The job's work (shared/work/owed.ts): done = sent or put in front of a partner; a held email is owed, not done. */
  work: Work;
}
/** Why a follow-up that came due after the sequence's window never goes (the held_reason on its row). */
export const SEAT_TAKEN_NO_FOLLOW_UP = "that seat is taken, so no more follow-ups go";
export const DRIP_PAST_DAY_14 = "past day 14 of the sequence: no follow-up goes after it";
const emptyDrip = (): DripResult => ({ work: { owed: 0, done: 0 }, due: 0, held: 0, awaitingApproval: 0, sent: 0, gate: { open: false, reasons: [] }, newDrafts: [], sentBrands: [], waitingForAllowance: 0 });

/** Where she approves each brand email. */
export const TLC_APPROVALS_URL = "https://os.joinwestpeek.com/#/approvals";

/**
 * One pass of the brand sequence.
 *
 * GATE CLOSED (the default): each due email is composed and stored HELD with the reasons, and the
 * deal does not advance. That is the named stop — the drip page and the job summary say exactly
 * what is held and why. Nothing is sent.
 *
 * GATE OPEN: each due email (up to the warm-up cap) becomes an `email.send` external-effect request
 * from Wynn plus an approval card. A partner's approval is the receipt; the next pass executes it
 * through the executor, which applies the firm's external-email switch once more.
 */
/**
 * FILE ONE DRAFT FOR HER APPROVAL: an `email.send` request from Wynn and its approval card, with the draft
 * stored against the deal's current step. Used by the drip and by a "change N: …" redraft. Returns the card id.
 * The draft joins the next batched notice email (notice_ref is cleared).
 */
/** The brand-send gate's answer, for a path outside the drip that files a draft (a "change N: …" redraft). */
export async function brandGateFor(env: Env): Promise<{ open: boolean; reasons: string[] }> {
  // Once the plan is loaded the old pitch and playbook approvals gate nothing that can still be sent.
  return brandSendGate(await tlcSettings(env), await tlcOutside(env), await contentHashes(env), new Date(), await planLoaded(env));
}

export async function fileDraft(env: Env, deal: Pick<TlcDealRow, "id" | "brand" | "contact_email" | "drip_step">, mail: { subject: string; text: string }, firmScope = "west-peek", redraftNote: string | null = null, attachments: readonly EmailAttachment[] = [], finder?: ThreadFinder): Promise<string> {
  const wynn = actorFor(WYNN, firmScope);
  // Every brand email ends with the mailing-address footer (owner, 1 Nov 2026): filed, previewed and sent with it.
  mail = { ...mail, text: withBrandFooter(mail.text) };
  let threading: BrandThreading | undefined;
  if (deal.drip_step > 0) {
    // A deal is the sequence boundary. Match the actual destination too: a changed contact must
    // never inherit another person's conversation.
    const previous = await env.WP_OS_DB.prepare(
      `SELECT r.gmail_message_id, r.gmail_thread_id, r.rfc_message_id,
              (SELECT subject FROM tlc_drip_message WHERE deal_id = m.deal_id AND step = 0 AND state = 'SENT') AS original_subject
         FROM tlc_drip_message m
         JOIN tlc_deal d ON d.id = m.deal_id
         LEFT JOIN external_effect_request r ON r.id = m.effect_request_id
        WHERE m.deal_id = ?1 AND m.step < ?2 AND m.state = 'SENT' AND d.firm_scope = ?3
          AND (r.id IS NULL OR lower(trim(r.destination)) = lower(trim(?4)))
        ORDER BY m.step DESC LIMIT 1`,
    ).bind(deal.id, deal.drip_step, firmScope, deal.contact_email).first<{ gmail_message_id: string | null; gmail_thread_id: string | null; rfc_message_id: string | null; original_subject: string | null }>();
    // WYNN NEVER DROPS THE THREAD (owner, 13 Nov 2026; services/tlcBrandThread.ts): a follow-up is a reply on the
    // conversation its first email started. When nothing says where that is, it is not filed and nothing goes out.
    const found = await followUpThread(env, deal.contact_email, previous, finder);
    const original = previous?.original_subject ?? found?.subject ?? null;
    if (!found || !original) {
      await appendEvent(env, {
        eventType: "tlc.drip_thread_not_found", actorType: "ai_employee", actorId: WYNN,
        objectType: "tlc_deal", objectId: deal.id, firmScope,
        payload: { step: deal.drip_step, reason: "no_conversation_to_reply_on" },
      });
      throw new BrandThreadError("this follow-up's first email cannot be found in her mailbox, so there is no conversation to reply on");
    }
    threading = { gmail_thread_id: found.gmail_thread_id, in_reply_to: found.in_reply_to, references: found.references };
    mail = { ...mail, subject: `Re: ${original.replace(/^(?:Re:\s*)+/i, "")}` };
  }
  // A plan brand's card shows its whole email and says that the yes is for this one only.
  const planMail = deal.drip_step === 0 && (await isPlanDeal(env, deal.id));
  const requestId = `eer_${crypto.randomUUID()}`;
  await env.WP_OS_DB.prepare(
    "INSERT INTO external_effect_request (id, effect_type, destination, payload_json, requested_by_type, requested_by_id, outside_job) VALUES (?1, 'email.send', ?2, ?3, 'AI', ?4, ?5)",
  ).bind(requestId, deal.contact_email, JSON.stringify({ subject: mail.subject, text: mail.text, reply_to: BRAND_REPLY_TO, ...threading, ...(attachments.length ? { attachments } : {}) }), WYNN, TLC_BRAND_SALES_JOB).run();
  const { requestApproval } = await import("./approvals");
  const card = await requestApproval(env, wynn, {
    action_key: "effect.email.send",
    object_type: "external_effect_request",
    object_id: requestId,
    title: `Wynn: TLC email ${deal.drip_step + 1} of ${TLC_DRIP_DAYS.length} to ${deal.brand}`,
    summary: planMail ? `${mail.subject}\n\n${mail.text}\n\n(${FOLLOW_UPS_WAIT})`
      : `${mail.subject}\n\n${mail.text}${attachments.length ? `\n\n(Attached: ${attachments.map((a) => a.filename).join(", ")})` : ""}`.slice(0, 1800),
    payload: { deal_id: deal.id, step: deal.drip_step },
    submit: true,
  });
  await env.WP_OS_DB.prepare(
    `INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state, effect_request_id, approval_card_id, redraft_note) VALUES (?1, ?2, ?3, ?4, ?5, 'AWAITING_APPROVAL', ?6, ?7, ?8)
     ON CONFLICT (deal_id, step) DO UPDATE SET state = 'AWAITING_APPROVAL', held_reason = NULL, effect_request_id = excluded.effect_request_id, approval_card_id = excluded.approval_card_id, subject = excluded.subject, body = excluded.body, notice_ref = NULL, redraft_note = excluded.redraft_note`,
  ).bind(`tdm_${crypto.randomUUID()}`, deal.id, deal.drip_step, mail.subject, mail.text, requestId, card.id, redraftNote).run();
  return card.id;
}

/*
 * HER APPROVAL IS WHAT LETS A BRAND EMAIL THROUGH THE OUTSIDE-EMAIL BOUNDARY (24 Oct 2026). The transport refuses
 * any non-partner recipient unless the send carries a marker naming that exact address (`assertPreviewLane`).
 * The drip executed her approved cards WITHOUT one, so every approved brand email would have been refused at the
 * wire, marked FAILED, and silently re-drafted for approval again — found on the first reply-approval test.
 * The marker is her approval card for this one email and this one recipient; nothing else carries it.
 */
export function approvedFor(env: Env, approvalCardId: string, recipient: string, cc: readonly string[] = []): Env {
  const marker: ApprovedSendMarker = { approvalId: approvalCardId, recipient: recipient.trim().toLowerCase(), ...(cc.length ? { cc: cc.map((a) => a.trim().toLowerCase()) } : {}) };
  return { ...env, [APPROVED_SEND_ENV_KEY]: marker } as Env;
}

/** How long a pitched brand that never answered its one follow-up counts as live before its category opens again. */
export const CATEGORY_QUIET_DAYS = 7;

/**
 * THE BRAND THAT HOLDS THIS ONE'S CATEGORY, if any (owner, 26 Oct 2026: two brands in the same category for the same
 * club are never pitched at the same time). Another deal for the same club and category is live while it has not
 * declined or been stopped and has not gone quiet: a reply keeps it live; a brand that got its one follow-up and
 * said nothing for CATEGORY_QUIET_DAYS has gone quiet. A first pitch already queued for approval also holds the
 * category (`sentOnly` counts only brands already written to, for the send step).
 */
export async function categoryRival(env: Env, deal: TlcDealRow, now: Date, sentOnly = false): Promise<string | null> {
  if (!deal.category?.trim()) return null;
  const quietBefore = new Date(now.getTime() - CATEGORY_QUIET_DAYS * 86_400_000).toISOString();
  const row = await env.WP_OS_DB.prepare(
    `SELECT d.brand FROM tlc_deal d
      WHERE d.event_id = ?1 AND d.id != ?2 AND lower(trim(d.category)) = lower(trim(?3)) AND d.firm_scope = ?4
        AND d.stage NOT IN ('DECLINED','STOPPED') AND (d.stop_reason IS NULL OR d.stop_reason = 'REPLIED')
        AND (d.hold_reason IS NULL OR d.stop_reason = 'REPLIED')
        AND (
          d.stop_reason = 'REPLIED' OR d.stage IN ('CALL','WAITING_ON_OWNERS','AGREED','PAID','DELIVERED')
          OR (d.first_sent_at IS NOT NULL AND NOT ((d.drip_step >= ?5 OR (d.drip_step >= 1 AND d.next_send_at IS NULL)) AND d.last_sent_at < ?6))
          OR (?7 = 0 AND EXISTS (SELECT 1 FROM tlc_drip_message m WHERE m.deal_id = d.id AND m.step = 0 AND m.state = 'AWAITING_APPROVAL' AND d.created_at <= ?8))
        )
      ORDER BY d.first_sent_at IS NULL, d.first_sent_at, d.created_at LIMIT 1`,
  ).bind(deal.event_id, deal.id, deal.category, deal.firm_scope, TLC_DRIP_DAYS.length, quietBefore, sentOnly ? 1 : 0, (deal as TlcDealRow & { created_at?: string }).created_at ?? now.toISOString()).first<{ brand: string }>();
  return row?.brand ?? null;
}

/**
 * THE BRAND'S 3-PAGE SAMPLES PDF (owner, 4 Nov 2026). Email 2 (day 12) carries it; email 1 never does. It is made ahead
 * when email 1 is filed, so her weekly email can link it, but email 1 never waits for it. Made once, kept, reused; a PDF
 * that cannot be made holds EMAIL 2 only (the named reason) and the next pass tries again.
 */
export const SAMPLES_NOT_READY = "SAMPLES_PDF_NOT_READY";
async function samplesPdfFor(env: Env, deal: TlcDealRow, ev: TlcEventRow, deps: import("./tlcSamples").SamplesDeps): Promise<{ ok: true; samplesId: string; attachment: EmailAttachment } | { ok: false; why: string }> {
  const { buildSamples, finalizeSamplesPdf } = await import("./tlcSamples");
  const built = await buildSamples(env, deal, ev, {}, deps).catch((err) => ({ ok: false as const, id: "", detail: err instanceof Error ? err.message : String(err) }));
  if (!built.ok) return { ok: false, why: `${SAMPLES_NOT_READY}: the samples could not be built (${built.detail.slice(0, 200)}); held, tried again next pass` };
  try {
    return { ok: true, samplesId: built.row.id, attachment: await finalizeSamplesPdf(env, built.row.id, deps) };
  } catch (err) {
    return { ok: false, why: `${SAMPLES_NOT_READY}: the samples PDF could not be made (${(err instanceof Error ? err.message : String(err)).slice(0, 200)}); held, tried again next pass` };
  }
}

/** The sequence the deals were last timed for; a different TLC_DRIP_DAYS re-times every live sequence once. */
export const DRIP_TIMED_FOR_SETTING = "drip_timed_for_days";

/**
 * A NEW SEQUENCE RE-TIMES THE LIVE ONES (owner, 6 Nov 2026: day 0/12 became day 0/3/7/14). Once per change of
 * TLC_DRIP_DAYS, every deal still in its sequence (pitched, first email gone, no stop, a follow-up left) takes its next
 * date from first_sent_at under the current days: a deal that had finished the old two-email sequence is armed for its
 * third email, and a deal past day 14 gets nothing more. A brand whose out-of-office pushed its date later keeps the
 * later date. Never touches a deal with a draft at its next step that she skipped. Returns the brands re-timed.
 */
export async function retimeDrip(env: Env, now: Date, firmScope = "west-peek"): Promise<string[]> {
  const days = TLC_DRIP_DAYS.join(",");
  const done = await env.WP_OS_DB.prepare("SELECT value FROM tlc_setting WHERE key = ?1").bind(DRIP_TIMED_FOR_SETTING).first<{ value: string | null }>();
  if (done?.value === days) return [];
  const rows = (await env.WP_OS_DB.prepare(
    `SELECT d.* FROM tlc_deal d
      WHERE d.firm_scope = ?1 AND d.stage = 'PITCHED' AND d.stop_reason IS NULL AND d.hold_reason IS NULL AND d.first_sent_at IS NOT NULL
        AND d.drip_step >= 1 AND d.drip_step < ?2
        AND (d.next_send_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM tlc_drip_message m WHERE m.deal_id = d.id AND m.step = d.drip_step))`,
  ).bind(firmScope, TLC_DRIP_DAYS.length).all<TlcDealRow>()).results ?? [];
  const moved: string[] = [];
  for (const d of rows) {
    const ooo = await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_brand_reply WHERE deal_id = ?1 AND intent = 'AUTO_REPLY' AND received_at >= ?2 LIMIT 1").bind(d.id, d.last_sent_at ?? d.first_sent_at).first();
    const at = dripWindowClosed(d.drip_step, d.first_sent_at ?? null, now) ? null : nextDripAt(d.drip_step, d.first_sent_at ?? null, now, null, d.last_sent_at ?? null);
    const next = ooo && d.next_send_at && at && d.next_send_at > at ? d.next_send_at : at;
    if (next === (d.next_send_at ?? null)) continue;
    await env.WP_OS_DB.prepare("UPDATE tlc_deal SET next_send_at = ?2, updated_at = ?3 WHERE id = ?1").bind(d.id, next, now.toISOString()).run();
    moved.push(`${brandDisplayName(d.brand)} → ${next ?? "nothing more (past day 14)"}`);
  }
  await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value, set_by, set_at) VALUES (?1, ?2, 'tlc_drip', ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_by = excluded.set_by, set_at = excluded.set_at")
    .bind(DRIP_TIMED_FOR_SETTING, days, now.toISOString()).run();
  await appendEvent(env, { eventType: "tlc.drip_retimed", actorType: "system", actorId: "tlc_drip", objectType: "tlc_deal", objectId: `days:${days}`, firmScope, payload: { days: TLC_DRIP_DAYS, moved } });
  return moved;
}

/**
 * A DRIP PASS FINISHES INSIDE ONE INVOCATION (6 Nov 2026). The first pass after her "approve" (TLP-GGZPAT) had 15 brands
 * due and built each one's samples with a model call (~1.5 min each, one after another). Fourteen minutes in, the Worker
 * invocation was ended: no summary, the job_run left RUNNING, and steps 3 onward (the pitch emails, her draft notice)
 * never ran that pass. Now drafting stops once this budget is spent; the brands left are named in the summary and drafted
 * on the next pass (the samples already built are kept and reused, so every pass makes progress).
 */
export const DRIP_COMPOSE_BUDGET_MS = 8 * 60_000;
/** The platform ends a cron invocation at 15 minutes of wall time: a run RUNNING longer than this is dead. */
export const DRIP_PASS_WALL_MS = 15 * 60_000;

/**
 * ONE PASS AT A TIME. A run still RUNNING past the platform's wall limit is dead (the invocation was killed), so it is
 * closed now with that reason instead of 30 minutes later; a younger one is alive, and this pass stands down for it.
 */
export async function claimDripPass(env: Env, jobId: string, runId: string, nowMs = Date.now()): Promise<{ ok: true; released: number } | { ok: false; why: string }> {
  const dead = new Date(nowMs - DRIP_PASS_WALL_MS).toISOString();
  const released = await env.WP_OS_DB.prepare(
    `UPDATE job_run SET status = 'FAILED', finished_at = ?3,
            error = 'killed: the pass ran past the 15-minute limit for one run',
            outcome_summary = CASE WHEN outcome_summary = '' THEN 'FAILED: ran past the 15-minute limit' ELSE outcome_summary END
      WHERE job_id = ?1 AND id <> ?2 AND status IN ('QUEUED','RUNNING') AND started_at < ?4`,
  ).bind(jobId, runId, new Date(nowMs).toISOString(), dead).run();
  const live = await env.WP_OS_DB.prepare("SELECT id, started_at FROM job_run WHERE job_id = ?1 AND id <> ?2 AND status IN ('QUEUED','RUNNING') LIMIT 1")
    .bind(jobId, runId).first<{ id: string; started_at: string }>();
  if (live) return { ok: false, why: `NAMED STOP [DRIP_PASS_OVERLAP] the pass started ${live.started_at} is still running; this one stood down and the next pass goes on` };
  return { ok: true, released: released.meta?.changes ?? 0 };
}


export async function runDrip(env: Env, now: Date, firmScope = "west-peek", replyDeps: import("./tlcBrandReply").BrandReplyDeps = {}, angleWriter?: import("./tlcOwnerInstruction").AngleWriter, opts: { composeBudgetMs?: number } = {}): Promise<DripResult> {
  const startedAt = Date.now();
  const composeBudgetMs = opts.composeBudgetMs ?? DRIP_COMPOSE_BUDGET_MS;
  await carryPitchTemplateApproval(env, now).catch(() => false);
  const settings = await tlcSettings(env);
  const outside = await tlcOutside(env);
  const hashes = await contentHashes(env);
  const gate = brandSendGate(settings, outside, hashes, now);
  const planGate = brandSendGate(settings, outside, hashes, now, true);
  const result: DripResult = { ...emptyDrip(), gate };
  const wynn = actorFor(WYNN, firmScope);
  // Once per sequence change: mid-sequence deals take their next date from the current days (owner, 6 Nov 2026).
  result.retimed = await retimeDrip(env, now, firmScope);
  // She turned sending back on after a spam complaint: the pause record goes and its named stop is posted cleared.
  if (planGate.open) {
    const { clearSpamPause } = await import("./tlcSpamPause");
    const cleared = await clearSpamPause(env, firmScope).catch(() => null);
    if (cleared) result.spamPauseCleared = cleared;
  }
  // NEVER PAUSED SILENTLY (services/tlcSendPause.ts): while the words wait for approval she is told, then reminded.
  const { tellSendPause } = await import("./tlcSendPause");
  result.pause = await tellSendPause(env, now, firmScope, gate).catch((err) => `the pause notice could not be sent: ${err instanceof Error ? err.message : String(err)}`);

  // 0 · ONLY A NAMED PERSON IS WRITTEN TO (owner, 13 Dec 2026; services/tlcNamedPerson.ts): a first email or follow-up to
  // an unnamed contact is held now, with why. A name nobody could check yet waits: not drafted, not sent.
  const names = await holdUnnamed(env, now, firmScope, replyDeps.names);
  if (names.held.length) result.heldForName = names.held.map(brandDisplayName);
  result.held += names.held.length;

  const { retireOldFollowUps, withdrawReplacedWords } = await import("./tlcFollowUpWords");
  await retireOldFollowUps(env, firmScope, now);
  await withdrawChangedWords(env, firmScope, now);
  await withdrawReplacedWords(env, firmScope, now);

  // What this pass was asked to do and did not (`work`): `notOwed` was stopped for good, `later` the next pass does.
  let approvedSeen = 0, notOwed = 0, later = 0;

  // 1 · Execute what a partner has approved (gate re-checked: a switch turned off stops it here).
  if (gate.open || planGate.open) {
    const approved = (await env.WP_OS_DB.prepare(
      `SELECT m.id, m.deal_id, m.step, m.effect_request_id, m.approval_card_id, m.subject, m.body, a.decided_at FROM tlc_drip_message m
         JOIN approval_card a ON a.id = m.approval_card_id
         LEFT JOIN tlc_deal d ON d.id = m.deal_id LEFT JOIN tlc_event e ON e.id = d.event_id
        WHERE m.state = 'AWAITING_APPROVAL' AND a.state = 'approved'
        ORDER BY e.month, m.created_at`,
    ).all<{ id: string; deal_id: string; step: number; effect_request_id: string; approval_card_id: string; subject: string; body: string; decided_at: string | null }>()).results ?? [];
    // A yes counts only for the sending state it was given in (24 Dec 2026; services/tlcSendGuard.ts).
    const floor = await brandYesFloor(env, now);
    const { EffectError, executeExternalEffect } = await import("../effects/executor");
    const { dripHoldReason, prospectCapWait } = await import("./tlcSendChecks");
    /*
     * THE WARM-UP CAP IS ON WHAT GOES OUT (24 Oct 2026). She approves a whole batch from one email, so the
     * drafts are composed together and the slow warm-up (5 a day in week one, then 10, 20, 30) is applied
     * here, to the sends. An approved email over today's allowance stays approved and goes on the next pass
     * that has room.
     */
    const firstSent = (await env.WP_OS_DB.prepare("SELECT MIN(sent_at) AS at FROM tlc_drip_message WHERE state = 'SENT'").first<{ at: string | null }>())?.at ?? null;
    const sentToday = (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM tlc_drip_message WHERE state = 'SENT' AND substr(sent_at, 1, 10) = ?1").bind(now.toISOString().slice(0, 10)).first<{ n: number }>())?.n ?? 0;
    let sendRoom = Math.max(0, warmupDailyCap(firstSent, now) - sentToday);
    const { brandStopped, dripAddressCheck, outreachStopped, refuseAddress, stopBrandEverywhere } = await import("./tlcVolume");
    // The nearest club's approved emails go first, so the day's allowance is spent where the date is closest.
    for (const m of approved) {
      approvedSeen += 1;
      const plan = await isPlanDeal(env, m.deal_id);
      if (!(plan ? planGate : gate).open) continue;
      if (names.waiting.has(m.deal_id)) continue;
      const old = floor !== null && yesTooOld(m.decided_at, floor);
      // An old yes is taken back even on a day with no send room: it is owed a new yes, not a place in the queue.
      if (sendRoom <= 0 && !old) { result.waitingForAllowance += 1; later += 1; continue; }
      const deal = await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = ?1").bind(m.deal_id).first<TlcDealRow>();
      // She wrote email 1 herself: Wynn never sends a first email for that brand. Her approved follow-up to her own email goes.
      if (deal && !deal.stop_reason && m.step === 0 && (await ownerContactedBrands(env, firmScope)).has(brandKey(deal.brand))) {
        await env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET state = 'HELD', held_reason = 'Sequoia contacted this brand directly; replies go to her, no drip' WHERE id = ?1").bind(m.id).run();
        notOwed += 1; continue;
      }
      if (deal?.hold_reason && !deal.stop_reason) {
        await holdForName(env, deal, "nobody is named", now);
        continue;
      }
      if (!deal || deal.stop_reason) {
        await env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET state = 'HELD', held_reason = 'the brand answered or was stopped before it went' WHERE id = ?1").bind(m.id).run();
        notOwed += 1; continue;
      }
      // THE DEC 14 RULES, CHECKED AGAIN AT THE SEND (TLC fix 3, 15 Dec 2026; services/tlcSendChecks.ts): the club's stage,
      // the pilot rule and the shared-inbox ban. An approved email the rules refuse is held with why, never sent.
      {
        const club = await env.WP_OS_DB.prepare("SELECT * FROM tlc_event WHERE id = ?1").bind(deal.event_id).first<TlcEventRow & { stage?: string | null }>();
        const rule = club ? dripHoldReason(club, deal, `${m.subject}\n${m.body}`) : "the club no longer exists";
        if (rule) {
          await env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET state = 'HELD', held_reason = ?2 WHERE id = ?1").bind(m.id, rule.slice(0, 300)).run();
          result.ruleHeld = [...(result.ruleHeld ?? []), brandDisplayName(deal.brand)];
          continue;
        }
      }
      // ANYONE AT THIS BRAND ASKED US TO STOP OR SAID NO, for any club: nothing more goes to it (owner, 16 Nov 2026).
      const brandGone = await brandStopped(env, deal.brand, deal.contact_email);
      if (brandGone) {
        await stopBrandEverywhere(env, { brand: deal.brand, emails: [deal.contact_email], reason: brandGone, now });
        await env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET state = 'HELD', held_reason = 'the brand asked us to stop or said no: never emailed again' WHERE id = ?1").bind(m.id).run();
        notOwed += 1; continue;
      }
      // DAY 14, THEN NEVER AGAIN: an approved follow-up that could not go before the sequence's window closed never goes.
      if (dripWindowClosed(m.step, deal.first_sent_at ?? null, now)) {
        await env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET state = 'HELD', held_reason = ?2 WHERE id = ?1").bind(m.id, DRIP_PAST_DAY_14).run();
        await env.WP_OS_DB.prepare("UPDATE tlc_deal SET next_send_at = NULL, updated_at = ?2 WHERE id = ?1").bind(deal.id, now.toISOString()).run();
        result.sequenceEnded = [...(result.sequenceEnded ?? []), brandDisplayName(deal.brand)];
        notOwed += 1; continue;
      }
      // A YES GIVEN WHILE SENDING WAS OFF, OR BEFORE IT RESTARTED, IS ASKED AGAIN (24 Dec 2026): the old card is taken
      // back, the email is held with why, and step 2 files one new card for it.
      if (old) { await takeBack(env, { drip: m.id }, m, WHY_YES_TOO_OLD, now); notOwed += 1; continue; }
      // Approved together with a rival in its category: the first pitch waits (still approved) until that one is done.
      if (m.step === 0 && (await categoryRival(env, deal, now, true))) { later += 1; continue; }
      // THE TEN-BRAND CAP, AGAIN AT THE SEND: drafts filed together all passed it while none had gone; each first email
      // counts the brands already written to now, so an approved eleventh waits (still approved) for a slot.
      // The plan has its own pace (15 new people a week) and holds a company written to in the last 60 days.
      if (m.step === 0 && (plan ? await firstEmailWait(env, deal, now) : await prospectCapWait(env, deal))) { result.waitingForAllowance += 1; later += 1; continue; }
      // THE EVENING IS FULL: its outreach stops; the approved email is held, never sent.
      const club = await env.WP_OS_DB.prepare("SELECT id, month FROM tlc_event WHERE id = ?1").bind(deal.event_id).first<{ id: string; month: string }>();
      if (club && (await outreachStopped(env, club))) {
        await env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET state = 'HELD', held_reason = 'this evening has all the sponsors it takes, so its outreach stopped' WHERE id = ?1").bind(m.id).run();
        result.goalStopped = [...new Set([...(result.goalStopped ?? []), monthWords(club.month)])];
        notOwed += 1; continue;
      }
      // NEVERBOUNCE BEFORE THE FIRST EMAIL, AND NEVER A FOLLOW-UP TO AN ADDRESS THAT BOUNCED.
      // An address she gave herself is hers to use once she approved the email; only a real bounce stops it (0284).
      // The plan takes no address on anyone's word: NeverBounce must pass it (owner's 24 Dec plan).
      const addr = plan
        ? await dripAddressCheck(env, deal.contact_email, m.step, now, false)
        : await dripAddressCheck(env, deal.contact_email, m.step, now, deal.contact_source_url.startsWith(OWNER_SUPPLIED_SOURCE));
      if (!addr.ok && "refused" in addr) {
        await env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET state = 'HELD', held_reason = ?2 WHERE id = ?1").bind(m.id, await refuseAddress(env, deal, addr.refused, now)).run();
        result.addressRefused = [...(result.addressRefused ?? []), brandDisplayName(deal.brand)];
        continue;
      }
      if (!addr.ok && m.step === 0) { result.addressWaiting = (result.addressWaiting ?? 0) + 1; continue; }
      // NO DOUBLE SENDS (TLC fix 4, migration 0336): one pass claims the email before it goes; a second pass that read
      // the same row gets nothing. A claim older than one pass's wall limit was a killed pass's: the email's own record
      // says whether it went, and one that went is recorded as sent, never sent again.
      const claimed = await env.WP_OS_DB.prepare(
        "UPDATE tlc_drip_message SET send_claimed_at = ?2 WHERE id = ?1 AND state = 'AWAITING_APPROVAL' AND (send_claimed_at IS NULL OR send_claimed_at < ?3)",
      ).bind(m.id, now.toISOString(), new Date(now.getTime() - DRIP_PASS_WALL_MS).toISOString()).run();
      if ((claimed.meta?.changes ?? 0) === 0) continue;
      try {
        // The executor refuses a request that already went ("already_executed"): that email is recorded as sent.
        await executeExternalEffect(approvedFor(env, m.approval_card_id, deal.contact_email), wynn, m.effect_request_id, m.approval_card_id)
          .catch((err: unknown) => { if (!(err instanceof EffectError && err.code === "already_executed")) throw err; });
        const first = deal.first_sent_at ?? now.toISOString();
        const step = m.step + 1;
        await env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET state = 'SENT', sent_at = ?2 WHERE id = ?1").bind(m.id, now.toISOString()).run();
        sendRoom -= 1;
        result.sentBrands.push(deal.brand);
        await env.WP_OS_DB.prepare(
          "UPDATE tlc_deal SET stage = CASE WHEN stage = 'PROSPECT' THEN 'PITCHED' ELSE stage END, drip_step = ?2, first_sent_at = ?3, last_sent_at = ?4, next_send_at = ?5, updated_at = ?4 WHERE id = ?1",
        ).bind(deal.id, step, first, now.toISOString(), nextDripAt(step, first, now, null, m.step === 0 ? null : now.toISOString())).run();
        result.sent += 1;
      } catch (err) {
        // A hold (switch, restart date) leaves the approved email waiting; a refusal of the email itself holds it.
        const code = err instanceof EffectError ? err.code : "";
        if (code === "tlc_sending_held" || code === "tlc_yes_too_old") {
          await env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET send_claimed_at = NULL WHERE id = ?1").bind(m.id).run();
          continue;
        }
        // A LOST ANSWER IS PARKED, NEVER REDRAFTED: the due search skips it, so no second card and no second copy.
        // Anything that is not the door's own refusal is as unknown as a lost answer.
        const unknown = !(err instanceof EffectError) || err.unknownOutcome;
        const why = err instanceof Error ? err.message : "failed";
        await env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET state = ?3, held_reason = ?2 WHERE id = ?1").bind(m.id, (unknown ? `${SEND_UNCONFIRMED}: check the Sent mail before anything goes again (${why})` : why).slice(0, 300), unknown || code.startsWith("tlc_") ? "HELD" : "FAILED").run();
      }
    }
  }

  // 1b · A reply whose body the door never read (an oversize message, an early door): after 15 minutes it is a yes.
  // (26 Oct 2026: never "a yes" by default any more. Wynn reads the stored words, or her inbox, and drafts her answer.)
  {
    const { processBrandReplies } = await import("./tlcBrandReply");
    result.replies = await processBrandReplies(env, now, firmScope, replyDeps).catch((err) => `brand replies not read: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 2 · Compose what is due.
  const due = (await env.WP_OS_DB.prepare(
    `SELECT d.* FROM tlc_deal d JOIN tlc_event e ON e.id = d.event_id
      WHERE d.firm_scope = ?1 AND d.stop_reason IS NULL AND d.hold_reason IS NULL AND d.stage IN ('PROSPECT','PITCHED')
        AND d.drip_step < ?2 AND d.next_send_at IS NOT NULL AND d.next_send_at <= ?3
        AND e.status IN ('TOPIC_READY','GO','ESCALATED')
        AND NOT EXISTS (SELECT 1 FROM tlc_drip_message m WHERE m.deal_id = d.id AND m.step = d.drip_step AND m.state = 'AWAITING_APPROVAL')
        AND NOT EXISTS (SELECT 1 FROM tlc_drip_message m WHERE m.deal_id = d.id AND m.step = d.drip_step AND m.state = 'HELD' AND m.held_reason LIKE 'KILLED:%')
        AND NOT EXISTS (SELECT 1 FROM tlc_drip_message m WHERE m.deal_id = d.id AND m.step = d.drip_step AND m.state = 'HELD' AND m.held_reason LIKE '${SEND_UNCONFIRMED}%')
      ORDER BY e.month, d.next_send_at`,
  ).bind(firmScope, TLC_DRIP_DAYS.length, now.toISOString()).all<TlcDealRow>()).results ?? [];
  result.due = due.length;
  // Due deals whose outcome this pass is a named wait with no message row (the summary names each bucket).
  const waiting = new Set<string>();

  const volume = await import("./tlcVolume");
  for (const deal of due) {
    if (names.waiting.has(deal.id)) { result.nameWaiting = [...(result.nameWaiting ?? []), brandDisplayName(deal.brand)]; waiting.add(deal.id); continue; }
    if (Date.now() - startedAt >= composeBudgetMs) {
      result.leftForNextPass = [...(result.leftForNextPass ?? []), brandDisplayName(deal.brand)];
      waiting.add(deal.id);
      later += 1; continue;
    }
    // DAY 14, THEN NEVER AGAIN (owner, 6 Nov 2026): a follow-up whose window closed is never drafted; the sequence ends.
    // A SEAT SOMEONE ELSE TOOK ends it too: no follow-up chases a brand for a place that is gone.
    const seatGone = deal.drip_step > 0 && (await isPlanDeal(env, deal.id)) && (await seatFor(env, deal.id)) === "TAKEN";
    if (seatGone || dripWindowClosed(deal.drip_step, deal.first_sent_at ?? null, now)) {
      // A DUE FOLLOW-UP NEVER VANISHES (13 Nov 2026): the first one that came due past day 14 lost its date and left
      // no record ("1 due, 0 sent, 0 awaiting approval, 0 HELD"). The HELD row says why it never went, and the date
      // is cleared only once that row exists (it also stops armOwnerFollowUps and retimeDrip arming it again).
      await env.WP_OS_DB.prepare(
        `INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state, held_reason) VALUES (?1, ?2, ?3, ?4, '', 'HELD', ?5)
         ON CONFLICT (deal_id, step) DO UPDATE SET held_reason = excluded.held_reason WHERE tlc_drip_message.state IN ('HELD','FAILED')`,
      ).bind(`tdm_${crypto.randomUUID()}`, deal.id, deal.drip_step, `Email ${deal.drip_step + 1} of ${TLC_DRIP_DAYS.length}: not written`, seatGone ? SEAT_TAKEN_NO_FOLLOW_UP : DRIP_PAST_DAY_14).run();
      await env.WP_OS_DB.prepare("UPDATE tlc_deal SET next_send_at = NULL, updated_at = ?2 WHERE id = ?1").bind(deal.id, now.toISOString()).run();
      result.held += 1;
      result.sequenceEnded = [...(result.sequenceEnded ?? []), brandDisplayName(deal.brand)];
      notOwed += 1; continue;
    }
    // A brand that asked us to stop or said no, from any address and for any club, is never drafted to again.
    const brandGone = await volume.brandStopped(env, deal.brand, deal.contact_email);
    if (brandGone) {
      await volume.stopBrandEverywhere(env, { brand: deal.brand, emails: [deal.contact_email], reason: brandGone, now });
      waiting.add(deal.id);
      notOwed += 1; continue;
    }
    const ev = await env.WP_OS_DB.prepare("SELECT * FROM tlc_event WHERE id = ?1").bind(deal.event_id).first<TlcEventRow>();
    if (!ev?.topic) {
      result.noTopic = [...(result.noTopic ?? []), brandDisplayName(deal.brand)];
      waiting.add(deal.id);
      continue;
    }
    // THE CLUB REACHED ITS GOAL (26 Oct 2026): no new pitch and no follow-up for it; a brand already talking to us goes on by reply.
    if (await volume.outreachStopped(env, ev)) {
      result.goalStopped = [...new Set([...(result.goalStopped ?? []), monthWords(ev.month)])];
      waiting.add(deal.id);
      notOwed += 1; continue;
    }
    // SHE CONTACTED THIS BRAND HERSELF: Wynn never writes the first email. Once hers went (first_sent_at), its one
    // follow-up IS drafted, for her approval like every other (31 Oct 2026: ElevenLabs had none and never would).
    if ((await ownerContactedBrands(env, firmScope)).has(brandKey(deal.brand)) && !(deal.drip_step > 0 && deal.first_sent_at)) {
      await env.WP_OS_DB.prepare("UPDATE tlc_deal SET next_send_at = NULL, updated_at = ?2 WHERE id = ?1").bind(deal.id, now.toISOString()).run();
      result.ownerWrites = [...(result.ownerWrites ?? []), brandDisplayName(deal.brand)];
      waiting.add(deal.id);
      notOwed += 1; continue;
    }
    // ONE BRAND PER CATEGORY AT A TIME (owner, 26 Oct 2026): a second brand in the same category for the same club
    // is not pitched while the first is live; it waits until the first declines or goes quiet after its follow-up.
    if (deal.drip_step === 0) {
      const first = await categoryRival(env, deal, now);
      if (first) {
        await env.WP_OS_DB.prepare("UPDATE tlc_deal SET next_send_at = ?2, updated_at = ?3 WHERE id = ?1").bind(deal.id, new Date(now.getTime() + 86_400_000).toISOString(), now.toISOString()).run();
        result.heldForCategory = [...(result.heldForCategory ?? []), `${brandDisplayName(deal.brand)} (after ${brandDisplayName(first)})`];
        waiting.add(deal.id);
        later += 1; continue;
      }
    }
    // Email 1 uses her approved text word for word when she approved one for this brand and club (0266).
    // A brand of the 2027 plan is written to only in its stored words (services/tlcWords.ts).
    const plan = await isPlanDeal(env, deal.id);
    // Only email 1 of the plan is written here. A follow-up is never drafted or approved with it: it waits for Wren.
    if (plan && deal.drip_step > 0) {
      await env.WP_OS_DB.prepare(
        `INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state, held_reason) VALUES (?1, ?2, ?3, ?4, '', 'HELD', ?5)
         ON CONFLICT (deal_id, step) DO UPDATE SET held_reason = excluded.held_reason WHERE tlc_drip_message.state IN ('HELD','FAILED')`,
      ).bind(`tdm_${crypto.randomUUID()}`, deal.id, deal.drip_step, `follow-up ${deal.drip_step} to ${brandDisplayName(deal.brand)}`, WHY_FOLLOW_UP_WAITS).run();
      result.held += 1;
      notOwed += 1; continue;
    }
    const words = plan ? await dealWords(env, deal.id) : null;
    const oldPlan = !plan && await planLoaded(env);
    if (oldPlan || (plan && !words)) {
      await env.WP_OS_DB.prepare(
        `INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state, held_reason) VALUES (?1, ?2, ?3, ?4, '', 'HELD', ?5)
         ON CONFLICT (deal_id, step) DO UPDATE SET held_reason = excluded.held_reason WHERE tlc_drip_message.state IN ('HELD','FAILED')`,
      ).bind(`tdm_${crypto.randomUUID()}`, deal.id, deal.drip_step, `email ${deal.drip_step + 1} to ${brandDisplayName(deal.brand)}`, oldPlan ? WHY_OLD_PLAN : "the approved words for this brand are not all loaded").run();
      result.held += 1;
      continue;
    }
    const approvedFirst = deal.drip_step === 0 && !plan ? await approvedDayZeroFor(env, deal.brand, ev.month, ev.topic, firmScope) : null;
    // What holds this brand's email before it is written: its company was written to lately.
    const quiet = plan ? await companyQuiet(env, deal, now) : null;
    if (quiet) {
      await env.WP_OS_DB.prepare(
        `INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state, held_reason) VALUES (?1, ?2, ?3, ?4, '', 'HELD', ?5)
         ON CONFLICT (deal_id, step) DO UPDATE SET held_reason = excluded.held_reason WHERE tlc_drip_message.state IN ('HELD','FAILED')`,
      ).bind(`tdm_${crypto.randomUUID()}`, deal.id, deal.drip_step, `email ${deal.drip_step + 1} to ${brandDisplayName(deal.brand)}`, quiet).run();
      result.held += 1;
      continue;
    }
    // FOLLOW-UPS ARE OFF outside the plan: a brand whose next step is one is held with why, and nothing is written.
    if (deal.drip_step > 0 && !plan) {
      await env.WP_OS_DB.prepare(
        `INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state, held_reason) VALUES (?1, ?2, ?3, ?4, '', 'HELD', ?5)
         ON CONFLICT (deal_id, step) DO UPDATE SET held_reason = excluded.held_reason WHERE tlc_drip_message.state IN ('HELD','FAILED')`,
      ).bind(`tdm_${crypto.randomUUID()}`, deal.id, deal.drip_step, `follow-up ${deal.drip_step} to ${brandDisplayName(deal.brand)}`, FOLLOW_UPS_OFF).run();
      result.held += 1;
      result.followUpsOff = [...(result.followUpsOff ?? []), brandDisplayName(deal.brand)];
      notOwed += 1; continue;
    }
    const mail: { subject: string; text: string } = words ? { subject: words.subject, text: words.text }
      :approvedFirst ? approvedDayZeroEmail(approvedFirst, deal.contact_name) : dripEmail({ step: deal.drip_step, brand: deal.brand, contactName: deal.contact_name, topic: ev.topic, month: ev.month, eventDate: ev.event_date, seats: seatsOf(ev), series: sponsorOf(deal, await dripRules(env, firmScope)).series });
    const holdOnGate = async (reasons: string[]) => {
      await env.WP_OS_DB.prepare(
        `INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state, held_reason) VALUES (?1, ?2, ?3, ?4, ?5, 'HELD', ?6)
         ON CONFLICT (deal_id, step) DO UPDATE SET subject = excluded.subject, body = excluded.body, held_reason = excluded.held_reason
         WHERE tlc_drip_message.state IN ('HELD','FAILED')`,
      ).bind(`tdm_${crypto.randomUUID()}`, deal.id, deal.drip_step, mail.subject, mail.text, reasons.join("; ")).run();
      result.held += 1;
    };
    // The plan's gate differs in one thing only: it does not wait on the old pitch page and playbook approvals.
    if (plan) {
      if (!planGate.open) { await holdOnGate(planGate.reasons); continue; }
    } else if (!gate.open) {
      await holdOnGate(gate.reasons);
      continue;
    }
    // NEVERBOUNCE BEFORE THE FIRST EMAIL: an address that fails is never drafted to; one not yet checkable waits.
    // An address SHE gave (owner-supplied) is hers to use (owner, 31 Oct 2026): NeverBounce still runs and its answer is
    // shown on her approval email, but only a real bounce stops it.
    const ownerGave = !plan && deal.contact_source_url.startsWith(OWNER_SUPPLIED_SOURCE);
    const addr = await volume.dripAddressCheck(env, deal.contact_email, deal.drip_step, now, ownerGave);
    if (!addr.ok) {
      if ("refused" in addr) {
        await volume.refuseAddress(env, deal, addr.refused, now);
        result.addressRefused = [...(result.addressRefused ?? []), brandDisplayName(deal.brand)];
      } else result.addressWaiting = (result.addressWaiting ?? 0) + 1;
      waiting.add(deal.id);
      continue;
    }
    // Email 1 to her angle, when she gave one (0284), unless she approved her own first email for this brand.
    let toFile = mail;
    if (deal.drip_step === 0 && !approvedFirst && !plan && deal.owner_angle) {
      const { ownerAngleMail } = await import("./tlcOwnerInstruction");
      const m = await ownerAngleMail(env, { brand: deal.brand, contact_name: deal.contact_name, owner_angle: deal.owner_angle }, { month: ev.month, topic: ev.topic }, angleWriter);
      toFile = { subject: m.subject, text: m.text };
    }
    // The pilot sentence belongs to email 1; the follow-ups ask for a sponsorship fee.
    if (deal.drip_step === 0 && !plan) toFile = { ...toFile, text: withPilotLine(toFile.text, ev) };
    // THE DEC 14 RULES WHERE THE DRAFT IS WRITTEN (TLC fix 3, 15 Dec 2026; services/tlcSendChecks.ts). A club still at
    // IDEA, a free pilot, a pitch naming a day while the club looks for sponsors, or a shared inbox: held, with why.
    {
      const { dripHoldReason, prospectCapWait } = await import("./tlcSendChecks");
      const rule = dripHoldReason(ev, deal, `${toFile.subject}\n${toFile.text}`);
      if (rule) {
        await env.WP_OS_DB.prepare(
          `INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state, held_reason) VALUES (?1, ?2, ?3, ?4, ?5, 'HELD', ?6)
           ON CONFLICT (deal_id, step) DO UPDATE SET subject = excluded.subject, body = excluded.body, held_reason = excluded.held_reason
           WHERE tlc_drip_message.state IN ('HELD','FAILED')`,
        ).bind(`tdm_${crypto.randomUUID()}`, deal.id, deal.drip_step, toFile.subject, toFile.text, rule.slice(0, 300)).run();
        result.held += 1;
        result.ruleHeld = [...(result.ruleHeld ?? []), brandDisplayName(deal.brand)];
        continue;
      }
      // TEN BRANDS IN PLAY PER CLUB AT MOST: an eleventh first email waits for a slot; it is not dropped.
      const capped = deal.drip_step === 0 && !plan ? await prospectCapWait(env, deal) : null;
      if (capped) {
        result.capWaiting = [...(result.capWaiting ?? []), brandDisplayName(deal.brand)];
        waiting.add(deal.id);
        later += 1; continue;
      }
    }
    // No email in the sequence carries the samples PDF (owner, 24 Dec 2026). It is made ahead when email 1 is written,
    // so her approval email can link it and it is ready when a brand answers.
    if (deal.drip_step === 0 && !(await samplesPdfFor(env, deal, ev, replyDeps.samples ?? {})).ok) {
      result.samplesPending = [...(result.samplesPending ?? []), brandDisplayName(deal.brand)];
    }
    let cardId: string;
    try {
      cardId = await fileDraft(env, deal, toFile, firmScope, null, [], replyDeps.thread);
    } catch (err) {
      if (!(err instanceof BrandThreadError)) throw err;
      // The follow-up is HELD with the named stop (the drip page and the job summary show it); tried again each pass.
      await env.WP_OS_DB.prepare(
        `INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state, held_reason) VALUES (?1, ?2, ?3, ?4, ?5, 'HELD', ?6)
         ON CONFLICT (deal_id, step) DO UPDATE SET subject = excluded.subject, body = excluded.body, held_reason = excluded.held_reason
         WHERE tlc_drip_message.state IN ('HELD','FAILED')`,
      ).bind(`tdm_${crypto.randomUUID()}`, deal.id, deal.drip_step, toFile.subject, toFile.text, err.message.slice(0, 300)).run();
      result.held += 1;
      result.threadHeld = [...(result.threadHeld ?? []), brandDisplayName(deal.brand)];
      continue;
    }
    // A first email always waits for her in the Drafts Queue: no policy decides it, hands-off mode included, and a
    // yes to email 1 approves no follow-up.
    result.awaitingApproval += 1;
    result.newDrafts.push({ brand: deal.brand, month: ev.month, step: deal.drip_step, cardId });
  }
  // EVERY DUE DEAL ENDS IN ONE VISIBLE OUTCOME (Rule 0): a message row at its step (a draft, a queued follow-up, or
  // HELD with its reason) or one of the named waits above. Read back from the table, not from this loop's counters.
  const lost: string[] = [];
  for (const deal of due) {
    if (waiting.has(deal.id)) continue;
    if (!(await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_drip_message WHERE deal_id = ?1 AND step = ?2").bind(deal.id, deal.drip_step).first())) lost.push(deal.id);
  }
  if (lost.length) {
    result.unaccounted = lost;
    await appendEvent(env, { eventType: "tlc.drip_due_unaccounted", actorType: "system", actorId: "tlc_drip", objectType: "tlc_deal", objectId: lost.join(",").slice(0, 200), firmScope, payload: { deals: lost } });
  }

  // Everything sent so far is the sequence's own; the pitch emails below count on their own rows.
  const sequenceSent = result.sent;
  const sequenceDrafted = result.newDrafts.length;

  // 3 · The pitch emails to brands that said yes: execute the approved ones, file the held ones.
  if (gate.open) {
    const { EffectError, executeExternalEffect } = await import("../effects/executor");
    const approvedPitch = (await env.WP_OS_DB.prepare(
      "SELECT f.deal_id, f.effect_request_id, f.approval_card_id, d.contact_email, a.decided_at FROM tlc_pitch_followup f JOIN approval_card a ON a.id = f.approval_card_id JOIN tlc_deal d ON d.id = f.deal_id WHERE f.state = 'AWAITING_APPROVAL' AND a.state = 'approved'",
    ).all<{ deal_id: string; effect_request_id: string; approval_card_id: string; contact_email: string; decided_at: string | null }>()).results ?? [];
    const pitchFloor = await brandYesFloor(env, now);
    for (const f of approvedPitch) {
      // The same rule as the sequence: an old yes is taken back here, and the loop below files a new card.
      if (pitchFloor !== null && yesTooOld(f.decided_at, pitchFloor)) { await takeBack(env, { pitch: f.deal_id }, f, WHY_YES_TOO_OLD, now); continue; }
      try {
        await executeExternalEffect(approvedFor(env, f.approval_card_id, f.contact_email), wynn, f.effect_request_id, f.approval_card_id)
          .catch((err: unknown) => { if (!(err instanceof EffectError && err.code === "already_executed")) throw err; });
        await env.WP_OS_DB.prepare("UPDATE tlc_pitch_followup SET state = 'SENT', sent_at = ?2 WHERE deal_id = ?1").bind(f.deal_id, now.toISOString()).run();
        await env.WP_OS_DB.prepare("UPDATE tlc_deal SET yes_at = COALESCE(yes_at, ?2), updated_at = ?2 WHERE id = ?1").bind(f.deal_id, now.toISOString()).run();
        result.sent += 1;
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === "tlc_sending_held" || code === "tlc_yes_too_old") continue;
        const why = err instanceof Error ? err.message : "failed";
        const unknown = !(err instanceof EffectError) || err.unknownOutcome;
        await env.WP_OS_DB.prepare("UPDATE tlc_pitch_followup SET state = 'FAILED', held_reason = ?2 WHERE deal_id = ?1").bind(f.deal_id, (unknown ? `${SEND_UNCONFIRMED}: check the Sent mail before anything goes again (${why})` : why).slice(0, 300)).run();
      }
    }
    const heldPitch = (await env.WP_OS_DB.prepare("SELECT f.*, d.contact_email, d.brand, d.event_id FROM tlc_pitch_followup f JOIN tlc_deal d ON d.id = f.deal_id WHERE f.state = 'HELD' AND d.stop_reason = 'REPLIED'").all<{ deal_id: string; subject: string; body: string; contact_email: string; brand: string; event_id: string }>()).results ?? [];
    // The old "you said yes" pitch is the old plan's, for every brand, once the 2027 words are in.
    const pitchRetired = await planLoaded(env);
    for (const held of heldPitch) {
      if (pitchRetired) {
        await env.WP_OS_DB.prepare("UPDATE tlc_pitch_followup SET held_reason = ?2 WHERE deal_id = ?1").bind(held.deal_id, "written before the 2027 plan, so it does not go; the plan's reply answers replace it").run();
        continue;
      }
      const f = { ...held, body: withBrandFooter(held.body) };
      const ev = await env.WP_OS_DB.prepare("SELECT * FROM tlc_event WHERE id = ?1").bind(f.event_id).first<TlcEventRow>();
      if (!ev?.topic || ev.dropped_at) continue; // A dropped club's follow-up never comes back for a yes.
      const attachments = await renderPdfFor(env, clubViewOf(ev, (await planMoney(env)).priceUsd), ev.topic);
      const requestId = `eer_${crypto.randomUUID()}`;
      await env.WP_OS_DB.prepare(
        "INSERT INTO external_effect_request (id, effect_type, destination, payload_json, requested_by_type, requested_by_id, outside_job) VALUES (?1, 'email.send', ?2, ?3, 'AI', ?4, ?5)",
      ).bind(requestId, f.contact_email, JSON.stringify({ subject: f.subject, text: f.body, reply_to: BRAND_REPLY_TO, attachments }), WYNN, TLC_BRAND_SALES_JOB).run();
      const { requestApproval } = await import("./approvals");
      const card = await requestApproval(env, wynn, {
        action_key: "effect.email.send",
        object_type: "external_effect_request",
        object_id: requestId,
        title: `Wynn: TLC pitch to ${f.brand}, who said yes`,
        summary: `${f.subject}\n\n${f.body}${attachments.length ? "\n\n(The brand pitch PDF is attached.)" : "\n\n(The PDF could not be rendered; the link carries the pitch.)"}`.slice(0, 1800),
        payload: { deal_id: f.deal_id, pitch: true },
        submit: true,
      });
      await env.WP_OS_DB.prepare("UPDATE tlc_pitch_followup SET state = 'AWAITING_APPROVAL', held_reason = NULL, effect_request_id = ?2, approval_card_id = ?3, body = ?4 WHERE deal_id = ?1").bind(f.deal_id, requestId, card.id, f.body).run();
      result.awaitingApproval += 1;
    }
  }
  result.work = await dripWork(env, now, firmScope, {
    settings, gateOpen: gate.open, sent: result.sent, filed: result.awaitingApproval, unaccounted: result.unaccounted?.length ?? 0, later,
    // Due, approved or just held for a name, and neither sent, filed, stopped for good nor left for the next pass.
    sequence: result.due + approvedSeen + names.held.length - sequenceDrafted - sequenceSent - notOwed - later,
  });
  return result;
}

/**
 * WHAT THE PASS OWED AND DID (owner, 24 Dec 2026: held emails counted as done, so six held and none sent read 6 of 6).
 * Done is an email really sent or put in front of a partner. A held one is owed and not done. A stop a partner chose
 * reads as off, unless a due email went unaccounted for.
 */
async function dripWork(env: Env, now: Date, firmScope: string, pass: {
  settings: Record<string, string | null>; gateOpen: boolean; sent: number; filed: number; unaccounted: number; later: number; sequence: number;
}): Promise<Work> {
  if (partnerChoseStop(pass.settings, now) && pass.unaccounted === 0) return { owed: 0, done: 0, off: true };
  const count = async (sql: string): Promise<number> => (await env.WP_OS_DB.prepare(sql).bind(firmScope).first<{ n: number }>())?.n ?? 0;
  // An approved email the closed gate never let the pass look at.
  const approvedWaiting = pass.gateOpen ? 0 : await count(
    `SELECT COUNT(*) AS n FROM tlc_drip_message m JOIN approval_card a ON a.id = m.approval_card_id JOIN tlc_deal d ON d.id = m.deal_id
      WHERE d.firm_scope = ?1 AND d.stop_reason IS NULL AND m.state = 'AWAITING_APPROVAL' AND a.state = 'approved'`);
  // A pitch to a brand that said yes: still held, failed, or approved and not gone.
  const pitchHeld = await count(
    `SELECT COUNT(*) AS n FROM tlc_pitch_followup f JOIN tlc_deal d ON d.id = f.deal_id LEFT JOIN approval_card a ON a.id = f.approval_card_id
      WHERE d.firm_scope = ?1 AND d.stop_reason = 'REPLIED' AND (f.state IN ('HELD','FAILED') OR (f.state = 'AWAITING_APPROVAL' AND a.state = 'approved'))`);
  const done = pass.sent + pass.filed;
  const notDone = Math.max(0, pass.sequence) + approvedWaiting + pitchHeld;
  const owed = done + notDone + pass.later;
  // Only what the next pass takes up by itself (the warm-up cap, the time budget) is a wait; anything held is not.
  return notDone === 0 && pass.later > 0
    ? { owed, done, waitUntil: new Date(addWorkingDays(now.getTime(), 1)).toISOString(), waitFor: "a later drip pass" }
    : { owed, done };
}

/**
 * A MESSAGE FROM SOMEBODY WE WROTE TO (called from the inbound door before anything else reads it).
 * Any reply, bounce or unsubscribe stops that brand's sequence at once; the reply is put on the
 * club's sales card so it is read. Matched on the sender's address, or — for a bounce, which comes
 * from a mail server — on the subject we sent.
 */
export async function recordBrandMail(env: Env, input: { from: string; subject: string; text?: string; messageId?: string | null; now?: Date; authenticationResults?: string | null }): Promise<{ matched: number; stop: string | null }> {
  const now = (input.now ?? new Date()).toISOString();
  // A "not a fit" answer to the P.S. is a stop for good, read off the subject or, when the door has it, the new text.
  const first = classifyBrandMail(input);
  const said = first === "REPLIED" && input.text !== undefined && SPAM_COMPLAINT_WORDS.test(input.text) ? "COMPLAINED" : first;
  const kind = said === "REPLIED" && (replyLooksLikeNo(input.subject) || (input.text !== undefined && replyLooksLikeNo(input.text))) ? "UNSUBSCRIBED" : said;
  const address = (/<([^>]+)>/.exec(input.from)?.[1] ?? input.from).trim().toLowerCase();
  let deals = (await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE lower(contact_email) = ?1 AND stop_reason IS NULL").bind(address).all<TlcDealRow>()).results ?? [];
  if (deals.length === 0 && (kind === "BOUNCED" || kind === "COMPLAINED")) {
    const sent = (await env.WP_OS_DB.prepare("SELECT DISTINCT deal_id, subject FROM tlc_drip_message WHERE state = 'SENT'").all<{ deal_id: string; subject: string }>()).results ?? [];
    const ids = sent.filter((s) => input.subject.toLowerCase().includes(s.subject.toLowerCase())).map((s) => s.deal_id);
    for (const id of ids) {
      const d = await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = ?1 AND stop_reason IS NULL").bind(id).first<TlcDealRow>();
      if (d) deals.push(d);
    }
  }
  if (deals.length === 0) return { matched: 0, stop: null };
  deals = [...new Map(deals.map((d) => [d.id, d])).values()];
  if (kind === "BOUNCED") {
    // NEVER A FOLLOW-UP TO A BOUNCE, for any club: the address is marked bounced for good.
    const { recordBounce } = await import("./tlcVolume");
    for (const d of deals) await recordBounce(env, d.contact_email, new Date(now));
  }
  // A SPAM COMPLAINT (owner, 6 Nov 2026): that brand is stopped for good (stored as an opt-out) and ALL brand sending pauses.
  /*
   * ONLY A COMPLAINT THAT IS REALLY FROM ITS SENDER PAUSES EVERYTHING (TLC fix 5, 15 Dec 2026). Anyone can write a
   * From line and the words "this is spam"; that alone paused all brand sending. The receiving server's verdict on the
   * message (SPF, DKIM, DMARC, aligned with the From) must pass. One that does not still stops that brand for good
   * (the safe direction), and her card says it was not verified and that sending was not paused.
   */
  const { authenticationVerdict } = await import("../../shared/intake/partnerAuthority");
  const verifiedComplaint = kind === "COMPLAINED" && authenticationVerdict(input.authenticationResults ?? null, address).passed;
  if (verifiedComplaint) {
    const { pauseForSpamComplaint } = await import("./tlcSpamPause");
    await pauseForSpamComplaint(env, { brands: deals.map((d) => d.brand), subject: input.subject, now: new Date(now), firmScope: deals[0]!.firm_scope });
  }
  const stored = kind === "COMPLAINED" ? "UNSUBSCRIBED" : kind;
  // An unsubscribe (or a spam complaint) from any address stops the whole brand, in every club (owner, 16 Nov 2026).
  if (stored === "UNSUBSCRIBED") {
    const { stopBrandEverywhere } = await import("./tlcVolume");
    for (const d of deals) await stopBrandEverywhere(env, { brand: d.brand, emails: [d.contact_email, address], reason: "UNSUBSCRIBED", now: new Date(now) });
  }
  for (const d of deals) {
    await env.WP_OS_DB.prepare(
      "UPDATE tlc_deal SET stop_reason = ?2, replied_at = CASE WHEN ?2 = 'REPLIED' THEN ?3 ELSE replied_at END, next_send_at = NULL, stage = CASE WHEN ?2 = 'UNSUBSCRIBED' THEN 'STOPPED' ELSE stage END, updated_at = ?3 WHERE id = ?1",
    ).bind(d.id, stored, now).run();
    const ev = await env.WP_OS_DB.prepare("SELECT month, topic FROM tlc_event WHERE id = ?1").bind(d.event_id).first<{ month: string; topic: string | null }>();
    const card = await env.WP_OS_DB.prepare("SELECT id FROM work_card WHERE kind = 'TLC_BRAND_BATCH' AND firm_scope = ?1 ORDER BY created_at DESC LIMIT 1").bind(d.firm_scope).first<{ id: string }>();
    if (card) {
      await env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || ?2, 1, 16000), updated_at = ?3 WHERE id = ?1")
        .bind(card.id, `• ${now.slice(0, 16)}Z ${d.brand} (${ev ? monthWords(ev.month) : d.event_id}): ${kind === "REPLIED" ? `replied — "${input.subject.slice(0, 120)}". Sequence stopped; take it to a call and record the offer.` : kind === "BOUNCED" ? "the address bounced. Sequence stopped." : kind === "COMPLAINED" ? (verifiedComplaint ? "marked our email as spam. Stopped for good; ALL brand sending is paused until she turns it back on." : "a message says our email was marked as spam, but it could not be verified as theirs. This brand is stopped for good; brand sending was NOT paused.") : "asked us to stop. Sequence stopped for good."}`, now)
        .run();
    }
  }
  // A REPLY THAT IS NOT A NO: the pitch email (PDF + call link) goes behind the gate for her approval. From the
  // header-only call (no text yet) this waits for the body: recordBrandReplyText decides, or the drip after 15 minutes.
  if (kind === "REPLIED" && input.text !== undefined) {
    const { takeBrandReply } = await import("./tlcBrandReply");
    const { escalateReply } = await import("./tlcEscalation");
    for (const d of deals) {
      const fresh = (await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = ?1").bind(d.id).first<TlcDealRow>())!;
      try {
        await takeBrandReply(env, fresh, { messageId: input.messageId ?? "", subject: input.subject, text: input.text, receivedAt: now, from: input.from }, { now: new Date(now) });
      } finally {
        await escalateReply(env, d.id); // A reply always reaches a person, whatever happened to the drafting.
      }
    }
  }
  await appendEvent(env, { eventType: "tlc.brand_mail", actorType: "system", actorId: "inbound_email", objectType: "tlc_deal", objectId: deals[0]!.id, payload: { kind, deals: deals.length } });
  return { matched: deals.length, stop: kind };
}

/**
 * THE BLIND COPY OF HER OWN BRAND EMAIL (24 Oct 2026): from her address, addressed to a brand we have a deal with.
 * Returns that deal's id, or null for anything else (her ordinary mail to the OS is never caught by this).
 * (17 Nov 2026) Wynn's answer goes to whoever at the brand wrote back (send_to), reply-all with the deal's first contact
 * on Cc: To AND Cc are read, and an address Wynn answered counts like the contact. Before this, the Pinecone follow-up
 * to Aaron (Mike on Cc) came back as a partner assignment, opened a Wren card and a Wynn "review" of mail already sent.
 */
export async function isOwnBrandMailCopy(env: Env, input: { from: string; to: string; cc?: string }): Promise<string | null> {
  const from = (/<([^>]+)>/.exec(input.from)?.[1] ?? input.from).trim().toLowerCase();
  if (from !== TLC_OWNER.email.toLowerCase()) return null;
  const to = [...new Set([...`${input.to},${input.cc ?? ""}`.matchAll(/[^\s<>,;"]+@[^\s<>,;"]+/g)].map((m) => m[0].toLowerCase()).filter((a) => a !== INTAKE_MAILBOX))];
  if (to.length === 0) return null;
  const marks = to.map((_, i) => `?${i + 1}`).join(",");
  const deal = await env.WP_OS_DB.prepare(
    `SELECT id FROM tlc_deal WHERE lower(contact_email) IN (${marks})
      UNION ALL SELECT deal_id FROM tlc_brand_reply WHERE lower(send_to) IN (${marks}) LIMIT 1`,
  ).bind(...to).first<{ id: string }>();
  return deal?.id ?? null;
}

/**
 * THE REPLY'S OWN WORDS (24 Oct 2026). The header-only call stopped the sequence as REPLIED; once the door has read
 * the body, a "not a fit / no thanks / stop" answer turns that into a stop for good, and anything else is a yes
 * whose pitch email is drafted for her approval.
 */
export async function recordBrandReplyText(env: Env, input: { from: string; subject: string; text: string; mail?: import("../effects/mail").Mail | null; messageId?: string | null; now?: Date }): Promise<{ matched: number; stop: string | null }> {
  // (26 Oct 2026) The words decide: an auto-reply resumes the drip, a no is DECLINED, anything else is a reply Wynn
  // drafts her answer to (tlcBrandReply). Nothing is "a yes" by default and no pitch PDF goes before one.
  const now = input.now ?? new Date();
  const { dealsForSender, sendReplyApprovals, takeBrandReply } = await import("./tlcBrandReply");
  const deals = await dealsForSender(env, input.from, { text: input.text });
  if (deals.length === 0) return { matched: 0, stop: null };
  let stop: string | null = null;
  const drafted = new Set<string>();
  const { escalateReply } = await import("./tlcEscalation");
  for (const d of deals) {
    let out: Awaited<ReturnType<typeof takeBrandReply>>;
    try {
      out = await takeBrandReply(env, d, { messageId: input.messageId ?? "", subject: input.subject, text: input.text, mail: input.mail, receivedAt: now.toISOString(), from: input.from }, { now });
    } finally {
      await escalateReply(env, d.id); // A reply always reaches a person, whatever happened to the drafting.
    }
    stop = out === "NO" ? ((await env.WP_OS_DB.prepare("SELECT stop_reason FROM tlc_deal WHERE id = ?1").bind(d.id).first<{ stop_reason: string | null }>())?.stop_reason ?? "DECLINED") : out === "AUTO_REPLY" || out === "STOPPED" ? out : "REPLIED";
    if (out === "DRAFTED") drafted.add(d.firm_scope);
  }
  // Her approval email goes AT ONCE (owner, 26 Oct 2026: "Why 4pm?"); a failure here is retried by the next drip pass.
  for (const scope of drafted) await sendReplyApprovals(env, now, scope).catch(() => undefined);
  return { matched: deals.length, stop };
}

/** The email back to a brand that said yes: the pitch (attached and linked) and a call link. Signed by Sequoia. */
export function pitchFollowUp(input: { brand: string; contactName: string | null; topic: string; month: string; pitchUrl: string; callLink: string | null }): { subject: string; text: string } {
  const hi = input.contactName ? `Hi ${input.contactName.split(" ")[0]},` : "Hi,";
  return {
    subject: `${brandDisplayName(input.brand)} + a small room in New York`,
    text: [
      hi,
      "",
      `Thank you for coming back to me. Here is the one-page pitch for The Learning Club: ${input.topic}, in ${monthWords(input.month)}. The PDF is attached, and it is also here: ${input.pitchUrl}`,
      "",
      input.callLink ? `If it is easier to talk it through, pick a time that suits you: ${input.callLink}` : "If it is easier to talk it through, reply with two times that suit you and I will send an invitation.",
      "",
      ...TLC_SIGNATURE,
    ].join("\n"),
  };
}

// ── The runner: one card, one bounded unit of work ─────────────────────────────────────────────

export type TlcSearch = (env: Env, actor: Actor, prompt: string) => Promise<{ ok: boolean; text: string; detail: string }>;
export interface TlcDeps {
  search?: TlcSearch;
  urlCheck?: (url: string) => Promise<boolean>;
  /** The trend story's check, which tells a refused visit from a dead page. */
  linkCheck?: (url: string) => Promise<LinkCheck>;
  pageText?: (url: string) => Promise<string | null>;
  now?: Date;
  interpret?: Interpreter;
  /** HTML → PDF for the one-sheets; Browser Rendering by default. */
  renderPdf?: PdfRenderer;
}
export interface TlcRunResult {
  finished: boolean;
  blocked: boolean;
  progressed: boolean;
  held?: boolean;
  waitUntil?: string;
  detail: string;
}

export const defaultSearch = async (env: Env, actor: Actor, prompt: string, partnerNote?: boolean): ReturnType<TlcSearch> => {
  const { run } = await runAi(env, {
    purpose: "The Learning Club: live research",
    actor,
    inputs: [prompt],
    // Public web research about public topics, brands and venues. No sponsor deal term goes in.
    sensitivity: "PUBLIC" as never,
    // TLC work is brand-facing in her name: important (owner, 26 Oct 2026) — Claude seat, then Codex, never a free lane.
    budgetContext: { requiresSearch: true, expectedOutputTokens: 3500, preferredModel: SEARCH_MODEL, providerKey: "openrouter", important: true, ...(partnerNote ? { partnerMail: true } : {}) },
    routing: { category: "INTELLIGENCE" },
  });
  if (run.status !== "COMPLETED" || !run.output_text) return { ok: false, text: "", detail: run.failure_reason ?? `run ${run.status}` };
  if (!servedBySearchLane(run.model)) return { ok: false, text: "", detail: `search was routed to ${run.model ?? "an unknown model"}, which cannot search the web` };
  return { ok: true, text: run.output_text, detail: "ok" };
};

/** The first JSON object in a model's answer. */
export function jsonIn(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  const raw = text.slice(start, end + 1);
  for (const candidate of [raw, controlsEscaped(raw)]) {
    try {
      return JSON.parse(candidate) as Record<string, unknown>;
    } catch {
      /* the next candidate */
    }
  }
  return null;
}

/**
 * A MODEL'S JSON WITH A REAL LINE BREAK INSIDE A STRING IS STILL ITS ANSWER (Scooter, 6 Nov 2026, TLR-XALAD7).
 * Free models often write an email body into {"body": "..."} with literal newlines rather than \n. Strict JSON refuses
 * that, and the whole answer was thrown away: Wynn sent the plain template back as the "redraft" for his note.
 * Raw control characters inside string literals are escaped (outside strings they are whitespace and left alone).
 */
export function controlsEscaped(json: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const ch of json) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      else if (ch === "\n") { out += "\\n"; continue; }
      else if (ch === "\r") { out += "\\r"; continue; }
      else if (ch === "\t") { out += "\\t"; continue; }
    } else if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown): number => (typeof v === "number" ? v : Number(String(v ?? "").replace(/[$,]/g, "")));
const isUrl = (u: string): boolean => /^https?:\/\/[^\s]+$/.test(u);

/**
 * THE PLAYBOOK EVERY TLC PROMPT CARRIES IS THE STORED ONE (owner, 22 Oct 2026). Her approved playbook lives in
 * Documents (R2, never this public repository); `tlc_setting.playbook_document_id` names it, and the current
 * version's text is read on every run, so a new version she files is what Parker and Wynn follow next.
 * Only when it cannot be read does the built-in summary stand in, and the prompt says so.
 */
export async function storedPlaybook(env: Env): Promise<string | null> {
  try {
    const row = await env.WP_OS_DB.prepare(
      "SELECT v.r2_key FROM tlc_setting s JOIN document d ON d.id = s.value JOIN document_version v ON v.id = d.current_version_id WHERE s.key = ?1",
    ).bind(PLAYBOOK_DOCUMENT_SETTING).first<{ r2_key: string }>();
    if (!row || !env.WP_OS_DOCUMENTS) return null;
    const obj = await env.WP_OS_DOCUMENTS.get(row.r2_key);
    const text = obj ? (await obj.text()).trim() : "";
    return text || null;
  } catch {
    return null;
  }
}

export function playbookBlock(stored: string | null = null): string {
  if (stored) return ["THE PLAYBOOK (the owner's approved copy, read from Documents; follow it):", stored].join("\n");
  return ["THE PLAYBOOK (the stored copy could not be read; this is the built-in summary of it — follow it exactly):", ...TLC_PLAYBOOK.map((l) => `- ${l}`)].join("\n");
}

// ── The ideas list (owner, 22 Oct 2026) ───────────────────────────────────────────────────────

export interface TlcIdeaRow {
  id: string;
  topic: string;
  topic_key: string;
  note: string | null;
  origin: TlcIdeaOrigin;
  suggested_by: string;
  suggested_at: string;
  source_ref: string | null;
  preferred_month: string | null;
  status: TlcIdeaStatus;
  status_month: string | null;
  status_card_id: string | null;
  dropped_by: string | null;
  dropped_at: string | null;
  merged_into?: string | null;
  earliest_month?: string | null;
  packet_json?: string | null;
}

function ideaPacket(i: { packet_json?: string | null }): { ai_angle?: unknown; ai_segment?: unknown } | null {
  try { return i.packet_json ? (JSON.parse(i.packet_json) as { ai_angle?: unknown }) : null; } catch { return null; }
}

/** How many clubs have each raised the full $25,000 (or their own goal) in agreed cash, from tlc_deal. */
export async function fundedEventCount(env: Env): Promise<number> {
  return (await env.WP_OS_DB.prepare("SELECT COUNT(DISTINCT event_id) AS n FROM tlc_deal WHERE stage IN ('AGREED','PAID','DELIVERED')").first<{ n: number }>())?.n ?? 0;
}

export async function ideasFor(env: Env, firmScope = "west-peek"): Promise<TlcIdeaRow[]> {
  return (await env.WP_OS_DB.prepare("SELECT * FROM tlc_idea WHERE firm_scope = ?1 ORDER BY CASE origin WHEN 'OWNER_IDEA' THEN 0 ELSE 1 END, suggested_at").bind(firmScope).all<TlcIdeaRow>()).results ?? [];
}

/**
 * Add an idea, or move an existing one's status. Who suggested it, when and where it came from are kept
 * from the FIRST time it was recorded — a partner's idea stays the partner's when research finds it too.
 * A DROPPED idea stays dropped until a partner restores it. Nothing here deletes.
 */
export async function upsertIdea(
  env: Env,
  input: { topic: string; origin: TlcIdeaOrigin; suggestedBy: string; suggestedAt: string; note?: string | null; sourceRef?: string | null; preferredMonth?: string | null; status?: TlcIdeaStatus; month?: string | null; cardId?: string | null; firmScope?: string },
): Promise<void> {
  const key = topicKey(input.topic);
  if (!key || !isIdeaOrigin(input.origin)) return;
  await env.WP_OS_DB.prepare(
    `INSERT INTO tlc_idea (id, topic, topic_key, note, origin, suggested_by, suggested_at, source_ref, preferred_month, status, status_month, status_card_id, firm_scope)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
     ON CONFLICT (firm_scope, topic_key) DO UPDATE SET
       status = CASE WHEN tlc_idea.status IN ('DROPPED','MERGED') OR ?14 = 0 THEN tlc_idea.status ELSE excluded.status END,
       status_month = CASE WHEN tlc_idea.status IN ('DROPPED','MERGED') OR ?14 = 0 THEN tlc_idea.status_month ELSE excluded.status_month END,
       status_card_id = CASE WHEN tlc_idea.status IN ('DROPPED','MERGED') OR ?14 = 0 THEN tlc_idea.status_card_id ELSE excluded.status_card_id END,
       note = COALESCE(tlc_idea.note, excluded.note),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  ).bind(
    `tli_${crypto.randomUUID()}`, input.topic.trim().slice(0, 160), key, input.note ?? null, input.origin, input.suggestedBy, input.suggestedAt,
    input.sourceRef ?? null, input.preferredMonth ?? null, input.status ?? "LATER", input.month ?? null, input.cardId ?? null, input.firmScope ?? "west-peek",
    input.status ? 1 : 0,
  ).run();
}

/**
 * What the partners have said about topics, word for word, since the last pick: their notes on any TLC card, and
 * the text of every card they asked for that mentions the Learning Club or Rooms. Parker reads it and names any
 * topic idea in it; an idea is kept only when the quote he gives is really in this text.
 */
async function partnerWords(env: Env, firmScope: string, now: Date): Promise<Array<{ who: string; at: string; ref: string; text: string }>> {
  const since = new Date(now.getTime() - 90 * 86_400_000).toISOString();
  const byEmail = new Map(PARTNERS.map((p) => [p.email, p.firstName]));
  const byId = new Map(PARTNERS.map((p) => [p.firmUserId, p.firstName]));
  const out: Array<{ who: string; at: string; ref: string; text: string }> = [];
  const cards = (await env.WP_OS_DB.prepare(
    "SELECT id, requested_by_email, created_at, description FROM work_card WHERE firm_scope = ?1 AND created_at >= ?2 AND requested_by_email IS NOT NULL AND (title LIKE '%Learning Club%' OR title LIKE '%TLC%' OR title LIKE '%Room%' OR description LIKE '%Learning Club%' OR description LIKE '%learning club%') ORDER BY created_at",
  ).bind(firmScope, since).all<{ id: string; requested_by_email: string; created_at: string; description: string | null }>()).results ?? [];
  for (const c of cards) {
    const who = byEmail.get(c.requested_by_email.toLowerCase());
    if (who && c.description) {
      const own = theirOwnWords(c.description);
      if (own) out.push({ who, at: c.created_at, ref: c.id, text: own.slice(0, 2500) });
    }
  }
  const notes = (await env.WP_OS_DB.prepare(
    "SELECT n.id, n.author_id, n.body, n.created_at FROM work_card_note n JOIN work_card w ON w.id = n.work_card_id WHERE w.firm_scope = ?1 AND w.kind LIKE 'TLC_%' AND n.created_at >= ?2 ORDER BY n.created_at",
  ).bind(firmScope, since).all<{ id: string; author_id: string; body: string; created_at: string }>()).results ?? [];
  for (const n of notes) {
    const who = byId.get(n.author_id);
    if (who) out.push({ who, at: n.created_at, ref: n.id, text: n.body.slice(0, 1500) });
  }
  return out;
}

/**
 * ONLY WHAT THE PARTNER WROTE (22 Oct 2026). A card's description also carries the brief Wren wrote and every
 * employee's notes ("• …"), and Parker captured "The Record Room" from his own November packet as her idea.
 * Here: the quoted request after "in their own words:" up to the grant boilerplate, or else the text before the
 * first employee note.
 */
export function theirOwnWords(description: string): string {
  const m = /in their own words:\s*\n([\s\S]*?)(?:\n\s*WHAT THIS DOES NOT GRANT|\n\s*Stored message:|\n• |$)/i.exec(description);
  if (m) return m[1]!.trim();
  return description.split(/\n• /)[0]!.trim();
}

/** The ideas Parker found in the partners' own words. Kept only when the quote really appears in what they wrote. */
// ── The research library (owner, 22 Oct 2026) ─────────────────────────────────────────────────

export const TLC_RESEARCH_KINDS = ["TREND_STORY", "BRAND_SPEND", "TREND", "REGULATORY"] as const;
export type TlcResearchKind = (typeof TLC_RESEARCH_KINDS)[number];
export const TLC_RESEARCH_LABEL: Record<TlcResearchKind, string> = { TREND_STORY: "Trend story", BRAND_SPEND: "Brands spending now", TREND: "Trend and curiosity", REGULATORY: "Regulatory check" };
export interface TlcResearchRow {
  id: string;
  kind: TlcResearchKind;
  title: string;
  body: string | null;
  topic: string | null;
  source_title: string | null;
  source_url: string | null;
  published_on: string | null;
  found_at: string;
  found_by: string;
  card_id: string | null;
}

export async function researchLibrary(env: Env, firmScope = "west-peek", limit = 200): Promise<TlcResearchRow[]> {
  return (await env.WP_OS_DB.prepare("SELECT * FROM tlc_research WHERE firm_scope = ?1 ORDER BY found_at DESC LIMIT ?2").bind(firmScope, limit).all<TlcResearchRow>()).results ?? [];
}

export async function addResearch(env: Env, r: { kind: TlcResearchKind; title: string; body?: string | null; topic?: string | null; sourceTitle?: string | null; sourceUrl?: string | null; publishedOn?: string | null; foundAt: string; foundBy: string; cardId?: string | null; firmScope?: string }): Promise<void> {
  if (!r.title.trim()) return;
  await env.WP_OS_DB.prepare(
    "INSERT INTO tlc_research (id, kind, title, body, topic, source_title, source_url, published_on, found_at, found_by, card_id, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
  ).bind(`tlr_${crypto.randomUUID()}`, r.kind, r.title.slice(0, 400), r.body ?? null, r.topic ?? null, r.sourceTitle ?? null, r.sourceUrl ?? null, r.publishedOn ?? null, r.foundAt, r.foundBy, r.cardId ?? null, r.firmScope ?? "west-peek").run();
}

/** The library as a prompt block: newest first, every entry dated, labelled and sourced. Read by every TLC prompt that builds a room or sells one. */
export function libraryBlock(rows: ReadonlyArray<Pick<TlcResearchRow, "kind" | "title" | "body" | "topic" | "source_url" | "published_on" | "found_at">>, max = 40): string {
  if (rows.length === 0) return "THE RESEARCH LIBRARY (Rooms page): empty so far.";
  return [
    "THE RESEARCH LIBRARY (Rooms page) — draw on it; cite only what has a source:",
    ...rows.slice(0, max).map((r) => `- [${TLC_RESEARCH_LABEL[r.kind]}, ${(r.published_on || r.found_at).slice(0, 10)}]${r.topic ? ` ${r.topic}:` : ""} ${r.title}${r.body && r.kind !== "TREND_STORY" ? ` — ${r.body.slice(0, 300)}` : r.body ? ` — ${r.body.slice(0, 1500)}` : ""}${r.source_url ? ` (${r.source_url})` : ""}`),
  ].join("\n");
}

export function ideasFoundIn(raw: unknown, words: ReadonlyArray<{ who: string; at: string; ref: string; text: string }>): Array<{ topic: string; who: string; at: string; ref: string; quote: string }> {
  const out: Array<{ topic: string; who: string; at: string; ref: string; quote: string }> = [];
  const norm = (x: string) => x.toLowerCase().replace(/\s+/g, " ").trim();
  for (const f of Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : []) {
    const topic = str(f.topic);
    const quote = str(f.quote);
    if (!topic || quote.length < 4) continue;
    const src = words.find((w) => norm(w.text).includes(norm(quote)));
    if (src) out.push({ topic, who: src.who, at: src.at, ref: src.ref, quote });
  }
  return out;
}

export function buildTopicsPrompt(
  months: readonly string[],
  exclude: readonly string[],
  chosen: Readonly<Record<string, string>> = {},
  opts: { ideas?: ReadonlyArray<Pick<TlcIdeaRow, "topic" | "origin" | "suggested_by" | "suggested_at" | "note" | "preferred_month" | "status"> & { earliest_month?: string | null; packet_json?: string | null }>; fundedEvents?: number; partnerWords?: ReadonlyArray<{ who: string; at: string; text: string }>; playbook?: string | null; library?: Parameters<typeof libraryBlock>[0]; part?: "all" | "picks" | "alternatives"; picked?: readonly string[] } = {},
): string {
  const kept = months.filter((m) => chosen[m]);
  const part = opts.part ?? "all";
  const picksPart = part !== "alternatives";
  const altsPart = part !== "picks";
  const ideas = (opts.ideas ?? []).filter((i) => i.status !== "DROPPED" && i.status !== "MERGED");
  return [
    personaPrompt("Parker", "Event Marketing Coordinator"),
    "",
    playbookBlock(opts.playbook ?? null),
    "",
    libraryBlock(opts.library ?? []),
    "",
    "THE IDEAS LIST — read this FIRST. Weigh every idea on its merits next to what you find; you decide.",
    ...(ideas.length ? ideas.map((i) => {
      const e = ideaEligibility({ topic: i.topic, earliest_month: i.earliest_month ?? null, packet: ideaPacket(i) }, months[0] ?? "", opts.fundedEvents ?? 0);
      const angle = ideaPacket(i)?.ai_angle;
      return `- ${i.topic} [${TLC_IDEA_ORIGIN_LABEL[i.origin]}; ${i.suggested_by}, ${i.suggested_at.slice(0, 10)}]${i.preferred_month ? ` (preferred: ${monthWords(i.preferred_month)})` : ""}${typeof angle === "string" ? ` AI angle: ${angle}` : ""}${e.eligible ? "" : ` [NOT a primary yet: ${e.why}]`}${i.note ? ` — ${i.note}` : ""}`;
    }) : ["- (no ideas on the list yet)"]),
    ...(altsPart && opts.partnerWords?.length ? ["", "WHAT THE PARTNERS WROTE (under found_ideas, name each concrete club topic they suggested — one topic per entry, not a format or a list of examples — with a short quote copied exactly):", ...opts.partnerWords.map((w) => `--- ${w.who}, ${w.at.slice(0, 10)}:\n${w.text}`)] : []),
    "",
    "WHERE IDEAS COME FROM — draw on all three, and label each pick and alternative with its origin:",
    "- OWNER_IDEA: an idea on the list above that a partner sent in their own words.",
    "- SUGGESTED_LIST: an idea on the list above from a suggested list (not a partner's own idea).",
    "- BRANDS_SPENDING: research which brands are spending right now (recent sponsorships, campaigns, launches, funding rounds, NYC event sponsorships), and sometimes reverse-engineer a club from a brand that is clearly buying.",
    "- TREND: what people are searching for and curious about right now.",
    "Favour topics where meeting in person is the point — the connection in the room is part of what people pay for.",
    "",
    `You are choosing topics for The Learning Club: in-person, ${TLC_CITY} only, ${BRAND_ROOM_WORDS} people (the partners size each room to its sponsors), one topic, a 3–4 hour deep dive on one afternoon (Sat 1–5 pm) or one evening (Thu 6–10 pm). Guests come free. Everyone leaves with something they made or learned.`,
    `Run of show: ${runOfShowLines().join("; ")}.`,
    picksPart ? `Pick ONE topic for each of these months: ${months.map(monthWords).join(", ")}. No two months the same topic. Every month must have a pick.` : "",
    !picksPart && opts.picked?.length ? `The picks are already made: ${opts.picked.join("; ")}. Do not repeat them.` : "",
    picksPart && kept.length ? `These months' topics are ALREADY CHOSEN — keep exactly that topic and write its packet: ${kept.map((m) => `${monthWords(m)} = "${chosen[m]}"`).join("; ")}.` : "",
    "",
    "Seed list (you may pick from it or propose a better topic):",
    ...TLC_TOPIC_SEEDS.map((s) => `- ${s}`),
    exclude.length ? `Never pick these (already used or turned down): ${exclude.join("; ")}.` : "",
    "",
    "Pick criteria — argue every pick against all four (and IRL connection):",
    ...TLC_TOPIC_CRITERIA.map((c) => `- ${c}`),
    "",
    "For a topic with a legal or health angle (for example peptides and biohacking, supplements, money), add a short regulatory_note: which sponsor types can legally sponsor it in New York and what they may not claim. It stays on the card; it never goes in the email.",
    picksPart ? "For each pick give the usual Rooms packet: the angle, why now (with sources), what happens in the hands-on hour, what people take home, the kind of expert who teaches it, and 5–10 sponsor categories that fit (each with why and two or three example brands). The categories are COMPLEMENTARY, never competitors: one drink base, then mixers, glassware, wellness, food; never two kinds of the same product." : "",
    "Write each topic as its name only — no day, time, month or format in brackets.",
    "Never pick a standalone peptides topic (FDA warning letters to research-use sellers). No sportsbook or casino sponsors before April 2027, and never one beside trading. Prediction markets (Kalshi, Polymarket) and Robinhood may sponsor any month, Q1 included, for investing or money topics.",
    "EVERY CLUB HAS AN AI ANGLE: a topic not explicitly about AI gives ai_segment (one AI segment inside the Go deeper block, e.g. guests use an AI assistant on their own material) and includes one category marked ai_partner true (\"AI partner\": cash at any tier, or credits for every guest or an expert who runs the segment). Mark any frontier-model company's category frontier_model true; only one is seated per club.",
    "Brand-safe words (a brand reads these): never a trademarked campaign name such as Dry January, never a promised result (\"they leave with three automations running\"), never a date (the club's date is set elsewhere), and never a label like (lead), (supporting) or category-exclusive. Several brands partner on a club; nobody gets a category to itself.",
    altsPart ? `Give exactly ${TLC_ALTERNATIVES} ALTERNATIVE topics (partner ideas, brands spending now and trends alike; each with its origin) the partners could swap in: each different from the picks and from each other, with a one-line reason it would work and two or three real brands that would pay to sponsor it.` : "",
    "This goes to the partners as it is: write only what each topic IS. Never mention a topic you turned down, rejected or ruled out, or why.",
    "Use ONLY real, live web pages as sources. Do not invent statistics, quotes or events.",
    "",
    `Return ONLY JSON: {${[
      picksPart ? '"picks":[{"month":"YYYY-MM","topic":"","angle":"","why_now":"","criteria":{"product_used":"","irl_spend":"","sponsors_fit":"","pays_10":""},"hands_on":"","take_home":"","teacher_profile":"","ai_segment":"","origin":"OWNER_IDEA|BRANDS_SPENDING|TREND","regulatory_note":"","sponsor_categories":[{"category":"","why":"","example_brands":[""],"tier":"","ai_partner":false,"frontier_model":false}],"sources":[{"title":"","url":""}]}]' : "",
      altsPart ? '"alternatives":[{"topic":"","origin":"OWNER_IDEA|BRANDS_SPENDING|TREND","reason":"","brands":[""],"regulatory_note":""}],"found_ideas":[{"topic":"","quote":""}]' : "",
    ].filter(Boolean).join(",")}}`,
  ].filter(Boolean).join("\n");
}

export function buildBookingPackPrompt(ev: Pick<TlcEventRow, "topic" | "event_date" | "slot" | "seats_min" | "seats_max"> & Partial<Pick<TlcEventRow, "month" | "confirmed_date">>, playbook: string | null = null, library: Parameters<typeof libraryBlock>[0] = [], budgetUsd: number | null = null): string {
  return [
    personaPrompt("Parker", "Event Marketing Coordinator"),
    "",
    playbookBlock(playbook),
    "",
    libraryBlock(library),
    "",
    `Build the booking pack for The Learning Club: "${ev.topic}", ${TLC_CITY}, ${clubDateWords({ ...ev, month: ev.month ?? ev.event_date.slice(0, 7) })} (${ev.slot === "AFTERNOON" ? "Saturday 1–5 pm" : "Thursday 6–10 pm"}), ${seatsWords(seatsOf(ev))} people, ${TLC_BOOKING_HOURS} hours.`,
    `Run of show: ${runOfShowLines().join("; ")}.`,
    "These are OPTIONS for the partners, who book and pay. You never book, reserve or pay for anything.",
    budgetUsd ? `Everything together must fit inside $${budgetUsd.toLocaleString("en-US")}. An in-kind venue or product is preferred: it lowers cost.` : "No budget is set yet: nothing may be booked. Find the cheapest good options and their prices; an in-kind venue or product is preferred.",
    "",
    `Give: ${Object.values(BOOKING_PACK_SHAPE).map((s) => `${s.min === s.max ? s.min : `${s.min}–${s.max}`} ${s.label}`).join("; ")}; a materials list with links, quantities and unit prices for ${seatsOf(ev).max} people.`,
    "Donated-venue leads first (law firms, coworking spaces like WeWork, brand showrooms that host community events), then paid venues. A real meal, not snacks. Host and venue priced for 4 hours; the expert paid for the whole session.",
    "Every option needs: a real live URL for it, a price in USD (an estimate is fine if marked in the note), and a book_by date (YYYY-MM-DD).",
    "",
    'Return ONLY JSON: {"hosts":[{"name":"","price_usd":0,"book_by":"YYYY-MM-DD","url":"","note":""}],"donated_venue_leads":[…],"paid_venues":[…],"teachers":[…],"food":[…],"photographers":[…],"materials":[{"item":"","url":"","qty":0,"unit_usd":0}]}',
  ].join("\n");
}

export function buildBrandBatchPrompt(
  events: ReadonlyArray<Pick<TlcEventRow, "month" | "topic" | "sponsor_categories_json">>,
  exclude: readonly string[],
  playbook: string | null = null,
  library: Parameters<typeof libraryBlock>[0] = [],
  mustPitch: ReadonlyArray<{ brand: string; months: readonly string[]; reasons: readonly string[] }> = [],
  /** How many of Wynn's own brands this one search asks for; 0 means the must-pitch brands alone. */
  picks: number = TLC_BRANDS_PER_CLUB,
  /** Brands on Parker's list that were found for an earlier topic of the club: listed again only if they still fit. */
  stale: readonly string[] = [],
): string {
  if (picks <= 0 && mustPitch.length) {
    return [
      personaPrompt("Wynn", "TLC Sales & Partnerships"),
      "",
      playbookBlock(playbook),
      "",
      "The owner says these brands MUST be pitched for The Learning Club:",
      ...mustPitch.map((m) => `- ${m.brand}, for ${m.months.map(monthWords).join(" and ")}. Why: ${m.reasons.join(" ")}`),
      `For each, find ${NAMES_ASK} (a startup program or developer relations lead counts too). Still return the brand when they are empty, and list every page you checked in pages_checked.`,
      'Return ONLY JSON: {"must_pitch":[{"brand":"","contact_name":"","contact_email":"","email_domain":"","contact_source_url":"","pages_checked":[""]}],"brands":[]}',
    ].join("\n");
  }
  return [
    personaPrompt("Wynn", "TLC Sales & Partnerships"),
    "",
    playbookBlock(playbook),
    "",
    libraryBlock(library),
    "",
    // BRANDS WE MUST PITCH (owner, 23 Oct 2026) come first, outside the five-per-club limit.
    ...(mustPitch.length
      ? [
          `FIRST, before choosing any brand of your own: the owner says these brands MUST be pitched. They do not count toward the ${TLC_BRANDS_PER_CLUB} per club, and the size and afford rules below do not apply to them.`,
          ...mustPitch.map((m) => `- ${m.brand}, for ${m.months.map(monthWords).join(" and ")}. Why: ${m.reasons.join(" ")}`),
          `For each, find ${NAMES_ASK} (a startup program or developer relations lead counts too). Still return the brand when they are empty, and list every page you checked in pages_checked.`,
          "",
        ]
      : []),
    "Find brands to sponsor these clubs:",
    ...events.map((e) => {
      const cats = list<{ category: string; bench?: boolean; excluded_brands?: string[]; featured?: string | null; tier?: string }>(e.sponsor_categories_json);
      const live = cats.filter((c) => !c.bench).map((c) => `${c.category}${c.featured ? ` (filled: ${c.featured})` : ""}${c.tier && isTlcTier(c.tier) ? ` [${TLC_TIERS[c.tier].label}]` : ""}`);
      const never = cats.flatMap((c) => c.excluded_brands ?? []);
      return `- ${monthWords(e.month)}: "${e.topic}". Categories: ${live.join(", ")}${never.length ? `. NEVER approach (they compete with a featured partner): ${never.join(", ")}` : ""}`;
    }),
    "Sponsors in a club are complementary, never competitors: never offer a brand that competes with a featured or agreed partner, and skip any category already filled.",
    "Never a peptide seller. No betting brands (sportsbooks such as DraftKings or FanDuel, casinos) before April 2027, and never a betting brand beside a trading or investing brand. Prediction markets (Kalshi, Polymarket) and Robinhood are not betting brands: pitch them in any month, Q1 included, for investing or money topics such as Money Reset.",
    exclude.length ? `Already contacted or already listed for that club (do not repeat): ${exclude.join("; ")}.` : "",
    stale.length ? `Found for an earlier topic of that club: ${stale.join("; ")}. List one again only if it fits the topic above, with a new why_fit.` : "",
    "",
    // BRANDS THAT CAN AFFORD IT (owner, 25 Dec 2026: "big ones and medium ones ... all who can afford $10K"). The code
    // drops SMALL, a missing claim and a page that does not answer (affordRefusal).
    "Only brands that can afford a $10,000 sponsorship: big ones and medium ones. For each brand of your own give size: BIG (a large or public company, or a national brand), MID (about 50 or more staff, a funding round of $10M or more, or a national campaign) or SMALL (anything less: leave it out). Give afford_evidence, one sentence naming the public fact (a paid event or community sponsorship in the last 24 months, a national campaign, a funding round of $10M or more, or about 50 or more staff), and afford_evidence_url, the live public page that states it. Prefer a page showing they have paid to sponsor events. A brand with no such page is left out.",
    "",
    `Up to ${Math.min(picks, TLC_BRANDS_PER_CLUB)} ${Math.min(picks, TLC_BRANDS_PER_CLUB) === 1 ? "brand" : "brands"} per club (the must-pitch brands above are extra). For each, find ${NAMES_ASK}, and leave the brand out.`,
    mustPitch.length
      ? 'Return ONLY JSON: {"must_pitch":[{"brand":"","contact_name":"","contact_email":"","email_domain":"","contact_source_url":"","pages_checked":[""]}],"brands":[{"month":"YYYY-MM","brand":"","category":"","size":"BIG|MID","afford_evidence":"","afford_evidence_url":"","contact_name":"","contact_email":"","email_domain":"","contact_source_url":"","why_fit":""}]}'
      : 'Return ONLY JSON: {"brands":[{"month":"YYYY-MM","brand":"","category":"","size":"BIG|MID","afford_evidence":"","afford_evidence_url":"","contact_name":"","contact_email":"","email_domain":"","contact_source_url":"","why_fit":""}]}',
  ].filter(Boolean).join("\n");
}

export function buildTrendPrompt(playbook: string | null = null, library: Parameters<typeof libraryBlock>[0] = []): string {
  return [
    personaPrompt("Wynn", "TLC Sales & Partnerships"),
    "",
    playbookBlock(playbook),
    "",
    libraryBlock(library),
    "Refresh the library: add what is new since these entries; do not repeat them.",
    "",
    "Research the trend of in-person learning clubs in coastal US cities: people gathering in person to go deep on one topic (sewing, matcha, day trading, and the like). What is happening, who is doing it, why now.",
    "Use ONLY real, live web pages (news, research, company announcements). Every sentence in the story must rest on a source you list, and each source carries the one claim it supports. No invented numbers, quotes or names.",
    "Story: 120–220 words, plain and warm, written as \"we\" would tell a brand partner. Cite as [1], [2] matching the sources list.",
    "Also name up to 5 TOPIC IDEAS for future clubs from this research: brands clearly spending right now (recent sponsorships, campaigns, launches, funding rounds, NYC event sponsorships) — origin BRANDS_SPENDING — or what people are searching for and curious about — origin TREND. Favour topics where meeting in person is the point.",
    'Return ONLY JSON: {"story":"","sources":[{"title":"","publisher":"","url":"","published_on":"YYYY-MM-DD or empty","claim":""}],"topic_ideas":[{"topic":"","origin":"BRANDS_SPENDING|TREND","reason":"","source_url":"","source_title":""}]}',
  ].join("\n");
}

const TLC_STEPS: Record<string, string[]> = {
  TLC_TOPICS: ["read the owner's seed list and the four criteria", "search live pages for each month's topic", "check every source page", "write the packet and the sponsor categories", "email both partners", "wait 3 days for a no"],
  TLC_BOOKING_PACK: ["search NYC hosts, venues, teachers, food, materials and photographers", "check every page", "price each with a book-by date", "total it against the cap and the sponsor cash", "email both partners"],
  TLC_BRAND_BATCH: ["pitch the brands we must pitch first", "search brands in the club's categories", "check each contact page carries the address", "queue the open clubs' brands for the four emails, list the rest for later"],
  TLC_TREND_STORY: ["search live sources on in-person learning clubs", "check each cited page", "store the pages that open", "write the story", "add it to the Research library"],
};

/**
 * WHAT A PARTNER SAID ON THE CARD, READ FIRST (services/instruction.ts). Every chain prepends the
 * steer to its prompt; a request this work cannot do blocks with the reason. Called just before the
 * search — never before Parker's veto reading, which must see the notes itself.
 */
async function steeredSearch(env: Env, card: SweepCard, employee: "Parker" | "Wynn", search: TlcSearch, interpret?: Interpreter): Promise<{ search: TlcSearch } | { blocked: TlcRunResult }> {
  const steer = await steerFor(env, actorFor(employee === "Parker" ? PARKER : WYNN, card.firm_scope), {
    cardId: card.id,
    cardKind: card.kind,
    title: card.title,
    employee,
    chain: "The Learning Club",
    steps: TLC_STEPS[card.kind ?? ""] ?? [],
    firmScope: card.firm_scope,
  }, interpret);
  /*
   * A READER THAT COULD NOT READ IS A FAILED GO, NEVER "THE BRIEF IS MISSING" (2-13 Nov 2026). A seat that was down
   * (Claude "did not say what it understood", Codex unavailable) blocked a Productions card for 11 days asking the
   * partner to repeat himself. The sweep tries again on its next pass, down the route order, and its attempt bound
   * is the named stop. Same rule as productions.ts and productionsHire.ts.
   */
  if (steer.failure) return { blocked: { finished: false, blocked: false, progressed: false, detail: `what was said about this could not be read: ${steer.failure}` } };
  if (steer.cannot.length > 0) {
    const why = await blockCard(env, card, {
      reason: steer.failure ? "the_brief_is_missing" : "asked_for_something_this_work_cannot_do",
      trying: card.title,
      employee,
      detail: steer.failure ? undefined : cannotDetail(employee, steer.cannot),
    });
    return { blocked: { finished: false, blocked: true, progressed: false, detail: why } };
  }
  return { search: (e, a, prompt) => search(e, a, steeredPrompt(steer.text, prompt)) };
}

export async function runTlcCard(env: Env, card: SweepCard, deps: TlcDeps = {}): Promise<TlcRunResult> {
  const now = deps.now ?? new Date();
  const raw = deps.search ?? defaultSearch;
  const interpret = deps.interpret;
  const search: TlcSearch = async (e, a, prompt) => {
    const who = card.kind === "TLC_TOPICS" || card.kind === "TLC_BOOKING_PACK" ? "Parker" : "Wynn";
    const s = await steeredSearch(env, card, who, raw, interpret);
    if ("blocked" in s) throw new SteerBlocked(s.blocked);
    return s.search(e, a, prompt);
  };
  const check = deps.urlCheck ?? ((u: string) => urlIsLive(u));
  const pageText = deps.pageText ?? ((u: string) => pageTextOf(u));
  const injected = deps.urlCheck;
  const link = deps.linkCheck ?? (injected ? async (u: string) => ({ dead: !(await injected(u)), refused: false, status: null }) : (u: string) => checkLink(u));
  if (!isTlcKind(card.kind)) return { finished: false, blocked: false, progressed: false, detail: `not a Learning Club card (${card.kind})` };
  try {
    return await runKind(env, card, now, search, check, pageText, deps.renderPdf ?? ((html) => renderHtmlPdf(env, html, { onePage: true })), link);
  } catch (err) {
    if (err instanceof SteerBlocked) return err.result;
    throw err;
  }
}

class SteerBlocked extends Error {
  constructor(public result: TlcRunResult) {
    super(result.detail);
  }
}

async function runKind(env: Env, card: SweepCard, now: Date, search: TlcSearch, check: (u: string) => Promise<boolean>, pageText: (u: string) => Promise<string | null>, renderPdf: PdfRenderer, link: (u: string) => Promise<LinkCheck>): Promise<TlcRunResult> {
  switch (card.kind) {
    case "TLC_TOPICS":
      return runTopics(env, card, now, search, check, renderPdf);
    case "TLC_BOOKING_PACK":
      return runBookingPack(env, card, now, search, check);
    case "TLC_BRAND_BATCH":
      return runBrandBatch(env, card, now, search, check, pageText);
    case "TLC_TREND_STORY":
      return runTrendStory(env, card, now, search, link);
    case "TLC_SPONSOR_DECISION":
      return runDecision(env, card, now);
    case "TLC_BRAND_TALK": // Held for a person: the sweep has nothing to do in a live conversation.
      return { finished: false, blocked: false, progressed: true, held: true, waitUntil: new Date(now.getTime() + 7 * 86_400_000).toISOString(), detail: "waits on a partner or Wren in the conversation" }; // progressed: the sweep only honours a hold, and gives the attempt back, on that path.
    default:
      return { finished: false, blocked: false, progressed: false, detail: `not a Learning Club card (${card.kind})` };
  }
}

async function finish(env: Env, cardId: string, finding: string): Promise<void> {
  await env.WP_OS_DB.prepare(
    "UPDATE work_card SET state = 'DONE', description = substr(COALESCE(description, '') || char(10) || char(10) || ?2, 1, 16000), next_action = NULL, lease_until = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1",
  ).bind(cardId, finding).run();
}

async function nothingGood(env: Env, card: SweepCard, employee: "Parker" | "Wynn", detail: string): Promise<TlcRunResult> {
  const why = await blockCard(env, card, { reason: "a_question_for_you", trying: card.title, employee, detail });
  return { finished: false, blocked: true, progressed: false, detail: why };
}

// ── Parker: topics, with the 3-day veto window ─────────────────────────────────────────────────

async function runTopics(env: Env, card: SweepCard, now: Date, search: TlcSearch, check: (u: string) => Promise<boolean>, renderPdf: PdfRenderer): Promise<TlcRunResult> {
  // STAGE 2 — the veto window has run out (or the card was woken by a reply): read the partners' notes.
  const proposed = await eventsFrom(env, "SELECT * FROM tlc_event WHERE topic_card_id = ?1 AND status = 'TOPIC_PROPOSED' ORDER BY month", card.id);
  if (proposed.length) {
    const unread = (await env.WP_OS_DB.prepare("SELECT id, body, author_id FROM work_card_note WHERE work_card_id = ?1 AND acknowledged_at IS NULL").bind(card.id).all<{ id: string; body: string; author_id: string | null }>()).results ?? [];
    // ONLY HER REPLY IS A VETO (owner, 22 Oct 2026). Anyone else's note is acknowledged, not obeyed.
    const notes = unread.filter((n) => TLC_DECIDER_IDS.includes(n.author_id ?? ""));
    const vetoed = new Set<string>();
    for (const n of notes) for (const m of vetoedMonths(n.body, proposed.map((e) => ({ month: e.month, topic: e.topic ?? "" })))) vetoed.add(m);
    const heard = vetoed.size ? `Parker read this as a no to ${[...vetoed].map(monthWords).join(", ")} and picks again.` : "Parker read this as no veto; the picks proceed when the window closes.";
    if (unread.length) await env.WP_OS_DB.prepare("UPDATE work_card_note SET acknowledged_at = ?2, response = ?3 WHERE work_card_id = ?1 AND acknowledged_at IS NULL").bind(card.id, now.toISOString(), heard).run();
    const windowOver = proposed.every((e) => (e.veto_until ?? "") <= now.toISOString());
    for (const e of proposed.filter((x) => vetoed.has(x.month))) {
      await env.WP_OS_DB.prepare("UPDATE tlc_event SET status = 'PLANNING', stage = CASE WHEN stage = 'SPONSOR_SEARCH' THEN 'IDEA' ELSE stage END, topic = NULL, angle = NULL, veto_until = NULL, vetoed_topics_json = ?2, updated_at = ?3 WHERE id = ?1")
        .bind(e.id, JSON.stringify([...list<string>(e.vetoed_topics_json), e.topic]), now.toISOString()).run();
    }
    // A "no" sends those months straight back to the pick below; the rest keep their window.
    if (vetoed.size === 0 && !windowOver) {
      const until = proposed.map((e) => e.veto_until ?? now.toISOString()).sort().pop()!;
      return { finished: false, blocked: false, progressed: true, held: true, waitUntil: until, detail: `waiting out the ${TLC_VETO_DAYS}-day veto window (until ${until})` };
    }
    if (vetoed.size === 0) {
      // A CLUB OPENS FOR SPONSORS ONCE ITS TOPIC IS READY (TLC fix 3, 15 Dec 2026), not at Lock: a sponsored club moves
      // from IDEA to SPONSOR_SEARCH here. A free pilot never looks for sponsors, so its stage stays as it was.
      for (const e of proposed) await env.WP_OS_DB.prepare(`UPDATE tlc_event SET status = 'TOPIC_READY', stage = ${OPEN_FOR_SPONSORS_SQL}, veto_until = NULL, updated_at = ?2 WHERE id = ?1`).bind(e.id, now.toISOString()).run();
      await finish(env, card.id, `• No partner said no within ${TLC_VETO_DAYS} days: ${proposed.map((e) => `${monthWords(e.month)} — ${e.topic}`).join("; ")} proceed. Wynn sells them from Monday.`);
      await appendEvent(env, { eventType: "tlc.topics_proceed", actorType: "ai_employee", actorId: PARKER, objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { months: proposed.map((e) => e.month) } });
      return { finished: true, blocked: false, progressed: false, detail: `${proposed.length} topic(s) proceed after the veto window` };
    }
  }

  // STAGE 1 — pick, ONE SEARCH AT A TIME (22 Oct 2026). One search for all three packets and nine alternatives
  // ran past the seat's four-minute limit, so each month's pick, then the alternatives, is its own search; what
  // came back is kept on a draft between ticks, and the email is assembled only when every piece is in.
  const need = await monthsNeedingTopics(env, card.firm_scope);
  if (need.length === 0) {
    await finish(env, card.id, "• Every club in the next three months already has a topic.");
    return { finished: true, blocked: false, progressed: false, detail: "nothing to pick" };
  }
  const chosen: Record<string, string> = {};
  for (const e of need) { const c = chosenTopic(e); if (c) chosen[e.month] = c; }
  const needIds = new Set(need.map((e) => e.id));
  const used = ((await env.WP_OS_DB.prepare("SELECT id, topic, vetoed_topics_json FROM tlc_event WHERE firm_scope = ?1").bind(card.firm_scope).all<{ id: string; topic: string | null; vetoed_topics_json: string | null }>()).results ?? [])
    // A month's own chosen topic is kept, not excluded.
    .flatMap((r) => [needIds.has(r.id) && chosen[need.find((e) => e.id === r.id)!.month] ? null : r.topic, ...list<string>(r.vetoed_topics_json)])
    .filter((t): t is string => Boolean(t));
  const ideas = await ideasFor(env, card.firm_scope);
  const playbook = await storedPlaybook(env);
  const library = await researchLibrary(env, card.firm_scope);
  const partnerTopics = ideas.filter((i) => i.origin === "OWNER_IDEA").map((i) => i.topic);
  /** A topic a partner sent is labelled theirs, whatever the model called it, and under whatever subtitle. */
  const listedTopics = ideas.filter((i) => i.origin === "SUGGESTED_LIST").map((i) => i.topic);
  const originOf = (topic: string, said: unknown): TlcIdeaOrigin | null =>
    partnerTopics.some((t) => sameTopic(t, topic)) ? "OWNER_IDEA" : listedTopics.some((t) => sameTopic(t, topic)) ? "SUGGESTED_LIST" : isIdeaOrigin(said) && said !== "OWNER_IDEA" && said !== "SUGGESTED_LIST" ? said : null;
  type Kept = { month: string; topic: string; origin: TlcIdeaOrigin; pick: Record<string, unknown>; sources: Array<{ title: string; url: string }>; categories: Array<{ category: string; why: string; example_brands: string[] }> };
  const draftKey = `topics_draft:${card.id}`;
  const stored = await env.WP_OS_DB.prepare("SELECT value FROM tlc_setting WHERE key = ?1").bind(draftKey).first<{ value: string }>();
  const draft: { picks: Record<string, Kept>; alternatives?: Array<Record<string, unknown>> } = { picks: {}, ...(stored ? (JSON.parse(stored.value) as object) : {}) };
  const saveDraft = () => env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value, set_by) VALUES (?1, ?2, 'parker') ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(draftKey, JSON.stringify(draft)).run();
  const draftedTopics = () => Object.values(draft.picks).filter((k) => needIds.has(need.find((e) => e.month === k.month)?.id ?? "")).map((k) => k.topic);
  const started = Date.now();
  const failNote = async (why: string): Promise<TlcRunResult> => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || ?2, 1, 16000) WHERE id = ?1")
      .bind(card.id, `• ${now.toISOString().slice(0, 16)}Z nothing sent yet: ${why}. Parker tries again.`).run();
    return { finished: false, blocked: false, progressed: false, detail: `nothing sent: ${why}` };
  };
  const dropped: string[] = [];
  // Keep going while the searches come back quickly; a slow one hands the rest to the next tick.
  for (;;) {
    const pending = need.find((e) => !draft.picks[e.month]);
    if (pending) {
      const taken = new Set([...used, ...draftedTopics()].map((u) => u.toLowerCase()));
      const funded = await fundedEventCount(env);
      const found = await search(env, actorFor(PARKER, card.firm_scope), buildTopicsPrompt([pending.month], [...used, ...draftedTopics()], chosen, { ideas, fundedEvents: funded, playbook, library, part: "picks" }));
      if (!found.ok) return searchFailed(env, card, "Parker", found, now);
      const pick = (((jsonIn(found.text) ?? {}).picks as Array<Record<string, unknown>> | undefined) ?? []).find((p) => str(p.month) === pending.month);
      const topic = chosen[pending.month] ?? partnerTopics.find((t) => sameTopic(t, str(pick?.topic))) ?? topicName(str(pick?.topic));
      if (!pick || !topic || taken.has(topic.toLowerCase())) return failNote(`${monthWords(pending.month)} had no usable pick`);
      if (doNotRun(topic)) return failNote(`${monthWords(pending.month)} (${topic}): ${doNotRun(topic)}`);
      if (!isAiTopic(topic) && !str(pick.ai_segment)) return failNote(`${monthWords(pending.month)} (${topic}): not an AI topic and no AI segment`);
      const listed = ideas.find((i) => sameTopic(i.topic, topic));
      const gate = ideaEligibility({ topic, earliest_month: listed?.earliest_month ?? null, packet: listed ? ideaPacket(listed) ?? { ai_segment: str(pick.ai_segment) } : { ai_segment: str(pick.ai_segment) } }, pending.month, funded);
      if (!chosen[pending.month] && !gate.eligible) return failNote(`${monthWords(pending.month)} (${topic}) is not a primary yet: ${gate.why}`);
      const origin = originOf(topic, pick.origin);
      if (!origin) return failNote(`${monthWords(pending.month)} (${topic}) had no origin label`);
      const sources = ((pick.sources as Array<{ title?: string; url?: string }>) ?? []).map((x) => ({ title: str(x.title), url: str(x.url) })).filter((x) => isUrl(x.url));
      const live: typeof sources = [];
      for (const x of sources) if (await check(x.url)) live.push(x);
      const categories = ((pick.sponsor_categories as Array<{ category?: string; why?: string; example_brands?: string[]; tier?: unknown; bench?: unknown }>) ?? [])
        .map((c) => ({ category: str(c.category), why: str(c.why), example_brands: (c.example_brands ?? []).map(str).filter(Boolean), ...(isTlcTier(c.tier) ? { tier: c.tier } : {}), ...(c.bench === true ? { bench: true } : {}), ...((c as { ai_partner?: unknown }).ai_partner === true ? { ai_partner: true } : {}), ...((c as { frontier_model?: unknown }).frontier_model === true ? { frontier_model: true } : {}) }))
        .filter((c) => c.category);
      if (live.length === 0) return failNote(`${monthWords(pending.month)} (${topic}): no source page answered`);
      if (categories.length < TLC_SPONSOR_CATEGORIES.min) return failNote(`${monthWords(pending.month)} (${topic}): ${categories.length} sponsor categories, ${TLC_SPONSOR_CATEGORIES.min} needed`);
      const kept = categories.slice(0, TLC_SPONSOR_CATEGORIES.max);
      // The AI partner slot every non-AI club carries; added when the pick left it out.
      if (!isAiTopic(topic) && !kept.some((c) => (c as { ai_partner?: boolean }).ai_partner)) kept.push({ category: "AI partner", why: "Every club has an AI angle: cash at any tier, or credits for every guest or an expert who runs the AI segment.", example_brands: [], ai_partner: true } as (typeof kept)[number]);
      draft.picks[pending.month] = { month: pending.month, topic, origin, pick, sources: live, categories: kept };
      await saveDraft();
    } else if (!draft.alternatives) {
      const words = await partnerWords(env, card.firm_scope, now);
      const found = await search(env, actorFor(PARKER, card.firm_scope), buildTopicsPrompt(need.map((e) => e.month), used, chosen, { ideas, partnerWords: words, playbook, library, part: "alternatives", picked: draftedTopics() }));
      if (!found.ok) return searchFailed(env, card, "Parker", found, now);
      const answer = jsonIn(found.text) ?? {};
      // EVERY IDEA A PARTNER WROTE DOWN IS CAPTURED, picked or not, the moment Parker reads it (owner, 22 Oct 2026).
      for (const f of ideasFoundIn(answer.found_ideas, words).filter((x) => !ideas.some((i) => sameTopic(i.topic, x.topic)))) {
        // CREDITED BY WHAT THE EMAIL ITSELF SAYS (22 Oct 2026): a list item with no claim of authorship is a suggested list.
        const origin = creditForQuote(words.find((w) => w.ref === f.ref)?.text ?? "", f.quote);
        await upsertIdea(env, { topic: f.topic, origin, suggestedBy: origin === "OWNER_IDEA" ? f.who : `Suggested list (in ${f.who}'s email)`, suggestedAt: f.at, note: `"${f.quote.slice(0, 200)}"`, sourceRef: f.ref, firmScope: card.firm_scope });
        if (origin === "OWNER_IDEA") partnerTopics.push(f.topic);
      }
      const alts = (answer.alternatives as Array<Record<string, unknown>> | undefined) ?? [];
      // A partner's idea goes under the partner's own name, so the list shows it where it stands.
      for (const a of alts) a.topic = partnerTopics.find((t) => sameTopic(t, str(a.topic))) ?? topicName(str(a.topic));
      const usable = alts.filter((a) => str(a.topic) && str(a.reason) && Array.isArray(a.brands) && a.brands.length > 0 && originOf(str(a.topic), a.origin) && !new Set([...used, ...draftedTopics()].map((u) => u.toLowerCase())).has(str(a.topic).toLowerCase()));
      if (new Set(usable.map((a) => str(a.topic).toLowerCase())).size < TLC_ALTERNATIVES) return failNote(`${usable.length} of ${TLC_ALTERNATIVES} alternatives were usable`);
      draft.alternatives = usable;
      await saveDraft();
    } else break;
    if (Date.now() - started > 45_000) {
      return { finished: false, blocked: false, progressed: true, detail: `drafting: ${Object.keys(draft.picks).length} of ${need.length} picks${draft.alternatives ? " and the alternatives" : ""} in; the next tick continues` };
    }
  }
  const kept = need.map((ev) => ({ ...draft.picks[ev.month]!, ev, origin: originOf(draft.picks[ev.month]!.topic, draft.picks[ev.month]!.origin) ?? draft.picks[ev.month]!.origin }));
  const taken = new Set(kept.map((k) => k.topic.toLowerCase()));
  const alternatives: TopicsEmailAlternative[] = [];
  const regulatory: string[] = kept.filter((k) => str(k.pick.regulatory_note)).map((k) => `${k.topic}: ${str(k.pick.regulatory_note)}`);
  for (const a of draft.alternatives ?? []) {
    const topic = str(a.topic);
    const reason = str(a.reason);
    const brands = (Array.isArray(a.brands) ? a.brands : []).map(str).filter(Boolean).slice(0, 3);
    const origin = originOf(topic, a.origin);
    if (!origin || !topic || !reason || brands.length === 0 || doNotRun(topic) || taken.has(topic.toLowerCase()) || alternatives.some((x) => x.topic.toLowerCase() === topic.toLowerCase())) continue;
    alternatives.push({ topic, origin, reason: /[.!?]$/.test(reason) ? reason : `${reason}.`, brands });
    if (str(a.regulatory_note)) regulatory.push(`${topic}: ${str(a.regulatory_note)}`);
  }
  /*
   * EVERY MONTH, OR NO EMAIL (owner, 22 Oct 2026: "only gave 2 picks Jan and Feb — what happened to 3 picks").
   * A partial set is never written or sent; the draft is cleared so the next attempt starts clean.
   */
  if (kept.length < need.length || alternatives.length < TLC_ALTERNATIVES) {
    await env.WP_OS_DB.prepare("DELETE FROM tlc_setting WHERE key = ?1").bind(draftKey).run();
    return failNote(`${kept.length} of ${need.length} picks and ${alternatives.length} of ${TLC_ALTERNATIVES} alternatives were usable`);
  }

  const until = vetoUntil(now);
  for (const k of kept) {
    const packet = {
      topic: k.topic, angle: str(k.pick.angle), why_now: str(k.pick.why_now), criteria: k.pick.criteria ?? null,
      hands_on: str(k.pick.hands_on), take_home: str(k.pick.take_home), teacher_profile: str(k.pick.teacher_profile),
      ...(str(k.pick.ai_segment) ? { ai_segment: str(k.pick.ai_segment) } : {}),
      run_of_show: runOfShowLines(str(k.pick.ai_segment) || null), check_in_sign: EVENT_PHOTO_NOTICE, sources: k.sources,
    };
    await env.WP_OS_DB.prepare(
      "UPDATE tlc_event SET topic = ?2, angle = ?3, packet_json = ?4, sponsor_categories_json = ?5, status = 'TOPIC_PROPOSED', veto_until = ?6, topic_card_id = ?7, swap_flagged_at = NULL, updated_at = ?8 WHERE id = ?1",
    ).bind(k.ev.id, packet.topic, packet.angle, JSON.stringify(packet), JSON.stringify(k.categories), until, card.id, now.toISOString()).run();
  }
  // THE GLOSSY ONE-SHEET PER PICK, as a brand would see it: linked, and attached so it opens from the inbox.
  const { attachments, problems: pdfProblems } = await onePagerAttachments(env, kept.map((k) => k.ev.id), renderPdf);
  const email = topicsEmail({
    months: need.map((e) => e.month),
    picks: kept.map((k) => ({ month: k.ev.month, topic: k.topic, origin: k.origin, angle: str(k.pick.angle), categories: k.categories.map((c) => c.category), onePagerUrl: onePagerUrl(k.ev.id) })),
    alternatives: alternatives.slice(0, TLC_ALTERNATIVES),
    goAheadOn: until.slice(0, 10),
  });
  await emailOwner(env, { kind: "progress", employee: "Parker", email, objectType: "work_card", objectId: card.id, cardId: card.id, cardKind: card.kind, firmScope: card.firm_scope, attachments });
  await env.WP_OS_DB.prepare("DELETE FROM tlc_setting WHERE key = ?1").bind(draftKey).run();
  // The record keeps everything, including the alternatives; the partners' email carries only the picks and the list.
  await env.WP_OS_DB.prepare("UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || ?2, 1, 16000) WHERE id = ?1")
    .bind(card.id, [
      `• Proposed ${kept.map((k) => `${k.ev.month} ${k.topic} [${TLC_IDEA_ORIGIN_LABEL[k.origin]}]`).join("; ")}. Proceeds ${until} unless a partner says no.`,
      `• Alternatives: ${alternatives.slice(0, TLC_ALTERNATIVES).map((a) => `${a.topic} [${TLC_IDEA_ORIGIN_LABEL[a.origin]}]`).join("; ")}.`,
      regulatory.length ? `• Regulatory check (card only, never emailed): ${regulatory.join(" | ")}` : "",
      dropped.length ? `• Parker's notes (not emailed): ${dropped.join("; ")}.` : "",
      pdfProblems.length ? `• One-sheet PDFs not attached (linked instead): ${pdfProblems.join("; ")}` : "",
    ].filter(Boolean).join("\n")).run();
  // REGULATORY CHECKS GO TO THE LIBRARY (and the card), never the email.
  for (const r of regulatory) await addResearch(env, { kind: "REGULATORY", title: r.slice(r.indexOf(":") + 1).trim(), topic: r.slice(0, r.indexOf(":")), foundAt: now.toISOString(), foundBy: "Parker", cardId: card.id, firmScope: card.firm_scope });
  // THE IDEAS LIST SAYS WHERE EACH ONE STANDS: picked for a month, in the alternatives, or later.
  for (const k of kept) await upsertIdea(env, { topic: k.topic, origin: k.origin, suggestedBy: "Parker", suggestedAt: now.toISOString(), sourceRef: card.id, status: "PICKED", month: k.ev.month, cardId: card.id, firmScope: card.firm_scope });
  for (const a of alternatives.slice(0, TLC_ALTERNATIVES)) await upsertIdea(env, { topic: a.topic, origin: a.origin, suggestedBy: "Parker", suggestedAt: now.toISOString(), note: a.reason, sourceRef: card.id, status: "ALTERNATIVE", cardId: card.id, firmScope: card.firm_scope });
  // HELD UNTIL THE WINDOW CLOSES. A partner's reply lands on this card as a note and is read then.
  return { finished: false, blocked: false, progressed: true, held: true, waitUntil: until, detail: `proposed ${kept.length} topic(s) and ${TLC_ALTERNATIVES} alternatives; ${TLC_VETO_DAYS}-day veto window until ${until}` };
}

/**
 * THE TWO DOCUMENTS PER MONTH AS RENDERED PDFs (22 Oct 2026). Until today each one-sheet was
 * attached as its raw HTML source (`text/html`), and the owner opened files of code. Each month now
 * gets the brand pitch and the internal one-pager, each printed by the browser onto one letter page
 * and checked by `renderedPdfProblem` before it may leave: a file that is not a rendered PDF naming
 * its topic is never attached. The email still links every month, and a missing PDF's reason goes
 * on the card.
 */
export async function onePagerAttachments(env: Env, eventIds: readonly string[], renderPdf: PdfRenderer): Promise<{ attachments: EmailAttachment[]; problems: string[] }> {
  const attachments: EmailAttachment[] = [];
  const problems: string[] = [];
  for (const id of eventIds) {
    const ev = (await eventsFrom(env, "SELECT * FROM tlc_event WHERE id = ?1", id))[0];
    if (!ev?.topic) continue;
    const base = `TLC ${monthWords(ev.month)} - ${ev.topic.replace(/[^\w &-]+/g, "").trim()}`;
    for (const doc of [
      { name: `${base} - brand pitch.pdf`, html: renderBrandPitch(clubViewOf(ev, (await planMoney(env)).priceUsd)) },
      { name: `${base} - internal one-pager.pdf`, html: renderInternalOnePager(await internalViewOf(env, ev)) },
    ]) {
      const out = await renderPdf(doc.html);
      if (out.pdfBase64 === null) { problems.push(`${doc.name}: ${out.reason}`); continue; }
      const bytes = Uint8Array.from(atob(out.pdfBase64), (c) => c.charCodeAt(0));
      const problem = (await renderedPdfProblem(bytes, ev.topic)) ?? (out.pageCount !== 1 ? `it ran to ${out.pageCount} pages` : null);
      if (problem) { problems.push(`${doc.name}: ${problem}`); continue; }
      attachments.push({ filename: doc.name, content: out.pdfBase64, contentType: "application/pdf" });
    }
  }
  return { attachments, problems };
}

const onePagerUrl = (eventId: string): string => `https://os.joinwestpeek.com/api/tlc/events/${eventId}/onepager`;
/** The call link a brand gets with the pitch after a yes (set by a partner on the Rooms page). */
export const CALL_LINK_SETTING = "call_link";
/** The brand pitch's public, read-only address: no login, the unguessable token is the credential. */
export const pitchPublicUrl = (token: string): string => `https://os.joinwestpeek.com/api/tlc-pitch/${token}`;
/** The club's one-page brand pitch as a PDF attachment, or none when it cannot be rendered (the link still carries it). */
export async function renderPdfFor(env: Env, view: TlcClubView, topic: string): Promise<EmailAttachment[]> {
  // Every sheet a brand gets carries the price (owner, 24 Dec 2026). With no price on the plan row, no sheet goes.
  if (!view.priceUsd) return [];
  const pdf = await renderHtmlPdf(env, renderBrandPitch(view), { onePage: true });
  return pdf.pdfBase64 ? [{ filename: `The Learning Club - ${topic.replace(/[^\w &-]+/g, "").trim()}.pdf`, content: pdf.pdfBase64, contentType: "application/pdf" }] : [];
}

/**
 * A SEARCH THE MACHINE COULD NOT SERVE IS NOT AN ATTEMPT (22 Oct 2026). When every search lane was down —
 * a seat asleep, a CLI erroring, a vendor out — the employee did nothing wrong and the owner can do nothing
 * about it, so the card is HELD and tried again in half an hour, with no attempt spent and no STUCK email.
 * Only after a full day of a dead lane does it fall through to the ordinary failure, so a lane that never
 * comes back is still seen. Anything else (a refusal, a model that cannot search) is an ordinary attempt.
 */
export const TLC_SEARCH_RETRY_MINUTES = 30;
export const TLC_SEARCH_RETRY_MAX = 48;
async function searchFailed(env: Env, card: SweepCard, employee: "Parker" | "Wynn", found: { detail: string }, now: Date): Promise<TlcRunResult> {
  const reason = found.detail.replace(/^provider_failure:/, "");
  if (isProviderOutage(reason)) {
    const n = (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type = 'tlc.search_retry'").bind(card.id).first<{ n: number }>())?.n ?? 0;
    if (n < TLC_SEARCH_RETRY_MAX) {
      const until = new Date(now.getTime() + TLC_SEARCH_RETRY_MINUTES * 60_000).toISOString();
      await appendEvent(env, { eventType: "tlc.search_retry", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: { retry: n + 1, reason: reason.slice(0, 240) } });
      return { finished: false, blocked: false, progressed: true, held: true, waitUntil: until, detail: `no search lane could serve this right now (${reason.slice(0, 120)}); ${employee} tries again at ${until.slice(11, 16)}Z — no attempt spent` };
    }
  }
  return { finished: false, blocked: false, progressed: false, detail: `the live search failed: ${found.detail}` };
}
const k0 = <T>(a: readonly T[]): T => a[0]!;

// ── Parker: the booking pack ────────────────────────────────────────────────────────────────────

function options(raw: unknown): BookingPack["hosts"] {
  return ((raw as Array<Record<string, unknown>>) ?? []).map((o) => ({ name: str(o.name), priceUsd: num(o.price_usd), bookBy: str(o.book_by), url: str(o.url), note: str(o.note) || undefined, ...(str(o.address) ? { address: str(o.address) } : {}) })).filter((o) => o.name && isUrl(o.url) && Number.isFinite(o.priceUsd));
}

/**
 * A FREE ROOM FOR THE PILOT (owner, 13 Dec 2026): rooms that cost nothing to use, each with what is free and what is not,
 * read off a live page. She chooses and asks; Parker books nothing. A search that did not run is tried again; a search
 * that found no free room says so.
 */
async function runPilotRoom(env: Env, card: SweepCard, ev: TlcEventRow, now: Date, search: TlcSearch, check: (u: string) => Promise<boolean>): Promise<TlcRunResult> {
  // A card opened before 16 Dec 2026 does not search until a sponsor has committed (owner: "Pilot waits too").
  if (!(await sponsorCommitted(env, ev.id))) return { finished: false, blocked: false, progressed: false, detail: "rooms wait until a sponsor has agreed in writing; no search ran" };
  const found = await search(env, actorFor(PARKER, card.firm_scope), [
    personaPrompt("Parker", "Event Marketing Coordinator"),
    "",
    `Find rooms in ${TLC_CITY} that can be used FREE (a library or community room, a coworking space or brand showroom that hosts community events, a donated office) for about ${PILOT_GUESTS} people, ${clubDateWords(ev)}, 6 to 9:30 pm: "${ev.topic}". Guests bring their own laptops and phones, so it needs wifi, power and a screen.`,
    "You never book, reserve, apply or pay for anything. Leave out any room whose page shows a rental fee for this use.",
    "For each: its name, its street address, the live page that says so, how a person asks for it, exactly what is free, and exactly what is not (cleaning, security, insurance, a deposit, food rules, closing time). Write \"not stated\" when the page does not say; leave the address empty when it does not give one.",
    "",
    'Return ONLY JSON: {"rooms":[{"name":"","address":"","url":"","how_to_ask":"","free":"","not_free":""}]}',
  ].join("\n"));
  if (!found.ok) return searchFailed(env, card, "Parker", found, now);
  const raw = (jsonIn(found.text)?.rooms as Array<Record<string, unknown>> | undefined) ?? [];
  const rooms = [];
  for (const r of raw.slice(0, 8)) {
    const room = { name: str(r.name), address: str(r.address) || null, url: str(r.url), ask: str(r.how_to_ask), free: str(r.free), not: str(r.not_free) || "not stated" };
    if (room.name && room.free && isUrl(room.url) && (await check(room.url))) rooms.push(room);
  }
  if (rooms.length === 0) return nothingGood(env, card, "Parker", `No free room with a live page, ${clubDateWords(ev)}. Name a place or a person to ask and Parker looks again.`);
  const sent = await emailOwner(env, {
    kind: "owner_step",
    employee: "Parker",
    email: {
      what: `Free rooms for the ${monthWords(ev.month)} pilot`,
      tldr: `${rooms.length} room${rooms.length === 1 ? "" : "s"} that could be free (${clubDateWords(ev)}) for about ${PILOT_GUESTS} people. This club is ${PILOT_WORDS}. I have booked nothing and asked nobody.`,
      sections: rooms.map((r) => ({ label: r.name, bullets: [...(r.address ? [r.address] : []), `Free: ${r.free}`, `Not free: ${r.not}`, ...(r.ask ? [`How to ask: ${r.ask}`] : []), r.url] })).concat([{ label: "Your call", bullets: ["Pick one and ask for it the way its page says. Parker books nothing. Once it is yours, pick it on the club's card and Lock fills in its name and address."] }]),
    },
    objectType: "tlc_event", objectId: ev.id, cardId: card.id, cardKind: card.kind, firmScope: card.firm_scope,
  });
  // Never "emailed" when it was not: the card stays open and the next pass looks again.
  if (sent.length === 0) return { finished: false, blocked: false, progressed: false, detail: "the free-room email did not go; tried again next pass" };
  await env.WP_OS_DB.prepare("UPDATE tlc_event SET booking_pack_json = ?2, booking_pack_at = ?3, updated_at = ?3 WHERE id = ?1").bind(ev.id, JSON.stringify({ rooms }), now.toISOString()).run();
  await finish(env, card.id, rooms.map((r) => `• ${r.name}: free: ${r.free}; not free: ${r.not} — ${r.url}`).join("\n"));
  return { finished: true, blocked: false, progressed: false, detail: `${rooms.length} free room(s) for ${ev.month} emailed; nothing booked` };
}

async function runBookingPack(env: Env, card: SweepCard, now: Date, search: TlcSearch, check: (u: string) => Promise<boolean>): Promise<TlcRunResult> {
  const month = /(\w+ \d{4})$/.exec(card.title)?.[1];
  const ev = (await eventsFrom(env, "SELECT * FROM tlc_event WHERE firm_scope = ?1", card.firm_scope)).find((e) => monthWords(e.month) === month);
  if (!ev?.topic) return nothingGood(env, card, "Parker", "The club this pack is for has no agreed topic any more. Drop this card; a new one opens when the topic is set.");
  if (isPilot(ev)) return runPilotRoom(env, card, ev, now, search, check);
  const found = await search(env, actorFor(PARKER, card.firm_scope), buildBookingPackPrompt(ev, await storedPlaybook(env), await researchLibrary(env, card.firm_scope), (await economicsFor(env, ev)).budgetUsd));
  if (!found.ok) return searchFailed(env, card, "Parker", found, now);
  const raw = jsonIn(found.text) ?? {};
  const keepLive = async (xs: BookingPack["hosts"]): Promise<BookingPack["hosts"]> => {
    const out: BookingPack["hosts"] = [];
    for (const x of xs) if (await check(x.url)) out.push(x);
    return out;
  };
  const materialsRaw = ((raw.materials as Array<Record<string, unknown>>) ?? []).map((m) => ({ item: str(m.item), url: str(m.url), qty: num(m.qty), unitUsd: num(m.unit_usd) })).filter((m) => m.item && isUrl(m.url) && m.qty > 0 && m.unitUsd >= 0);
  const materials: BookingPack["materials"] = [];
  for (const m of materialsRaw) if (await check(m.url)) materials.push(m);
  const pack: BookingPack = {
    hosts: await keepLive(options(raw.hosts)),
    donatedVenueLeads: await keepLive(options(raw.donated_venue_leads)),
    paidVenues: await keepLive(options(raw.paid_venues)),
    teachers: await keepLive(options(raw.teachers)),
    food: await keepLive(options(raw.food)),
    photographers: await keepLive(options(raw.photographers)),
    materials,
  };
  const problems = bookingPackProblems(pack);
  if (pack.paidVenues.length === 0 || pack.food.length === 0 || pack.teachers.length === 0) {
    return nothingGood(env, card, "Parker", `The pack is missing whole sections (${problems.join("; ")}). Tell Parker where to look, or reply "send what you have".`);
  }
  const econ = await economicsFor(env, ev);
  const totals = bookingPackTotals(pack, econ.sponsorCashUsd, econ.budgetUsd);
  const budgetWords = econ.budgetUsd === null ? "no budget is loaded" : `budget $${econ.budgetUsd.toLocaleString("en-US")}`;
  await env.WP_OS_DB.prepare("UPDATE tlc_event SET booking_pack_json = ?2, booking_pack_at = ?3, updated_at = ?3 WHERE id = ?1").bind(ev.id, JSON.stringify({ pack, totals, problems }), now.toISOString()).run();
  const line = (label: string, xs: BookingPack["hosts"]): { label: string; bullets: string[] } => ({
    label: label,
    bullets: xs.length ? xs.map((o) => `${o.name}: $${o.priceUsd.toLocaleString("en-US")}, book by ${o.bookBy || "?"} — ${o.url}${o.note ? ` (${o.note})` : ""}`) : ["none found"],
  });
  await emailOwner(env, {
    kind: "money_decision",
    employee: "Parker",
    email: {
      what: `${ACTION_REQUIRED}TLC booking pack, ${monthWords(ev.month)}`,
      tldr: `Options for you to book and pay; I have booked nothing. The cheapest full plan costs $${totals.costUsd.toLocaleString("en-US")} (${budgetWords}) and leaves $${totals.netUsd.toLocaleString("en-US")} of agreed sponsor cash of $${totals.sponsorCashUsd.toLocaleString("en-US")}.`,
      sections: [
        { label: "Totals", bullets: [...totals.lines.map((l) => `${l.what}: ${l.name}, $${l.priceUsd.toLocaleString("en-US")}`), `Cost $${totals.costUsd.toLocaleString("en-US")} (best case with a donated venue $${totals.bestCaseCostUsd.toLocaleString("en-US")}) — ${totals.underCap ? "inside" : "OVER"} the budget (${budgetWords})`] },
        line("Donated-venue leads (ask first)", pack.donatedVenueLeads),
        line("Paid venues (4 hours)", pack.paidVenues),
        line("Hosts (4 hours)", pack.hosts),
        line("Teachers (paid for the session)", pack.teachers),
        line("Food: a real meal for 25–40", pack.food),
        line("Photographers", pack.photographers),
        { label: "Materials", bullets: pack.materials.map((m) => `${m.item}: ${m.qty} × $${m.unitUsd} — ${m.url}`) },
        ...(problems.length ? [{ label: "Still short", bullets: problems }] : []),
      ],
    },
    objectType: "tlc_event",
    objectId: ev.id,
    cardId: card.id,
    cardKind: card.kind,
    firmScope: card.firm_scope,
  });
  await finish(env, card.id, `• Booking pack sent to both partners: cost $${totals.costUsd}, net $${totals.netUsd}. Nothing booked.`);
  return { finished: true, blocked: false, progressed: false, detail: `booking pack for ${ev.month} emailed` };
}

// ── Wynn: the Monday brand batch ────────────────────────────────────────────────────────────────

/*
 * ONE CLUB PER TICK (24 Oct 2026). The first live batch searched all three clubs and all nine must-pitch
 * brands in one prompt; on her Mac's Claude Code seat that ran past the router's 230 s search wait twice
 * (subscription_seat_run ccr_ef003b2e…, 16:25Z and 17:01Z, both ABANDONED) while every single-club search
 * on 22 Oct answered in 114–159 s. So the card now works the open clubs one at a time, nearest month first:
 * each tick searches ONE club's brands plus the must-pitch brands whose earliest open month is that club,
 * records what it did on the event spine (`tlc.batch_club_done`), and hands the card back. The last club's
 * tick writes the card's summary from those records.
 */
/** Wynn's own picks, a few per search (the seat's 230 s window), until a club has TLC_BRANDS_PER_CLUB of them. */
const PICK_PARTS = (["picks", "picks2", "picks3", "picks4"] as const).slice(0, Math.ceil(TLC_BRANDS_PER_CLUB / TLC_BRANDS_PER_SEARCH));
type BatchPart = "must" | "names" | "picks" | "picks2" | "picks3" | "picks4";
/** `added` is queued for the sequence; `listed` went to Parker's list because the club is not open for selling yet. */
interface BatchClubRecord { event_id: string; month: string; part?: BatchPart; named?: string[]; added: string[]; listed?: string[]; dropped: string[]; queued: string[]; wayIn: string[]; changed: number }

async function batchRecords(env: Env, cardId: string): Promise<BatchClubRecord[]> {
  const rows = (await env.WP_OS_DB.prepare("SELECT payload_json FROM event_record WHERE object_id = ?1 AND event_type = 'tlc.batch_club_done' ORDER BY created_at").bind(cardId).all<{ payload_json: string }>()).results ?? [];
  return rows.map((r) => JSON.parse(r.payload_json) as BatchClubRecord);
}

async function runBrandBatch(env: Env, card: SweepCard, now: Date, search: TlcSearch, check: (u: string) => Promise<boolean>, pageText: (u: string) => Promise<string | null>): Promise<TlcRunResult> {
  // Every future club with a topic, months ahead: a brand needs weeks to decide, so April is searched in December.
  const events = await researchEvents(env, now, card.firm_scope);
  if (events.length === 0) {
    await finish(env, card.id, "• No coming club has a topic yet, so there is nothing to search for.");
    return { finished: true, blocked: false, progressed: false, detail: "no club with a topic" };
  }
  const sellable = await sellableEvents(env, now, card.firm_scope);
  const open = new Set(sellable.map((e) => e.id));
  const done = await batchRecords(env, card.id);
  const next = await nextBatchStep(env, card, events, done, now);
  if (next) {
    const rec = await brandBatchForClub(env, card, next.ev, events, next.part, now, search, check, pageText);
    if ("failed" in rec) return rec.failed;
    await appendEvent(env, { eventType: "tlc.batch_club_done", actorType: "ai_employee", actorId: WYNN, objectType: "work_card", objectId: card.id, firmScope: card.firm_scope, payload: rec as unknown as Record<string, unknown> });
    done.push(rec);
    if (await nextBatchStep(env, card, events, done, now)) {
      const what = next.part === "must" ? "brands we must pitch" : next.part === "names" ? "named people for listed brands" : next.part === "picks" ? "Wynn's own picks" : `Wynn's own picks, search ${next.part.slice(5)}`;
      const got = next.part === "names" ? `${rec.named?.length ?? 0} named` : open.has(next.ev.id) ? `${rec.added.length + rec.queued.length} brand(s) queued` : `${rec.listed?.length ?? 0} brand(s) added to Parker's list`;
      return { finished: false, blocked: false, progressed: true, detail: `${monthWords(next.ev.month)} (${what}): ${got}; the next search follows on the next tick` };
    }
  }
  const added = done.flatMap((d) => d.added);
  const listed = done.flatMap((d) => d.listed ?? []);
  const dropped = done.flatMap((d) => d.dropped);
  const queued = done.flatMap((d) => d.queued);
  const wayIn = done.flatMap((d) => d.wayIn);
  const named = done.flatMap((d) => d.named ?? []);
  const changed = done.reduce((n, d) => n + d.changed, 0);
  const mustLines = [queued.length ? `• Brands we must pitch, queued first: ${queued.join("; ")}.` : "", ...wayIn.map((w) => `• Needs a way in: ${w}`), named.length ? `• A named person found for ${named.join(", ")}.` : ""].filter(Boolean);
  await recordFloor(env, { deliverable: "tlc_brand_batch", ok: true, headline: added.length + listed.length, measures: { added: added.length, listed: listed.length, dropped: dropped.length, must_pitch_queued: queued.length, needs_a_way_in: wayIn.length }, sample: [...added, ...listed].join("\n") });
  if (card.title.startsWith(NAMES_CARD_PREFIX)) {
    await finish(env, card.id, named.length ? mustLines.join("\n") : "• No page named a person for these brands. They stay on the list and are looked for again next week.");
    return { finished: true, blocked: false, progressed: false, detail: `${named.length} brand(s) now have a named person` };
  }
  // NEVER A NAG: a week whose only news is a new or changed "Needs a way in" item finishes, and the item
  // itself is the stop she sees (TLC panel and Approvals). An unchanged week with nothing queued blocks as before.
  // A week where every club was covered by Parker's list (or its goal) is a finished week, never a nag.
  // ONE LINE PER MONTH THE BATCH COVERS, April and beyond included, so a month nobody searched is visible.
  const coveredLines: string[] = [];
  const monthLines: string[] = [];
  const addedFor = (ev: TlcEventRow) => done.filter((d) => d.event_id === ev.id).reduce((n, d) => n + d.added.length + d.queued.length + (d.listed?.length ?? 0), 0);
  for (const ev of events) {
    const c = await clubCovered(env, ev, open.has(ev.id));
    if (c === "full") coveredLines.push(`• ${monthWords(ev.month)}: it has all the sponsors it takes, so its outreach has stopped.`);
    else if (c === "list" && !addedFor(ev)) coveredLines.push(open.has(ev.id) ? `• ${monthWords(ev.month)}: Parker's list still has brands ready, so Wynn pitches from it this week (about ${TLC_NEW_BRANDS_PER_EVENT_WEEK} new brands).` : `• ${monthWords(ev.month)}: Parker's list already holds enough brands for it. They go out once the club opens.`);
    else {
      const count = addedFor(ev);
      monthLines.push(`• ${monthWords(ev.month)}: ${count ? `${count} brand(s) ${open.has(ev.id) ? "queued" : "added to Parker's list, held until the club opens"}` : "no new brand this week"}.`);
    }
  }
  const lines = [...coveredLines, ...monthLines];
  const nothingNew = added.length === 0 && listed.length === 0 && queued.length === 0 && changed === 0;
  if (nothingNew && coveredLines.length === events.length) {
    await finish(env, card.id, [...coveredLines, ...mustLines].join("\n"));
    return { finished: true, blocked: false, progressed: false, detail: `${coveredLines.length} club(s) covered by Parker's list or their goal` };
  }
  if (nothingNew && named.length === 0) {
    return nothingGood(env, card, "Wynn", [`No brand passed the checks (${dropped.slice(0, 6).join("; ") || "nothing returned"}). Name brands or a category to try and Wynn runs it again.`, ...mustLines].join("\n"));
  }
  const gate = await brandGateFor(env);
  await finish(env, card.id, [...lines, ...mustLines, added.length ? `• ${added.length} brand(s) queued for the four-email sequence: ${added.join("; ")}.` : "", listed.length ? `• ${listed.length} brand(s) on Parker's list for clubs not open yet: ${listed.join("; ")}.` : "", gate.open ? "• Sending is on: each email waits for a partner's approval on Approvals." : `• NOTHING SENT: ${gate.reasons.join("; ")}. The emails are composed and held.`, dropped.length ? `• Left out: ${dropped.join("; ")}.` : ""].filter(Boolean).join("\n"));
  return { finished: true, blocked: false, progressed: false, detail: `${added.length + queued.length} brand(s) queued, ${listed.length} listed for later${wayIn.length ? `, ${wayIn.length} need a way in` : ""}` };
}

/*
 * TWO SMALLER SEARCHES PER CLUB (24 Oct 2026, measured). One club's search for five brands plus its must-pitch
 * brands took 126 s in a terminal and 272 s in the claimer's own working directory — past the seat's 230 s
 * window, so it was ABANDONED a third time (17:35Z). Each club is now two searches: its must-pitch brands
 * alone (when it has any), then TLC_BRANDS_PER_SEARCH of Wynn's own picks. The weekly batch adds more.
 */
async function mustFor(env: Env, card: SweepCard, ev: TlcEventRow, events: readonly TlcEventRow[], existing: ReadonlyArray<{ brand: string; event_id: string }>) {
  // A brand on her list for several months is handled once, on its earliest open month, for all its months together.
  return (await mustPitchToSearch(env, events, existing, card.firm_scope)).filter((m) => [...m.months].sort()[0] === ev.month);
}

async function batchDeals(env: Env, events: readonly TlcEventRow[]): Promise<Array<{ brand: string; event_id: string }>> {
  return (await env.WP_OS_DB.prepare(`SELECT brand, event_id FROM tlc_deal WHERE event_id IN (${events.map(() => "?").join(",")})`).bind(...events.map((e) => e.id)).all<{ brand: string; event_id: string }>()).results ?? [];
}

/** Names searches one card runs per club: with NAMES_PER_SEARCH, about a week's ten new brands. */
const NAMES_SEARCHES = 4;

/** Wynn's own brands one search asks for: none in the must-pitch or names search, else up to 3 of the club's share. */
const picksIn = (part: BatchPart): number => {
  const i = (PICK_PARTS as readonly BatchPart[]).indexOf(part);
  return i < 0 ? 0 : Math.min(TLC_BRANDS_PER_SEARCH, TLC_BRANDS_PER_CLUB - TLC_BRANDS_PER_SEARCH * i);
};

async function nextBatchStep(env: Env, card: SweepCard, events: readonly TlcEventRow[], done: readonly BatchClubRecord[], now: Date): Promise<{ ev: TlcEventRow; part: BatchPart } | null> {
  // A record written before the two-search split (no `part`, 24 Oct 2026 18:10Z) that queued and dropped
  // none of Wynn's own picks was a must-pitch search in effect: the club still gets its picks search.
  const partOf = (d: BatchClubRecord): BatchPart => d.part ?? (d.added.length + d.dropped.length > 0 ? "picks" : "must");
  const has = (ev: TlcEventRow, part: BatchPart) => done.some((d) => d.event_id === ev.id && partOf(d) === part);
  const existing = await batchDeals(env, events);
  const sellable = await sellableEvents(env, now, card.firm_scope);
  for (const ev of events) {
    // MORE VOLUME (owner, 26 Oct 2026): a club that reached its goal gets no search; a club whose list from Parker still
    // holds a week's worth of brands needs no search of Wynn's own picks this week.
    const isOpen = sellable.some((e) => e.id === ev.id);
    const covered = await clubCovered(env, ev, isOpen);
    if (covered === "full") continue;
    const namesOnly = card.title.startsWith(NAMES_CARD_PREFIX);
    // Her must-pitch brands go into the sequence, so only a club that is open for selling is searched for them.
    if (isOpen && !namesOnly && !has(ev, "must") && !has(ev, "picks") && (await mustFor(env, card, ev, sellable, existing)).length > 0) return { ev, part: "must" };
    // THE LISTED BRANDS WITH NOBODY NAMED COME BEFORE ANY NEW BRAND (owner, 13 Dec 2026), a few per search.
    if (!has(ev, "picks") && done.filter((d) => d.event_id === ev.id && partOf(d) === "names").length < NAMES_SEARCHES && (await namesWanted(env, ev.id, now, 1)).length > 0) return { ev, part: "names" };
    if (namesOnly || covered === "list") continue;
    // MORE VOLUME (owner, 25 Dec 2026): TLC_BRANDS_PER_CLUB new brands per club per week, in searches small enough for the seat.
    const part = PICK_PARTS.find((p) => !has(ev, p));
    if (part) return { ev, part };
  }
  return null;
}

/**
 * Why a club needs no search of Wynn's own this week: it is full, or Parker's list still holds a week's worth.
 * A club that is not open yet counts everything waiting on its list under its current topic.
 */
async function clubCovered(env: Env, ev: TlcEventRow, isOpen: boolean): Promise<"full" | "list" | null> {
  const { outreachStopped, readyCount, listedCount } = await import("./tlcVolume");
  if (await outreachStopped(env, ev)) return "full";
  return (await (isOpen ? readyCount(env, ev.id) : listedCount(env, ev.id))) >= TLC_BENCH_LOW ? "list" : null;
}

/** One search for one club: either its must-pitch brands alone, or up to TLC_BRANDS_PER_SEARCH of Wynn's own picks. */
async function brandBatchForClub(
  env: Env, card: SweepCard, ev: TlcEventRow, events: readonly TlcEventRow[], part: BatchPart, now: Date, search: TlcSearch, check: (u: string) => Promise<boolean>, pageText: (u: string) => Promise<string | null>,
): Promise<BatchClubRecord | { failed: TlcRunResult }> {
  if (part === "names") {
    const wanted = await namesWanted(env, ev.id, now);
    const found = await search(env, actorFor(WYNN, card.firm_scope), buildNamesPrompt(personaPrompt("Wynn", "TLC Sales & Partnerships"), wanted.map((w) => w.brand)));
    const contacts = found.ok ? jsonIn(found.text)?.contacts : null;
    // Research that did not run or gave no list is "waiting": no brand is marked as looked for.
    if (!found.ok || !Array.isArray(contacts)) return { failed: await searchFailed(env, card, "Wynn", found.ok ? { detail: "the names search gave no list" } : found, now) };
    const got = await applyNames(env, wanted, (contacts as Array<Record<string, unknown>>).map((c) => ({ brand: str(c.brand), name: str(c.contact_name), email: str(c.contact_email), source: str(c.contact_source_url), domain: str(c.email_domain) })), now, pageText, (i) => pickAddress(env, i, now));
    return { event_id: ev.id, month: ev.month, part, named: got.named, added: [], dropped: [], queued: [], wayIn: [], changed: 0 };
  }
  // A club that is not open for selling yet (still planning) is researched all the same: its brands go to
  // Parker's list and wait there, so no deal, no draft and nothing to approve exists before the club opens.
  const sellable = await sellableEvents(env, now, card.firm_scope);
  const open = sellable.some((e) => e.id === ev.id);
  const existing = await batchDeals(env, events);
  // BRANDS WE MUST PITCH FIRST (owner, 23 Oct 2026), outside the per-club cap, in their own search.
  const must = part === "must" ? await mustFor(env, card, ev, sellable, existing) : [];
  const ownerContacted = await ownerContactedBrands(env, card.firm_scope);
  const mustNames = [...(await liveMustPitch(env, card.firm_scope)).map((r) => r.brand)];
  // Already on this club's list: not asked for again. One found under an EARLIER topic may be offered again
  // (and is then re-listed under the new one), so it is named to the search instead of excluded.
  const onList = (await env.WP_OS_DB.prepare("SELECT brand, found_topic, promoted_at, dropped_reason FROM tlc_prospect WHERE event_id = ?1").bind(ev.id).all<{ brand: string; found_topic: string | null; promoted_at: string | null; dropped_reason: string | null }>()).results ?? [];
  const isStale = (r: (typeof onList)[number]): boolean => r.promoted_at === null && r.dropped_reason === null && r.found_topic !== null && r.found_topic !== ev.topic;
  const listedNames = onList.filter((r) => !isStale(r)).map((r) => r.brand);
  const found = await search(env, actorFor(WYNN, card.firm_scope), buildBrandBatchPrompt([ev], [...existing.map((d) => d.brand), ...mustNames, ...listedNames], await storedPlaybook(env), part === "must" ? [] : await researchLibrary(env, card.firm_scope), must, picksIn(part), part === "must" ? [] : onList.filter(isStale).map((r) => r.brand)));
  if (!found.ok) return { failed: await searchFailed(env, card, "Wynn", found, now) };
  const parsed = jsonIn(found.text);
  const findings: MustPitchFinding[] = ((parsed?.must_pitch as Array<Record<string, unknown>> | undefined) ?? []).map((m) => ({
    brand: str(m.brand),
    contact_name: str(m.contact_name),
    contact_email: str(m.contact_email),
    contact_source_url: str(m.contact_source_url),
    email_domain: str(m.email_domain),
    pages_checked: Array.isArray(m.pages_checked) ? m.pages_checked.map(str).filter(Boolean) : [],
  }));
  const mp = await handleMustPitch(env, { events: sellable, existing, findings, firmScope: card.firm_scope, now, onlyBrands: new Set(must.map((m) => brandKey(m.brand))) }, check, pageText);
  const brands = part === "must" ? [] : ((parsed?.brands as Array<Record<string, unknown>> | undefined) ?? []);
  const added: string[] = [];
  const listed: string[] = [];
  const dropped: string[] = [];
  let count = 0;
  const { addProspect } = await import("./tlcVolume");
  const mustKeys = new Set((await liveMustPitch(env, card.firm_scope)).map((r) => `${r.month}|${brandKey(r.brand)}`));
  for (const b of brands) {
    if (str(b.month) && str(b.month) !== ev.month) continue;
    const brand = str(b.brand);
    let email = str(b.contact_email).toLowerCase();
    const source = str(b.contact_source_url);
    if (!brand) continue;
    // A must-pitch brand was handled above, first; it is never a second, capped pick.
    if (mustKeys.has(`${ev.month}|${brandKey(brand)}`)) continue;
    // She wrote to this brand herself: Wynn never does, in any month.
    if (ownerContacted.has(brandKey(brand))) { dropped.push(`${brand}: Sequoia contacted them directly`); continue; }
    if (count >= picksIn(part)) { dropped.push(`${brand}: over the ${picksIn(part)}-a-search limit`); continue; }
    const never = list<{ excluded_brands?: string[] }>(ev.sponsor_categories_json).flatMap((c) => c.excluded_brands ?? []);
    if (never.some((n) => brand.toLowerCase().includes(n.toLowerCase()) || n.toLowerCase().includes(brand.toLowerCase()))) { dropped.push(`${brand}: competes with a featured partner`); continue; }
    const cat = str(b.category);
    if (isBettingCategory(`${cat} ${brand}`) && ev.month <= TLC_NO_BETTING_THROUGH) { dropped.push(`${brand}: betting brands stay out of Q1 2027`); continue; }
    const mix = sponsorMixProblems(ev.month, [...list<{ category: string; bench?: boolean }>(ev.sponsor_categories_json), { category: cat }]);
    if (mix.length) { dropped.push(`${brand}: ${mix.join("; ")}`); continue; }
    if (existing.some((d) => d.event_id === ev.id && d.brand.toLowerCase() === brand.toLowerCase())) continue;
    // IT CAN AFFORD $10,000, AND WE CAN SHOW WHY (owner, 25 Dec 2026). Checked before anything is paid for.
    const afford = await affordEvidence(b, check);
    if ("why" in afford) { dropped.push(`${brand}: ${afford.why}`); continue; }
    // THE PERSON AND THEIR ROLE ARE READ OFF THE PAGE, not taken on the model's word — the one check, shared with
    // must-pitch. The address may come from elsewhere (owner, 15 Dec 2026); NeverBounce checks it before email 1.
    const notOk = str(b.contact_name).trim() ? await contactReadOffPage(str(b.contact_name), email, source, check, pageText) : "no named person on the page";
    if (notOk) { dropped.push(`${brand}: ${notOk}`); continue; }
    // No address printed anywhere: work one out from the name and the brand's domain (owner, 15 Dec 2026).
    if (!email) {
      const pick = await pickAddress(env, { name: str(b.contact_name), domain: brandDomain(str(b.email_domain), source, brand) }, now);
      if (!pick.ok) { dropped.push(`${brand}: ${"why" in pick ? pick.why : `the address is not worked out yet (${pick.wait})`}`); continue; }
      email = pick.email;
    }
    const lead = { eventId: ev.id, brand, category: cat || null, contactName: str(b.contact_name) || null, contactEmail: email, contactSourceUrl: source, whyFit: [str(b.why_fit), afford.line].filter(Boolean).join(" "), firmScope: card.firm_scope };
    if (await (open ? queueDeal(env, lead, now) : addProspect(env, { ...lead, topic: ev.topic as string }, now))) {
      (open ? added : listed).push(`${brand} (${monthWords(ev.month)})`);
      count += 1;
    }
  }
  return { event_id: ev.id, month: ev.month, part, added, listed, dropped, queued: mp.queued, wayIn: mp.wayIn, changed: mp.changed };
}

/**
 * The public reason this brand can pay a $10,000 sponsorship: a size of BIG or MID, one fact, and a page that
 * says it and answers. Anything less is left out by name. The line is our own note (why_fit): it is never put
 * in an email to a brand.
 */
async function affordEvidence(b: Record<string, unknown>, check: (u: string) => Promise<boolean>): Promise<{ why: string } | { line: string }> {
  const size = str(b.size).toUpperCase();
  if (size === "SMALL") return { why: "too small for a $10,000 sponsorship" };
  if (size !== "BIG" && size !== "MID") return { why: "not sized as a big or medium company" };
  const claim = str(b.afford_evidence);
  if (!claim) return { why: "no public fact shows it can afford $10K" };
  const url = str(b.afford_evidence_url);
  if (!isUrl(url)) return { why: "no page for the claim that it can afford $10K" };
  if (!(await check(url))) return { why: "the page for the claim that it can afford $10K does not answer" };
  return { line: `Can afford $10K: ${claim} (${url})` };
}

// ── Wynn: the trend story ───────────────────────────────────────────────────────────────────────

async function runTrendStory(env: Env, card: SweepCard, now: Date, search: TlcSearch, link: (u: string) => Promise<LinkCheck>): Promise<TlcRunResult> {
  const found = await search(env, actorFor(WYNN, card.firm_scope), buildTrendPrompt(await storedPlaybook(env), await researchLibrary(env, card.firm_scope)));
  if (!found.ok) return searchFailed(env, card, "Wynn", found, now);
  const raw = jsonIn(found.text) ?? {};
  const story = str(raw.story);
  // A citation [n] is the nth entry of Wynn's own list, so numbers are read against it before any entry is dropped.
  const listed = ((raw.sources as Array<Record<string, unknown>>) ?? []).map((s) => ({ title: str(s.title), publisher: str(s.publisher) || null, url: str(s.url), published_on: str(s.published_on) || null, claim: str(s.claim) }));
  const sources = listed.filter((s) => s.title && s.claim && isUrl(s.url));
  const cited = citedNumbers(story);
  const live: typeof sources = [];
  const dead: typeof sources = [];
  // A page that turned our check away was never opened: it is not dead, and it is not one of the live ones.
  const refused: Array<(typeof sources)[number] & { status: number | null }> = [];
  const failed: string[] = [];
  for (const s of sources) {
    const seen = await link(s.url);
    if (seen.dead) {
      dead.push(s);
      failed.push(`${s.url} (${seen.status === null ? "no answer" : `answered ${seen.status}`})`);
    } else if (seen.refused) refused.push({ ...s, status: seen.status });
    else live.push(s);
  }
  const unopened = refused.length ? `${refused.length} that would not open to our check: ${refused.map((s) => `${s.url} (answered ${s.status})`).join("; ")}` : "";
  // A citation to a dead page is a claim we cannot show; three opened pages is the least a story stands on.
  const deadUrls = new Set(dead.map((d) => d.url));
  if (!story || live.length < 3 || cited.some((n) => deadUrls.has(listed[n - 1]?.url ?? ""))) {
    return nothingGood(env, card, "Wynn", `The story did not stand on live sources (${live.length} live, ${dead.length} dead${story ? "" : ", no story"}${unopened ? `, ${unopened}` : ""}). Point Wynn at sources, or reply "try again".${failed.length ? ` Did not open: ${failed.join("; ")}.` : ""}`);
  }
  // The stored text says itself which of its numbers our check never opened: the reader has no other place to learn it.
  const unseen = cited.flatMap((n) => {
    const page = listed[n - 1];
    if (page && live.includes(page)) return [];
    const turned = page && refused.find((r) => r.url === page.url);
    return [turned ? `[${n}] ${turned.url} (answered ${turned.status})` : `[${n}] (no page we could check)`];
  });
  const stored = unseen.length ? `Not opened by our check, so not confirmed: ${unseen.join("; ")}.\n\n${story}` : story;
  const quarter = quarterOf(now);
  const storyId = `tls_${crypto.randomUUID()}`;
  await env.WP_OS_DB.prepare("INSERT INTO tlc_story (id, quarter, story, card_id) VALUES (?1, ?2, ?3, ?4)").bind(storyId, quarter, stored, card.id).run();
  for (const s of live) {
    await env.WP_OS_DB.prepare("INSERT INTO tlc_source (id, story_id, title, publisher, url, published_on, claim, checked_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")
      .bind(`tsrc_${crypto.randomUUID()}`, storyId, s.title, s.publisher, s.url, s.published_on, s.claim, now.toISOString()).run();
  }
  /*
   * BACKGROUND, NOT A DECISION (owner, 22 Oct 2026: "what is this TLC trend story? does it need to be emailed?").
   * The story and every fact under it go into the research library on the Rooms page, dated and sourced,
   * and nobody is emailed. Parker and Wynn read the library whenever they build or sell a club.
   */
  await addResearch(env, { kind: "TREND_STORY", title: `Trend story ${quarter}`, body: stored, foundAt: now.toISOString(), foundBy: "Wynn", cardId: card.id, firmScope: card.firm_scope });
  // A refused page goes into the library marked as not opened. It gets no tlc_source row: that table is the checked pages.
  for (const s of [...live.map((p) => ({ ...p, body: null })), ...refused.map((p) => ({ ...p, body: notOpened(p.status) }))]) await addResearch(env, { kind: "TREND_STORY", title: s.claim, body: s.body, sourceTitle: `${s.title}${s.publisher ? `, ${s.publisher}` : ""}`, sourceUrl: s.url, publishedOn: s.published_on, foundAt: now.toISOString(), foundBy: "Wynn", cardId: card.id, firmScope: card.firm_scope });
  // Wynn's research feeds the ideas list, each labelled with where it came from.
  const ideaNames: string[] = [];
  for (const i of ((raw.topic_ideas as Array<Record<string, unknown>>) ?? []).slice(0, 5)) {
    const topic = str(i.topic);
    if (!topic || !isIdeaOrigin(i.origin) || i.origin === "OWNER_IDEA" || i.origin === "SUGGESTED_LIST") continue;
    await upsertIdea(env, { topic, origin: i.origin, suggestedBy: "Wynn", suggestedAt: now.toISOString(), note: str(i.reason) || null, sourceRef: card.id, firmScope: card.firm_scope });
    const url = str(i.source_url);
    const seen = isUrl(url) ? await link(url) : null;
    await addResearch(env, { kind: i.origin === "BRANDS_SPENDING" ? "BRAND_SPEND" : "TREND", title: str(i.reason) || topic, body: seen?.refused ? notOpened(seen.status) : null, topic, sourceTitle: str(i.source_title) || null, sourceUrl: seen && !seen.dead ? url : null, foundAt: now.toISOString(), foundBy: "Wynn", cardId: card.id, firmScope: card.firm_scope });
    ideaNames.push(`${topic} (${TLC_IDEA_ORIGIN_LABEL[i.origin]})`);
  }
  await finish(env, card.id, `• Trend story ${quarter} stored with ${live.length} live sources${unopened ? `, ${unopened}` : ""}.${ideaNames.length ? ` Ideas added to the list: ${ideaNames.join("; ")}.` : ""}`);
  return { finished: true, blocked: false, progressed: false, detail: `trend story ${quarter} written` };
}

/** What the Research library says under a page that turned our check away. */
const notOpened = (status: number | null): string => `Not opened: this page would not open to our check (answered ${status}), so we have not confirmed what it says.`;

/** The numbers a story cites, in order: [3], each of [1, 2], and every one of a range like [1-3] (a very wide one gives its ends). */
const citedNumbers = (story: string): number[] =>
  [...new Set([...story.matchAll(/\[(\d+(?:\s*[,\u2013-]\s*\d+)*)\]/g)].flatMap((m) => m[1]!.split(",").flatMap((part) => {
    const ends = part.split(/[\u2013-]/).map(Number);
    const from = ends[0]!, to = ends[ends.length - 1]!;
    return to > from && to - from < 50 ? Array.from({ length: to - from + 1 }, (_, k) => from + k) : ends;
  })))].sort((a, b) => a - b);

// ── Wynn: the partners' decision on one brand ──────────────────────────────────────────────────

export async function openDecisionCard(env: Env, deal: TlcDealRow, now: Date): Promise<string> {
  const ev = await env.WP_OS_DB.prepare("SELECT month, topic FROM tlc_event WHERE id = ?1").bind(deal.event_id).first<{ month: string; topic: string }>();
  const out = await openCard(env, {
    title: `Wynn: ${deal.brand} for the ${ev?.topic ?? "TLC"} club (${ev ? monthWords(ev.month) : ""}) — yes, no or counter?`,
    kind: "TLC_SPONSOR_DECISION",
    owner: WYNN,
    description: `Deal ${deal.id}. Both partners get one email; the first reply decides.`,
    nextAction: "Email both partners the offer, the recommendation and the net if we say yes; wait for yes, no or counter.",
    firmScope: deal.firm_scope,
  });
  await env.WP_OS_DB.prepare("UPDATE tlc_deal SET decision_card_id = ?2, updated_at = ?3 WHERE id = ?1").bind(deal.id, out.cardId, now.toISOString()).run();
  return out.cardId;
}

async function runDecision(env: Env, card: SweepCard, now: Date): Promise<TlcRunResult> {
  const deal = await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE decision_card_id = ?1").bind(card.id).first<TlcDealRow>();
  if (!deal) return nothingGood(env, card, "Wynn", "The deal this decision was for is gone. Drop the card.");
  const ev = (await env.WP_OS_DB.prepare("SELECT * FROM tlc_event WHERE id = ?1").bind(deal.event_id).first<TlcEventRow>())!;
  const row = await env.WP_OS_DB.prepare("SELECT block_answer, block_answered_by, blocked_at FROM work_card WHERE id = ?1").bind(card.id).first<{ block_answer: string | null; block_answered_by: string | null; blocked_at: string | null }>();
  const offer = { brand: deal.brand, topic: ev.topic ?? "", month: ev.month, cashUsd: deal.cash_offer_usd ?? 0, inKind: deal.in_kind_offer, inKindValueUsd: deal.in_kind_value_usd ?? 0, wants: deal.wants };

  if (row?.block_answer) {
    const d = parseDecisionReply(row.block_answer);
    if (d.kind === "UNCLEAR") {
      const why = await blockCard(env, card, { reason: "a_question_for_you", trying: card.title, employee: "Wynn", detail: `I could not read "${row.block_answer.slice(0, 120)}" as a decision. Reply "yes", "no" or "counter $X".` });
      return { finished: false, blocked: true, progressed: false, detail: why };
    }
    const by = row.block_answered_by ?? "a partner";
    if (d.kind === "YES") {
      const refusal = await signingRefusalFor(env, deal.id, undefined, by);
      if (refusal) {
        const why = await blockCard(env, card, { reason: "a_question_for_you", trying: card.title, employee: "Wynn", detail: `I did not record that yes: ${refusal}. Reply "no", or change the other sponsor first.` });
        return { finished: false, blocked: true, progressed: false, detail: why };
      }
      const due = new Date(Math.min(Date.parse(`${ev.event_date}T00:00:00Z`) - 14 * 86_400_000, now.getTime() + 14 * 86_400_000)).toISOString().slice(0, 10);
      const agreement = sponsorshipAgreement({ brand: deal.brand, topic: ev.topic ?? "", eventDate: clubDateWords(ev), cashUsd: offer.cashUsd, inKind: deal.in_kind_offer, deliverables: deal.wants });
      const invoice = invoiceNote({ brand: deal.brand, topic: ev.topic ?? "", month: ev.month, cashUsd: offer.cashUsd, dueDate: due, paymentUrl: ev.sponsor_payment_url });
      await env.WP_OS_DB.prepare("UPDATE tlc_deal SET stage = 'AGREED', decision = 'YES', decision_by = ?2, updated_at = ?3 WHERE id = ?1").bind(deal.id, by, now.toISOString()).run();
      await finish(env, card.id, `• ${by} said yes. Deal AGREED.\n\n${invoice}\n\n${agreement}`);
    } else if (d.kind === "NO") {
      await env.WP_OS_DB.prepare("UPDATE tlc_deal SET stage = 'DECLINED', decision = 'NO', decision_by = ?2, stop_reason = COALESCE(stop_reason, 'DECLINED'), updated_at = ?3 WHERE id = ?1").bind(deal.id, by, now.toISOString()).run();
      await finish(env, card.id, `• ${by} said no. Deal DECLINED; Wynn thanks the brand when sending is on.`);
    } else {
      await env.WP_OS_DB.prepare("UPDATE tlc_deal SET stage = 'CALL', decision = 'COUNTER', decision_by = ?2, counter_usd = ?3, updated_at = ?4 WHERE id = ?1").bind(deal.id, by, d.amountUsd, now.toISOString()).run();
      await finish(env, card.id, `• ${by} countered at $${d.amountUsd.toLocaleString("en-US")}. Deal back to CALL to take the counter to the brand.`);
    }
    await appendEvent(env, { eventType: "tlc.decision", actorType: "firm_user", actorId: by, objectType: "tlc_deal", objectId: deal.id, firmScope: deal.firm_scope, payload: { decision: d.kind } });
    return { finished: true, blocked: false, progressed: false, detail: `decision: ${d.kind}` };
  }

  // First pass: one email to each partner, then wait for the reply (which answers this card's block).
  const econ = await economicsFor(env, ev);
  const mail = decisionEmail(offer, econ);
  await emailOwner(env, { kind: "money_decision", employee: "Wynn", email: mail, objectType: "work_card", objectId: card.id, cardId: card.id, cardKind: card.kind, firmScope: card.firm_scope });
  const why = await blockCard(env, card, { reason: "a_question_for_you", trying: card.title, employee: "Wynn", detail: `${mail.tldr} Reply "yes", "no" or "counter $X".` });
  return { finished: false, blocked: true, progressed: false, detail: why };
}

/** TLC brand sales, asked of the one function that decides outside email. */
async function tlcOutside(env: Env): Promise<{ allowed: boolean; code: string; reason: string }> {
  return outsideEmailAllowed(env, { job: TLC_BRAND_SALES_JOB });
}

// ── Routes (partners) ───────────────────────────────────────────────────────────────────────────

async function requireManage(ctx: RouteContext): Promise<Actor | Response> {
  const actor = actorFromIdentity(ctx.identity!);
  const authz = await authorize(ctx.env, actor, "sponsor.manage", { objectType: "sponsor_prospect", firmScope: "west-peek" });
  if (authz.decision !== "ALLOW") return json({ error: "forbidden", detail: authz.reason }, { status: 403 });
  return actor;
}

/** GET /api/tlc — every club, its money, its deals, and the send gate (with its reasons). */
export async function handleTlcOverview(ctx: RouteContext): Promise<Response> {
  const a = await requireManage(ctx);
  if (a instanceof Response) return a;
  const now = new Date();
  const events = await eventsFrom(ctx.env, "SELECT * FROM tlc_event ORDER BY month");
  const out = [];
  for (const ev of events) {
    const econ = await economicsFor(ctx.env, ev);
    out.push({ ...ev, days_out: daysUntil(ev.event_date, now), economics: econ, seats: seatsOf(ev), deals: await dealsFor(ctx.env, ev.id) });
  }
  const settings = await tlcSettings(ctx.env);
  const held = (await ctx.env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM tlc_drip_message WHERE state = 'HELD'").first<{ n: number }>())?.n ?? 0;
  return json({
    events: out.map((e) => ({ ...e, one_pager_url: e.topic ? onePagerUrl(e.id) : null })),
    send_gate: await brandGateFor(ctx.env),
    approvals: await approvalsView(ctx.env, settings),
    settings,
    held_emails: held,
    ideas: await ideasWithNotes(ctx.env),
    research_links: await researchLinks(ctx.env),
    playbook_document_id: settings[PLAYBOOK_DOCUMENT_SETTING] ?? null,
    research: (await researchLibrary(ctx.env)).map((r) => ({ ...r, kind_label: TLC_RESEARCH_LABEL[r.kind] })),
  });
}

const ideaSchema = z.object({ topic: z.string().trim().min(2).max(160), note: z.string().trim().max(600).optional(), preferred_month: z.string().regex(/^\d{4}-\d{2}$/).optional() });

/** POST /api/tlc/ideas — a partner adds a topic idea to the list. It is labelled theirs and Parker reads it first. */
export async function handleTlcIdeaAdd(ctx: RouteContext): Promise<Response> {
  const actor = actorFromIdentity(ctx.identity!);
  if (actor.type !== "HUMAN") return json({ error: "forbidden", detail: "only a partner adds an idea here" }, { status: 403 });
  const a = await requireManage(ctx);
  if (a instanceof Response) return a;
  const parsed = ideaSchema.safeParse(await ctx.request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input", detail: "an idea needs a topic (2–160 characters)" }, { status: 400 });
  const who = PARTNERS.find((p) => p.firmUserId === actor.firmUserId)?.firstName ?? ctx.identity!.id;
  await upsertIdea(ctx.env, { topic: parsed.data.topic, origin: "OWNER_IDEA", suggestedBy: who, suggestedAt: new Date().toISOString(), note: parsed.data.note ?? null, preferredMonth: parsed.data.preferred_month ?? null, sourceRef: "rooms_tab" });
  return json({ ok: true, ideas: await ideasFor(ctx.env) });
}

/**
 * POST /api/tlc/ideas/:id/drop and /restore — a partner sets an idea aside or brings it back. A dropped idea
 * stays on the list, marked, with who dropped it and when. Nothing is ever deleted.
 */
export async function handleTlcIdeaStatus(ctx: RouteContext): Promise<Response> {
  const actor = actorFromIdentity(ctx.identity!);
  if (actor.type !== "HUMAN") return json({ error: "forbidden", detail: "only a partner drops or restores an idea" }, { status: 403 });
  const a = await requireManage(ctx);
  if (a instanceof Response) return a;
  const drop = new URL(ctx.request.url).pathname.endsWith("/drop");
  const now = new Date().toISOString();
  const res = drop
    ? await ctx.env.WP_OS_DB.prepare("UPDATE tlc_idea SET status = 'DROPPED', dropped_by = ?2, dropped_at = ?3, updated_at = ?3 WHERE id = ?1").bind(ctx.params.id, ctx.identity!.id, now).run()
    : await ctx.env.WP_OS_DB.prepare("UPDATE tlc_idea SET status = 'LATER', status_month = NULL, dropped_by = NULL, dropped_at = NULL, updated_at = ?2 WHERE id = ?1 AND status = 'DROPPED'").bind(ctx.params.id, now).run();
  if (!res.meta.changes) return json({ error: "not_found", detail: "no idea by that id to change" }, { status: 404 });
  return json({ ok: true, ideas: await ideasFor(ctx.env) });
}

// ── Notes on an idea, and the research pages (owner, 23 Oct 2026) ─────────────────────────────

export interface TlcIdeaNoteRow { id: string; idea_id: string; body: string; author: string; created_at: string }
export interface TlcResearchLinkRow { id: string; title: string; url: string; added_by: string; added_at: string }

/** Every idea with its origin label and its notes, oldest note first. */
export async function ideasWithNotes(env: Env, firmScope = "west-peek"): Promise<Array<TlcIdeaRow & { origin_label: string; notes: TlcIdeaNoteRow[] }>> {
  const notes = (await env.WP_OS_DB.prepare("SELECT id, idea_id, body, author, created_at FROM tlc_idea_note WHERE firm_scope = ?1 ORDER BY created_at, id").bind(firmScope).all<TlcIdeaNoteRow>()).results ?? [];
  return (await ideasFor(env, firmScope)).map((i) => ({ ...i, origin_label: TLC_IDEA_ORIGIN_LABEL[i.origin], notes: notes.filter((n) => n.idea_id === i.id) }));
}

export async function researchLinks(env: Env, firmScope = "west-peek"): Promise<TlcResearchLinkRow[]> {
  return (await env.WP_OS_DB.prepare("SELECT id, title, url, added_by, added_at FROM tlc_research_link WHERE firm_scope = ?1 ORDER BY added_at DESC, id").bind(firmScope).all<TlcResearchLinkRow>()).results ?? [];
}

const ideaNoteSchema = z.object({ body: z.string().trim().min(2).max(600) });

/** POST /api/tlc/ideas/:id/notes — a partner adds a note under an idea. Who and when are kept; nothing is edited or deleted. */
export async function handleTlcIdeaNote(ctx: RouteContext): Promise<Response> {
  const actor = actorFromIdentity(ctx.identity!);
  if (actor.type !== "HUMAN") return json({ error: "forbidden", detail: "only a partner adds a note to an idea" }, { status: 403 });
  const a = await requireManage(ctx);
  if (a instanceof Response) return a;
  const parsed = ideaNoteSchema.safeParse(await ctx.request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input", detail: "a note needs a few words (2–600 characters)" }, { status: 400 });
  const idea = await ctx.env.WP_OS_DB.prepare("SELECT id, firm_scope FROM tlc_idea WHERE id = ?1").bind(ctx.params.id).first<{ id: string; firm_scope: string }>();
  if (!idea) return json({ error: "not_found", detail: "no idea by that id" }, { status: 404 });
  const who = PARTNERS.find((p) => p.firmUserId === actor.firmUserId)?.firstName ?? ctx.identity!.id;
  await ctx.env.WP_OS_DB.prepare("INSERT INTO tlc_idea_note (id, idea_id, body, author, created_at, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
    .bind(`tln_${crypto.randomUUID()}`, idea.id, parsed.data.body, who, new Date().toISOString(), idea.firm_scope).run();
  return json({ ok: true, ideas: await ideasWithNotes(ctx.env) });
}

const researchLinkSchema = z.object({ title: z.string().trim().min(2).max(160), url: z.string().trim().url().max(500).refine((u) => /^https:\/\//i.test(u), "https only") });

/** POST /api/tlc/research-links — a partner adds a research page (title + link) to the Research library. */
export async function handleTlcResearchLinkAdd(ctx: RouteContext): Promise<Response> {
  const actor = actorFromIdentity(ctx.identity!);
  if (actor.type !== "HUMAN") return json({ error: "forbidden", detail: "only a partner adds a research link" }, { status: 403 });
  const a = await requireManage(ctx);
  if (a instanceof Response) return a;
  const parsed = researchLinkSchema.safeParse(await ctx.request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input", detail: "a research link needs a title and an https:// address" }, { status: 400 });
  const who = PARTNERS.find((p) => p.firmUserId === actor.firmUserId)?.firstName ?? ctx.identity!.id;
  await ctx.env.WP_OS_DB.prepare("INSERT INTO tlc_research_link (id, title, url, added_by, added_at, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5, 'west-peek')")
    .bind(`trl_${crypto.randomUUID()}`, parsed.data.title, parsed.data.url, who, new Date().toISOString()).run();
  return json({ ok: true, research_links: await researchLinks(ctx.env) });
}

const settingSchema = z.object({
  what: z.enum(["pitch", "playbook", "brand_send_on", "brand_send_off", "call_link", "hands_off_on", "hands_off_off"]),
  /** The hash of the content the partner was shown. An approval of anything else is refused. */
  hash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  call_link: z.string().url().max(400).optional(),
});

/** Partners only: the two people in the partner registry, signed in as themselves. */
function partnerOf(ctx: RouteContext): (typeof PARTNERS)[number] | null {
  const actor = actorFromIdentity(ctx.identity!);
  if (actor.type !== "HUMAN") return null;
  return PARTNERS.find((p) => p.firmUserId === actor.firmUserId) ?? null;
}

/**
 * POST /api/tlc/approve — the brand-send screen's buttons. PARTNERS ONLY. An approval is of exact
 * content: the request carries the hash of what the partner was shown, it must equal the hash of
 * what would be sent now, and that hash is what is stored. "Start sending" is refused until both
 * approvals hold for the current content; "Stop sending" always works.
 */
export async function handleTlcApprove(ctx: RouteContext): Promise<Response> {
  const partner = partnerOf(ctx);
  if (!partner) return json({ error: "forbidden", detail: "only a partner approves" }, { status: 403 });
  const a = await requireManage(ctx);
  if (a instanceof Response) return a;
  const parsed = settingSchema.safeParse(await ctx.request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input" }, { status: 400 });
  const now = new Date().toISOString();
  const set = (key: string, value: string) =>
    ctx.env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value, set_by, set_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_by = excluded.set_by, set_at = excluded.set_at")
      .bind(key, value, ctx.identity!.id, now).run();
  const w = parsed.data.what;
  const hashes = await contentHashes(ctx.env);
  if (w === "pitch" || w === "playbook") {
    const current = w === "pitch" ? hashes.pitch : hashes.playbook;
    if (parsed.data.hash !== current) {
      return json({ error: "changed", detail: `the ${w === "pitch" ? "brand pitch" : "playbook"} changed since this page loaded; look at it again, then approve` }, { status: 409 });
    }
    // Drafts written from the words this approval replaces are withdrawn first (services/tlcFollowUpWords.ts).
    if (w === "pitch") await (await import("./tlcFollowUpWords")).withdrawReplacedWords(ctx.env, "west-peek", new Date());
    await set(w === "pitch" ? PITCH_APPROVAL_HASH_SETTING : PLAYBOOK_APPROVAL_HASH_SETTING, current);
    // The words approved, kept so a later change can be listed line by line (services/tlcSendPause.ts).
    const { APPROVED_TEXT_SETTING } = await import("./tlcSendPause");
    await set(APPROVED_TEXT_SETTING[w], (await contentTexts(ctx.env))[w]);
    // Approving the pitch approves its template too (shared `pitchApprovalState`): later months need no new approval.
    if (w === "pitch") await approvePitchTemplate(ctx.env, ctx.identity!.id);
  }
  if (w === "call_link") {
    if (!parsed.data.call_link || !/^https:\/\//.test(parsed.data.call_link)) return json({ error: "invalid_input", detail: "a call link starts with https://" }, { status: 400 });
    await set(CALL_LINK_SETTING, parsed.data.call_link);
  }
  if (w === "brand_send_off") await set(BRAND_SEND_SETTING, "off");
  // HANDS OFF UNTIL MONEY OR BOOKING (owner, 15 Dec 2026; shared/tlc/handsOff.ts): a partner's switch, default off.
  if (w === "hands_off_on" || w === "hands_off_off") {
    await set(HANDS_OFF_SETTING, w === "hands_off_on" ? "on" : "off");
  }
  if (w === "brand_send_on") {
    const s = await tlcSettings(ctx.env);
    // Turning sending on must not ask her to approve the old words: the plan's emails are approved one by one.
    if (!(await planLoaded(ctx.env)) && (pitchApprovalState(s, hashes) !== "APPROVED" || approvalState(s, PLAYBOOK_APPROVAL_HASH_SETTING, hashes.playbook, hashes.playbookWords) !== "APPROVED")) {
      return json({ error: "not_approved", detail: "approve the current brand pitch and playbook first" }, { status: 409 });
    }
    await set(BRAND_SEND_SETTING, "on");
  }
  await appendEvent(ctx.env, { eventType: "tlc.setting", actorType: "firm_user", actorId: ctx.identity!.id, objectType: "tlc_setting", objectId: w, payload: { what: w, hash: parsed.data.hash ?? null } });
  const settings = await tlcSettings(ctx.env);
  return json({ ok: true, send_gate: await brandGateFor(ctx.env), approvals: await approvalsView(ctx.env, settings) });
}

const dealPatch = z.object({
  stage: z.enum(["PROSPECT", "PITCHED", "CALL", "WAITING_ON_OWNERS", "AGREED", "PAID", "DELIVERED", "DECLINED", "STOPPED"]).optional(),
  // Never capped (owner, 22 Oct 2026): any custom amount.
  cash_offer_usd: z.number().min(0).finite().optional(),
  in_kind_offer: z.string().max(500).nullish(),
  in_kind_value_usd: z.number().min(0).max(1_000_000).optional(),
  wants: z.string().max(1000).nullish(),
  tier: z.enum(["TITLE", "PARTNER", "LEAD", "PRESENTING", "PRODUCT"]).optional(),
  // From the brand's research: large enough to fund a whole room. Only then does its sheet show Title (4 Nov 2026).
  large_brand: z.boolean().optional(),
});

/** POST /api/tlc/deals/:id — record the offer after a call; WAITING_ON_OWNERS opens the decision. */
export async function handleTlcDeal(ctx: RouteContext): Promise<Response> {
  const a = await requireManage(ctx);
  if (a instanceof Response) return a;
  const parsed = dealPatch.safeParse(await ctx.request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input", issues: parsed.error.issues }, { status: 400 });
  const deal = await ctx.env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = ?1").bind(ctx.params.id).first<TlcDealRow>();
  if (!deal) return json({ error: "not_found" }, { status: 404 });
  const p = parsed.data;
  if (p.stage) {
    const problem = stageMoveProblem(deal.stage, p.stage);
    if (problem) return json({ error: "bad_stage", detail: problem }, { status: 409 });
    // Before anything is written: a signing the plan refuses stops no other sponsor either.
    if (isSigned(p.stage)) {
      const refusal = await signingRefusalFor(ctx.env, deal.id, undefined, ctx.identity?.email);
      if (refusal) return json({ error: "sponsor_limit", detail: refusal }, { status: 409 });
    }
    // ONE FRONTIER-MODEL COMPANY PER CLUB: the first to say yes is seated; the others stop.
    if (["CALL", "WAITING_ON_OWNERS", "AGREED", "PAID", "DELIVERED"].includes(p.stage)) {
      const ev = await ctx.env.WP_OS_DB.prepare("SELECT sponsor_categories_json FROM tlc_event WHERE id = ?1").bind(deal.event_id).first<{ sponsor_categories_json: string | null }>();
      const frontierCats = list<{ category: string; frontier_model?: boolean }>(ev?.sponsor_categories_json).filter((c) => c.frontier_model).map((c) => c.category.toLowerCase());
      const isFrontier = (cat: string | null) => !!cat && frontierCats.includes(cat.toLowerCase());
      const yes = ((await ctx.env.WP_OS_DB.prepare("SELECT id, category FROM tlc_deal WHERE event_id = ?1 AND (yes_at IS NOT NULL OR stage IN ('CALL','WAITING_ON_OWNERS','AGREED','PAID','DELIVERED')) AND stage NOT IN ('DECLINED','STOPPED')").bind(deal.event_id).all<{ id: string; category: string | null }>()).results ?? []);
      const conflict = frontierConflict(yes.map((d) => ({ id: d.id, frontier: isFrontier(d.category) })), { id: deal.id, frontier: isFrontier(deal.category) });
      if (conflict) return json({ error: "frontier_model", detail: conflict }, { status: 409 });
      if (isFrontier(deal.category)) {
        await ctx.env.WP_OS_DB.prepare("UPDATE tlc_deal SET stage = 'STOPPED', next_send_at = NULL, updated_at = ?3 WHERE event_id = ?1 AND id != ?2 AND lower(category) IN (SELECT value FROM json_each(?4)) AND yes_at IS NULL AND stage IN ('PROSPECT','PITCHED')")
          .bind(deal.event_id, deal.id, new Date().toISOString(), JSON.stringify(frontierCats)).run();
      }
    }
    if (p.stage === "WAITING_ON_OWNERS" && !(p.cash_offer_usd ?? deal.cash_offer_usd) && !(p.in_kind_offer ?? deal.in_kind_offer)) {
      return json({ error: "no_offer", detail: "record what they offer before asking the partners" }, { status: 409 });
    }
  }
  const now = new Date();
  await ctx.env.WP_OS_DB.prepare(
    `UPDATE tlc_deal SET stage = COALESCE(?2, stage), cash_offer_usd = COALESCE(?3, cash_offer_usd), in_kind_offer = COALESCE(?4, in_kind_offer),
       in_kind_value_usd = COALESCE(?5, in_kind_value_usd), wants = COALESCE(?6, wants), next_send_at = CASE WHEN ?2 IS NOT NULL AND ?2 NOT IN ('PROSPECT','PITCHED') THEN NULL ELSE next_send_at END,
       tier = COALESCE(?8, tier), large_brand = COALESCE(?9, large_brand), yes_at = CASE WHEN yes_at IS NULL AND ?2 IN ('CALL','WAITING_ON_OWNERS','AGREED','PAID','DELIVERED') THEN ?7 ELSE yes_at END, updated_at = ?7 WHERE id = ?1`,
  ).bind(deal.id, p.stage ?? null, p.cash_offer_usd ?? null, p.in_kind_offer ?? null, p.in_kind_value_usd ?? null, p.wants ?? null, now.toISOString(), p.tier ?? null, p.large_brand === undefined ? null : p.large_brand ? 1 : 0).run();
  let decisionCard: string | null = null;
  if (p.stage === "WAITING_ON_OWNERS") decisionCard = await openDecisionCard(ctx.env, (await ctx.env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = ?1").bind(deal.id).first<TlcDealRow>())!, now);
  return json({ ok: true, decision_card_id: decisionCard });
}

const ticketSchema = z.object({
  buyer_email: z.string().email().max(200),
  buyer_name: z.string().max(160).nullish(),
  amount_usd: z.number(),
  fee_usd: z.number().min(0).max(10).nullish(),
  payment_ref: z.string().min(3).max(200),
  source: z.string().min(2).max(60),
  paid_at: z.string().max(40).optional(),
});

/**
 * POST /api/tlc/events/:id/tickets — record a PAID ticket from West Peek's payment tool (money in).
 * Refused past 40 seats, above $10, or as a free seat; idempotent on the payment reference.
 */
export async function handleTlcTicket(ctx: RouteContext): Promise<Response> {
  const a = await requireManage(ctx);
  if (a instanceof Response) return a;
  return json({ error: "guests_come_free", detail: "guests come free, so there is no ticket to record" }, { status: 409 });
}

/** The month as a brand would see it: the packet's own why-now and sources, never the quarterly trend story. */
export function clubViewOf(ev: TlcEventRow, priceUsd: number | null = null): TlcClubView {
  const packet = (() => { try { return JSON.parse(ev.packet_json ?? "{}") as Record<string, unknown>; } catch { return {}; } })();
  const s = (k: string): string | null => (typeof packet[k] === "string" && (packet[k] as string).trim() ? (packet[k] as string) : null);
  const sources = (Array.isArray(packet.sources) ? (packet.sources as Array<{ title?: unknown; url?: unknown }>) : [])
    .filter((x) => typeof x.url === "string" && /^https:\/\//.test(x.url as string))
    .map((x) => ({ title: String(x.title ?? x.url), url: String(x.url) }));
  return {
    topic: ev.topic ?? "",
    angle: ev.angle,
    month: ev.month,
    eventDate: ev.event_date,
    dateWords: ev.confirmed_date ? null : clubDateWords(ev),
    slot: ev.slot,
    whyNow: s("why_now"),
    sources,
    categories: list<{ category?: string; why?: string; example_brands?: string[]; tier?: unknown; bench?: unknown; excluded_brands?: string[]; featured?: string | null }>(ev.sponsor_categories_json).map((c) => ({
      category: String(c.category ?? ""), why: String(c.why ?? ""), example_brands: (c.example_brands ?? []).map(String),
      ...(isTlcTier(c.tier) ? { tier: c.tier } : {}), ...(c.bench === true ? { bench: true } : {}),
      ...(c.excluded_brands?.length ? { excluded_brands: c.excluded_brands.map(String) } : {}), ...(c.featured ? { featured: String(c.featured) } : {}),
      ...((c as { ai_partner?: unknown }).ai_partner === true ? { ai_partner: true } : {}), ...((c as { frontier_model?: unknown }).frontier_model === true ? { frontier_model: true } : {}),
    })),
    aiSegment: s("ai_segment"),
    seats: seatsOf(ev),
    handsOn: s("hands_on"),
    takeHome: s("take_home"),
    recap: ev.recap,
    priceUsd,
    ...(isPilot(ev) ? { pilot: true } : {}),
  };
}

export async function internalViewOf(env: Env, ev: TlcEventRow): Promise<TlcInternalView> {
  const deals = await dealsFor(env, ev.id);
  const agreed = deals.filter((d) => ["AGREED", "PAID", "DELIVERED"].includes(d.stage) && d.tier !== "PRODUCT");
  const inKind = deals.filter((d) => d.tier === "PRODUCT" && !["DECLINED", "STOPPED"].includes(d.stage) && (d.yes_at || ["CALL", "WAITING_ON_OWNERS", "AGREED", "PAID", "DELIVERED"].includes(d.stage)));
  const idea = await env.WP_OS_DB.prepare("SELECT origin FROM tlc_idea WHERE status = 'PICKED' AND status_month = ?1 ORDER BY updated_at DESC LIMIT 1").bind(ev.month).first<{ origin: string }>().catch(() => null);
  const money = await planMoney(env);
  const committedUsd = agreed.reduce((n, d) => n + (d.cash_offer_usd ?? 0), 0);
  return {
    ...clubViewOf(ev, money.priceUsd),
    budgetUsd: spendBudgetUsd(committedUsd, money),
    origin: idea?.origin ?? null,
    status: ev.status,
    vetoUntil: ev.veto_until,
    committedUsd,
    committedPartners: agreed.length,
    pitchUrl: ev.pitch_token ? pitchPublicUrl(ev.pitch_token) : null,
    inKind: inKind.map((d) => ({ brand: d.brand, what: d.in_kind_offer })),
    backup: (() => { const b = backupOf(ev); return b && ev.switch_deadline && !b.applied_at ? { topic: b.topic, angle: b.angle, deadline: ev.switch_deadline } : null; })(),
    decidedBy: (() => { try { const d = (JSON.parse(ev.packet_json ?? "{}") as { decided_by?: string; decided_on?: string }); return d.decided_by ? `chosen by ${d.decided_by}${d.decided_on ? `, ${d.decided_on}` : ""}` : null; } catch { return null; } })(),
  };
}

const sha256 = async (text: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/**
 * What an approval is OF: the exact brand pitches that would be sent now (every upcoming month with
 * a topic), and the exact playbook text. Any change to either changes its hash and clears the approval.
 */
export async function contentHashes(env: Env): Promise<ContentHashes> {
  const evs = await eventsFrom(env, "SELECT * FROM tlc_event WHERE topic IS NOT NULL AND status NOT IN ('DONE','CANCELLED') ORDER BY month");
  const words = await contentTexts(env);
  const { priceUsd } = await planMoney(env);
  return {
    pitch: await sha256(evs.map((e) => `${e.month}\n${renderBrandPitch(clubViewOf(e, priceUsd))}`).join("\n\n")),
    playbook: await sha256(TLC_PLAYBOOK.join("\n")),
    pitchWords: words.pitch,
    playbookWords: words.playbook,
    pitchTemplate: await sha256(PITCH_TEMPLATE_VIEWS.map((v) => renderBrandPitch(v)).join("\n\n")),
    pitchTemplateWords: words.pitchTemplate,
    clubWordsWithPrice: evs.filter((e) => clubWordsNamePrice(clubOwnWords(clubViewOf(e)))).map((e) => e.month),
  };
}

/**
 * THE PITCH AS A TEMPLATE (16 Dec 2026, shared `pitchApprovalState`): the same pages rendered for two fixed placeholder
 * clubs, one regular and one free pilot, so every fixed sentence, the layout and the partner prices are in it and no
 * month's topic is. Each placeholder field is filled so every optional section shows.
 */
const PLACEHOLDER_CLUB: TlcClubView = {
  topic: "[topic]", angle: "[angle]", month: TLC_FIRST_MONTH, eventDate: defaultEventDate(TLC_FIRST_MONTH), slot: "EVENING",
  whyNow: "[why now]", sources: [{ title: "[source]", url: "https://example.com/source" }],
  categories: [
    { category: "[category]", why: "[why]", example_brands: ["[brand]"] },
    { category: "[category 2]", why: "[why 2]", example_brands: ["[brand 2]"], tier: "TITLE", featured: "[featured brand]", ai_partner: true },
  ],
  aiSegment: "[ai segment]", seats: { min: 25, max: 40 }, handsOn: "[hands on]", takeHome: "[take home]", recap: null,
};
export const PITCH_TEMPLATE_VIEWS: readonly TlcClubView[] = [PLACEHOLDER_CLUB, { ...PLACEHOLDER_CLUB, pilot: true }];

/** A month's own words in its pitch (Parker's and the partners'), never the template's: what the price check reads. */
export function clubOwnWords(v: TlcClubView): string {
  return [v.topic, v.angle, v.whyNow, v.aiSegment, v.handsOn, v.takeHome, v.recap, ...v.sources.map((x) => x.title),
    ...v.categories.flatMap((c) => [c.category, c.why, ...(c.example_brands ?? []), c.featured ?? null])].filter((x): x is string => typeof x === "string").join("\n");
}

/**
 * HER EXACT APPROVAL CARRIES TO THE TEMPLATE, ONCE (16 Dec 2026). An exact approval she gave before the template was
 * kept approves the very template code that built those pages, so when the current pitch is approved exactly and no
 * template approval is on record, the template's hash and words are recorded beside it, set by the same person. Never
 * overwrites a template approval, and does nothing while the exact pitch is not approved.
 */
export async function carryPitchTemplateApproval(env: Env, now: Date = new Date()): Promise<boolean> {
  const settings = await tlcSettings(env);
  if (settings[PITCH_TEMPLATE_APPROVAL_HASH_SETTING]) return false;
  const hashes = await contentHashes(env);
  if (approvalState(settings, PITCH_APPROVAL_HASH_SETTING, hashes.pitch, hashes.pitchWords) !== "APPROVED" || !hashes.pitchTemplate) return false;
  const by = (await settingMeta(env, PITCH_APPROVAL_HASH_SETTING))?.set_by ?? "tlc_drip";
  const put = (key: string, value: string) => env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value, set_by, set_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO NOTHING").bind(key, value, by, now.toISOString()).run();
  await put(PITCH_TEMPLATE_APPROVAL_HASH_SETTING, hashes.pitchTemplate);
  await put(APPROVED_WORDS_SETTING[PITCH_TEMPLATE_APPROVAL_HASH_SETTING]!, hashes.pitchTemplateWords ?? "");
  await appendEvent(env, { eventType: "tlc.setting", actorType: "system", actorId: "tlc_drip", objectType: "tlc_setting", objectId: PITCH_TEMPLATE_APPROVAL_HASH_SETTING, payload: { what: "template carried from her exact pitch approval", by, hash: hashes.pitchTemplate } });
  return true;
}

/** Record the pitch template as approved with the exact pitch (her approval in the panel or by email). */
export async function approvePitchTemplate(env: Env, by: string, now: Date = new Date()): Promise<void> {
  const hashes = await contentHashes(env);
  if (!hashes.pitchTemplate) return;
  const put = (key: string, value: string) => env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value, set_by, set_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_by = excluded.set_by, set_at = excluded.set_at").bind(key, value, by, now.toISOString()).run();
  await put(PITCH_TEMPLATE_APPROVAL_HASH_SETTING, hashes.pitchTemplate);
  await put(APPROVED_WORDS_SETTING[PITCH_TEMPLATE_APPROVAL_HASH_SETTING]!, hashes.pitchTemplateWords ?? "");
}

/** What an approval is of, as the plain lines a person reads: what the "what changed" list is made from. */
export async function contentTexts(env: Env): Promise<{ pitch: string; playbook: string; pitchTemplate: string }> {
  const { priceUsd } = await planMoney(env);
  const evs = await eventsFrom(env, "SELECT * FROM tlc_event WHERE topic IS NOT NULL AND status NOT IN ('DONE','CANCELLED') ORDER BY month");
  const plain = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<(?:\/?(?:li|p|h1|h2|div|section|footer|ol|ul)\b)[^>]*>/g, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
  return {
    pitch: evs.map((e) => `${monthWords(e.month)}\n${plain(renderBrandPitch(clubViewOf(e, priceUsd)))}`).join("\n"),
    playbook: TLC_PLAYBOOK.join("\n"),
    pitchTemplate: PITCH_TEMPLATE_VIEWS.map((v) => plain(renderBrandPitch(v))).join("\n"),
  };
}

const settingMeta = async (env: Env, key: string): Promise<{ set_by: string | null; set_at: string | null } | null> =>
  env.WP_OS_DB.prepare("SELECT set_by, set_at FROM tlc_setting WHERE key = ?1").bind(key).first<{ set_by: string | null; set_at: string | null }>();

/** The switch screen's whole state, in plain words. */
export async function approvalsView(env: Env, settings: Record<string, string | null>) {
  const hashes = await contentHashes(env);
  const pitch = pitchApprovalState(settings, hashes);
  const playbook = approvalState(settings, PLAYBOOK_APPROVAL_HASH_SETTING, hashes.playbook, hashes.playbookWords);
  const pm = await settingMeta(env, PITCH_APPROVAL_HASH_SETTING);
  const bm = await settingMeta(env, PLAYBOOK_APPROVAL_HASH_SETTING);
  const evs = await eventsFrom(env, "SELECT * FROM tlc_event WHERE topic IS NOT NULL AND status NOT IN ('DONE','CANCELLED') ORDER BY month");
  return {
    pitch: { state: pitch, hash: hashes.pitch, approved_at: pitch === "NOT_APPROVED" ? null : pm?.set_at ?? null },
    playbook: { state: playbook, hash: hashes.playbook, approved_at: playbook === "NOT_APPROVED" ? null : bm?.set_at ?? null },
    sending: settings[BRAND_SEND_SETTING] === "on",
    hands_off: settings[HANDS_OFF_SETTING] === "on",
    pitches: evs.map((e) => ({ month: e.month, topic: e.topic, url: e.pitch_token ? pitchPublicUrl(e.pitch_token) : null, pdf_url: e.pitch_token ? `${pitchPublicUrl(e.pitch_token)}/pdf` : null })),
  };
}

const planSchema = z.object({
  seats_min: z.number().int().min(2).max(2000).optional(),
  seats_max: z.number().int().min(2).max(2000).optional(),
});

/**
 * POST /api/tlc/events/:id/plan — the partners size a club's room to its sponsors (60, 100, 150…)
 * and may change its sponsor goal (its cost budget is the goal less the $10,000 net). Partners only.
 */
export async function handleTlcPlan(ctx: RouteContext): Promise<Response> {
  const partner = partnerOf(ctx);
  if (!partner) return json({ error: "forbidden", detail: "only a partner sizes a club" }, { status: 403 });
  const parsed = planSchema.safeParse(await ctx.request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input", detail: "a room size is a whole number of people" }, { status: 400 });
  const ev = await ctx.env.WP_OS_DB.prepare("SELECT * FROM tlc_event WHERE id = ?1").bind(ctx.params.id).first<TlcEventRow>();
  if (!ev) return json({ error: "not_found" }, { status: 404 });
  const min = parsed.data.seats_min ?? seatsOf(ev).min;
  const max = parsed.data.seats_max ?? Math.max(min, seatsOf(ev).max);
  if (max < min) return json({ error: "invalid_input", detail: "the most people cannot be fewer than the fewest" }, { status: 400 });
  const now = new Date().toISOString();
  await ctx.env.WP_OS_DB.prepare("UPDATE tlc_event SET seats_min = ?2, seats_max = ?3, updated_at = ?4 WHERE id = ?1")
    .bind(ev.id, min, max, now).run();
  await appendEvent(ctx.env, { eventType: "tlc.plan", actorType: "firm_user", actorId: ctx.identity!.id, objectType: "tlc_event", objectId: ev.id, payload: { seats_min: min, seats_max: max } });
  return json({ ok: true, seats: { min, max } });
}

/** GET /api/tlc/events/:id/onepager — the internal one-pager; `?doc=pitch` shows the brand pitch. */
export async function handleTlcOnePager(ctx: RouteContext): Promise<Response> {
  const a = await requireManage(ctx);
  if (a instanceof Response) return a;
  const ev = await ctx.env.WP_OS_DB.prepare("SELECT * FROM tlc_event WHERE id = ?1").bind(ctx.params.id).first<TlcEventRow>();
  if (!ev?.topic) return json({ error: "not_found", detail: "no club with a topic by that id" }, { status: 404 });
  const doc = new URL(ctx.request.url).searchParams.get("doc") ?? "internal";
  // The backup's documents are in the OS (never in the email): ?doc=backup-pitch or ?doc=backup-internal.
  const b = backupOf(ev);
  const target = doc.startsWith("backup") ? (b ? backupRow(ev, b) : null) : ev;
  if (!target) return json({ error: "not_found", detail: "this month has no backup topic" }, { status: 404 });
  const html = doc.endsWith("pitch") ? renderBrandPitch(clubViewOf(target, (await planMoney(ctx.env)).priceUsd)) : renderInternalOnePager({ ...(await internalViewOf(ctx.env, target)), ...(doc.startsWith("backup") ? { backup: null, decidedBy: `the backup for ${ev.topic}` } : {}) });
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}

/**
 * GET /api/tlc-pitch/:token and /api/tlc-pitch/:token/pdf — THE PUBLIC BRAND PITCH (review B2: a
 * brand could not open the staff-only link). No login: the 128-bit token is the credential, it names
 * one month, and the page is read-only and carries nothing internal. Unknown token: 404, nothing else.
 */
export async function handleTlcPitchPublic(ctx: RouteContext): Promise<Response> {
  const token = String(ctx.params.token ?? "");
  if (!/^[0-9a-f]{32}$/.test(token)) return new Response("Not found", { status: 404 });
  const ev = await ctx.env.WP_OS_DB.prepare("SELECT * FROM tlc_event WHERE pitch_token = ?1 AND topic IS NOT NULL AND status NOT IN ('CANCELLED')").bind(token).first<TlcEventRow>();
  if (!ev) return new Response("Not found", { status: 404 });
  const html = renderBrandPitch(clubViewOf(ev, (await planMoney(ctx.env)).priceUsd));
  const headers = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" };
  if (new URL(ctx.request.url).pathname.endsWith("/pdf")) {
    const out = await renderHtmlPdf(ctx.env, html, { onePage: true });
    if (out.pdfBase64 === null) return new Response(html, { headers: { ...headers, "content-type": "text/html; charset=utf-8" } });
    const bytes = Uint8Array.from(atob(out.pdfBase64), (c) => c.charCodeAt(0));
    return new Response(bytes, { headers: { ...headers, "content-type": "application/pdf", "content-disposition": `inline; filename="The Learning Club - ${ev.topic!.replace(/[^\w &-]+/g, "")}.pdf"` } });
  }
  return new Response(html, { headers: { ...headers, "content-type": "text/html; charset=utf-8" } });
}
