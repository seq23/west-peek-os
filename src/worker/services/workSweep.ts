import { isTlcKind } from "../../shared/tlc/learningClub";
import { operatingStopped } from "./chiefControls";
import { PARTNERS, partnerByEmail } from "../../shared/registry/partners";
import { resolveStaleClarifications } from "./emailRouting";
import { askHeldShareQuestions } from "./driveShares";
import { refreshAllWorkingOn } from "./partnerProfile";
import type { Env } from "../env";
import { deferredItemsIn } from "../../shared/work/partnerPractices";
import { deferCard } from "./deferredWork";
import type { RouteContext } from "../router";
import type { FirmUserIdentity } from "../auth";
import { appendEvent, claimEvent } from "../events";
import { simoneStep, turnIsOnlyAStep, sendFridayNote } from "./stuckLadder";
import { DEVELOPER_ALARM_TO, WAITS_ON_REVIEW, fixedRefusal, stuckAlarmEmail, deterministicFault, type DeterministicFault } from "../../shared/work/stuckAlarm";
import { CHIEF_NAME } from "../../shared/work/supervision";
import { builtAt } from "../../shared/work/porterNotices";
import { centralDay } from "../../shared/centralDay";
import { sendDeveloperAlarm } from "./execEmail";
import { notifyPartners, notifyQuietly } from "./notifications";
import { deckStillBeingRead, workCard } from "./employeeWork";
import { runBeganAt } from "./liveSearch";
import { SEAT_WAIT_MINUTES, SEAT_WAIT_PREFIX, SPEND_SETTING_LANE, SPEND_SETTING_NAME, blockCard, currentSpendState, isSearchCallRefusal, releaseSpendSettingBlocks, resurfaceStaleBlocks, seatToWaitFor, spendStateJson, tellFaultStatus, type StoredBlock } from "./blocks";
import { resurfaceStalePreviews } from "./previewApproval";
import { isLpSeatWait, isSeatWait } from "../../shared/ai/seatOrder";
import { SEAT_UNAVAILABLE } from "../ai/subscriptionSeats";
import { STEPS_PER_TICK } from "../../shared/work/employeeLoop";
import { attemptsAllowedFor, isLaneFailure, readLaneFailure, type LaneFailure } from "../../shared/ai/laneFailure";

/** A Productions card, by kind — kept here (not imported) so the sweep and productions.ts do not import each other. */
function isProductionsKind(kind: string | null | undefined): boolean {
  return kind === "PRODUCTIONS_CUSTOMERS" || kind === "PRODUCTIONS_PRESS" || kind === "PRODUCTIONS_MONTHLY" || kind === "PRODUCTIONS_HIRE_SEARCH";
}
import { handArgs } from "./chiefWork";
import { replyToRequester } from "./requestReply";
import { PRODUCTIONS_PARTNER } from "../../shared/registry/partners";
import { confidentialSeatRead, privateCard } from "./partnerUnderstood";
import { businessesFor } from "../../shared/brain/brainSections";
import { PARTNER_SESSION_KIND, WEB_PROPERTY_CHANGE_KIND } from "../../shared/work/localJobs";
import { LOOK_CHIEFS, lookTitle, RESCUE_IS_HIGH } from "../../shared/work/agentWake";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { carriesAlertWords, carryWords, markAlertWords, markWords, turnIsDataOnly, wordsAreOutside } from "./alertMarks";
import { isFaultOnOurSide, isOurSideReason, isTechnicalBlock } from "../../shared/work/blocks";

/**
 * The sweep that works the cards employees own (14 Sep 2026).
 *
 * ─── The review that produced this, in the operator's words ─────────────────────────────────
 *
 * "the work in progress which is putting the incoming decks into the system should have been done
 * but they still say in progress" — four cards owned by Wyatt, IN_PROGRESS since 9 September,
 * never touched. And: "there needs to be a way to move a task from in progress to done or
 * automatically do that once its done and i can check it."
 *
 * ─── What was wrong, end to end ────────────────────────────────────────────────────────────
 *
 *   1. ASSIGNMENT DID NOT CAUSE WORK. `employeeWork.workCard` is the whole employee — four moves,
 *      each a governed model call — and it ran only when a person pressed the button on a card.
 *      A system that opens a card for an employee and then waits for the partner to press a button
 *      has assigned the work to the partner.
 *   2. "IN PROGRESS" MEANT NOTHING. A card could be in that state with zero runs behind it, so the
 *      word on the screen was not a fact about the work.
 *   3. AN OUTCOME TOLD NOBODY. A card going DONE or BLOCKED wrote a row. No notice reached a
 *      partner, so a finished job and an untouched one looked the same from Home.
 *   4. TWO RUNNERS, NO LOCK. The button and any automatic runner could work the same card at once
 *      and both spend model budget on it.
 *   5. FAILURE RETRIED FOR EVER, OR NEVER. A run that died (provider error, budget refusal) left
 *      the card exactly as it was, so an automatic runner would retry it every tick until the end
 *      of time, and a manual one would never know it had failed.
 *
 * ─── What this does about each ─────────────────────────────────────────────────────────────
 *
 *   1. A scheduled job (`employee_work_sweep`, every five minutes) calls `sweepOnce`, which works
 *      ONE waiting AI-owned card through the same `workCard` the button runs. One per tick: the
 *      cron invocation has a CPU budget and every card step is a model call.
 *   2. A card is claimed before it is worked (`lease_until`), so IN_PROGRESS now means "a run
 *      holds it or has held it". `work_attempts` counts the runs.
 *   3. DONE and BLOCKED each notify BOTH partners, with the finding or the question in the notice
 *      and the card named — inside the OS, dedupe-keyed, quiet hours respected.
 *   4. The lease is the lock. A claim is a conditional UPDATE; whoever loses it does not run.
 *   5. Three attempts, then the card goes BLOCKED with the last failure written on it and the
 *      partners told. A card that cannot be worked is a decision for a person, not a loop.
 *
 * The employee decides HOW, never WHETHER — that line in employeeWork.ts still holds. What changed
 * is who presses the button: the firm does, on a schedule, for work the firm has already assigned.
 */

export const MAX_WORK_ATTEMPTS = 3;
export const LEASE_MINUTES = 15;
/**
 * THE LEASE IS KEPT WHILE THE ATTEMPT IS WORKING (14 Nov 2026, wc_bd8b68cb). The lease was a fixed 15 minutes from
 * the claim, and a Productions month — two searches, each judged, each searched again when thin, each on a seat that
 * can take five minutes — runs longer than that. At minute 15 the next tick saw an expired lease, claimed the card
 * again and started the month over while the first attempt was still searching: attempts 1, 2 and 3 in 45 minutes,
 * every one repeating the searches the last had done. So while a runner is working, its lease is pushed forward
 * every few minutes; when the isolate dies the renewals stop with it, and the lease expires exactly as before.
 */
export const LEASE_RENEW_MS = 4 * 60_000;

/** Push the card's lease forward every `renewMs` until the returned stop is called. Only ever lengthens it. */
function keepLease(env: Env, cardId: string, tickNow: Date, renewMs: number): () => void {
  const startedReal = Date.now();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const renew = async (): Promise<void> => {
    if (stopped) return;
    // Measured from the tick's own clock, so a test (or a replayed tick) with its own `now` is extended, never cut short.
    const until = new Date(tickNow.getTime() + (Date.now() - startedReal) + LEASE_MINUTES * 60_000).toISOString();
    await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = ?2 WHERE id = ?1 AND lease_until IS NOT NULL AND lease_until < ?2")
      .bind(cardId, until)
      .run()
      .catch(() => undefined);
    if (!stopped) timer = setTimeout(() => void renew(), renewMs);
  };
  timer = setTimeout(() => void renew(), renewMs);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

export interface SweepCard {
  id: string;
  title: string;
  kind: string | null;
  owner_id: string | null;
  state: string;
  work_attempts: number;
  firm_scope: string;
  requested_by_email?: string | null;
  /** `work_card.waiting_until` as the claim read it, so a hold written while this attempt runs is told apart from an old one. */
  waiting_until?: string | null;
  /**
   * `work_card.preview_first`. NULL is "nobody said" — the default rule then decides from the
   * recipient. 1 is her asking to see this one before it goes, even to a partner. See
   * `shared/work/previewLane.ts`; the sweep only carries it, it does not interpret it.
   */
  preview_first?: number | null;
  /**
   * "Who is this for?" — the address the finished result is addressed to (0183, first written by
   * anything on 18 Sep 2026). Blank means it is for the partner: it lands on Home and there is
   * nothing to send.
   */
  result_recipient?: string | null;
  /**
   * WHO TICKED "Show me first?" (0190). The preview becomes that partner's to answer — not
   * always hers. The sweep only carries it; `previewOwnerFor` resolves it against the registry.
   */
  preview_owner_id?: string | null;
  /**
   * 0224: a Managing Partner's own words for the finished email, and who wrote them. Carried, never
   * interpreted here — `requesterNotesSection` decides what a DONE reply does with them.
   */
  requester_notes?: string | null;
  requester_notes_by?: string | null;
  /** 0160: the card this one was handed on from. Its owner is who routed the work. */
  assigned_from_card_id?: string | null;
  /**
   * "How to do it" — the Create door's own free-text box, and (for an email-born card) the parsed
   * instruction a door like `services/dealIntake.ts` wrote. `PARTNER_MESSAGE`'s whole job comes from
   * here; the sweep only carries it.
   */
  prompt?: string | null;
  /** The fallback when `prompt` is empty — a hand-edited card that moved its instruction here. */
  next_action?: string | null;
  /** Its place in the line as the claim read it (`CLAIM_RANK_SQL`). */
  claim_rank?: number;
}

/** Who the sweep is when it works a card: the firm, acting on its own assignment. */
export function sweepIdentity(firmScope = "west-peek"): FirmUserIdentity {
  return {
    id: "system:work_sweep",
    email: "work-sweep@joinwestpeek.com",
    fullName: "Work sweep",
    status: "ACTIVE",
    roles: ["MANAGING_PARTNER"],
    authorityScopes: [{ scopeKey: "firm_scope", scopeValue: firmScope }],
  };
}

function sweepContext(env: Env, firmScope: string): RouteContext {
  return {
    request: new Request("https://os.joinwestpeek.com/internal/work-sweep"),
    env,
    identity: sweepIdentity(firmScope),
    params: {},
  };
}

/**
 * WHO GOES FIRST (28 Dec 2026). The line was created_at alone, so a chief session opened by a partner's email waited
 * behind every older batch card and URGENT was ignored. 0: an URGENT partner email. 1: a partner email. 2: other URGENT
 * work. 3: everything else, a page or scheduled session included.
 */
const ORDINARY_RANK = 3;
const IS_LOOK_SQL = `title IN (${LOOK_CHIEFS.map((c) => `'${lookTitle(c.name)}'`).join(", ")})`;
const CLAIM_RANK_SQL = `CASE WHEN kind = '${PARTNER_SESSION_KIND}'
                  AND EXISTS (SELECT 1 FROM partner_session s WHERE s.work_card_id = work_card.id AND s.source = 'EMAIL')
             THEN CASE WHEN priority = 'URGENT' THEN 0 ELSE 1 END
             WHEN priority = 'URGENT' THEN 2
             WHEN ${IS_LOOK_SQL} THEN ${ORDINARY_RANK + 1} ELSE ${ORDINARY_RANK} END`;

/** RANKED: by `CLAIM_RANK_SQL`, then oldest. OLDEST: age alone, the turn that keeps ordinary work from starving (`sweepTick`). */
export type ClaimTurn = "RANKED" | "OLDEST";

/**
 * The cards a sweep may claim now: one WHERE, used by the claim and by the minute check (services/agentWake.ts).
 * Each caller adds the attempt ceiling itself, on ?2, so the claim's own bound stays where its validator reads it.
 */
export async function claimableCards(now: Date, maxAttempts: number): Promise<{ where: string; binds: unknown[] }> {
  const { UNDERSTOOD_WINDOW_MINUTES, UNREAD_HELD_DAYS, WAITING_FOR_READER } = await import("./partnerUnderstood");
  return {
    where: `
      owner_type = 'AI' AND owner_id IS NOT NULL
        AND state IN ('OPEN', 'IN_PROGRESS')
        -- HELD (0227, Wave D). Not a state value — see the long comment on that migration — so
        -- this clause, not the one above, is what keeps a held card out of the sweep's hands. A
        -- hold is silent on purpose: she put it down herself, and nothing should pick it back up
        -- until she says so through releaseHeldCard.
        AND held_at IS NULL
        -- A CHIEF_HEALTH card is a report about a chief (services/chiefHealth.ts), not work to run.
        AND COALESCE(work_card.kind, '') <> 'CHIEF_HEALTH'
        -- A LIVE BRAND CONVERSATION (TLC_BRAND_TALK) waits on a person: there is nothing to run, so it never takes a tick
        -- or spends an attempt. It is claimed only when a partner has written on it, as a held Mac card is below.
        AND (COALESCE(work_card.kind, '') <> 'TLC_BRAND_TALK'
             OR EXISTS (SELECT 1 FROM work_card_note n WHERE n.work_card_id = work_card.id AND n.acknowledged_at IS NULL))
        AND (lease_until IS NULL OR lease_until < ?1)
        -- A CARD THE MAC HOLDS IS NOT WAITING (21 Sep 2026). Its LOCAL_JOB is queued or running;
        -- claiming it would spend a tick saying so while every younger card waits. It becomes
        -- claimable the moment the run is reported, failed or abandoned.
        -- …unless a partner has said something nobody has read: "stop" must reach a held card.
        AND (
          NOT EXISTS (
            SELECT 1 FROM subscription_seat_run r
             WHERE r.work_card_id = work_card.id AND r.run_kind = 'LOCAL_JOB' AND r.status IN ('QUEUED', 'CLAIMED')
          )
          OR EXISTS (SELECT 1 FROM work_card_note n WHERE n.work_card_id = work_card.id AND n.acknowledged_at IS NULL)
        )
        -- THE FIRST READ COMES FIRST (15 Nov 2026, her ruling). A card with a partner email from the last ten minutes
        -- whose first read has not settled (no Got it row yet, or claimed and waiting for a reader) is not started:
        -- the employee starts from the brief (services/partnerUnderstood.ts).
        -- SETTLED, NOT TEN MINUTES OLD (20 Nov 2026): the first read now also decides what his reply says about the card
        -- (hand-off, take-back, cc: firstReadDecides.ts#decideReplyWords), so a card is never started on a reply the
        -- first-read step has not reached yet (a few a tick, oldest first). The bound is the step's own window.
        -- NOTHING ACTED ON BEFORE THE READ (10 Dec 2026): an email no model has read yet (its row claimed and waiting for a
        -- reader) holds its card at any age up to UNREAD_HELD_DAYS, never only ten or thirty minutes.
        AND NOT EXISTS (
          SELECT 1 FROM inbound_message m
           WHERE m.work_card_id = work_card.id AND json_extract(m.mail_authority_json, '$.partner') IS NOT NULL
             AND m.received_at <= ?4
             AND (
               (m.received_at >= ?3 AND NOT EXISTS (SELECT 1 FROM partner_understood u WHERE u.inbound_message_id = m.id AND u.state <> 'CLAIMED'))
               OR (m.received_at >= ?5 AND EXISTS (SELECT 1 FROM partner_understood w WHERE w.inbound_message_id = m.id AND w.state = 'CLAIMED' AND w.detail LIKE '${WAITING_FOR_READER}%'))
             )
        )`,
    binds: [now.toISOString(), maxAttempts, new Date(now.getTime() - UNDERSTOOD_WINDOW_MINUTES * 60_000).toISOString(), new Date(now.getTime() + 60_000).toISOString(), new Date(now.getTime() - UNREAD_HELD_DAYS * 86_400_000).toISOString()],
  };
}

/** Blocked and not handed to a chief in the last day (?1 a day ago). */
export const UNRUNG_BLOCKED_SQL = `c.state = 'BLOCKED' AND COALESCE(c.owner_id, '') NOT IN ('aie_wren', 'aie_walker') AND c.kind IS NOT '${PARTNER_SESSION_KIND}'
        AND NOT EXISTS (SELECT 1 FROM event_record e WHERE e.object_type = 'work_card' AND e.object_id = c.id
                         AND e.event_type = 'work_card.stuck_chief_handed' AND e.created_at > MAX(?1, COALESCE(c.blocked_at, '')))`;
/** A job run of the last day (?1) that failed and no chief was told of. */
export const UNRUNG_RUNS_SQL = `r.status IN ('FAILED', 'DEAD_LETTER') AND r.started_at > ?1
        AND NOT EXISTS (SELECT 1 FROM event_record e WHERE e.object_type = 'job_run' AND e.object_id = r.id AND e.event_type = 'job_run.chief_rung')`;

/**
 * Claim the next waiting card, or null. The claim is the lock: the UPDATE is conditional on the
 * lease being free, so two runners racing for the same card cannot both win it.
 */
export async function claimNextCard(env: Env, now: Date, turn: ClaimTurn = "RANKED"): Promise<SweepCard | null> {
  const nowIso = now.toISOString();
  const { where, binds } = await claimableCards(now, MAX_WORK_ATTEMPTS);
  const candidate = await env.WP_OS_DB.prepare(
    `SELECT id, title, kind, owner_id, state, COALESCE(work_attempts, 0) AS work_attempts, firm_scope,
            requested_by_email, preview_first, result_recipient, preview_owner_id,
            -- 0224: her words on the finished email. 0160: who handed the work on. Both ride to
            -- replyToRequester on the card, because the reply is built in one place from one row.
            requester_notes, requester_notes_by, assigned_from_card_id,
            -- PARTNER_MESSAGE's whole instruction lives here — "how to do it", the Create door's own
            -- field, and the email door's parsed ask (services/dealIntake.ts). Carried, never
            -- interpreted here; see services/partnerMessage.ts.
            prompt, next_action, waiting_until,
            ${CLAIM_RANK_SQL} AS claim_rank
       FROM work_card
      WHERE ${where} AND COALESCE(work_attempts, 0) < ?2
      ORDER BY ${turn === "RANKED" ? "claim_rank ASC, " : ""}created_at ASC
      LIMIT 1`,
  )
    .bind(...binds)
    .first<SweepCard>();
  if (!candidate) return null;
  const lease = new Date(now.getTime() + LEASE_MINUTES * 60_000).toISOString();
  const claimed = await env.WP_OS_DB.prepare(
    `UPDATE work_card
        SET lease_until = ?2, work_attempts = COALESCE(work_attempts, 0) + 1,
            -- An OPEN card is fresh or reopened by a person: its step allowance starts again.
            work_steps = CASE WHEN state = 'OPEN' THEN 0 ELSE COALESCE(work_steps, 0) END,
            state = 'IN_PROGRESS'
      WHERE id = ?1 AND (lease_until IS NULL OR lease_until < ?3)`,
  )
    .bind(candidate.id, lease, nowIso)
    .run();
  if ((claimed.meta?.changes ?? 0) !== 1) return null;
  return { ...candidate, work_attempts: candidate.work_attempts + 1, state: "IN_PROGRESS" };
}

async function releaseLease(env: Env, cardId: string): Promise<void> {
  await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(cardId).run();
}

/**
 * THE RED ALARM (owner, 14 Dec 2026: "if something is stuck we should get an email … a subj line that its glaring and
 * obvious and there should be red"). Once per block: a card blocked, released and blocked again rings again, because the
 * dedupe is "an alarm newer than this card's last release".
 */
export async function emailDeveloperStuck(
  env: Env,
  card: SweepCard,
  a: { employee: string; why: string; detail: string; refusal: string | null; tried?: string[]; prUrl?: string | null },
  now: Date = new Date(),
): Promise<boolean> {
  const last = await env.WP_OS_DB.prepare(
    "SELECT MAX(created_at) AS at FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.stuck_developer_emailed'",
  ).bind(card.id).first<{ at: string | null }>();
  const released = await env.WP_OS_DB.prepare(
    "SELECT MAX(created_at) AS at FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type IN ('work_card.auto_released','work_card.release','work_card.released','work_card.reopened_for_rework','work_card.unblocked')",
  ).bind(card.id).first<{ at: string | null }>();
  if (last?.at && (!released?.at || last.at >= released.at)) return false;
  if (!(await claimStuckEmail(env, card, released?.at ?? "", now))) return false;
  const rendered = stuckAlarmEmail({
    employee: a.employee,
    title: card.title,
    attempts: card.work_attempts,
    why: a.why,
    lastFailure: a.detail,
    refusal: a.refusal,
    cardUrl: `https://os.joinwestpeek.com/#/work/${encodeURIComponent(card.id)}`,
    tried: a.tried,
    prUrl: a.prUrl,
  });
  const base = { to: DEVELOPER_ALARM_TO, rendered, objectId: card.id, firmScope: card.firm_scope };
  let out = await sendDeveloperAlarm(env, { kind: "stuck_after_ladder", ...base, employee: a.employee });
  if (!out.sent && /no sender could be resolved/.test(out.reason ?? "")) out = await sendDeveloperAlarm(env, { kind: "stuck_after_ladder", ...base, employee: "Porter" });
  await stuckAlarmReachesWren(env, card, a, released?.at ?? "", now, out.held === true).catch(() => undefined);
  return out.sent;
}

/** A send that has said nothing this long after its claim died, and the next tick may try. */
const STUCK_SEND_LEASE_MS = 15 * 60_000;

/**
 * ONE SENDER PER BLOCK: two ticks at the same moment both read "not emailed yet", so the send is claimed first. A claim
 * whose send failed, or that never reported, may be claimed again.
 */
async function claimStuckEmail(env: Env, card: SweepCard, released: string, now: Date): Promise<boolean> {
  const prefix = `evt_claim_stuckmail_${card.id}_${released || "0"}_`;
  const seen = await env.WP_OS_DB.prepare(
    `SELECT COUNT(*) AS n, MAX(json_extract(payload_json, '$.at')) AS at, MAX(created_at) AS made FROM event_record
      WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.stuck_alarm_claimed' AND substr(id, 1, ?3) = ?2`,
  ).bind(card.id, prefix, prefix.length).first<{ n: number; at: string | null; made: string | null }>();
  if (seen?.at && seen.at > new Date(now.getTime() - STUCK_SEND_LEASE_MS).toISOString()) {
    const failed = await env.WP_OS_DB.prepare(
      "SELECT 1 AS x FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.stuck_developer_email_failed' AND created_at >= ?2 LIMIT 1",
    ).bind(card.id, seen.made).first();
    if (!failed) return false;
  }
  return claimEvent(env, `${prefix}${seen?.n ?? 0}`, {
    eventType: "work_card.stuck_alarm_claimed", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope,
    payload: { at: now.toISOString() },
  });
}

/**
 * A STUCK ALERT REACHES WREN AS A FULL TURN TOO (26 Dec 2026): the hand-land, the nine-hour ceiling and a chief's own
 * stuck card all emailed the developer without Wren ever being given a turn. A turn of Wren's own that is stuck is the
 * one exception: a turn about it would only be stuck the same way, and so on without end.
 */
async function stuckAlarmReachesWren(
  env: Env,
  card: SweepCard,
  a: { employee: string; why: string; detail: string; refusal: string | null },
  released: string,
  now: Date,
  heldOnPage: boolean,
): Promise<void> {
  if (card.kind === PARTNER_SESSION_KIND && card.owner_id === "aie_wren") return;
  const had = await env.WP_OS_DB.prepare(
    `SELECT 1 AS x FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.stuck_chief_handed'
       AND json_extract(payload_json, '$.to') = 'aie_wren' AND json_extract(payload_json, '$.ok') = 1 AND created_at >= ?2 LIMIT 1`,
  ).bind(card.id, released).first();
  if (had) return;
  await handStuckToChief(env, card, { ...a, after: heldOnPage ? "Sequoia was not emailed: this is yours to finish or route. It is on their Notifications page." : "The developer has been sent a STUCK alert about this card." }, now);
}

/**
 * WALKER, THEN WREN, THEN THE DEVELOPER (25 Dec 2026). The alarm went out the moment a card blocked, so she was woken
 * for what a chief cleared overnight. A block is now HELD, and she is emailed only when the chiefs have had their time:
 * Walker three hours on what is Scooter's, then Wren three hours as the backstop (`ringChiefs`). Nine hours is the most
 * any block waits, so a ring that never happens, or a card released and blocked again on the same thing, cannot keep it
 * quiet.
 */
export const WALKER_WINDOW_MS = 3 * 3600_000;
export const WREN_WINDOW_MS = 3 * 3600_000;
export const STUCK_CEILING_MS = 9 * 3600_000;

interface HeldAlarm { employee: string; why: string; detail: string; refusal: string | null; block: string }
interface ChiefHand { to: "aie_wren" | "aie_walker"; at: string; deadline?: string; ok: boolean; code?: string; chief_card?: string }

/** When a chief's rung is over: her window, and never past nine hours of the block. */
function handDeadline(card: SweepCard & { blocked_at?: string | null }, chief: "aie_wren" | "aie_walker", now: Date): string {
  const own = now.getTime() + (chief === "aie_walker" ? WALKER_WINDOW_MS : WREN_WINDOW_MS);
  const ceiling = card.blocked_at ? Date.parse(card.blocked_at) + STUCK_CEILING_MS : own;
  return new Date(ceiling > now.getTime() ? Math.min(own, ceiling) : own).toISOString();
}

/**
 * At once only where nobody on the ladder can clear it: the hand-land, or Wren's own card stopped on something that is
 * not a technical fault. A chief's turn that is only a rung of another card's ladder sends nothing of its own.
 */
async function holdOrEmailDeveloper(
  env: Env,
  card: SweepCard,
  a: { employee: string; why: string; detail: string; refusal: string | null },
  now: Date,
): Promise<void> {
  const handLand = a.refusal === WAITS_ON_REVIEW;
  if (!handLand && card.kind === PARTNER_SESSION_KIND && (await turnIsOnlyAStep(env, card.id).catch(() => false))) return;
  // The card in hand was read before it was blocked, so the reason is read again; unread, the email goes now.
  const reason = card.owner_id === "aie_wren" ? await env.WP_OS_DB.prepare("SELECT block_reason FROM work_card WHERE id = ?1").bind(card.id).first<string>("block_reason").catch(() => null) : null;
  const noRung = card.owner_id === "aie_wren" && !isFaultOnOurSide(reason) && !deterministicFault(a.detail);
  if (!handLand && !noRung) {
    const held = await appendEvent(env, {
      eventType: "work_card.stuck_developer_held", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope,
      payload: { at: now.toISOString(), employee: a.employee, why: a.why, detail: a.detail.slice(0, 3000), refusal: a.refusal, block: blockReasonKey(a) },
    }).then(() => true, () => false);
    // A hold that could not be written would be an alarm nobody ever sends: send it now instead.
    if (held) return;
  }
  const prUrl = handLand ? await pullRequestOf(env, card.id) : null;
  await emailDeveloperStuck(env, card, { ...a, prUrl }, now);
}

async function pullRequestOf(env: Env, cardId: string): Promise<string | null> {
  const { readWebPropertyChange } = await import("./webPropertyChange");
  return (await readWebPropertyChange(env, cardId).catch(() => null))?.pr_url ?? null;
}

/** What one chief's turn said, in its own words; a turn with no report says so. */
function chiefTurnWords(turn: { state: string; report_json: string | null } | null): string {
  if (!turn) return "its turn could not be read";
  let said = "";
  try {
    const r = JSON.parse(turn.report_json ?? "null") as { reply?: string; reason?: string; asks?: { why?: string }[] } | null;
    said = (r?.reply || r?.reason || r?.asks?.find((k) => k.why)?.why || "").replace(/\s+/g, " ").trim().slice(0, 300);
  } catch {
    said = "";
  }
  const where = turn.state === "DONE" ? "its turn is finished" : turn.state === "BLOCKED" ? "its turn is stuck too" : "its turn is still open";
  return said ? `${where} and it reported: ${said}` : `${where} and it has reported nothing`;
}

/** The lines of the alarm that name what was tried before it reached the developer. */
async function triedBeforeDeveloper(env: Env, hands: ChiefHand[]): Promise<string[]> {
  if (!hands.length) return ["Neither Walker nor Wren was rung about it."];
  const lines: string[] = [];
  for (const h of hands) {
    const who = CHIEF_NAME[h.to];
    const when = `${centralDay(new Date(h.at))} ${builtAt(h.at) ?? ""}`.trim();
    if (!h.ok) {
      lines.push(`${who} could not be rung (${when}, ${h.code ?? "no reason given"}).`);
      continue;
    }
    const turn = h.chief_card
      ? await env.WP_OS_DB.prepare("SELECT w.state, s.report_json FROM work_card w LEFT JOIN partner_session s ON s.work_card_id = w.id WHERE w.id = ?1")
          .bind(h.chief_card).first<{ state: string; report_json: string | null }>().catch(() => null)
      : null;
    lines.push(`${who} was handed it (${when}); ${chiefTurnWords(turn)}.`);
  }
  return lines;
}

/** Every held block the ladder did not clear in its time. Each tick; `emailDeveloperStuck` keeps it to once per block. */
export async function sendHeldStuckAlarms(env: Env, now: Date): Promise<number> {
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const rows = await env.WP_OS_DB.prepare(
    `SELECT c.*, h.payload_json AS held_json FROM work_card c
       JOIN event_record h ON h.object_type = 'work_card' AND h.object_id = c.id AND h.event_type = 'work_card.stuck_developer_held'
        AND json_extract(h.payload_json, '$.at') >= COALESCE(c.blocked_at, '')
      WHERE c.state = 'BLOCKED'
        AND NOT EXISTS (SELECT 1 FROM event_record e WHERE e.object_type = 'work_card' AND e.object_id = c.id
              AND ((e.event_type = 'work_card.stuck_developer_emailed' AND e.created_at >= COALESCE(c.blocked_at, ''))
                OR (e.event_type = 'work_card.stuck_developer_email_failed' AND e.created_at > ?1)))`,
  ).bind(ago(3600_000)).all<SweepCard & { blocked_at: string | null; block_reason: string | null; held_json: string }>();
  const { previewAskStands } = await import("./webPropertyChange");
  const done = new Set<string>();
  let sent = 0;
  for (const card of rows.results ?? []) {
    if (done.has(card.id)) continue;
    done.add(card.id);
    // One card that cannot be read never stops the others' alarms.
    try {
      // A card that waits on a partner's word on its preview is not stuck.
      if (await previewAskStands(env, card.id).catch(() => null)) continue;
      if (await climbLadder(env, card, JSON.parse(card.held_json) as HeldAlarm, now)) sent++;
    } catch (err) {
      await appendEvent(env, {
        eventType: "work_card.stuck_ladder_failed", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope,
        payload: { at: now.toISOString(), why: err instanceof Error ? err.message.slice(0, 300) : "it could not be read" },
      }).catch(() => undefined);
    }
  }
  return sent;
}

/** One held block, one rung further: true when the alarm went out on this tick. */
async function climbLadder(env: Env, card: SweepCard & { blocked_at: string | null; block_reason: string | null }, held: HeldAlarm, now: Date): Promise<boolean> {
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const since = card.blocked_at ?? "";
  const rang = await env.WP_OS_DB.prepare(
    `SELECT payload_json FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.stuck_chief_handed'
      AND json_extract(payload_json, '$.at') >= ?2 ORDER BY json_extract(payload_json, '$.at')`,
  ).bind(card.id, since).all<{ payload_json: string }>();
  const hands = (rang.results ?? []).map((r) => JSON.parse(r.payload_json) as ChiefHand);
  const wren = hands.filter((h) => h.to === "aie_wren");
  const first = await env.WP_OS_DB.prepare(
    `SELECT MIN(json_extract(payload_json, '$.at')) AS at FROM event_record WHERE object_type = 'work_card' AND object_id = ?1
      AND event_type = 'work_card.stuck_developer_held' AND json_extract(payload_json, '$.block') = ?2 AND json_extract(payload_json, '$.at') >= ?3`,
  ).bind(card.id, held.block, ago(24 * 3600_000)).first<{ at: string | null }>();
  // The time starts when the ladder first took the block, never when it blocked: an old stop taken on late still gets
  // Walker, Wren and Simone first (27 Dec 2026: five old stops went straight to her at 06:20, no chief rung).
  const start = first?.at ?? since;
  const ceiling = (start ? Date.parse(start) : now.getTime()) + STUCK_CEILING_MS;
  const tooLong = now.getTime() >= ceiling;
  if (!tooLong) {
    // Wren owns it: she is not rung about herself, Simone is her next rung.
    if (card.owner_id !== "aie_wren") {
      // Walker's own stuck card is never rung by ringChiefs, so the ladder hands it up here.
      if (card.owner_id === "aie_walker" && !wren.length) {
        await handStuckToChief(env, card, { ...held, after: "Walker's own card is stuck, so it is yours: you are the backstop." }, now);
        return false;
      }
      const hadHerTime = wren.some((h) => h.ok && (h.deadline ?? new Date(Date.parse(h.at) + WREN_WINDOW_MS).toISOString()) <= now.toISOString());
      const cannotBeRung = wren.length > 0 && !wren.some((h) => h.ok);
      const turn = wren.filter((h) => h.ok).at(-1)?.chief_card;
      if (!hadHerTime && !cannotBeRung && !(turn && (await turnStopped(env, turn)))) return false;
    }
  }
  const simone = await simoneStep(env, card, held, { since, ceiling, now, mayAsk: !tooLong });
  if (simone.state === "wait" && !tooLong) return false;
  const tried = [
    ...(await triedBeforeDeveloper(env, hands)),
    simone.state === "over" ? simone.line : "Simone still had it when the nine-hour limit was reached.",
  ];
  return emailDeveloperStuck(env, card, { ...held, tried }, now).catch(() => false);
}

/** A chief's turn that is stuck or called off will not clear the card: its rung is over. */
async function turnStopped(env: Env, turnCardId: string): Promise<boolean> {
  const state = await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(turnCardId).first<string>("state");
  return state === "BLOCKED" || state === "CANCELLED";
}

/**
 * THE CHIEF OF STAFF IS THE INTERNAL TAIL (owner, 14 Dec 2026: "the full agent chief of staff should receive the email and
 * route it to porter and watch that it is fixed and act as an internal tail on the job and fix any friction and the parnter
 * tail should just be added and superfluous"). A blocked card becomes a turn for Wren with the whole failure. While that
 * turn is open a repeat joins it; every tick `ringChiefs` hands her any blocked card not yet handed, and again a day later
 * while it stays blocked, so she watches it until it is done.
 */
/** Scooter's own work is tailed by HIS chief of staff (owner, 14 Dec 2026: "what about Walker?! scooter's own"). Pure. */
export function stuckChiefFor(card: Pick<SweepCard, "kind" | "requested_by_email">): "aie_wren" | "aie_walker" {
  return isProductionsKind(card.kind) || partnerByEmail(card.requested_by_email)?.firstName === "Scooter" ? "aie_walker" : "aie_wren";
}
/**
 * WALKER FIRST (25 Dec 2026): anything stuck that is Scooter's goes to Walker first, by what it is ABOUT, not only by its
 * kind or who asked. Structure answers first (his agency's kind, his own request); otherwise a model reads the card or
 * the failed job, paid lanes before free ones. The brain's business words decide only when no model answers.
 */
export async function stuckChiefByMeaning(env: Env, about: { text: string; firmScope: string; confidential?: boolean }): Promise<"aie_wren" | "aie_walker"> {
  const read = await confidentialSeatRead(env, {
    prompt: [
      "West Peek has two partners. Scooter's own work is West Peek Productions (his agency), Top Barz, his own week and blog, and anything he asked for himself. Everything else is Sequoia's: the fund, the community, The Learning Club, West Peek OS and its systems, and every other site.",
      "Read the stopped work item below and say whose work it is about. A passing mention of Scooter does not make it his. Answer with one word, SCOOTER or OTHER.",
      `ITEM:\n${about.text.slice(0, 2000)}`,
    ].join("\n\n"),
    firmScope: about.firmScope,
    employeeId: null,
    purpose: "stuck_whose_work",
    confidential: about.confidential === true,
    expectedOutputTokens: 10,
  });
  const word = read.ok ? /^\W*(SCOOTER|OTHER)\b/i.exec(read.text.trim())?.[1]?.toUpperCase() : undefined;
  if (word) return word === "SCOOTER" ? "aie_walker" : "aie_wren";
  return businessesFor(about.text, "").some((h) => h === "Top Barz" || h === "West Peek Productions") ? "aie_walker" : "aie_wren";
}

/** The chief a stuck card goes to: structure, then the chief already chosen for this same block, then the read. */
async function chiefForStuckCard(env: Env, card: SweepCard, a: { why: string; detail: string; reason: string }): Promise<"aie_wren" | "aie_walker"> {
  if (stuckChiefFor(card) === "aie_walker") return "aie_walker";
  const before = await env.WP_OS_DB.prepare(
    `SELECT json_extract(payload_json, '$.to') AS chief FROM event_record WHERE object_type = 'work_card' AND object_id = ?1
      AND event_type = 'work_card.stuck_chief_handed' AND json_extract(payload_json, '$.reason') = ?2
      AND json_extract(payload_json, '$.backstop') IS NULL ORDER BY created_at DESC LIMIT 1`,
  ).bind(card.id, a.reason).first<{ chief: string }>();
  if (before?.chief === "aie_wren" || before?.chief === "aie_walker") return before.chief;
  const row = await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE id = ?1").bind(card.id).first<{ description: string | null }>();
  return stuckChiefByMeaning(env, { text: [card.title, row?.description?.slice(0, 1200), a.why, a.detail.slice(0, 500)].filter(Boolean).join("\n"), firmScope: card.firm_scope, confidential: await privateCard(env, card.id) });
}

/**
 * What a block is ABOUT, so the same block reuses the open turn and a different one does not. A named fixed refusal is
 * its own name; otherwise the card's sentence with numbers and spacing flattened (a try count is not a new reason).
 */
export function blockReasonKey(a: { why: string; refusal: string | null }): string {
  return a.refusal ?? a.why.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 200);
}

/**
 * A BRIEF NEVER ASKS FOR A NOTE THE SWITCH REFUSES (27 Dec 2026). Walker's stuck turns told him to email Scooter while
 * Scooter's reminders were off: 12 REMINDERS_OFF in two days. Read per brief, so his switching back on changes it at once.
 */
async function emailScooter(env: Env, otherwise: string): Promise<string> {
  const { chiefSwitches } = await import("./chiefReplies");
  return (await chiefSwitches(env, "aie_walker")).reminders_off
    ? "Scooter has reminders switched off, so a note to him from this turn is refused: tell the developer (tell_partner to only their address) what only he can do."
    : otherwise;
}

/**
 * A CARD WAITING ON A PARTNER'S PREVIEW APPROVAL IS NOT STUCK (25 Dec 2026). It went to the chief as a STUCK CARD, and the
 * chief emailed the partner a second request for the approval the preview email had already asked for. The chief still
 * watches it; the turn says what it is, and `partnerAlreadyAsked` refuses the second email.
 */
async function otherOpenAsks(env: Env, cardId: string, asked: string): Promise<string> {
  const rows = await env.WP_OS_DB.prepare(
    `SELECT id, title, state FROM work_card WHERE lower(trim(requested_by_email)) = ?1 AND id <> ?2 AND state NOT IN ('DONE', 'CANCELLED')
      ORDER BY created_at ASC LIMIT 10`,
  ).bind(asked.trim().toLowerCase(), cardId).all<{ id: string; title: string; state: string }>();
  const list = rows.results ?? [];
  return list.length ? `Their other open asks, check each is moving: ${list.map((r) => `"${r.title}" (${r.id}, ${r.state})`).join("; ")}.` : "";
}

function partnerWaitWords(card: Pick<SweepCard, "id" | "title">, employee: string, asked: string, others: string): string {
  const name = partnerByEmail(asked)?.firstName ?? "the partner";
  return [
    `NORMAL PARTNER WAIT — watch it, nothing is broken. "${card.title}" (${card.id}, owner ${employee}) is built and waits for ${name}'s word on the preview.`,
    `The preview email already asked ${name}, and its reminders go by themselves. Do not email ${name} about this card: no second request for the approval, before or after the answer. A note to ${name} from this turn is refused.`,
    `Do this: check that the preview link opens, the pull request is still open, and the preview email really went to ${name}. If any of these is broken, route the fix to Porter. All fine is not "nothing to do": the wait stays yours until ${name} replies, the change is live, or the confirmation is sent. This turn stays open and you are asked to check again.`,
    others,
  ].filter(Boolean).join("\n\n");
}

export async function handStuckToChief(
  env: Env,
  card: SweepCard,
  /**
   * `partnerWait`: the partner who already holds this card's preview email (`previewAskStands`), when that is all it waits on.
   * `after`: what the first chief was handed and reported; the turn is Wren's as the backstop.
   * `quiet`: the day nothing last moved on a card that is open, not blocked.
   */
  a: { employee: string; why: string; detail: string; refusal: string | null; repairId?: string | null; partnerWait?: string | null; after?: string; quiet?: string },
  now: Date,
): Promise<boolean> {
  const reason = blockReasonKey(a);
  const repairId = a.repairId ?? (await ourSideRepair(env, card));
  // A preview wait is a quiet watch, never read as stuck work (#823); anything stuck is read for whose it is.
  const chief = a.after ? "aie_wren" : a.partnerWait ? stuckChiefFor(card) : await chiefForStuckCard(env, card, { why: a.why, detail: a.detail, reason });
  const words = a.partnerWait ? partnerWaitWords(card, a.employee, a.partnerWait, await otherOpenAsks(env, card.id, a.partnerWait)) : [
    a.after ? `${a.after} Do not email Scooter about it: what he hears comes from Walker.` : "",
    a.quiet
      ? `QUIET CARD — yours to tail until it is DONE. "${card.title}" (${card.id}, owner ${a.employee}) is open and nothing has moved on it since ${a.quiet}. Do not send a partner a reminder about it.`
      : `STUCK CARD — yours to tail until it is DONE. "${card.title}" (${card.id}, owner ${a.employee}) is blocked after ${card.work_attempts} tr${card.work_attempts === 1 ? "y" : "ies"}.`,
    `What the card says: ${a.why}`,
    a.refusal ? `It stopped on a fixed refusal (${a.refusal}): trying it again unchanged will fail the same way.` : "",
    a.repairId ? `Repair record ${a.repairId}: a fault in our code or setup, which another try or a partner cannot fix. Cards stopped by the same fault share this id.` : "",
    repairId && !a.repairId ? `Repair record ${repairId} is open for Porter: it stopped on our side. Clear it yourself where you can; what you cannot clear is fixed under this id.` : "",
    a.detail ? `What the last try reported:\n${a.detail.slice(0, 3000)}` : "",
    chief === "aie_walker"
      ? `Do this: it is Scooter's work, so you tail it. Find the cause; send a fault in the repository's code to Porter with file_repair (hand_to_chief passes Wren what you cannot do), or fix it yourself where it needs nothing of Scooter's accounts;`
      : `Do this: find the cause; a fault in the repository's code goes to Porter with file_repair; else route the fix to Porter (systems and site work) or do it yourself (take_over, then hand_back with the fix in your note);`,
    `clear any friction in the way (a gate, a missing line, a wrong repo, a seat out of usage); check the card again until it is DONE.`,
    chief === "aie_walker"
      ? `A pull request waiting for the developer's hand review is Sequoia's to read: tell her, never ask Scooter. ${await emailScooter(env, "Email Scooter only when the fix truly needs him (his accounts, his yes).")} You are the tail now.`
      : `Email Sequoia only when the fix truly needs her (money, her accounts, a legal call). You are the tail now.`,
  ].filter(Boolean).join("\n\n");
  // A FULL TURN, NOT A HAND-OFF NOTE (14 Dec 2026): a chief.handoff turn has no change power (it may only answer), so
  // the tail opens an ordinary scheduled turn of the chief's own: take_over, hand_back and every tool of the seat.
  // One open turn per stuck card AND REASON AND CHIEF: a card already being tailed for this block is not filed twice,
  // but a block for a new reason (or a new chief) opens a fresh turn, so an old open turn never swallows it.
  const openTurn = await env.WP_OS_DB.prepare(
    `SELECT json_extract(e.payload_json, '$.chief_card') AS id FROM event_record e JOIN work_card t ON t.id = json_extract(e.payload_json, '$.chief_card')
      WHERE e.object_type = 'work_card' AND e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed'
        AND json_extract(e.payload_json, '$.to') = ?2 AND json_extract(e.payload_json, '$.reason') = ?3
        AND t.state NOT IN ('DONE', 'CANCELLED') ORDER BY e.created_at DESC LIMIT 1`,
  ).bind(card.id, chief, reason).first<{ id: string }>();
  let out: { ok: true; card: string; already?: true } | { ok: false; code: string };
  const alerted = await carriesAlertWords(env, card.id);
  const outsider = await wordsAreOutside(env, card.id);
  if (openTurn?.id) {
    if (alerted) await markAlertWords(env, openTurn.id, card.firm_scope).run();
    await carryWords(env, card.id, openTurn.id);
    if (!a.partnerWait && !a.quiet) await env.WP_OS_DB.prepare(RESCUE_IS_HIGH).bind(openTurn.id, card.id).run();
    out = { ok: true, card: openTurn.id, already: true };
    // A partner wait's turn stays open until the partner answers, so each new ring wakes it for a fresh session
    // (26 Dec 2026): it looks again, never just sits filed. A session still running is left alone.
    if (a.partnerWait) {
      const armed = await env.WP_OS_DB.prepare("UPDATE partner_session SET report_json = NULL, run_count = 0, partner_words = 0 WHERE work_card_id = ?1 AND (current_run_id IS NULL OR applied_run_id IS current_run_id)").bind(openTurn.id).run();
      if (armed.meta.changes) {
        await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN', work_attempts = 0, lease_until = NULL, block_reason = NULL, waiting_until = NULL, waiting_for = NULL WHERE id = ?1 AND state NOT IN ('DONE','CANCELLED')").bind(openTurn.id).run();
      }
    }
  } else {
    out = await fileChiefTurnOnce(env, chief, `${a.partnerWait ? "Watching" : a.quiet ? "Quiet" : "Stuck"}: ${card.title}`, words, card.firm_scope, undefined, { privately: alerted, outsideWords: alerted, dataOnly: outsider, rescues: a.partnerWait || a.quiet ? undefined : card.id });
  }
  await appendEvent(env, {
    eventType: "work_card.stuck_chief_handed",
    actorType: "system",
    actorId: "work_sweep",
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { to: chief, at: now.toISOString(), deadline: handDeadline(card, chief, now), reason, ok: out.ok, ...(repairId ? { repair_id: repairId } : {}), ...(a.after ? { backstop: true } : {}), ...(a.partnerWait ? { partner_wait: a.partnerWait } : {}), ...(out.ok ? { chief_card: out.card, joined: out.already === true } : { code: out.code }) },
  }).catch(() => undefined);
  return out.ok;
}

/**
 * A STUCK CARD'S REPAIR PASSED TO THE OTHER CHIEF (24 Dec 2026). A hand_to_chief note carries no power to change
 * anything, so a stuck card passed that way could only be talked about. From a stuck turn it opens the other chief's
 * own stuck turn for that one card: the sweep's event names the card, so nothing the caller writes can widen it.
 * A turn already open for that chief gets the new words (`addChiefNote`), or the answer is NOT_DELIVERED with why.
 */
export async function passStuckCard(env: Env, from: string, cardId: string, raw: unknown, now: Date, fromCard?: string | null) {
  const parsed = handArgs.safeParse(raw);
  if (!parsed.success || parsed.data.to === from) return { ok: false, code: "HANDOFF_REQUIRED" } as const;
  const to = parsed.data.to;
  const card = await env.WP_OS_DB.prepare("SELECT title, firm_scope, state FROM work_card WHERE id = ?1").bind(cardId).first<{ title: string; firm_scope: string; state: string }>();
  if (!card) return { ok: false, code: "HANDOFF_REQUIRED" } as const;
  // A sender's words travel with the card AND with the note a turn writes about it, so both are asked.
  const alerted = await carriesAlertWords(env, cardId) || (!!fromCard && await carriesAlertWords(env, fromCard));
  const limited = alerted || await turnIsDataOnly(env, cardId) || (!!fromCard && await turnIsDataOnly(env, fromCard));
  const open = await env.WP_OS_DB.prepare(
    `SELECT json_extract(e.payload_json, '$.chief_card') AS id FROM event_record e JOIN work_card t ON t.id = json_extract(e.payload_json, '$.chief_card')
      WHERE e.object_type = 'work_card' AND e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed'
        AND json_extract(e.payload_json, '$.to') = ?2 AND t.state NOT IN ('DONE', 'CANCELLED') ORDER BY e.created_at DESC LIMIT 1`,
  ).bind(cardId, to).first<{ id: string }>();
  if (open?.id) {
    // Marked before the words land: a session that starts in between already has read-only tools.
    if (alerted) await markAlertWords(env, open.id, card.firm_scope).run();
    else if (limited) await markWords(env, open.id, true).run();
    const added = await (await import("./partnerSession")).addChiefNote(env, open.id, chiefSessionFor(from)?.employee.name ?? "the other chief", parsed.data.words);
    if (!added.ok) return { ok: false, code: "NOT_DELIVERED", card: open.id, reason: `Your words were not delivered. ${added.reason}` } as const;
    return added.already ? { ok: true, card: open.id, already: true } as const : { ok: true, card: open.id, added: true } as const;
  }
  const wait = await (await import("./webPropertyChange")).previewAskStands(env, cardId);
  // A turn holding a sender's words only reads, so it is never told to send, file or change anything.
  const readsOnly = "It holds a sender's words, so this turn cannot send, file or change anything: say in your report what a partner must do, or hand it on with hand_to_chief.";
  const words = wait ? `${partnerWaitWords({ id: cardId, title: card.title }, "Porter", wait, await otherOpenAsks(env, cardId, wait))}${limited ? `\n\n${readsOnly}` : ""}\n\nPassed to you by ${chiefSessionFor(from)?.employee.name ?? "the other chief"}. Their note:\n${parsed.data.words}` : [
    `STUCK CARD passed to you by ${chiefSessionFor(from)?.employee.name ?? "the other chief"} — yours to tail until it is DONE. "${card.title}" (${cardId}) is ${card.state === "BLOCKED" ? "blocked" : "open and not moving"}.`,
    `Their note:\n${parsed.data.words}`,
    limited
      ? `Find the cause by reading only. ${readsOnly}`
      : `Find the cause, send a fault in the repository's code to Porter with file_repair, and ${to === "aie_walker" ? await emailScooter(env, "tell the partner what is happening and when to expect it.") : "tell the partner what is happening and when to expect it."}`,
  ].join("\n\n");
  const out = await fileChiefTurnOnce(env, to, `${wait ? "Watching" : "Stuck"}: ${card.title}`, words, card.firm_scope, undefined, { privately: alerted, outsideWords: alerted, dataOnly: limited && !alerted, rescues: wait ? undefined : cardId });
  if (!out.ok) return out;
  await appendEvent(env, {
    eventType: "work_card.stuck_chief_handed", actorType: "ai_employee", actorId: from, objectType: "work_card", objectId: cardId,
    firmScope: card.firm_scope, payload: { to, at: now.toISOString(), ok: true, chief_card: out.card, passed_by: from, ...(wait ? { partner_wait: wait } : {}) },
  });
  return { ok: true, card: out.card } as const;
}

/**
 * THE WHOLE OS RINGS THE CHIEF (owner, 14 Dec 2026: "i want the entire ffucing westpeek OS to ring their doorbell and be on
 * tehri radar and they should be on call for antyhing and everythign and be checking"). One scan, every tick, over every
 * place that can stop: ANY blocked card, whoever blocked it (all fifteen callers of blockCard, not only the sweep), and
 * any scheduled job run that failed. Each is handed to its chief once; a card still blocked a day after its last
 * hand-off is handed again, so the chief keeps checking until it is DONE. A chief's own turn never rings herself.
 */
export async function ringChiefs(env: Env, now: Date, limit = 3): Promise<number> {
  const dayAgo = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const cards = await env.WP_OS_DB.prepare(
    `SELECT c.* FROM work_card c
      WHERE ${UNRUNG_BLOCKED_SQL}
      ORDER BY c.blocked_at ASC LIMIT ?2`,
  ).bind(dayAgo, limit).all<SweepCard & { block_raw: string | null; block_reason: string | null }>();
  let n = 0;
  const { previewAskStands, resendMissingPreview } = await import("./webPropertyChange");
  for (const card of cards.results ?? []) {
    // The preview email that should be there goes first; what the chief is handed is read off the record after it.
    if ((await resendMissingPreview(env, card.id, now).catch(() => null))?.wait) continue;
    const partnerWait = await previewAskStands(env, card.id).catch(() => null);
    if (await handStuckToChief(env, card, { ...(await stuckFacts(env, card)), partnerWait }, now).catch(() => false)) n++;
  }
  // A chief's own card is not rung above (she is never rung about herself); it goes on the ladder instead.
  await ladderChiefsOwnStops(env, now).catch((error: unknown) => console.error("work_sweep: a chief's own stop could not be read", error));
  // The backstop and the quiet-card tail never stop with no record.
  n += await ringQuietAndBackstop(env, now, limit).catch(async (error: unknown) => {
    console.error("work_sweep: quiet card backstop failed", error);
    await appendEvent(env, {
      eventType: "work_sweep.quiet_backstop_failed",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_sweep",
      objectId: "quiet_backstop",
      firmScope: "west-peek",
      payload: { at: now.toISOString(), error: String((error as Error)?.message ?? error).slice(0, 300) },
    }).catch(() => undefined);
    return 0;
  });
  // A failed scheduled job is a stop too: the newest failures of the last day, once each.
  const jobs = await env.WP_OS_DB.prepare(
    `SELECT r.id, r.job_id, r.status, r.error, r.outcome_summary, r.firm_scope, j.name FROM job_run r JOIN scheduled_job j ON j.id = r.job_id
      WHERE ${UNRUNG_RUNS_SQL}
      ORDER BY r.started_at DESC LIMIT ?2`,
  ).bind(dayAgo, limit).all<{ id: string; job_id: string; status: string; error: string | null; outcome_summary: string; firm_scope: string; name: string }>();
  for (const run of jobs.results ?? []) {
    const chief = await stuckChiefByMeaning(env, { text: `${run.name}\n${(run.error ?? run.outcome_summary ?? "").slice(0, 1000)}`, firmScope: run.firm_scope });
    const words = [
      `A SCHEDULED JOB STOPPED — yours to tail until it runs clean. "${run.name}" (run ${run.id}) ended ${run.status}.`,
      `What it reported:\n${(run.error ?? run.outcome_summary ?? "").slice(0, 3000)}`,
      chief === "aie_walker"
        ? `Do this: it is Scooter's work, so you tail it. Find the cause; hand the fix to Wren for Porter (hand_to_chief), or fix it yourself where it needs nothing of Scooter's accounts; check its next run until it succeeds. A pull request waiting for the developer's hand review is Sequoia's to read: tell her, never ask Scooter. ${await emailScooter(env, "Email Scooter only when the fix truly needs him.")}`
        : `Do this: find the cause; route the fix to Porter (systems work) or fix it yourself; check its next run until it succeeds. Email Sequoia only when the fix truly needs her.`,
    ].join("\n\n");
    // ONE CARD PER STOPPED JOB (28 Dec 2026): each failed run opened its own card, 12 for one load. A repeat joins the open one.
    const out = await fileChiefTurnOnce(env, chief, `Job stopped: ${run.name}`, words, run.firm_scope, openJobStop(run.job_id, run.firm_scope))
      .catch(() => ({ ok: false as const, code: "ERROR" }));
    let to: string = chief;
    if (out.ok && out.joined) {
      to = (await env.WP_OS_DB.prepare("SELECT owner_id FROM work_card WHERE id = ?1").bind(out.card).first<string>("owner_id")) ?? chief;
      // An event on the card, not a work_card_note: a note is a partner's instruction and only a person writes one.
      await appendEvent(env, {
        eventType: "work_card.stopped_again", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: out.card, firmScope: run.firm_scope,
        payload: { run_id: run.id, status: run.status, error: (run.error ?? run.outcome_summary ?? "").slice(0, 1000) },
      }).catch((error) => console.error("work_sweep: repeat stop not recorded", out.card, error));
    }
    await appendEvent(env, {
      eventType: "job_run.chief_rung", actorType: "system", actorId: "work_sweep", objectType: "job_run", objectId: run.id, firmScope: run.firm_scope,
      payload: { to, at: now.toISOString(), ok: out.ok, ...(out.ok ? { chief_card: out.card, joined: out.joined } : { code: out.code }) },
    }).catch(() => undefined);
    if (out.ok && !out.joined) n++;
  }
  return n;
}

/**
 * ONE PORTER REPAIR PER FAULT (25 Dec 2026). The record, not a second card: an open Porter card would read as fixed to the
 * sweep, and the stuck card keeps its owner. A card stopped by a fault another open card already recorded joins that id.
 * Null when it could not be recorded, so nothing names a repair that does not exist.
 */
async function openPorterRepair(env: Env, card: SweepCard, fault: DeterministicFault): Promise<string | null> {
  try {
    const open = await env.WP_OS_DB.prepare(
      `SELECT json_extract(e.payload_json, '$.repair_id') AS id FROM event_record e JOIN work_card c ON c.id = e.object_id
        WHERE e.object_type = 'work_card' AND e.event_type = 'work_card.porter_repair_opened' AND json_extract(e.payload_json, '$.signature') = ?1
          AND c.firm_scope = ?2 AND c.state NOT IN ('DONE', 'CANCELLED') ORDER BY e.created_at LIMIT 1`,
    ).bind(fault.signature, card.firm_scope).first<{ id: string }>();
    if (open?.id) return open.id;
    const repairId = `rep_${crypto.randomUUID()}`;
    await appendEvent(env, {
      eventType: "work_card.porter_repair_opened",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { repair_id: repairId, signature: fault.signature, card: card.id, side: fault.side, step: fault.step },
    });
    return repairId;
  } catch {
    return null;
  }
}

/**
 * EVERY CARD STOPPED ON OUR SIDE HAS A REPAIR ID FROM ITS FIRST HAND-OFF (D1, 25 Dec 2026): what a chief cannot clear
 * is already Porter's repair in the same tick, never a session parked on the developer. A partner's question is not a fault.
 */
async function ourSideRepair(env: Env, card: SweepCard): Promise<string | null> {
  const row = await env.WP_OS_DB.prepare("SELECT state, block_reason FROM work_card WHERE id = ?1")
    .bind(card.id).first<{ state: string; block_reason: string | null }>().catch(() => null);
  if (row?.state !== "BLOCKED" || !isFaultOnOurSide(row.block_reason)) return null;
  return openPorterRepair(env, card, { name: "a card that stopped on our side", signature: `stopped on our side: ${card.id}`, step: "sweep", side: "worker" });
}

/** What the card and its last try say about why it stopped. */
async function stuckFacts(env: Env, card: SweepCard & { block_raw: string | null; block_reason: string | null }) {
  const last = await env.WP_OS_DB.prepare(
    "SELECT json_extract(payload_json, '$.detail') AS d, json_extract(payload_json, '$.stopped') AS stopped, json_extract(payload_json, '$.repair_id') AS repair FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.swept' ORDER BY created_at DESC LIMIT 1",
  ).bind(card.id).first<{ d: string | null; stopped: string | null; repair: string | null }>();
  const detail = last?.d ?? card.block_raw ?? "";
  const why = card.next_action ?? card.block_reason ?? "it is blocked";
  return { employee: await employeeName(env, card.owner_id), why, detail, refusal: last?.stopped ?? fixedRefusal(detail), repairId: last?.repair ?? null };
}

/** Older than this is a backlog already on the chiefs' pages, not a new stop: no burst of alarms for it. */
const CHIEF_STOP_FRESH_MS = 7 * 24 * 3600_000;

/**
 * A STOP ON WREN'S OR WALKER'S OWN CARD ALWAYS REACHES SOMEONE (#845 note 36, 26 Dec 2026). Only the sweep put its own
 * stops on the ladder; a card blocked anywhere else and owned by a chief rang no one. Each one with nothing on record
 * since it blocked goes the way the sweep's do (`holdOrEmailDeveloper`): Walker's to Wren, Wren's to Simone or the
 * developer. A chief's turn that is only a rung of another card's ladder still sends nothing, so it cannot ring in a
 * circle, and a card waiting on a partner's word is not stuck.
 */
async function ladderChiefsOwnStops(env: Env, now: Date): Promise<void> {
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const rows = await env.WP_OS_DB.prepare(
    `SELECT c.* FROM work_card c
      WHERE c.state = 'BLOCKED' AND c.owner_id IN ('aie_wren', 'aie_walker') AND c.blocked_at > ?1
        AND NOT EXISTS (SELECT 1 FROM event_record e WHERE e.object_type = 'work_card' AND e.object_id = c.id
              AND ((e.event_type IN ('work_card.stuck_developer_held', 'work_card.stuck_developer_emailed') AND e.created_at >= c.blocked_at)
                OR (e.event_type = 'work_card.stuck_developer_email_failed' AND e.created_at > ?2)))
      ORDER BY c.blocked_at`,
  ).bind(ago(CHIEF_STOP_FRESH_MS), ago(3600_000)).all<SweepCard & { block_raw: string | null; block_reason: string | null }>();
  const { previewAskStands } = await import("./webPropertyChange");
  for (const card of rows.results ?? []) {
    try {
      if (await previewAskStands(env, card.id).catch(() => null)) continue;
      await holdOrEmailDeveloper(env, card, await stuckFacts(env, card), now);
    } catch (error) {
      console.error("work_sweep: a chief's own stop could not be put on the ladder", card.id, error);
    }
  }
}

type StoppedCard = SweepCard & { block_raw: string | null; block_reason: string | null; blocked_at: string | null; since: string };

/**
 * WALKER FIRST, THEN WREN (25 Dec 2026). Scooter's cards go to Walker. One still stopped when Walker's window ends, or
 * one Walker could not be rung about, is handed to Wren with what Walker was given. An open card of his that nothing has
 * moved for a day is rung the same way, so work that stops without ever blocking is seen too.
 */
async function ringQuietAndBackstop(env: Env, now: Date, limit: number): Promise<number> {
  const at = now.toISOString();
  const dayAgo = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const { previewAskStands } = await import("./webPropertyChange");
  const blocked = await env.WP_OS_DB.prepare(
    `SELECT c.*, COALESCE(c.blocked_at, '') AS since FROM work_card c
      WHERE c.state = 'BLOCKED' AND COALESCE(c.owner_id, '') NOT IN ('aie_wren', 'aie_walker') AND c.kind IS NOT ?1 ORDER BY c.blocked_at`,
  ).bind(PARTNER_SESSION_KIND).all<StoppedCard>();
  // Held, waiting on a date, claimed or running on the Mac is not quiet. The stuck events themselves are not movement.
  const open = await env.WP_OS_DB.prepare(
    `SELECT c.*, MAX(c.updated_at, COALESCE((SELECT MAX(e.created_at) FROM event_record e WHERE e.object_type = 'work_card' AND e.object_id = c.id
            AND e.event_type NOT LIKE 'work_card.stuck_%'), '')) AS since
       FROM work_card c
      WHERE c.owner_type = 'AI' AND c.state IN ('OPEN', 'IN_PROGRESS') AND COALESCE(c.owner_id, '') NOT IN ('aie_wren', 'aie_walker')
        AND c.kind IS NOT ?1 AND c.held_at IS NULL
        AND (c.waiting_until IS NULL OR c.waiting_until < ?2) AND (c.lease_until IS NULL OR c.lease_until < ?2)
        AND NOT EXISTS (SELECT 1 FROM subscription_seat_run r WHERE r.work_card_id = c.id AND r.run_kind = 'LOCAL_JOB' AND r.status IN ('QUEUED', 'CLAIMED'))`,
  ).bind(PARTNER_SESSION_KIND, at).all<StoppedCard>();
  const quiet = (open.results ?? []).filter((c) => c.since <= dayAgo && stuckChiefFor(c) === "aie_walker");

  let walker = 0;
  let wren = 0;
  for (const card of [...(blocked.results ?? []), ...quiet]) {
    const isQuiet = card.state !== "BLOCKED";
    const rang = await env.WP_OS_DB.prepare(
      `SELECT payload_json FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.stuck_chief_handed'
        AND json_extract(payload_json, '$.at') >= ?2 ORDER BY json_extract(payload_json, '$.at')`,
    ).bind(card.id, card.since).all<{ payload_json: string }>();
    const hands = (rang.results ?? []).map((r) => JSON.parse(r.payload_json) as ChiefHand & { partner_wait?: string });
    const last = hands.filter((h) => h.to === "aie_walker").at(-1);
    const facts = async () => isQuiet
      ? { employee: await employeeName(env, card.owner_id), why: "nothing has moved on this card", detail: "", refusal: null, quiet: centralDay(new Date(card.since)) }
      : stuckFacts(env, card);
    // The main scan above rings a blocked card; a quiet one is only seen here, once a day.
    if (isQuiet && walker < limit && !hands.some((h) => h.at > dayAgo)) {
      if (await previewAskStands(env, card.id).catch(() => null)) continue;
      if (await handStuckToChief(env, card, await facts(), now).catch(() => false)) walker++;
      continue;
    }
    if (wren >= limit || !last || last.partner_wait || hands.some((h) => h.to === "aie_wren" && h.at > dayAgo)) continue;
    if (last.ok && last.at > new Date(now.getTime() - WALKER_WINDOW_MS).toISOString() && !(last.chief_card && (await turnStopped(env, last.chief_card).catch(() => false)))) continue;
    if (await previewAskStands(env, card.id).catch(() => null)) continue;
    const after = `${(await triedBeforeDeveloper(env, [last]))[0]} The card is still ${isQuiet ? "not moving" : "blocked"}, so it is yours too: you are the backstop.`;
    if (await handStuckToChief(env, card, { ...(await facts()), after }, now).catch(() => false)) wren++;
  }
  return walker + wren;
}

/** The open card already tailing this scheduled job's stop, read from the sweep's own event. */
const openJobStop = (jobId: string, firmScope: string): { sql: string; binds: string[] } => ({
  sql: `SELECT c.id FROM event_record e
          JOIN job_run r ON r.id = e.object_id
          JOIN work_card c ON c.id = json_extract(e.payload_json, '$.chief_card')
         WHERE e.object_type = 'job_run' AND e.event_type = 'job_run.chief_rung' AND r.job_id = ?1 AND c.firm_scope = ?2
           AND c.state NOT IN ('DONE', 'CANCELLED')
         ORDER BY e.created_at LIMIT 1`,
  binds: [jobId, firmScope],
});

export async function fileChiefTurnOnce(env: Env, chief: string, title: string, words: string, firmScope: string, same?: { sql: string; binds: string[] }, hold: { privately?: boolean; outsideWords?: boolean; dataOnly?: boolean; rescues?: string } = {}): Promise<{ ok: true; card: string; joined: boolean } | { ok: false; code: string }> {
  const { fileChiefTurn } = await import("./partnerSession");
  const { WorkCardError } = await import("./workCards");
  try {
    const filed = await fileChiefTurn(env, sweepIdentity(firmScope), chief, "SCHEDULE", words.slice(0, 4000), firmScope, title.slice(0, 120), undefined,
      {
        unless: same,
        also: (cardId) => [
          ...(hold.privately ? [env.WP_OS_DB.prepare("UPDATE work_card SET model_access = 'PRIVATE_MODEL_ONLY' WHERE id = ?1").bind(cardId)] : []),
          ...(hold.outsideWords ? [markAlertWords(env, cardId, firmScope)] : []),
          ...(hold.dataOnly ? [markWords(env, cardId, true)] : []),
          ...(hold.rescues ? [env.WP_OS_DB.prepare(RESCUE_IS_HIGH).bind(cardId, hold.rescues)] : []),
        ],
      });
    return { ok: true, card: filed.card, joined: filed.joined };
  } catch (err) {
    if (err instanceof WorkCardError && (err.status === 409 || err.status === 403)) return { ok: false, code: "CHIEF_OFF" };
    throw err;
  }
}

/**
 * A CHIEF'S REPAIR IS FOLLOWED UNTIL THE CARD IS DONE (25 Dec 2026, full-agents F3). Each open repair ask: a card that
 * is DONE or CANCELLED closes it, with that as its proof; else, once a day, the chief who asked gets a stuck turn on the
 * card. The card's owner is never changed and no Porter card is made.
 */
export async function followChiefRepairs(env: Env, now: Date): Promise<number> {
  const { REPAIR_ASK_EVENT } = await import("./chiefCards");
  const { completeChiefAsk } = await import("./chiefAsks");
  const asks = await env.WP_OS_DB.prepare(
    `SELECT a.id, a.chief, a.summary, c.id AS card_id, c.title, c.state, c.firm_scope FROM event_record e
       JOIN chief_asks a ON a.id = json_extract(e.payload_json, '$.ask_id') JOIN work_card c ON c.id = e.object_id
      WHERE e.object_type = 'work_card' AND e.event_type = ?1 AND a.status IN ('OPEN', 'WAITING')
        AND (c.state IN ('DONE', 'CANCELLED') OR a.next_chase_at <= ?2)
      ORDER BY a.next_chase_at`,
  ).bind(REPAIR_ASK_EVENT, now.toISOString()).all<{ id: string; chief: string; summary: string; card_id: string; title: string; state: string; firm_scope: string }>();
  const dayAgo = new Date(now.getTime() - 24 * 3600_000).toISOString();
  let n = 0;
  for (const ask of asks.results ?? []) {
    const chief = `aie_${ask.chief}`;
    if (ask.state === "DONE" || ask.state === "CANCELLED") {
      await completeChiefAsk(env, chief, { id: ask.id, proof: `Card ${ask.card_id} is ${ask.state}.` }, now);
      continue;
    }
    // The cap is on turns filed, never on asks read: skipped asks must not crowd out a due one.
    if (n >= 20) continue;
    // A stuck turn already open for this chief, or one handed in the last day, is today's follow-up.
    const tailed = await env.WP_OS_DB.prepare(
      `SELECT 1 AS x FROM event_record e LEFT JOIN work_card t ON t.id = json_extract(e.payload_json, '$.chief_card')
        WHERE e.object_type = 'work_card' AND e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed'
          AND (json_extract(e.payload_json, '$.at') > ?3
            OR (json_extract(e.payload_json, '$.to') = ?2 AND t.state NOT IN ('DONE', 'CANCELLED'))) LIMIT 1`,
    ).bind(ask.card_id, chief, dayAgo).first();
    if (tailed) continue;
    // Only waiting on a partner who already holds the preview email: a turn now would ask them a second time.
    if (await (await import("./webPropertyChange")).previewAskStands(env, ask.card_id).catch(() => null)) continue;
    const alerted = await carriesAlertWords(env, ask.card_id);
    const limited = alerted || await turnIsDataOnly(env, ask.card_id);
    const words = [
      `REPAIR FOLLOW-UP — yours until the card is DONE. "${ask.title}" (${ask.card_id}) is ${ask.state === "BLOCKED" ? "still blocked" : "not done yet"}.`,
      ask.summary,
      limited
        ? "Do this: read the card and say in your report where it stands and what a partner must do. It holds a sender's words, so this turn reads only."
        : "Do this: read the card. If the repair has landed, retry_card. If no repair id is named above, file it with file_repair. Never move the card to another owner.",
    ].join("\n\n");
    const out = await fileChiefTurnOnce(env, chief, `Repair: ${ask.title}`, words, ask.firm_scope, undefined, { privately: alerted, outsideWords: alerted, dataOnly: limited && !alerted, rescues: ask.card_id });
    if (!out.ok) continue;
    await appendEvent(env, {
      eventType: "work_card.stuck_chief_handed", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: ask.card_id,
      firmScope: ask.firm_scope, payload: { to: chief, at: now.toISOString(), ok: true, chief_card: out.card, repair_ask: ask.id },
    });
    await env.WP_OS_DB.prepare("UPDATE chief_asks SET next_chase_at = ?2 WHERE id = ?1")
      .bind(ask.id, new Date(now.getTime() + 24 * 3600_000).toISOString()).run();
    n++;
  }
  return n;
}

async function employeeName(env: Env, id: string | null): Promise<string> {
  if (!id) return "An employee";
  const row = await env.WP_OS_DB.prepare("SELECT name FROM ai_employee WHERE id = ?1").bind(id).first<{ name: string }>();
  return row?.name ?? id;
}

/**
 * Tell both partners what happened to the card. INSIDE THE OS, never emailed; dedupe-keyed on the
 * card and the outcome so a re-run of the same outcome does not ring twice.
 */
export async function announceOutcome(
  env: Env,
  card: SweepCard,
  outcome: "DONE" | "BLOCKED" | "HANDED_ON",
  detail: string,
  /** A fault the requester cannot clear though its block reason is not a lane's (a refused push, #752): told like a technical block. */
  opts: { technical?: boolean; partnerTold?: boolean; asksToTell?: string } = {},
): Promise<{ emailed: string | null }> {
  if (card.kind === PARTNER_SESSION_KIND) {
    const session = await (await import("./partnerSession")).readSession(env, card.id);
    if (session && session.source !== "EMAIL") return { emailed: null };
  }
  const who = await employeeName(env, card.owner_id);
  // SCOOTER'S PERSONAL-AGENCY WORK IS TOLD TO SCOOTER. A West Peek Productions card is a duty
  // inside his office (productions.ts); a notice about it on Sequoia's desk would be the wrong
  // desk. The email went from the runner itself, to him only.
  // PARKER'S PACKET ANNOUNCES ITSELF: the finished packet is emailed to both partners and posted
  // as its own notice (services/roomPacket.ts emailPacket), so a second "finished the card" notice
  // would ring twice for one thing. A BLOCKED packet card still tells both partners below.
  if (card.kind === "ROOM_PACKET" && outcome === "DONE") return { emailed: null };
  // THE LEARNING CLUB EMAILS ITSELF: every finished TLC card already emailed both partners, and a
  // sponsor decision's block IS the email both partners answer. A second notice would ring twice.
  if (isTlcKind(card.kind) && (outcome === "DONE" || card.kind === "TLC_SPONSOR_DECISION" || card.kind === "TLC_BRAND_TALK")) return { emailed: null };
  // BLOG HELP EMAILS ITSELF: the runner files the deliverable, emails the partner who asked in the
  // busy-executive format, and posts its own notice to them (services/blogHelp.ts). A second
  // "finished the card" email would be the same thing twice. A BLOCKED one still tells both below.
  if (card.kind === "BLOG_HELP" && outcome === "DONE") return { emailed: card.requested_by_email ?? null };
  // A PARTNER MESSAGE IS ITS OWN EMAIL (20 Nov 2026): the note went to the partner it names, and a "done —" receipt to
  // the partner who asked rang a second time for one thing. The outcome stays on the card. A BLOCKED one still tells.
  if (card.kind === "PARTNER_MESSAGE" && outcome === "DONE") return { emailed: null };
  if (isProductionsKind(card.kind)) {
    await notifyQuietly(env, {
      // Whose agency it is, asked of the registry rather than typed. See shared/registry/partners.ts.
      firmUserId: PRODUCTIONS_PARTNER.firmUserId,
      kind: "MEETING",
      severity: outcome === "BLOCKED" ? "WARNING" : "INFO",
      title: outcome === "DONE" ? `${who} finished "${card.title.slice(0, 70)}" — check your email` : `${who} is blocked on "${card.title.slice(0, 70)}"`,
      body: detail.slice(0, 600),
      objectType: "work_card",
      objectId: card.id,
      dedupeKey: `work_card:${card.id}:${outcome}:${card.work_attempts}`,
      firmScope: card.firm_scope,
    });
    return { emailed: outcome === "BLOCKED" ? ((await tellFaultStatus(env, card.id, { asksToTell: opts.asksToTell }))?.to ?? null) : null };
  }
  /*
   * ONE COMPLETE FINAL REPLY (14 Nov 2026, plan step 7). Every ask the partner made on this card (partner_ask, 0306) is
   * marked done / in progress / not done, with why, before the DONE goes. One unmarked ask and nothing is sent: the
   * card is put back to work with the missing asks named (services/partnerUnderstood.ts `asksAtDone`).
   */
  // A site job's earlier builds did most of what he asked; the marking reads their item ledgers beside the final report.
  const ledger = outcome === "DONE" && card.kind === WEB_PROPERTY_CHANGE_KIND ? await (await import("./webPropertyChange")).buildItemsLedger(env, card.id) : null;
  const asks = outcome === "DONE" ? await (await import("./partnerUnderstood")).asksAtDone(env, card, ledger ? `${detail.slice(0, 5000)}\n\n${ledger}` : detail) : null;
  if (asks && !asks.ok) return { emailed: null };
  await notifyPartners(env, {
    kind: "MEETING",
    severity: outcome === "BLOCKED" ? "WARNING" : "INFO",
    title:
      outcome === "DONE"
        ? `${who} finished "${card.title.slice(0, 70)}" — check it on Work`
        : outcome === "HANDED_ON"
          ? `${who} handed "${card.title.slice(0, 70)}" to a colleague`
          : `${who} is blocked on "${card.title.slice(0, 70)}"`,
    body: detail.slice(0, 600),
    objectType: "work_card",
    objectId: card.id,
    dedupeKey: `work_card:${card.id}:${outcome}:${card.work_attempts}`,
    firmScope: card.firm_scope,
  });
  // A REQUEST THAT CAME BY EMAIL IS ANSWERED BY EMAIL — at the end, not at the hand-off. The
  // partner asked for a thing, not for a tour of who holds the card.
  if (outcome === "HANDED_ON") return { emailed: null };
  // The partner already has an email saying why this stopped (a failed briefing's own): never a second for one failure.
  if (outcome === "BLOCKED" && opts.partnerTold) return { emailed: null };
  // Porter's web property change tells the partner PLAN, PREVIEW, QUESTION or DONE — each once
  // per cause (her rule, 21 Sep 2026). Every other kind keeps its own two emails.
  let notice: { kind: "RECEIVED" | "PLAN" | "PREVIEW" | "QUESTION" | "STUCK" | "DONE"; cause: string; approval?: boolean } | undefined;
  // Porter's PLAN and PREVIEW emails are composed from data (shared/work/porterNotices.ts).
  let composed: Awaited<ReturnType<typeof import("./webPropertyChange").porterNoticeEmail>> = null;
  if (card.kind === WEB_PROPERTY_CHANGE_KIND) {
    const { noticeFor, porterNoticeEmail } = await import("./webPropertyChange");
    notice = await noticeFor(env, card.id, outcome);
    composed = await porterNoticeEmail(env, card.id, notice.kind, detail);
    // 14 Nov 2026: a staged developer rebuild's outcome (a failure, a stop, the retry cap) never mails the partner.
    const { partnerMailHeld, holdPartnerMail } = await import("./webPropertyChange");
    const held = await partnerMailHeld(env, card.id, notice);
    if (held) {
      await holdPartnerMail(env, card, notice, held, detail);
      return { emailed: null };
    }
  }
  // D5 (25 Dec 2026): a fault is one honest status line to the partner who asked, never the block's raw text.
  const status = outcome === "BLOCKED" ? await tellFaultStatus(env, card.id, { asksToTell: opts.asksToTell }) : null;
  /*
   * "I GOT AN EMAIL I CAN'T PLACE" (9 Oct 2026). A routing card's question is never the model's essay:
   * the plain shape from services/emailRouting.ts — the fact first, at most three replies, the original
   * quoted — whatever the loop wrote (the loop's reasoning stays on the card).
   */
  if (outcome === "BLOCKED" && /^Unclear email: /.test(card.title)) {
    const { unclearEmailQuestion } = await import("./emailRouting");
    const plain = await unclearEmailQuestion(env, card.id);
    if (plain) composed = { what: plain.what, tldr: plain.tldr, tldrBullets: [], sections: plain.sections, details: plain.details } as typeof composed;
  }
  /*
   * A BLOCK ADDRESSED TO A PARTNER REACHES THAT PARTNER BY EMAIL EVEN WHEN THEY NEVER ASKED FOR THE
   * CARD (generalised 22 Sep 2026 from a WEB_PROPERTY_CHANGE-only fix written 21 Sep 2026).
   *
   * `replyToRequester`, below, sends only to `card.requested_by_email` — whoever happened to ASK for
   * this card — which most of the time IS who a plain question-block should reach (a plan's own
   * asks, addressed back to whoever asked for the plan), and that common shape must not change: a
   * requester is always used as-is when one exists AND the block is an ordinary one.
   *
   * TWO SHAPES WHERE THAT IS THE WRONG ADDRESS, AND BOTH REDIRECT TO WHO `block_who` ACTUALLY NAMES:
   *
   *   1 · NO REQUESTER AT ALL. Most cards outside an emailed assignment — a weekly duty, an
   *       internally-raised card, most of what `blocks.test.ts` exercises — carry no
   *       `requested_by_email` to begin with, so `replyToRequester` below has nothing to send to,
   *       whatever the block is addressed to. Confirmed directly: a card blocked today with
   *       `block_who = 'SCOOTER'` produced no email at all, only an in-app notice — and given how he
   *       actually operates, every real interaction arriving as an email reply or forward, never
   *       through the OS UI, that silence made the block effectively invisible to him.
   *   2 · A TECHNICAL BLOCK (`isTechnicalBlock` — a lane refused the work, or none could take it).
   *       The 21 Sep fix noticed this shape for WEB_PROPERTY_CHANGE specifically: a lane fault names
   *       SEQUOIA as who can clear it, the requesting partner cannot, and "Porter: blocked — …" in
   *       his inbox for a stop he cannot act on was the bogus email she named twice that day. That
   *       is not WEB_PROPERTY_CHANGE-shaped either — a lane fault on any kind is equally unanswerable
   *       by whoever happened to request the work — so this generalises across every kind.
   *
   * An ORDINARY block (not technical) with a real requester keeps going to the requester regardless
   * of what `block_who` says — `block_who` defaults to SEQUOIA on the catalogue whenever a caller
   * does not name someone specific, and that default has never meant "ignore who actually asked";
   * overriding it there would have been the regression, not the fix (`tests/requestByEmail.test.ts`
   * — "a blocked request also reaches the inbox, as a question" — the requester, not the default).
   */
  const blockRow = outcome === "BLOCKED"
    ? await env.WP_OS_DB.prepare("SELECT block_who, block_reason FROM work_card WHERE id = ?1").bind(card.id).first<{ block_who: string | null; block_reason: string | null }>()
    : null;
  const addressee = blockRow?.block_who && blockRow.block_who !== "ENGINEER" ? PARTNERS.find((p) => p.firstName.toUpperCase() === blockRow.block_who) : null;
  // 7 Oct 2026: an ENGINEER stop (an employee's ask the owner-ask gate refused at its last step) is a
  // gap on our side. It shows on the Work page and in the health board; it is never a partner's email.
  // 25 Dec 2026: nor are the OUR_SIDE_REASONS as a block — Porter repairs them and the asker gets only the D5 status line.
  // Where a status line is not owed, an emailed ask that stopped still tells him where each thing he asked stands.
  if (outcome === "BLOCKED" && blockRow?.block_who === "ENGINEER" && (blockRow.block_reason === "asked_for_something_this_work_cannot_do" || (isOurSideReason(blockRow.block_reason) && !opts.asksToTell))) {
    return { emailed: status?.to ?? null };
  }
  // The block's own text is ours to fix and names none of them, so the asks travel with it.
  if (outcome === "BLOCKED" && opts.asksToTell) detail = `${detail}\n\nWhere each ask stands:\n${opts.asksToTell}`;
  if (outcome === "BLOCKED" && addressee) {
    const requester = (card.requested_by_email ?? "").trim().toLowerCase();
    const noRequesterToTell = !requester;
    const technicalAndUnreachableByRequester = (isTechnicalBlock(blockRow?.block_reason) || opts.technical === true) && requester !== addressee.email;
    if (noRequesterToTell || technicalAndUnreachableByRequester) {
      const reply = await replyToRequester(
        env,
        { ...card, requested_by_email: addressee.email },
        outcome,
        who,
        detail,
        notice ?? { kind: "STUCK", cause: `blocked:${card.work_attempts}` },
        composed,
        Boolean(opts.asksToTell),
      );
      return { emailed: reply.sent ? reply.to : status?.to ?? null };
    }
  }
  // The status line is all the requester hears of a fault: the raw block text below is never mailed beside it.
  if (status) return { emailed: status.to };
  if (asks?.ok && asks.section) {
    const askSection = asks.section;
    composed = composed
      ? ({ ...composed, sections: [askSection, ...composed.sections] } as typeof composed)
      : ((await import("./partnerUnderstood")).doneEmailWithAsks(card.title.replace(/^From [^:]+@[^:]+:\s*/i, "").trim() || card.title, detail, { section: askSection, counts: asks.counts }, card.id) as unknown as typeof composed);
  }
  const reply = await replyToRequester(env, card, outcome, who, detail, notice, composed, outcome === "BLOCKED" && Boolean(opts.asksToTell));
  return { emailed: reply.sent ? reply.to : null };
}

export interface SweepResult {
  status: "SUCCEEDED" | "FAILED";
  summary: string;
  card: SweepCard | null;
  outcome: "DONE" | "BLOCKED" | "HANDED_ON" | "PROGRESSED" | "FAILED" | "NOTHING_WAITING" | "WAITING_ON_DECK" | "WAITING_ON_SEAT" | "NO_ACTION_NEEDED" | "QUESTION_ANSWERED";
}

/** How long a card waits for its deck to be read before the sweep looks at it again. */
export const DECK_WAIT_MINUTES = 15;
/**
 * How long the sweep leaves a card the Mac holds before looking at it again (21 Sep 2026). Longer
 * than the sweep's five-minute cadence, so a held card is skipped for one tick and every other
 * card gets that tick; the Mac's report is read at most one tick late.
 */
export const HELD_MINUTES = 6;

/**
 * Work one card. `runners` is injectable so tests can prove the sweep's own logic — claim, attempt
 * count, notices, the three-strikes rule — without a model or a browser.
 */
/**
 * SPENDING EVERY ATTEMPT IS A TERMINAL STATE, AND IT MUST LOOK LIKE ONE (18 Sep 2026).
 *
 * `claimNextCard` takes OPEN and IN_PROGRESS cards under `MAX_WORK_ATTEMPTS`. A card that reaches
 * the cap while still in one of those two states is therefore UNCLAIMABLE — and because it is not
 * BLOCKED, none of PR #94's machinery touches it: no reason, no doors, no nag. On the Work page it
 * reads as ordinary open work, indefinitely.
 *
 * Production, 18 Sep 2026: "Draft event kit: October workshop with Kirx Diaz" — `state = OPEN`,
 * `work_attempts = 3`, untouched for fourteen hours, and it was the thing the owner most wanted
 * that day. (Why it failed is separately known and separately fixed: two runs at 00:57 and 01:03
 * failed over to a lane whose account had no credit. That lane was stood down and the ladder
 * shipped the same morning. The bug here is that running out of attempts did not stop the card.)
 *
 * ─── WHAT THIS QUERY DID NOT CATCH, AND WHY ────────────────────────────────────────────────────
 *
 * It asked for `state = 'IN_PROGRESS' AND lease_until IS NOT NULL AND lease_until < now`, which
 * misses two shapes that are equally dead and equally silent:
 *
 *   1. `state = 'OPEN'` AT THE CAP. Every door that puts a card back — `answerBlock`, `reopen`,
 *      the preview lane's "send it back", migration 0173's own backfill — resets the allowance to
 *      zero. `handleUpdateWorkCard` did not, so a person walking a card back to OPEN from the Work
 *      page left the count at three and the card unclaimable. That is fixed at its source and
 *      refused at the row by migration 0194; this clause is what settles the ones already there.
 *   2. `lease_until IS NULL` AT THE CAP. `releaseLease` runs in the sweep's `finally` on every
 *      tick, so a card whose final attempt failed is IN_PROGRESS at the cap with a NULL lease —
 *      and `lease_until IS NOT NULL` excluded exactly that row. The original clause was written
 *      for a run killed so hard the `finally` never ran; the ordinary path leaves no lease at all.
 *
 * A LIVE LEASE IS STILL LEFT ALONE. IN_PROGRESS at the cap with a lease in the future is a card
 * BEING WORKED RIGHT NOW on its last attempt, which is legitimate and must not be blocked out from
 * under the run. That is the whole reason this rule lives here rather than in a row trigger: it is
 * a fact about time, and a trigger asserting it would abort `releaseLease` mid-tick.
 */
/**
 * A RUN NOTHING IS WAITING FOR IS CLOSED, NOT LEFT RUNNING (14 Nov 2026, wc_bd8b68cb). When the Worker invocation that
 * awaited a model call ends (its wall-clock limit, an evicted isolate), the ai_run row it opened stays RUNNING for
 * ever: on 14 Nov three of Walker's searches read "running" for hours after the Mac had answered them. No call can
 * outlive its chain budget, so a row still RUNNING well past it has nobody behind it. A run whose seat leg is still
 * queued or claimed is left alone. Returns how many were closed.
 */
export const ORPHANED_RUN_MINUTES = 30;
export async function settleOrphanedRuns(env: Env, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - ORPHANED_RUN_MINUTES * 60_000).toISOString();
  const out = await env.WP_OS_DB.prepare(
    `UPDATE ai_run
        SET status = 'FAILED', completed_at = ?2,
            failure_reason = 'abandoned: the call that opened this run ended without recording a result (its Worker invocation stopped), so it was closed by the sweep'
      WHERE status = 'RUNNING' AND created_at < ?1
        AND NOT EXISTS (SELECT 1 FROM subscription_seat_run s WHERE s.ai_run_id = ai_run.id AND s.status IN ('QUEUED', 'CLAIMED'))`,
  )
    .bind(cutoff, now.toISOString())
    .run()
    .catch(() => null);
  return out?.meta?.changes ?? 0;
}

export async function settleAbandonedCards(env: Env, now: Date): Promise<SweepCard[]> {
  const rows = (
    await env.WP_OS_DB.prepare(
      `SELECT id, title, kind, owner_id, state, COALESCE(work_attempts, 0) AS work_attempts, firm_scope,
              requested_by_email, preview_first, work_last_failure
         FROM work_card
        WHERE owner_type = 'AI'
          AND state IN ('OPEN', 'IN_PROGRESS')
          -- HELD (0227). A spent-attempts card that is also held must not be auto-blocked out from
          -- under her — she put it down on purpose, and settling it into BLOCKED would overwrite
          -- the very fact (held_at) that is supposed to keep it silent.
          AND held_at IS NULL
          AND COALESCE(work_attempts, 0) >= ?1
          AND (state = 'OPEN' OR lease_until IS NULL OR lease_until < ?2)`,
    )
      .bind(MAX_WORK_ATTEMPTS, now.toISOString())
      .all<SweepCard & { work_last_failure: string | null }>()
  ).results ?? [];
  for (const card of rows) {
    const why = await blockCard(env, card, {
      reason: "stopped_part_way",
      trying: card.title,
      employee: await employeeName(env, card.owner_id),
      /*
       * WHAT THE LAST ATTEMPT SAID, CARRIED RATHER THAN REPLACED. `work_last_failure` is written
       * on every failed attempt and is already phrased for a partner; inventing a fresh generic
       * sentence beside it would throw away the only material on the card that says what happened.
       */
      ...(card.work_last_failure?.trim() ? { detail: card.work_last_failure.trim() } : {}),
    }, now);
    await announceOutcome(env, card, "BLOCKED", why);
  }
  return rows;
}

/**
 * The technical account of a failed attempt, kept WHERE AN ENGINEER LOOKS and not on the partner's
 * sentence. Deleting it would trade one bad outcome for another: a block nobody can diagnose.
 */
/**
 * WHICH LANE WAS BEHIND THIS FAILURE, and what it said.
 *
 * The sweep holds a step's `detail`, which for the general employee loop IS the run's
 * `failure_reason` — but for the specialised chains (the Room packet, blog help, the Productions
 * duties) it is that runner's own sentence, and the lane is invisible from here. So the run itself
 * is asked: the most recent run attributed to this card that did not complete, and the provider row
 * it was pointed at.
 *
 * THIS IS THE LOOKUP THAT DID NOT EXIST ON 17 SEP. `ai_run.failure_reason` held
 * `provider_failure:provider_http_400` and nothing on the card path ever read it, which is why a
 * card that had been refused by a lane three times still said "queued".
 *
 * ONLY A RUN FROM THIS ATTEMPT (9 Oct 2026). The lookup used to take the newest failed run the card
 * had EVER owned. On the topbarz card a partner's go-ahead was read at 19:38 by the reply-intent
 * reader; under Free only that read was PREFLIGHT_BLOCKED, failed open to CONTINUE as designed, and
 * the Mac rebuild was queued. Two hours later the Mac job went quiet and was abandoned — and this
 * lookup found the 19:38 run and wrote "held back by the spend setting — this work needs a paid
 * model" on the card, with one go fewer, about a build that runs on the Mac at $0. A run from an
 * earlier tick did not cause this tick's failure: only runs created since `attemptStartedAt` count.
 */
async function laneBehindTheFailure(
  env: Env,
  cardId: string,
  stepDetail: string,
  attemptStartedAt: Date,
): Promise<{ failure: LaneFailure; key: string | null; name: string | null; raw: string }> {
  const run = await env.WP_OS_DB.prepare(
    `SELECT r.failure_reason, pr.provider_key, pr.display_name
       FROM ai_run r
       JOIN ai_run_attribution a ON a.ai_run_id = r.id
       LEFT JOIN provider_registry pr ON pr.id = r.provider_id
      WHERE a.work_card_id = ?1 AND r.status <> 'COMPLETED' AND r.created_at >= ?2
      ORDER BY r.created_at DESC
      LIMIT 1`,
  )
    .bind(cardId, attemptStartedAt.toISOString())
    .first<{ failure_reason: string | null; provider_key: string | null; display_name: string | null }>();

  const fromRun = readLaneFailure(run?.failure_reason ?? null);
  const failure = isLaneFailure(fromRun) ? fromRun : readLaneFailure(stepDetail);
  if (!isLaneFailure(failure)) return { failure, key: null, name: null, raw: "" };

  // The provider row is the better name ("Anthropic"); the failure text names a key only when the
  // run never reached a provider at all (a missing credential, an everything-is-off refusal).
  const key = run?.provider_key ?? failure.lane ?? null;
  const name = run?.display_name ?? (failure.lane ? titleCase(failure.lane) : null);
  return { failure, key, name, raw: (run?.failure_reason ?? stepDetail ?? "").slice(0, 900) };
}

function titleCase(key: string): string {
  return key
    .split(/[_-]/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * A FAILING CARD MUST NOT LOOK LIKE A WAITING CARD — written on every failed attempt, not only at
 * the end.
 *
 * `work_attempts` reached three in silence on 17 Sep because it was counted and never read out.
 * This is the line the Work page shows while the card is still retrying, so the first failure is
 * visible rather than the third.
 */
/** How many times an awake seat that answered too late may hand an attempt back before the card counts it. */
export const SEAT_NO_ANSWER_WAITS = 6; // the old count bound; kept only as a number tests compare against

/**
 * The router's own words when an awake seat's run was closed unanswered (providers/subscriptionSeat.ts), or when the seat was
 * skipped because its last check-in was just outside the freshness window (`seatVerdict`): the same quiet seat, a moment later.
 */
export function isSeatNoAnswer(detail: string | null | undefined): boolean {
  const t = detail ?? "";
  return t.includes(SEAT_UNAVAILABLE) && /awake but returned nothing|no machine returned an answer|closed while it was waiting|outside the \d+-second freshness window/i.test(t);
}

/**
 * NO ROUTE DID THE SEARCH (13 Nov 2026; superseded 14 Nov by RESEARCH_SEAT_WAIT_HOURS below: research now waits up to a day,
 * wc_946f0b75…). The router moves a failed free search to the Codex seat, then Claude Code, inside the same run, so
 * a run that still ended on the free search lane's stop had no seat to move to. First this was BLOCKED on Scooter
 * with "put more credit on the account"; then it waited an hour a go, twelve times, and his note came three days
 * late. Now: while a seat that can search could still answer, the card waits for it ten minutes at a time, at most
 * SEAT_NO_ANSWER_WAITS times; after that the attempts count and the card stops with its named lane block, addressed
 * to who runs the routes. The free search lane is never what a card waits for.
 */
export function isFreeSearchStop(text: string | null | undefined): boolean {
  return /free_search_named_stop/.test(text ?? "");
}

/**
 * RESEARCH NO ROUTE COULD DO WAITS FOR A SEAT, FOR UP TO A DAY (owner, 14 Nov 2026: "Gemini is out it can use Claude or
 * codex as a fallback chain but if those aren't available idk it has to wait until a seat is available"). The router
 * already walks a failed free search to the seats in measured order; a run that still ended on the free search lane's
 * stop had no seat to answer it. The card does not fail and nobody is emailed: it waits ("waiting for a research
 * seat") and the sweep tries it again by itself, every few minutes while a seat is awake and every half hour while
 * none is, so it resumes when a seat frees or the free allowance resets. Still waiting a day after the first wait of
 * this run, it stops by name on who runs the routes.
 */
export const RESEARCH_SEAT_WAIT_HOURS = 24;
const NO_SEAT_RETRY_MINUTES = 30;

async function firstSeatWaitAt(env: Env, cardId: string): Promise<number | null> {
  /*
   * THIS RUN, NOT THE CARD'S LIFE (15 Nov 2026, wc_bd8b68cb). A monthly card that finished and was reopened is a new run:
   * its waits are measured from that finish too, never from a wait weeks ago.
   */
  const began = await runBeganAt(env, cardId);
  const done = await env.WP_OS_DB.prepare(
    "SELECT MAX(created_at) AS at FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.swept' AND json_extract(payload_json, '$.outcome') = 'DONE'",
  )
    .bind(cardId)
    .first<{ at: string | null }>()
    .catch(() => null);
  const since = done?.at && done.at > began ? done.at : began;
  const r = await env.WP_OS_DB.prepare(
    // The tick's own clock is in the payload (`at`), so a replayed or tested tick measures the day by its own time.
    "SELECT MIN(COALESCE(json_extract(payload_json, '$.at'), created_at)) AS at FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = 'work_card.waiting_for_seat' AND created_at >= ?2",
  )
    .bind(cardId, since)
    .first<{ at: string | null }>()
    .catch(() => null);
  return r?.at ? new Date(r.at).getTime() : null;
}

/**
 * A SEAT THAT WAS BUSY, SLOW OR OUT IS "TRY LATER", NEVER A FAILED ATTEMPT (15 Nov 2026, wc_bd8b68cb). The old bound
 * counted every seat wait in the card's whole life, so a monthly card that had waited six times weeks earlier spent an
 * attempt on each of tonight's three timeouts on the Mac's Claude seat, and was blocked on Scooter for a queue on the
 * Mac. Now a seat that did not answer hands the attempt back for as long as RESEARCH_SEAT_WAIT_HOURS from the first
 * wait of this run; only after that does it count, and the stop names who runs the seats, never the partner.
 */
export function isSeatTrouble(text: string | null | undefined): boolean {
  return isSeatNoAnswer(text) || isSeatWait(text);
}

/**
 * A PUSH THE REPO REFUSED IS THE LANE'S FAULT, NEVER THE PARTNER'S (#752, 15 Dec 2026, wc_540eb071). Three BUILDs were thrown
 * away at `git push` because no runner key could write, and the card blocked as "tried and could not finish" on Scooter. No answer
 * he could type fixes a key: the stop names who runs the lanes. The runner's own NAMED STOP, or git's own refusal words.
 */
export function isPushRefused(text: string | null | undefined): boolean {
  const t = String(text ?? "");
  return /NAMED STOP \[PUSH_REFUSED\]|Permission to \S+ denied|Write access to repository not granted|The requested URL returned error: 403|\[remote rejected\]/i.test(t);
}

async function noteFailedAttempt(env: Env, card: SweepCard, line: string, now: Date): Promise<void> {
  await env.WP_OS_DB.prepare("UPDATE work_card SET work_last_failure = ?2, work_last_failure_at = ?3 WHERE id = ?1")
    .bind(card.id, line.slice(0, 400), now.toISOString())
    .run();
}

/** What that line says. Plain, and never the status code. */
function attemptLine(card: SweepCard, failure: LaneFailure, laneName: string | null, allowed: number): string {
  const which = `Attempt ${card.work_attempts} of ${allowed}`;
  if (!isLaneFailure(failure)) return `${which} did not get anywhere.`;
  if (failure.kind === "NO_LANE") return `${which} had nowhere to send the work — every model is switched off or unavailable.`;
  if (failure.kind === "LEVER") return `${which} was held back by the spend setting — it is on Free only and this work needs a paid model.`;
  const lane = laneName ? `the ${laneName} lane` : "the lane it tried";
  if (failure.kind === "CREDIT") return `${which} was refused by ${lane} — the account behind it has run out of credit.`;
  if (failure.kind === "CREDENTIAL") return `${which} was refused by ${lane} — the firm is not signed in to it.`;
  if (failure.kind === "RATE_LIMIT") return `${which} was turned away by ${lane} for sending too much at once.`;
  return `${which} was refused by ${lane}.`;
}

async function appendFailureNote(env: Env, cardId: string, detail: string): Promise<void> {
  if (!detail.trim()) return;
  await env.WP_OS_DB.prepare(
    "UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• For an engineer, the last attempt reported: ' || ?2, 1, 16000) WHERE id = ?1",
  )
    .bind(cardId, detail.slice(0, 900))
    .run();
}

/** What every tick does before it claims a card: settle, resurface, release, reply. */
async function sweepHousekeeping(env: Env, now: Date): Promise<void> {
  await settleAbandonedCards(env, now);
  await settleOrphanedRuns(env, now);
  // NOTHING STAYS STUCK SILENTLY: a block nobody has acted on rings again rather than ageing out.
  // The re-ask emails the partner who asked on the card's thread, on the cadence (blocks.ts, REASK_DAYS).
  await resurfaceStaleBlocks(env, now);
  // 9 Oct 2026 (rule 1d): a "which job is this for?" with no answer in 24 hours becomes a new card.
  await resolveStaleClarifications(env, now);
  // 13 Nov 2026 (#354): a share nobody explained is asked about only after its grace period.
  await askHeldShareQuestions(env, now);
  // 15 Nov 2026: a run a partner's reply started that is past the time he was given gets one "taking longer" note.
  await (await import("./partnerProgress")).tellSlipped(env, now).catch(() => 0);
  // 0255 (rule 4): finished and moved cards refresh each partner's "working on now"; 30 days idle drops off.
  await refreshAllWorkingOn(env, now);
  /*
   * AND NEITHER DOES A PREVIEW (18 Sep 2026). A preview holds finished work and an unspent
   * credential, and until now it nagged nobody: at 72 hours it simply vanished off its owner's
   * Home with nothing said. Same cadence as a blocked card, same delivery, same reason — see
   * `resurfaceStalePreviews`.
   */
  await resurfaceStalePreviews(env, now);
  // A PLAN WITH NOTHING TO DECIDE NEVER WAITS (27 Sep 2026): a website job blocked at its plan while
  // every ask carried a recommendation is put back in the queue; the tick that claims it approves by
  // the request and starts the build. See `releasePlansNobodyNeedsToAnswer`.
  await (await import("./webPropertyChange")).releasePlansNobodyNeedsToAnswer(env);
  // A CARD THE SPEND SETTING STOPPED RESUMES BY ITSELF when the setting (or a search-capable seat) changes —
  // nobody has to notice and press a button. Once per change, never in a loop: see `releaseSpendSettingBlocks`.
  await releaseSpendSettingBlocks(env, now);
  // A CARD THE SLEEPING MAC STOPPED RESUMES BY ITSELF once the Mac checks in inside its day: see `releaseMacAsleepBlocks`.
  await (await import("./webPropertyChange")).releaseMacAsleepBlocks(env, now);
  // A LANDING BLOCKED OVER A PR ALREADY MERGED (landed by hand) is re-opened and finished: see `releaseMergedLandings`.
  await (await import("./webPropertyChange")).releaseMergedLandings(env, now);
  await (await import("./blocks")).retryFaultBlocksAfterDeploy(env);
  // A LANDING WHOSE CARD WAS CLOSED OR HELD UNDER IT is still read, and both partners hear whether it went live.
  await (await import("./webPropertyChange")).reopenClosedLandings(env).catch((err) => console.error("landings under closed cards were not read", err));
  // 14 Nov 2026 (plan step 1): every partner email that opened or steered a card gets one "Got it" within the minute.
  await (await import("./partnerUnderstood")).sendUnderstoodReplies(env, now).catch((err) => console.error("Got it replies failed", err));
  // 15 Nov 2026: NEVER SILENT — a door that died, a placed email with no Got it, or a Mac hand-off not finished, past five minutes, is on Sequoia's desk.
  await (await import("./partnerUnderstood")).raiseUnacknowledgedMail(env, now).catch((err) => console.error("unacknowledged mail check failed", err));
}

/**
 * ONE TICK WORKS EVERY CARD IT HAS TIME FOR (11 Dec 2026, wc_0ce46901). A tick worked one card, oldest first, every
 * five minutes. Sequoia's "Wren and Walker, one line each" opened Walker's card behind Porter's site change: Wren's
 * one line was ready on the Mac at 20:58 and emailed at 21:09, and Walker's card had not started at 21:15. Most
 * cards cost a tick little (a Mac card is parked or its report read, no model call), so the tick claims the next card
 * until SWEEP_TICK_BUDGET_MS has passed or SWEEP_CARDS_PER_TICK are worked. A long card (a model step, a big park) uses
 * the budget by itself, exactly as one card per tick did. The claim's lease is the lock: no card is worked twice.
 *
 * NOTHING STARVES (28 Dec 2026). Partner emails and URGENT work go first, so every second claim is the oldest waiting
 * card whatever it is. When the first card went ahead of the line and used the whole budget, that one oldest-card claim
 * is still made, so every tick moves the ordinary line.
 */
export const SWEEP_CARDS_PER_TICK = 6;
export const SWEEP_TICK_BUDGET_MS = 60_000;
export async function sweepTick(
  env: Env,
  now: Date,
  runners: Parameters<typeof sweepOnce>[2] = {},
  options: { leaseRenewMs?: number; clock?: () => number } = {},
): Promise<{ status: SweepResult["status"]; summary: string; cards: SweepCard[] }> {
  const clock = options.clock ?? Date.now;
  const started = clock();
  const sweep = { leaseRenewMs: options.leaseRenewMs };
  const results: SweepResult[] = [await sweepOnce(env, now, runners, sweep)];
  await followChiefRepairs(env, now).catch((error: unknown) => console.error("work_sweep: chief repair follow-up failed", error));
  await ringChiefs(env, now).catch(() => 0);
  // An alert its owner has not closed in time reaches Wren. A failed pass is recorded, never swallowed.
  await (await import("./alertRing")).escalateAlerts(env, now).catch(async (error: unknown) => {
    console.error("work_sweep: alert escalation failed", error);
    await appendEvent(env, {
      eventType: "work_sweep.alert_escalation_failed",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_sweep",
      objectId: "alert_escalation",
      firmScope: "west-peek",
      payload: { at: now.toISOString(), error: String((error as Error)?.message ?? error).slice(0, 300) },
    }).catch(() => undefined);
    return 0;
  });
  // A failed send of the held developer alarms is recorded, never swallowed: the nine-hour ceiling runs through it.
  await sendHeldStuckAlarms(env, now).catch(async (error: unknown) => {
    console.error("work_sweep: held stuck alarms failed", error);
    await appendEvent(env, {
      eventType: "work_sweep.stuck_alarms_failed",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_sweep",
      objectId: "held_stuck_alarms",
      firmScope: "west-peek",
      payload: { at: now.toISOString(), error: String((error as Error)?.message ?? error).slice(0, 300) },
    }).catch(() => undefined);
    return 0;
  });
  await sendFridayNote(env, now).catch((error: unknown) => console.error("work_sweep: the Friday note failed", error));
  const seen = new Set(results[0]!.card ? [results[0]!.card.id] : []);
  const wentAhead = (results[0]!.card?.claim_rank ?? ORDINARY_RANK) < ORDINARY_RANK;
  while (
    results.length < SWEEP_CARDS_PER_TICK && results[results.length - 1]!.card &&
    (clock() - started < SWEEP_TICK_BUDGET_MS || (wentAhead && results.length === 1))
  ) {
    const turn: ClaimTurn = results.length % 2 === 1 ? "OLDEST" : "RANKED";
    const next = await sweepOnce(env, new Date(now.getTime() + (clock() - started)), runners, { ...sweep, housekeeping: false, turn });
    results.push(next);
    // A card handed straight back (no hold written) would be claimed again: once a tick is enough.
    if (next.card && seen.has(next.card.id)) break;
    if (next.card) seen.add(next.card.id);
  }
  const worked = results.filter((r) => r.card);
  return {
    status: results.some((r) => r.status === "FAILED") ? "FAILED" : "SUCCEEDED",
    summary: worked.length > 1 ? `${worked.length} cards this tick: ${worked.map((r) => r.summary).join(" | ")}` : (worked[0] ?? results[0]!).summary,
    cards: [...new Map(worked.map((r) => [r.card!.id, r.card!])).values()],
  };
}

export async function sweepOnce(
  env: Env,
  now: Date,
  runners: {
    general?: (env: Env, ctx: RouteContext, cardId: string, options: { maxSteps: number }) => Promise<{ finished: boolean; blocked: boolean; detail: string; steps: Array<{ action: string; detail: string }> }>;
    deckRework?: (env: Env, card: SweepCard) => Promise<{ finished: boolean; blocked: boolean; detail: string }>;
    productions?: (env: Env, card: SweepCard) => Promise<{ finished: boolean; blocked: boolean; detail: string; progressed?: boolean; waitUntil?: string }>;
    productionsHire?: (env: Env, card: SweepCard) => Promise<{ finished: boolean; blocked: boolean; detail: string }>;
    tlc?: (env: Env, card: SweepCard) => Promise<{ finished: boolean; blocked: boolean; progressed: boolean; held?: boolean; waitUntil?: string; detail: string }>;
    roomPacket?: (env: Env, card: SweepCard) => Promise<{ finished: boolean; blocked: boolean; progressed: boolean; detail: string }>;
    blogHelp?: (env: Env, card: SweepCard) => Promise<{ finished: boolean; blocked: boolean; detail: string }>;
    artifact?: (env: Env, card: SweepCard) => Promise<{ finished: boolean; blocked: boolean; detail: string }>;
    partnerMessage?: (env: Env, card: SweepCard) => Promise<{ finished: boolean; blocked: boolean; detail: string }>;
    webPropertyChange?: (env: Env, card: SweepCard) => Promise<{ finished: boolean; blocked: boolean; progressed: boolean; held?: boolean; waitUntil?: string; autoResolved?: boolean; questionAnswered?: boolean; answerOwed?: boolean; detail: string }>;
    partnerSession?: (env: Env, card: SweepCard, now: Date) => Promise<{ finished: boolean; blocked: boolean; progressed: boolean; held?: boolean; partnerTold?: boolean; asksToTell?: string; stoppedReply?: { text: string; asker: string }; waitUntil?: string; detail: string }>;
  } = {},
  options: { leaseRenewMs?: number; housekeeping?: boolean; turn?: ClaimTurn } = {},
): Promise<SweepResult> {
  if (await operatingStopped(env)) return { status: "SUCCEEDED", summary: "Work sweep paused by the owner.", card: null, outcome: "NO_ACTION_NEEDED" };
  // A tick's later cards (sweepTick) skip this: the tick's first card already ran it.
  if (options.housekeeping !== false) await sweepHousekeeping(env, now);
  const card = await claimNextCard(env, now, options.turn);
  if (!card) {
    return { status: "SUCCEEDED", summary: "nothing waiting: every card an employee owns is done, blocked, or being worked", card: null, outcome: "NOTHING_WAITING" };
  }

  // THE DECK COMES FIRST. If the company's deck is queued and not yet read, this attempt does not
  // count and the card is parked until the reader has had a turn; another card gets this tick.
  const hasTypedExecutor = isTlcKind(card.kind) || isProductionsKind(card.kind) || card.kind === "DECK_REWORK" || card.kind === "ROOM_PACKET" || card.kind === "ARTIFACT" || card.kind === WEB_PROPERTY_CHANGE_KIND || card.kind === "BLOG_HELP" || card.kind === "PARTNER_MESSAGE";
  const chiefTurn = card.kind === PARTNER_SESSION_KIND || (chiefSessionFor(card.owner_id) !== null && !hasTypedExecutor);
  const unread = chiefTurn || hasTypedExecutor ? null : await deckStillBeingRead(env, card.title, card.id);
  if (unread) {
    const until = new Date(now.getTime() + DECK_WAIT_MINUTES * 60_000).toISOString();
    await env.WP_OS_DB.prepare(
      "UPDATE work_card SET lease_until = ?2, work_attempts = COALESCE(work_attempts, 1) - 1, state = 'OPEN' WHERE id = ?1",
    )
      .bind(card.id, until)
      .run();
    return {
      status: "SUCCEEDED",
      summary: `"${card.title.slice(0, 60)}" is waiting for its deck (${unread.filename}) to be read; the reader runs every 15 minutes.`,
      card: { ...card, work_attempts: card.work_attempts - 1, state: "OPEN" },
      outcome: "WAITING_ON_DECK",
    };
  }

  let finished = false;
  let blocked = false;
  let detail = "";
  // Did the run END WELL — every step it took was a real move (search, visit, note) and it simply
  // ran out of steps for this tick? Then the card is progressed, not failed, and the next tick
  // continues it. Only a run that died, or an employee that chose nothing usable, costs an attempt.
  let progressed = false;
  let handedOn = false;
  let partnerTold = false;
  let asksToTell: string | undefined;
  let stoppedReply: { text: string; asker: string } | null = null;
  // A card the Mac holds is left alone for HELD_MINUTES so the next card gets the tick.
  let held = false;
  // Both subscription plans spent: leave the card alone until the earlier one resets (webPropertyChange.holdUntilAPlanResets).
  let waitUntil: string | null = null;
  // Caught as banter and auto-resolved before it ever reached the Mac (Addendum 10, 22 Sep 2026).
  let autoResolved = false;
  // A question was answered confidently by whoever owns the card's kind, before it ever reached
  // her (Addendum 12, 22 Sep 2026).
  let questionAnswered = false;
  // Every kind of card runs inside this one try, so every kind keeps its lease while it works.
  const stopKeepingLease = keepLease(env, card.id, now, options.leaseRenewMs ?? LEASE_RENEW_MS);
  try {
    if (chiefTurn) {
      const run = runners.partnerSession ?? (await import("./partnerSession")).runPartnerSessionCard;
      const out = await run(env, card, now);
      card.kind = PARTNER_SESSION_KIND;
      finished = out.finished;
      blocked = out.blocked;
      partnerTold = out.partnerTold === true;
      asksToTell = out.asksToTell;
      stoppedReply = out.stoppedReply ?? null;
      progressed = out.progressed;
      held = out.held === true;
      waitUntil = out.waitUntil ?? null;
      detail = out.detail;
    } else if (card.kind === "DECK_REWORK") {
      const run = runners.deckRework ?? (await import("./deck")).runDeckRework;
      const out = await run(env, card);
      finished = out.finished;
      blocked = out.blocked;
      detail = out.detail;
    } else if (card.kind === "ROOM_PACKET") {
      // Parker's Room packet: a CHAIN of research and judgement, one stage per tick. A stage that
      // completed is progress, not a finish — the card is handed back and the next tick continues.
      const run = runners.roomPacket ?? (await import("./roomPacket")).runRoomPacketCard;
      const out = await run(env, card);
      finished = out.finished;
      blocked = out.blocked;
      progressed = out.progressed;
      detail = out.detail;
    } else if (card.kind === "BLOG_HELP") {
      // A partner's blog help: research judged, the piece written in their voice, filed, one email.
      const run = runners.blogHelp ?? (await import("./blogHelp")).runBlogHelpCard;
      const out = await run(env, card);
      finished = out.finished;
      blocked = out.blocked;
      detail = out.detail;
    } else if (card.kind === "ARTIFACT") {
      // Artifacts on demand, door B: "Wyatt, build me a one-pager on the Sensori round". Her words
      // are read by `steerFor` first; the ONE producer builds it; the artifact is the deliverable.
      const run = runners.artifact ?? (await import("./artifacts")).runArtifactCard;
      const out = await run(env, card);
      finished = out.finished;
      blocked = out.blocked;
      detail = out.detail;
    } else if (card.kind === WEB_PROPERTY_CHANGE_KIND) {
      // Porter's web property change (20 Sep 2026, Plan A): no model call here. The runner parks
      // ONE phase for her Mac, reads what came back, and holds the card while the Mac has it —
      // a held card is PROGRESSED, not an attempt. See services/webPropertyChange.ts.
      const run = runners.webPropertyChange ?? (await import("./webPropertyChange")).runWebPropertyChangeCard;
      const out = await run(env, card);
      finished = out.finished;
      blocked = out.blocked;
      // No stop notice when the mail owed is the answer itself: its own retry sends it.
      partnerTold = out.answerOwed === true;
      progressed = out.progressed;
      held = out.held === true;
      waitUntil = out.waitUntil ?? null;
      autoResolved = out.autoResolved === true;
      questionAnswered = out.questionAnswered === true;
      detail = out.detail;
    } else if (card.kind === "PARTNER_MESSAGE") {
      // One named employee tells one named partner something short, composed and filed through
      // the same preview door every other partner email uses. See services/partnerMessage.ts.
      const run = runners.partnerMessage ?? (await import("./partnerMessage")).runPartnerMessageCard;
      const out = await run(env, card);
      finished = out.finished;
      blocked = out.blocked;
      detail = out.detail;
    } else if (isTlcKind(card.kind)) {
      // The Learning Club (0259): Parker's topics and booking packs, Wynn's stories, brands and
      // decisions. A topics card waiting out its 3-day veto window is HELD, leased until it closes.
      const run = runners.tlc ?? (await import("./learningClub")).runTlcCard;
      const out = await run(env, card);
      finished = out.finished;
      blocked = out.blocked;
      progressed = out.progressed;
      held = out.held === true;
      waitUntil = out.waitUntil ?? null;
      detail = out.detail;
    } else if (card.kind === "PRODUCTIONS_HIRE_SEARCH") {
      // Walker's weekly hire search for West Peek Productions: search, every page checked, judged,
      // remembered across weeks, one deliverable on Scooter's Home, one email to Scooter.
      const run = runners.productionsHire ?? (await import("./productionsHire")).runHireSearchCard;
      const out = await run(env, card);
      finished = out.finished;
      blocked = out.blocked;
      detail = out.detail;
    } else if (isProductionsKind(card.kind)) {
      // Walker's West Peek Productions duty: one search, every URL checked, one email to Scooter.
      const run = runners.productions ?? (await import("./productions")).runProductionsCard;
      const out = await run(env, card);
      finished = out.finished;
      blocked = out.blocked;
      // A month below its floor is researched again the next day (14 Nov 2026): progressed, leased until then.
      progressed = out.progressed === true;
      waitUntil = out.waitUntil ?? null;
      detail = out.detail;
    } else {
      const run = runners.general ?? workCard;
      const out = await run(env, sweepContext(env, card.firm_scope), card.id, { maxSteps: STEPS_PER_TICK });
      finished = out.finished;
      blocked = out.blocked;
      const last = out.steps[out.steps.length - 1];
      detail = last ? last.detail : out.detail;
      handedOn = last?.action === "assigned";
      progressed = out.steps.length > 0 && out.steps.every((s) => !["failed", "unclear"].includes(s.action));
    }
  } catch (err) {
    detail = err instanceof Error ? err.message : String(err);
  } finally {
    stopKeepingLease();
    await releaseLease(env, card.id);
  }

  const fresh = await env.WP_OS_DB.prepare("SELECT state, next_action FROM work_card WHERE id = ?1")
    .bind(card.id)
    .first<{ state: string; next_action: string | null }>();
  const state = fresh?.state ?? card.state;

  if (autoResolved) {
    // The runner already wrote state = 'CANCELLED', auto_resolution = 'NO_ACTION_NEEDED' and its
    // own `work_card.auto_resolved_no_action` event with the classification reasoning. This event
    // is the generic one every other outcome gets, so a scan of `work_card.swept` events sees this
    // outcome too, exactly like DONE/BLOCKED/HANDED_ON.
    await appendEvent(env, {
      eventType: "work_card.swept",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { outcome: "NO_ACTION_NEEDED", attempt: card.work_attempts },
    });
    return { status: "SUCCEEDED", summary: `"${card.title.slice(0, 60)}" needed no action: ${detail.slice(0, 160)}`, card, outcome: "NO_ACTION_NEEDED" };
  }

  if (questionAnswered) {
    // Same shape as `autoResolved`: the runner already wrote state = 'CANCELLED' and
    // `question_auto_answered_at`, sent the confident answer to the partner, and its own
    // `work_card.question_auto_answered` event with who answered and why. This is the generic
    // outcome every other path gets, so a scan of `work_card.swept` events sees this one too.
    await appendEvent(env, {
      eventType: "work_card.swept",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { outcome: "QUESTION_ANSWERED", attempt: card.work_attempts },
    });
    return { status: "SUCCEEDED", summary: `"${card.title.slice(0, 60)}" was answered directly: ${detail.slice(0, 160)}`, card, outcome: "QUESTION_ANSWERED" };
  }

  if (handedOn) {
    // A card kept open after a hand-on (an alert) rests until its wait ends, then is looked at again.
    await env.WP_OS_DB.prepare(
      "UPDATE work_card SET lease_until = waiting_until, work_attempts = MAX(COALESCE(work_attempts,1)-1,0), state = 'OPEN' WHERE id = ?1 AND state IN ('OPEN','IN_PROGRESS') AND waiting_until > ?2",
    ).bind(card.id, now.toISOString()).run();
    await announceOutcome(env, card, "HANDED_ON", detail);
    await appendEvent(env, {
      eventType: "work_card.swept",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { outcome: "HANDED_ON", attempt: card.work_attempts },
    });
    return { status: "SUCCEEDED", summary: `"${card.title.slice(0, 60)}" ${detail.slice(0, 160)}`, card, outcome: "HANDED_ON" };
  }
  if (state === "DONE" || finished) {
    // R14 / R23 FOR EVERY KIND (0254): a `Deferred to YYYY-MM-DD: <ask>` line in what the employee
    // finished with becomes its own dated card — never lost on close. Porter's runner does its own.
    if (card.kind !== WEB_PROPERTY_CHANGE_KIND) await deferDatedItems(env, card, detail).catch((err) => console.error("deferring dated items failed", err));
    const { emailed } = await announceOutcome(env, card, "DONE", detail || "Finished. The findings are on the card.");
    await appendEvent(env, {
      eventType: "work_card.swept",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { outcome: "DONE", attempt: card.work_attempts },
    });
    return { status: "SUCCEEDED", summary: `"${card.title.slice(0, 60)}" finished (attempt ${card.work_attempts})${emailed ? `, ${emailed} emailed` : ""}: ${detail.slice(0, 160)}`, card, outcome: "DONE" };
  }
  if (state === "BLOCKED" || blocked) {
    // R14 / R23 on a session that finished no ask: the work it dated for later still gets its card. A page or scheduled
    // card names no requester, so the session's own is used; without one the dated card would block on its date.
    if (stoppedReply) await deferDatedItems(env, { ...card, requested_by_email: stoppedReply.asker }, stoppedReply.text).catch((err) => console.error("deferring dated items failed", err));
    let question = fresh?.next_action ?? detail;
    // A WEB PROPERTY CHANGE's blocked email carries THE WHOLE PLAN above the numbered asks (owner,
    // 21 Sep 2026: zero-friction approval — one word back). The card's column stays short.
    if (card.kind === WEB_PROPERTY_CHANGE_KIND) {
      const { blockedEmailDetail } = await import("./webPropertyChange");
      question = (await blockedEmailDetail(env, card.id)) ?? question;
    }
    await announceOutcome(env, card, "BLOCKED", question, { partnerTold, asksToTell });
    return { status: "SUCCEEDED", summary: `"${card.title.slice(0, 60)}" is blocked: ${question.slice(0, 160)}`, card, outcome: "BLOCKED" };
  }

  if (progressed) {
    // THE CARD'S OWN RECORD OF THIS TICK (1 Oct 2026). A stage finished and the card is not done: written to the event spine so
    // "What has happened" can show every step, not only the ones that ended in an email. `detail` is the runner's own sentence.
    await appendEvent(env, {
      eventType: "work_card.swept",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { outcome: "PROGRESSED", attempt: card.work_attempts, detail: detail.slice(0, 240) },
    }).catch(() => undefined);
    // THIS TICK'S WORK IS DONE AND THE CARD IS NOT. Hand it back for the next tick: the claim's
    // attempt is given back, because an invocation that did what it was asked is not a failure.
    await env.WP_OS_DB.prepare("UPDATE work_card SET work_attempts = MAX(COALESCE(work_attempts, 1) - 1, 0) WHERE id = ?1").bind(card.id).run();
    if (held || (isProductionsKind(card.kind) && waitUntil)) {
      // HELD BY THE MAC, or a Productions month waiting for its next research pass (reached only from the button, never the sweep — `claimNextCard` skips a
      // card with a live job). Leased so a stray claim cannot spin on it.
      const until = waitUntil ?? new Date(now.getTime() + HELD_MINUTES * 60_000).toISOString();
      await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = ?2 WHERE id = ?1").bind(card.id, until).run();
    }
    return {
      status: "SUCCEEDED",
      summary: `"${card.title.slice(0, 60)}" progressed${card.kind === "ROOM_PACKET" ? "" : ` (${STEPS_PER_TICK} step(s) this tick)`}: ${detail.slice(0, 160)}. The next tick continues it.`,
      card: { ...card, work_attempts: Math.max(card.work_attempts - 1, 0) },
      outcome: "PROGRESSED",
    };
  }

  /*
   * ── NEITHER DONE NOR BLOCKED: THE RUN DIED, OR THE EMPLOYEE CHOSE NOTHING USABLE ────────────
   *
   * 17 Sep 2026, and the reason this branch was rewritten. Parker's event-kit card came through
   * here three times in fourteen minutes. Each time the third step had been refused by the direct
   * Anthropic lane — "your credit balance is too low to access the Anthropic API" — and each time
   * this code wrote nothing on the card, said nothing to anybody, and handed it back to the queue.
   * The owner watched it say "Open · queued — picked up within 5 min", three times.
   *
   * Two things are different now, and they are the whole fix:
   *
   *   1. THE ATTEMPT IS WRITTEN DOWN. `work_last_failure` says, in plain words, what refused the
   *      work — from the FIRST failure, not the third. `work_attempts` was already counting; it
   *      was simply never read out anywhere a person looks.
   *   2. HOW MANY GOES IT GETS DEPENDS ON WHAT BROKE. A rate limit or a vendor outage clears
   *      itself, so those keep all three. An empty account does not, and repeating it twice more
   *      buys nothing but fourteen minutes of a card looking healthy.
   */
  /*
   * A HOLD WRITTEN WHILE THIS ATTEMPT WAS RUNNING WINS (15 Nov 2026, wc_bd8b68cb). A hold was put on the card while its
   * third attempt was already in flight; the attempt ran out, was counted, and blocked the card on Scooter. A hold that
   * appeared during the run (not the one the claim read) hands the attempt back and keeps the card out of the sweep
   * until it ends. Nothing is counted and nobody is emailed.
   */
  const holdNow = (await env.WP_OS_DB.prepare("SELECT waiting_until FROM work_card WHERE id = ?1").bind(card.id).first<{ waiting_until: string | null }>().catch(() => null))?.waiting_until ?? null;
  if (holdNow && holdNow !== (card.waiting_until ?? null) && holdNow > now.toISOString()) {
    await env.WP_OS_DB.prepare(
      "UPDATE work_card SET lease_until = ?2, work_attempts = MAX(COALESCE(work_attempts, 1) - 1, 0), state = 'OPEN' WHERE id = ?1 AND state IN ('OPEN', 'IN_PROGRESS')",
    )
      .bind(card.id, holdNow)
      .run();
    await appendEvent(env, {
      eventType: "work_card.hold_honoured",
      actorType: "system",
      actorId: "work_sweep",
      objectType: "work_card",
      objectId: card.id,
      firmScope: card.firm_scope,
      payload: { until: holdNow, attempt: card.work_attempts, detail: detail.slice(0, 240) },
    }).catch(() => undefined);
    return {
      status: "SUCCEEDED",
      summary: `"${card.title.slice(0, 60)}" was put on hold while an attempt ran; that attempt is not counted and the card waits until ${holdNow}.`,
      card: { ...card, work_attempts: Math.max(card.work_attempts - 1, 0), state: "OPEN" },
      outcome: "WAITING_ON_SEAT",
    };
  }
  const lane = await laneBehindTheFailure(env, card.id, detail, now);
  /*
   * A SEAT THAT DID NOT ANSWER IS AN INFRASTRUCTURE WAIT, NOT HER SPEND DECISION (26 Oct 2026, wc_dd3481d8…).
   * At Free only the router refuses when no seat is awake at that moment — but a seat that is the firm's own,
   * can do this work, checked in recently and is not out of usage will answer again. The card waits and tries
   * on the seat by itself: the claim's attempt is handed back, nobody is emailed, nothing is blocked. Only a
   * firm with no such seat reaches the spend-setting block below. See `seatThatCouldServe` in blocks.ts.
   */
  /*
   * AN AWAKE SEAT THAT ANSWERED TOO LATE IS THE SAME WAIT (6 Nov 2026, wc_aa2d2450…). Porter's routing card had one
   * lane — the Claude Code seat — and the seat was busy with Parker's runs, so the router closed two seat runs after
   * its wait (`subscription_seat_unavailable: … awake but returned nothing`). Each one spent one of the card's three
   * attempts ("Attempt 2 of 3 did not get anywhere") and raised a friction event; the third try, four minutes later,
   * finished in 53 seconds. A queue on the Mac is an infrastructure wait: the attempt is handed back and the card
   * tries again by itself. Bounded by SEAT_NO_ANSWER_WAITS so a seat that never answers still stops and says so.
   */
  const searchStopped = isFreeSearchStop(`${lane.raw} ${detail}`);
  if (searchStopped) {
    const firstWait = await firstSeatWaitAt(env, card.id);
    if (firstWait === null || now.getTime() - firstWait < RESEARCH_SEAT_WAIT_HOURS * 3_600_000) {
      const seat = await seatToWaitFor(env, true, now);
      const minutes = seat ? SEAT_WAIT_MINUTES : NO_SEAT_RETRY_MINUTES;
      const until = new Date(now.getTime() + minutes * 60_000).toISOString();
      const line = seat
        ? `Waiting for a research seat: ${seat.said}, so this tries again on it by itself in about ${minutes} minutes.`
        : `Waiting for a research seat: the free web search is used up and no seat that can search is free, so this tries again by itself every ${minutes} minutes until one is (or the free search resets).`;
      await env.WP_OS_DB.prepare(
        `UPDATE work_card SET lease_until = ?2, waiting_until = ?2, waiting_for = ?3, next_action = ?3,
                work_attempts = MAX(COALESCE(work_attempts, 1) - 1, 0), work_last_failure = ?3, work_last_failure_at = ?4
          WHERE id = ?1 AND state IN ('OPEN', 'IN_PROGRESS')`,
      )
        .bind(card.id, until, line.slice(0, 400), now.toISOString())
        .run();
      await appendEvent(env, {
        eventType: "work_card.waiting_for_seat",
        actorType: "system",
        actorId: "work_sweep",
        objectType: "work_card",
        objectId: card.id,
        firmScope: card.firm_scope,
        payload: { seat: seat?.seat ?? null, at: now.toISOString(), until, research: true, detail: detail.slice(0, 240) },
      }).catch(() => undefined);
      return {
        status: "SUCCEEDED",
        summary: `"${card.title.slice(0, 60)}" is waiting for a research seat and tries again by itself at ${until}.`,
        card: { ...card, work_attempts: Math.max(card.work_attempts - 1, 0), state: "OPEN" },
        outcome: "WAITING_ON_SEAT",
      };
    }
  }
  const seatTrouble = !searchStopped && isSeatTrouble(`${lane.raw} ${detail}`);
  let seatDayUp = false;
  // Important work waiting for its seat is always a wait (owner, 26 Oct 2026); a seat that keeps not answering stops after a day.
  if (seatTrouble && !isSeatWait(`${lane.raw} ${detail}`)) {
    const firstWait = await firstSeatWaitAt(env, card.id);
    seatDayUp = firstWait !== null && now.getTime() - firstWait >= RESEARCH_SEAT_WAIT_HOURS * 3_600_000;
  }
  if ((seatTrouble && !seatDayUp) || (!seatTrouble && isLaneFailure(lane.failure) && lane.failure.kind === "LEVER")) {
    /*
     * IMPORTANT WORK WAITING FOR A SEAT IS ALWAYS A WAIT (owner, 26 Oct 2026; shared/ai/seatOrder.ts): it may never
     * take a free lane, so a missing seat is a technical wait, never her spend question and never a STUCK email.
     */
    const seat =
      (await seatToWaitFor(env, searchStopped || isSearchCallRefusal(`${lane.raw} ${detail}`), now)) ??
      (isSeatWait(`${lane.raw} ${detail}`)
        ? { seat: "claude_code", said: "important work waits for the Claude Code or Codex seat (never a free lane), and no seat has checked in for a day" }
        : seatTrouble
          ? { seat: "claude_code", said: "the Mac's seat did not answer in time" }
          : null);
    if (seat) {
      /*
       * LP WORK ON A SPENT PLAN WAITS FOR ITS RESET, NOT 10 MINUTES (coordinator ruling 9 Dec 2026; wc_1d6a2b09 was
       * re-queued 192 times in 36 hours against a seat that could not answer). Only LP work sleeps: it has no free lane to
       * fall back to. When every seat that could serve is out of usage, it sleeps until the earliest known reset; a real
       * answer on any seat wakes it sooner (wakeCardsWaitingOnSeat). Other work keeps the short retry, so runAi's free
       * fallback after its wait limit still reaches it.
       */
      const lpWait = isLpSeatWait(`${lane.raw} ${detail}`);
      const resetAt = lpWait && seat.resetAt && Date.parse(seat.resetAt) > now.getTime() + SEAT_WAIT_MINUTES * 60_000 ? seat.resetAt : null;
      const until = resetAt ?? new Date(now.getTime() + SEAT_WAIT_MINUTES * 60_000).toISOString();
      const line = resetAt
        ? `${SEAT_WAIT_PREFIX}: ${seat.said}, so this waits for the reset and tries again by itself at ${resetAt.slice(0, 16).replace("T", " ")} UTC, or sooner if a seat answers first.`
        : `${SEAT_WAIT_PREFIX}: ${seat.said}, so this tries again on it by itself in about ${SEAT_WAIT_MINUTES} minutes.`;
      await env.WP_OS_DB.prepare(
        `UPDATE work_card SET lease_until = ?2, waiting_until = ?2, waiting_for = ?3, next_action = ?3,
                work_attempts = MAX(COALESCE(work_attempts, 1) - 1, 0), work_last_failure = ?3, work_last_failure_at = ?4
          WHERE id = ?1 AND state IN ('OPEN', 'IN_PROGRESS')`,
      )
        .bind(card.id, until, line.slice(0, 400), now.toISOString())
        .run();
      await appendEvent(env, {
        eventType: "work_card.waiting_for_seat",
        actorType: "system",
        actorId: "work_sweep",
        objectType: "work_card",
        objectId: card.id,
        firmScope: card.firm_scope,
        payload: { seat: seat.seat, at: now.toISOString(), until, reset: resetAt, detail: detail.slice(0, 240) },
      }).catch(() => undefined);
      return {
        status: "SUCCEEDED",
        summary: `"${card.title.slice(0, 60)}" is waiting for the subscription seat (${seat.seat}) and tries again by itself at ${until}.`,
        card: { ...card, work_attempts: Math.max(card.work_attempts - 1, 0), state: "OPEN" },
        outcome: "WAITING_ON_SEAT",
      };
    }
  }
  // A FIXED REFUSAL BLOCKS ON THE FIRST TRY (owner, 14 Dec 2026: "fix the root"). A wrong repo, an unchecked-out repo, a
  // private-document stop or a land gate's refusal says the same thing on every try; trying again only burns tries.
  const refusal = fixedRefusal(detail);
  // So does a fault in our code or setup, and a push the repo refused (25 Dec 2026). The fault also opens one Porter repair.
  const pushRefused = isPushRefused(`${lane.raw} ${detail}`);
  const fault = !refusal && !pushRefused && !searchStopped && !seatTrouble && !isLaneFailure(lane.failure) ? deterministicFault(detail) : null;
  const oneTry = refusal !== null || fault !== null || pushRefused;
  const allowed = oneTry ? Math.min(attemptsAllowedFor(lane.failure, MAX_WORK_ATTEMPTS), card.work_attempts) : attemptsAllowedFor(lane.failure, MAX_WORK_ATTEMPTS);
  const repairId = fault ? await openPorterRepair(env, card, fault) : null;
  const stopped = refusal ?? fault?.name ?? (pushRefused ? "the repo refused the push" : null);
  await noteFailedAttempt(env, card, attemptLine(card, lane.failure, lane.name, allowed), now);
  // EVERY TRY THAT DID NOT FINISH IS ON THE CARD'S RECORD (1 Oct 2026), including the last one — written before the exhaustion branch,
  // which blocks the card and returns, so the final try is not the one missing from "What has happened". `detail` is the runner's sentence.
  await appendEvent(env, {
    eventType: "work_card.swept",
    actorType: "system",
    actorId: "work_sweep",
    objectType: "work_card",
    objectId: card.id,
    firmScope: card.firm_scope,
    payload: { outcome: "FAILED", attempt: card.work_attempts, detail: detail.slice(0, 240), ...(stopped ? { stopped } : {}), ...(repairId ? { repair_id: repairId } : {}) },
  }).catch(() => undefined);

  if (card.work_attempts >= allowed) {
    /*
     * WHAT THE LAST ATTEMPT SAID IS NOT WHAT SHE READS.
     *
     * This line used to paste `detail` — a thrown message from wherever the run died — straight
     * onto the card. Parker's October Workshop therefore said "DISCOVER: the judgement pass failed:
     * the judgement was routed to the search model", which named three internal things and asked
     * her to fix none of them. The failure text is still kept, on the card's own record where an
     * engineer can find it; what the partner reads is a sentence and four buttons.
     */
    await appendFailureNote(env, card.id, detail);
    // A search no route could do, or a seat that never answered, is our fault: the engineer's, never the partner's.
    // A refused push is a key the developer gives (#752): her block, with its own reason.
    const who = isProductionsKind(card.kind) && !searchStopped && !seatTrouble && !pushRefused ? ("SCOOTER" as const) : ("SEQUOIA" as const);
    const employee = await employeeName(env, card.owner_id);
    /*
     * WHICH BLOCK THIS IS, AND WHY IT MATTERS THAT THEY ARE DIFFERENT.
     *
     * `tried_and_could_not_finish` says "Parker tried three times and could not get this done" and
     * offers her an answer, a rewrite or a drop. Every one of those was the wrong thing to offer on
     * 17 Sep: no answer she could type would have put credit on an account. A lane failure gets its
     * own reason, the lane's own words, and doors that touch the actual fault.
     */
    const why = await blockCard(
      env,
      card,
      isLaneFailure(lane.failure)
        ? {
            reason: lane.failure.kind === "NO_LANE" ? "no_lane_could_take_the_work" : "a_lane_refused_the_work",
            trying: card.title,
            employee,
            who,
            ...(lane.failure.kind === "LEVER"
              ? // A STOP THE SPEND SETTING CAUSED names the setting, not a vendor, and records the state it stopped
                // in so the sweep can resume the card by itself when that state changes (0247).
                { lane: SPEND_SETTING_NAME, laneKey: SPEND_SETTING_LANE, context: spendStateJson(await currentSpendState(env, card.firm_scope, now), isSearchCallRefusal(`${lane.raw} ${detail}`)) }
              : { ...(lane.name ? { lane: lane.name } : {}), ...(lane.key ? { laneKey: lane.key } : {}) }),
            laneKind: lane.failure.kind,
            vendorWords: lane.failure.vendorWords,
            raw: lane.raw,
          }
        : { reason: pushRefused ? "the_push_was_refused" : "tried_and_could_not_finish", trying: card.title, employee, who, attempts: card.work_attempts, raw: detail },
      now,
    );
    // A Productions notice goes to Scooter's desk; a seat that never answered, a refused push and our own fault are not his to clear.
    if (!((seatTrouble || pushRefused || fault) && isProductionsKind(card.kind))) await announceOutcome(env, card, "BLOCKED", why, { technical: pushRefused });
    else await tellFaultStatus(env, card.id);
    // Walker and Wren first; the developer is alarmed when their time has passed, once per block (sendHeldStuckAlarms).
    await holdOrEmailDeveloper(env, card, { employee, why, detail, refusal: stopped }, now).catch(() => undefined);
    return { status: "SUCCEEDED", summary: `"${card.title.slice(0, 60)}" blocked after ${card.work_attempts} failed attempt(s) and handed to you: ${detail.slice(0, 140)}`, card, outcome: "BLOCKED" };
  }
  // THE SWEEP RAN; THE CARD IS NOT DONE YET. Reporting this as a failed RUN painted "FAILED" on the
  // Work page for a card that was simply on its first attempt of three (Vantage Robotics, 14 Sep,
  // 13:32). The run succeeded at its job — it worked the card — and the card's own state says the
  // rest. A run fails when the sweep itself could not do its work, not when an employee needs
  // another go.
  return {
    status: "SUCCEEDED",
    summary: `"${card.title.slice(0, 60)}" attempt ${card.work_attempts} of ${allowed} did not finish: ${detail.slice(0, 160)}. It will be tried again.`,
    card,
    outcome: "FAILED",
  };
}

/**
 * DATED DEFERRED WORK OUT OF ANY EMPLOYEE'S RESULT (R14 / R23, 0254). Reads the finished detail and the
 * card's own record for `Deferred to YYYY-MM-DD: <ask>` lines (the shared practices tell every employee
 * to write exactly that) and opens one dated card per item through the shared door. Returns the ids.
 */
export async function deferDatedItems(env: Env, card: Pick<SweepCard, "id" | "title" | "owner_id" | "requested_by_email" | "firm_scope">, detail: string): Promise<string[]> {
  const row = await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE id = ?1").bind(card.id).first<{ description: string | null }>();
  const items = deferredItemsIn(`${detail ?? ""}\n${row?.description ?? ""}`);
  const made: string[] = [];
  for (const d of items) {
    const id = await deferCard(env, { id: card.id, title: card.title, owner_id: card.owner_id ?? null, requested_by_email: card.requested_by_email ?? null, firm_scope: card.firm_scope }, d);
    if (id) made.push(id);
  }
  return made;
}

