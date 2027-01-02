import type { Env } from "../env";
import { OPERATIONS_ENABLED } from "../services/chiefControls";
import { claudeOutUntil, kickGithubRunner, macIsAway, ringForSession } from "../services/runnerKick";
import { CHIEF_SESSION_RUN, IMPORTANT_SESSION, LOOK_RUN_LAST } from "../../shared/work/agentWake";
import { LOCAL_JOB_QUEUE_SECONDS, laneCondition, readPartnerSessionReport, type ClaimLane } from "../../shared/work/localJobs";
import chiefRunnerFailures from "../../shared/ai/chiefRunnerFailures.json";
import { workSweepDueNow } from "../services/sweepNow";
import { scrubInputs } from "./scrub";
import { capabilitiesAllow, clearEndedAttachments, clearRunAttachments, readRefs, type AttachmentKind, type SeatAttachmentRef } from "./seatAttachments";

/**
 * THE TWO SUBSCRIPTION SEATS — availability, the claimable queue, and the reaper that empties it.
 *
 * A SEAT is a coding agent running on the owner's own machine against a subscription she already
 * pays for: `claude_code` on her Claude Max plan, `codex` on her ChatGPT Plus plan. The two names
 * match `provider_registry.provider_key` exactly, so a seat has ONE name across the registry, the
 * queue, the heartbeat and the sentence on a partner's run.
 *
 * THEY ARE INDEPENDENT IN EVERY DIRECTION, and that is load-bearing rather than tidy. Each has its
 * own heartbeat rows, so one seat asleep says nothing about the other; each is offered work on its
 * own; and a claimer may serve one, the other, or both. The first time Claude Code hangs, Codex
 * must still answer.
 *
 * Migration 0187 carries the full reasoning. The short version, because the two halves of this
 * module answer different questions and are easy to conflate:
 *
 *   · AVAILABILITY is a HEARTBEAT. One indexed read, answered before any work is parked. Stale is
 *     the ordinary state — her Mac sleeps, the lid closes, she travels — so it must cost nothing.
 *   · DELIVERY is a CLAIM. The Worker cannot run Claude Code, so a run assigned here is parked and
 *     a launchd agent on her machine takes it.
 *
 * WHAT THIS MODULE REFUSES TO BE: a dependency. Every failure mode here — no device has ever
 * pinged, the heartbeat is stale, nobody claims, a claimer dies mid-run, the table is unreadable —
 * resolves to an outage-class throw inside `executeAttempt`, which is the chain migration 0184
 * already built. The free lanes and the paid head stand behind this lane unchanged. If the Mac
 * never wakes again, the firm's work is exactly as it was the day before this landed.
 */

/**
 * How often the claimer pings. Thirty seconds: frequent enough that four consecutive misses is a
 * two-minute verdict rather than a ten-minute one, cheap enough that a laptop pinging all day costs
 * 2,880 requests — a rounding error against the Worker's traffic, and nothing at all when asleep.
 */
export const HEARTBEAT_INTERVAL_S = 30;

/**
 * How recently the lane must have been seen to be offered work. Two minutes — four pings.
 *
 * ONE MISS IS NOISE. A Mac naps, a wifi hop drops a request, a launchd interval slips. Declaring
 * the lane away on a single miss would flap, and every flap is a card that took the paid lane for
 * no reason.
 *
 * FOUR MISSES IS A VERDICT. Two minutes of silence from a process that speaks every thirty seconds
 * is a machine that is genuinely gone.
 *
 * AND THE WINDOW IS SHORT BECAUSE THE ERRORS ARE NOT SYMMETRIC. Calling the lane away while it is
 * present costs a fraction of a cent on the lane that would have run anyway. Calling it present
 * while it is gone costs the card a parked run and up to the attempt's deadline of waiting before the
 * chain rescues it. So the check is biased towards away, which is also the answer that keeps the
 * firm moving on the ordinary day when the laptop is shut.
 */
export const HEARTBEAT_FRESH_MS = 120_000;

/*
 * HOW LONG THE ROUTER WAITS FOR A SEAT: THE ATTEMPT'S OWN DEADLINE, AND NOTHING ELSE (24 Nov 2026).
 *
 * There used to be two fixed waits here: ninety seconds for an answer and nine minutes for a search. The search one was
 * raised three times (180 s, 230 s, 540 s) each time a real search outran it; the answer one was never raised, and on
 * 24 Nov 2026 Preston's edit of the Fund I deck (12,000 output tokens declared) was claimed by her Mac within seconds and
 * thrown away at ninety seconds FORTY-FIVE times in twelve hours. Under the $0 posture there was no other lane to hand
 * it to, so every one deferred, and Scooter's round-1 changes waited all day with nobody saying so.
 *
 * So a seat is no different from any other lane: it is given `req.deadlineMs`, the attempt deadline `chainBudget.ts`
 * derives from the output the call may actually emit at the slowest rate ever measured (a small ask ~78 s, a whole-deck
 * rewrite or a live search the 450 s cap). The parked row carries that wait as `max_seconds`; the claimer stops its
 * child at `max_seconds` plus `SEAT_RUN_GRACE_MS`, and the reaper leaves a claimed answer alone until the same point.
 * One number, read from the row, in all three places; tests/seatWaitIsTheDeadline.test.ts holds it.
 */

/** How far past the row's `max_seconds` the claimer and the reaper allow before treating a claimed run as stuck. */
export const SEAT_RUN_GRACE_MS = 30_000;

/** How often the router looks for a result while waiting. 1.5s. */
export const CLAIM_POLL_MS = 1_500;

/** The capability a claimer declares in its heartbeat when it can run a seat in live-search mode. */
export const SEAT_SEARCH_CAPABILITY = "web_search";

/** A search is believed only with at least this many counted search events. See `reportRun`. */
export const SEARCH_MIN_EVENTS = 1;

/**
 * How long a CLAIMED run may stay silent before the reaper returns it to the pool.
 *
 * Five minutes, which is deliberately longer than a small ask's deadline: the router gives up first (a long ask's claimed row is judged by its own `max_seconds`, see `reapSeatRuns`) and
 * marks its own row terminal, so the reaper only ever sees rows WITH NO LIVE WAITER — a Worker
 * isolate that was evicted mid-wait, a deploy, a request the client dropped. Those are the rows
 * that stranded work in the sister system for two and a half days.
 */
export const CLAIM_TTL_MS = 5 * 60_000;

/**
 * How long a QUEUED run nobody has taken may sit before the reaper abandons it.
 *
 * Ten minutes. A queued row with no waiter is work the router already routed elsewhere; leaving it
 * for a claimer to find later would run it twice and spend the subscription on an answer nobody
 * will read.
 */
export const QUEUE_TTL_MS = 10 * 60_000;

/**
 * How many times one run may be handed out before it is abandoned.
 *
 * TWO. A run returned to the pool once deserves a second device — the first machine most likely
 * stopped with its lid, which says nothing about the work. A run that has now killed two claimers
 * will kill a third, and a queue that retries for ever is the "runs but inert" defect wearing a
 * loop.
 */
export const MAX_CLAIM_ATTEMPTS = 2;

/**
 * The seats, in the order the router offers them. See migration 0187.
 *
 * CLAUDE CODE FIRST, and the reason is the no-training basis rather than a preference between the
 * models. Anthropic's Commercial Terms §B is an unconditional contractual prohibition; OpenAI's
 * consumer terms exclude Codex-shaped traffic by DEFAULT, which is a setting rather than a bar. For
 * work that may not be trained on, the stronger guarantee goes first. `model_job_outcome` may
 * reorder them later on measured results; nothing here claims one is the better model.
 */
export const SEATS = ["claude_code", "codex"] as const;
export type Seat = (typeof SEATS)[number];

/** The provider row, and the model id, each seat is registered under. */
export const SEAT_REGISTRY: Record<Seat, { providerId: string; model: string; displayName: string }> = {
  claude_code: { providerId: "prov_claude_code", model: "claude-code-local", displayName: "Claude Code" },
  codex: { providerId: "prov_codex", model: "codex-local", displayName: "Codex CLI" },
};

/*
 * WHICH SEAT MAY SEE PRIVATE CONTENT is a row in the one rule table (shared/ai/modelOrder.json): Claude Code for
 * every private call, and the Codex seat on her ChatGPT plan as its backup for private work that is not HARD (owner,
 * 13 Nov 2026). runAi removes every other seat, and every training-permitting lane, before any lane is ranked.
 */

export function isSeat(value: string): value is Seat {
  return (SEATS as readonly string[]).includes(value);
}

/**
 * The reason string a stale or unclaimed lane throws.
 *
 * SHAPED SO THE EXISTING CHAIN CLASSIFIES IT CORRECTLY AND THE BACK-OFF DOES NOT. `isProviderOutage`
 * recognises the prefix so the chain engages; `shouldBackOff` excludes it so a shut lid does not
 * arm a cooldown that would outlive her opening the laptop. Both rules live in
 * src/shared/ai/providerFailure.ts, next to every other failure classification in the system.
 */
export const SEAT_UNAVAILABLE = "subscription_seat_unavailable";

export interface DeviceRow {
  seat: string;
  device_id: string;
  hostname: string | null;
  agent_version: string | null;
  last_seen_at: string;
  /** 0245. While in the future the seat reads unavailable: the plan's usage window is spent. */
  exhausted_until?: string | null;
  exhausted_reason?: string | null;
  /** JSON array of what the claimer said it can do (0187). Read by `canSearch`. */
  capabilities_json?: string | null;
}

/** Did the claimer on this device say it can run a seat in live-search mode? Unreadable means no. */
export function deviceCanSearch(row: Pick<DeviceRow, "capabilities_json"> | null | undefined): boolean {
  if (!row?.capabilities_json) return false;
  try {
    const parsed: unknown = JSON.parse(row.capabilities_json);
    return Array.isArray(parsed) && parsed.includes(SEAT_SEARCH_CAPABILITY);
  } catch {
    return false;
  }
}

/**
 * How long a seat is skipped when the CLI's notice gives no reset time. Then it is offered work once
 * more: a seat still limited costs that one run a fast failure (the chain moves straight on) and
 * re-arms this; a seat that has reset simply answers. Must match DEFAULT_COOLDOWN_SECONDS in
 * scripts/lib/seat-usage-limit.mjs.
 */
export const SEAT_EXHAUSTED_DEFAULT_COOLDOWN_S = 30 * 60;
export const SEAT_EXHAUSTED_MIN_COOLDOWN_S = 60;
export const SEAT_EXHAUSTED_MAX_COOLDOWN_S = 7 * 24 * 60 * 60;

/** The cooldown a report asks for, bounded both ways. Pure. */
export function exhaustionCooldownSeconds(requested: number | null | undefined): number {
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) return SEAT_EXHAUSTED_DEFAULT_COOLDOWN_S;
  return Math.min(SEAT_EXHAUSTED_MAX_COOLDOWN_S, Math.max(SEAT_EXHAUSTED_MIN_COOLDOWN_S, Math.round(requested)));
}

/** Is this device row inside a reported usage-limit cooldown right now? Pure. */
export function isExhausted(row: Pick<DeviceRow, "exhausted_until"> | null | undefined, now: Date): boolean {
  const until = row?.exhausted_until;
  if (!until) return false;
  const t = Date.parse(until);
  return Number.isFinite(t) && t > now.getTime();
}

/** The sentence a skipped-for-usage seat puts on a run. Written for a person. */
function exhaustedReason(name: string, row: DeviceRow, now: Date): string {
  const left = Math.max(0, Date.parse(row.exhausted_until ?? "") - now.getTime());
  const said = row.exhausted_reason ? ` It said: ${row.exhausted_reason.slice(0, 160)}` : "";
  return (
    `the ${name} seat on ${row.hostname ?? row.device_id} reported that its plan's usage is spent, so it was skipped with no delay ` +
    `and will be tried again in about ${describeAge(left)}.${said}`
  );
}

export interface LaneAvailability {
  seat: Seat;
  available: boolean;
  /** A sentence, always. It lands on the run's explanation, so it is written for a person. */
  reason: string;
  deviceId: string | null;
  lastSeenAt: string | null;
  ageMs: number | null;
  /** 0246. True only when the awake device declared "web_search". Always false for an unavailable seat. */
  canSearch?: boolean;
  /** 0249. Which kinds of file the awake device PROVED it can read on this seat. Always false for an unavailable seat. */
  canRead?: Record<AttachmentKind, boolean>;
  /** True when the seat is awake but its plan's usage window is spent (0245): out of usage, not asleep. */
  exhausted?: boolean;
}

/** What the device's declared capabilities say it can read on this seat (0249). */
export function deviceCanRead(row: Pick<DeviceRow, "capabilities_json" | "seat"> | null | undefined, seat: string): Record<AttachmentKind, boolean> {
  return {
    image: capabilitiesAllow(row?.capabilities_json, seat, "image"),
    document: capabilitiesAllow(row?.capabilities_json, seat, "document"),
  };
}

/** Pure, so the freshness rule is testable without a clock or a database. */
export function isFresh(lastSeenAt: string | null | undefined, now: Date): boolean {
  if (!lastSeenAt) return false;
  const seen = Date.parse(lastSeenAt);
  if (!Number.isFinite(seen)) return false;
  const age = now.getTime() - seen;
  /*
   * A FUTURE TIMESTAMP IS NOT FRESHNESS. A device with a badly set clock could otherwise claim
   * availability for ever by pinging once from next Tuesday. Clock skew of a few seconds is normal
   * and harmless, so the tolerance is one heartbeat interval rather than zero.
   */
  if (age < -(HEARTBEAT_INTERVAL_S * 1000)) return false;
  return age <= HEARTBEAT_FRESH_MS;
}

/**
 * IS THE LANE THERE RIGHT NOW? One row, one index, no network.
 *
 * NEVER THROWS, and unavailable is the answer when anything goes wrong. An unreadable device table
 * must not stop the firm thinking, and the safe direction here is unambiguous: absent means the
 * work goes to a lane that is definitely reachable.
 */
export async function laneAvailability(env: Env, seat: Seat, now: Date = new Date()): Promise<LaneAvailability> {
  const name = SEAT_REGISTRY[seat].displayName;
  let rows: DeviceRow[] = [];
  try {
    rows =
      (
        await env.WP_OS_DB.prepare(
          "SELECT seat, device_id, hostname, agent_version, last_seen_at, exhausted_until, exhausted_reason, capabilities_json FROM subscription_seat_device WHERE seat = ?1 ORDER BY last_seen_at DESC",
        )
          .bind(seat)
          .all<DeviceRow>()
      ).results ?? [];
  } catch {
    return {
      seat,
      available: false,
      reason: `the ${name} seat could not be read, so it was skipped and the work went to a lane that answers over the network`,
      deviceId: null,
      lastSeenAt: null,
      ageMs: null,
    };
  }
  return seatVerdict(seat, rows, now);
}

/**
 * ONE SEAT, EVERY MACHINE THAT CHECKS IN ON IT (22 Oct 2026). Pure, so the rule is testable.
 *
 * A seat can have more than one claimer on the same Mac: the seat claimer (which declares
 * "web_search") and the local-jobs claimer (which declares "local_job"). Both heartbeat on the
 * claude_code seat. This used to read ONLY the newest row, so whenever the jobs claimer had checked
 * in a second later than the seat claimer, the Claude Code seat read as "cannot search" and every
 * live-search call skipped it — on 22 Oct 2026 that sent Parker's and Wynn's TLC searches to Codex
 * alone, which was failing, and both cards burned three attempts and emailed the owner STUCK.
 *
 * Now: the seat is awake when ANY machine on it is fresh; it is out of usage when any fresh machine
 * says so (one plan, one limit); and what it can do is the union of what its fresh machines
 * declared. The claim route still hands a search row only to a claimer that declared "web_search".
 */
export function seatVerdict(seat: Seat, rows: readonly DeviceRow[], now: Date): LaneAvailability {
  const name = SEAT_REGISTRY[seat].displayName;
  const mine = rows.filter((r) => r.seat === seat).sort((x, y) => (x.last_seen_at < y.last_seen_at ? 1 : -1));
  const newest = mine[0];
  if (!newest) {
    return {
      seat,
      available: false,
      reason: `no machine has ever checked in on the ${name} seat, so it took no part in the run`,
      deviceId: null,
      lastSeenAt: null,
      ageMs: null,
    };
  }
  const fresh = mine.filter((r) => isFresh(r.last_seen_at, now));
  if (fresh.length === 0) {
    const ageMs = now.getTime() - Date.parse(newest.last_seen_at);
    return {
      seat,
      available: false,
      reason:
        `the ${name} seat on ${newest.hostname ?? newest.device_id} last checked in ${describeAge(ageMs)} ago, which is ` +
        `outside the ${Math.round(HEARTBEAT_FRESH_MS / 1000)}-second freshness window, so it was skipped with no delay`,
      deviceId: newest.device_id,
      lastSeenAt: newest.last_seen_at,
      ageMs,
    };
  }
  const spent = fresh.find((r) => isExhausted(r, now));
  if (spent) {
    return {
      seat,
      available: false,
      reason: exhaustedReason(name, spent, now),
      exhausted: true,
      deviceId: spent.device_id,
      lastSeenAt: spent.last_seen_at,
      ageMs: now.getTime() - Date.parse(spent.last_seen_at),
    };
  }
  // The machine that answers for this seat's search work is the one that said it can search, when there is one.
  const lead = fresh.find((r) => deviceCanSearch(r)) ?? fresh[0]!;
  const ageMs = now.getTime() - Date.parse(lead.last_seen_at);
  const reads = fresh.map((r) => deviceCanRead(r, seat));
  return {
    seat,
    available: true,
    reason: `the ${name} seat on ${lead.hostname ?? lead.device_id} checked in ${describeAge(ageMs)} ago, so it is awake and was offered this run`,
    deviceId: lead.device_id,
    lastSeenAt: lead.last_seen_at,
    ageMs,
    canSearch: fresh.some((r) => deviceCanSearch(r)),
    canRead: { image: reads.some((r) => r.image), document: reads.some((r) => r.document) },
  };
}

/**
 * EVERY SEAT'S ANSWER, in offer order, from ONE query.
 *
 * One read rather than one per seat: this runs inside the AI boundary on every private call, and a
 * per-seat lookup is how a cheap gate becomes the reason the firm's work is slow. It is the same
 * argument `laneHealth` makes for the same reason, and the table is two rows.
 *
 * NEVER THROWS. An unreadable device table reads as "no seat is available", which sends the work to
 * a lane that answers over the network — the safe direction, and the one the firm used yesterday.
 */
export async function allSeatAvailability(env: Env, now: Date = new Date()): Promise<LaneAvailability[]> {
  let rows: DeviceRow[] = [];
  try {
    rows =
      (
        await env.WP_OS_DB.prepare(
          "SELECT seat, device_id, hostname, agent_version, last_seen_at, exhausted_until, exhausted_reason, capabilities_json FROM subscription_seat_device ORDER BY last_seen_at DESC",
        ).all<DeviceRow>()
      ).results ?? [];
  } catch {
    rows = [];
  }
  return SEATS.map((seat) => seatVerdict(seat, rows, now));
}

/** Human-readable age, because "14400000ms" on a partner's run explanation helps nobody. */
export function describeAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"}`;
  return `${Math.round(h / 24)} days`;
}

/** The claimer said hello. Upsert: the row IS the availability signal, so there is nothing else to keep. */
export async function recordHeartbeat(
  env: Env,
  input: { seat: Seat; deviceId: string; hostname?: string | null; agentVersion?: string | null; capabilities?: string[] },
  now: Date = new Date(),
): Promise<void> {
  await env.WP_OS_DB.prepare(
    `INSERT INTO subscription_seat_device (seat, device_id, hostname, agent_version, last_seen_at, capabilities_json, first_seen_at)
     VALUES (?6, ?1, ?2, ?3, ?4, ?5, ?4)
     ON CONFLICT (seat, device_id) DO UPDATE SET
       /*
        * AND THE SAME FOR WHO THE DEVICE IS (#355). The claim route's heartbeat names neither, so it
        * blanked both on every claim — and agent_version is where a runner says it cannot update
        * its code, which the health board reads. Silence leaves the last word standing.
        */
       hostname          = COALESCE(excluded.hostname, subscription_seat_device.hostname),
       agent_version     = COALESCE(excluded.agent_version, subscription_seat_device.agent_version),
       last_seen_at      = excluded.last_seen_at,
       /*
        * A CALLER THAT SAYS NOTHING ABOUT CAPABILITIES LEAVES THEM ALONE (0246). The claim route writes
        * a heartbeat too, and it does not repeat the list — so the old unconditional overwrite reset a
        * device's "web_search" to [] on every claim, and the router would have read a search-capable
        * seat as one that cannot search.
        */
       capabilities_json = CASE WHEN ?7 = 1 THEN excluded.capabilities_json ELSE subscription_seat_device.capabilities_json END`,
  )
    .bind(
      input.deviceId,
      input.hostname ?? null,
      input.agentVersion ?? null,
      now.toISOString(),
      JSON.stringify(input.capabilities ?? []),
      input.seat,
      input.capabilities ? 1 : 0,
    )
    .run();
}

/**
 * THE CLAIMER SAID THIS SEAT'S PLAN IS OUT OF USAGE (0245). Skip it until it resets.
 *
 * Written on the device row that IS the availability signal, so every reader — the router, the
 * status route, the Cockpit — sees the same fact with no second source to drift. Scoped to the seat
 * and device that reported it. A heartbeat does not clear it (the upsert never names these columns):
 * a Mac that is awake and out of usage is exactly the state this records.
 */
export async function markSeatExhausted(
  env: Env,
  input: { seat: Seat; deviceId: string; reason?: string | null; retryAfterSeconds?: number | null },
  now: Date = new Date(),
): Promise<{ until: string }> {
  const until = new Date(now.getTime() + exhaustionCooldownSeconds(input.retryAfterSeconds) * 1000).toISOString();
  await env.WP_OS_DB.prepare(
    `UPDATE subscription_seat_device SET exhausted_until = ?3, exhausted_reason = ?4 WHERE seat = ?1 AND device_id = ?2`,
  )
    .bind(input.seat, input.deviceId, until, (input.reason ?? "").slice(0, 300) || null)
    .run();
  return { until };
}

/**
 * The seat answered, so its plan has usage again. Called by `reportRun` on a real answer.
 *
 * ONE SEAT, ONE PLAN, BOTH WAYS (wc_1d6a2b09, 9 Dec 2026). A spent mark on ANY machine puts the whole seat out
 * (blocks.ts seatThatCouldServe, #681), so a real answer on ANY machine must clear every machine's mark. Cleared on the
 * answering machine alone, the laptop's mark from seq.taylor's old weekly limit outlived the move to West Peek's plan
 * (#685): the router saw a spent seat, dispatched nothing, nothing could answer, and an LP card waited 36 hours.
 */
export async function clearSeatExhaustion(env: Env, seat: string, _deviceId?: string): Promise<void> {
  await env.WP_OS_DB.prepare(
    `UPDATE subscription_seat_device SET exhausted_until = NULL, exhausted_reason = NULL
      WHERE seat = ?1 AND exhausted_until IS NOT NULL`,
  )
    .bind(seat)
    .run();
  await wakeCardsWaitingOnSeat(env);
}

/**
 * A SEAT ANSWERED, SO CARDS SLEEPING UNTIL ITS RESET MAY GO NOW (coordinator ruling 9 Dec 2026). Only cards the sweep put
 * to sleep on a seat (their waiting_for starts with SEAT_WAIT_PREFIX) and only ones still waiting: their wait ends now.
 */
/** How a card waiting on a seat starts its waiting_for line (workSweep writes it); wakeCardsWaitingOnSeat finds them by it. */
export const SEAT_WAIT_PREFIX = "Waiting for the subscription seat";

export async function wakeCardsWaitingOnSeat(env: Env, now: Date = new Date()): Promise<void> {
  const at = now.toISOString();
  await env.WP_OS_DB.prepare(
    `UPDATE work_card SET waiting_until = ?1, lease_until = ?1
      WHERE state IN ('OPEN', 'IN_PROGRESS') AND waiting_for LIKE ?2 AND waiting_until > ?1`,
  )
    .bind(at, `${SEAT_WAIT_PREFIX}%`)
    .run()
    .catch(() => undefined);
}

export interface SeatRunRow {
  id: string;
  seat: string;
  ai_run_id: string | null;
  purpose: string;
  prompt: string;
  model_access: string;
  work_card_id: string | null;
  ai_employee_id: string | null;
  task_class: string | null;
  status: string;
  claimed_by: string | null;
  claimed_at: string | null;
  attempt_count: number;
  max_seconds: number;
  output_text: string | null;
  error: string | null;
  resolution: string | null;
  created_at: string;
  reported_at: string | null;
  /**
   * 0219. ANSWER is 0187's shape — a prompt answered with no tools. LOCAL_JOB is a duty script run
   * on the Mac with tools and a worktree (shared/work/localJobs.ts); `job_json` says what to do.
   * A claimer names the kinds it can run, and is never handed the other.
   */
  run_kind: "ANSWER" | "LOCAL_JOB";
  job_json: string | null;
  /** A long job says it is alive every minute; the reaper reads this, not the claim time. */
  progressed_at: string | null;
  progress_note: string | null;
  /** 0246. 1 for a live-web-search call; the row is only REPORTED with counted search events. */
  needs_search: number;
  search_events: number | null;
  search_queries_json: string | null;
  /** 0249. The files parked with this run (bytes are in R2); null for every ordinary run. */
  attachments_json?: string | null;
  attachments_cleared_at?: string | null;
}

export const RUN_KINDS = ["ANSWER", "LOCAL_JOB"] as const;
export type RunKind = (typeof RUN_KINDS)[number];
export function isRunKind(value: string): value is RunKind {
  return (RUN_KINDS as readonly string[]).includes(value);
}

/**
 * How long a LOCAL_JOB may go without a progress ping before it is returned to the pool.
 *
 * Longer than an answer's five minutes: the claimer pings every minute while the child runs, but a
 * Mac that sleeps mid-build wakes with the child still alive, and the next ping arrives a moment
 * later. Ten minutes of silence from a process that speaks every minute is a machine that is gone.
 */
export const JOB_SILENCE_MS = 10 * 60_000;

/**
 * How many times one LOCAL_JOB may go quiet and be re-queued before it is closed (28 Sep 2026).
 *
 * SIX. A Mac that dozes at the lid a few times in a night is the ordinary case this exists for —
 * each nap costs nothing but the wait. A job that has stopped six claims is not napping; it is
 * being killed by something the queue cannot see, and the card must decide.
 */
export const MAX_JOB_NAPS = 6;

/** The words a re-queued job's `resolution` carries, so the status line and the notice can read the shape. */
export const WAITING_FOR_MAC = "waits for the Mac to wake";

/** A LOCAL_JOB that went quiet mid-run and was put back in the queue. Pure. */
export function waitingForMacResolution(claimedBy: string | null | undefined, silentMs: number): string {
  return (
    `${claimedBy ?? "The Mac"} went quiet for ${describeAge(silentMs)} on this job — most likely the Mac slept. ` +
    `The job ${WAITING_FOR_MAC} and is tried again on its own; nothing is lost and no attempt was spent.`
  );
}

/** Is this run's resolution the sleeping-Mac shape? Read by the status line and the runner. Pure. */
export function isWaitingForMac(resolution: string | null | undefined): boolean {
  return typeof resolution === "string" && resolution.includes(WAITING_FOR_MAC);
}

/** Park a run for the lane to claim. Returns the queue row's id. */
export async function parkRun(
  env: Env,
  input: {
    seat: Seat;
    purpose: string;
    prompt: string;
    modelAccess: string;
    aiRunId?: string | null;
    workCardId?: string | null;
    aiEmployeeId?: string | null;
    taskClass?: string | null;
    firmScope?: string;
    maxSeconds?: number;
    /** 0219. Defaults to ANSWER, which is every caller that existed before local jobs. */
    runKind?: RunKind;
    jobJson?: string | null;
    /** 0246. A live-web-search call. Only a claimer that declared "web_search" is handed it. */
    needsSearch?: boolean;
    /** 0249. Files already put in R2 for this run (`putSeatAttachments`). Only a claimer that proved it can read them is handed the row. */
    attachments?: SeatAttachmentRef[];
    /** Supply the run id when the files were stored under it before the row was written. */
    id?: string;
  },
): Promise<string> {
  const id = input.id ?? `ccr_${crypto.randomUUID()}`;
  await env.WP_OS_DB.prepare(
    `INSERT INTO subscription_seat_run
       (id, seat, ai_run_id, purpose, prompt, model_access, work_card_id, ai_employee_id, task_class, firm_scope, status, max_seconds, run_kind, job_json, needs_search, attachments_json)
     VALUES (?1, ?11, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'QUEUED', ?10, ?12, ?13, ?14, ?15)`,
  )
    .bind(
      id,
      input.aiRunId ?? null,
      input.purpose,
      input.prompt,
      input.modelAccess,
      input.workCardId ?? null,
      input.aiEmployeeId ?? null,
      input.taskClass ?? null,
      input.firmScope ?? "west-peek",
      Math.max(30, Math.round(input.maxSeconds ?? CLAIM_TTL_MS / 1000)),
      input.seat,
      input.runKind ?? "ANSWER",
      input.jobJson ?? null,
      input.needsSearch ? 1 : 0,
      input.attachments?.length ? JSON.stringify(input.attachments) : null,
    )
    .run();
  // A job that runs on GitHub starts its runner now, not at the next five-minute tick (services/runnerKick.ts).
  // A partner session is Mac-first: its doorbell rings only when the Mac is away.
  if (input.runKind === "LOCAL_JOB") {
    await kickGithubRunner(env, input.jobJson);
    await ringForSession(env, id);
  }
  return id;
}

/**
 * A PARTNER'S ASK GOES AHEAD OF BACKGROUND WORK ON THE MAC'S SEAT (15 Nov 2026, wc_bd8b68cb). The claimer took the
 * oldest run first, so reading Scooter's replies queued behind whatever scheduled work was parked before it, and the
 * router's wait ran out three times. A run reading a partner's words, or working a card a partner asked for or
 * replied on, is claimed first; the rest keep their order. An ORDER BY term over `subscription_seat_run`. Pure SQL.
 */
export const PARTNER_ASK_FIRST = `CASE WHEN task_class IN ('instruction-interpretation', 'reply-intent')
  OR EXISTS (SELECT 1 FROM work_card c WHERE c.id = subscription_seat_run.work_card_id
              AND (COALESCE(c.requested_by_email, '') <> '' OR EXISTS (SELECT 1 FROM work_steer s WHERE s.from_card_id = c.id)))
  THEN 0 ELSE 1 END`;

/**
 * A LANDING IS CLAIMED BEFORE ANYTHING ELSE (1 Jan 2027). It is only queued once a partner approved it, it is short, and
 * what it waits behind (a build, a chief's session) can hold the Mac for hours. Pure SQL.
 */
export const LANDING_FIRST = "CASE WHEN run_kind = 'LOCAL_JOB' AND json_extract(job_json, '$.phase') = 'LAND' THEN 0 ELSE 1 END";

/**
 * A CLOSED CARD'S JOB IS NEVER RUN (13 Dec 2026, wc_911878f4). A developer's hand-back queued a BUILD at 03:51 and the
 * card closed DONE at 04:23 (topbarz-voting #29 had landed 10 Dec); nothing cancelled the job, so at 16:13 the Mac
 * claimed a three-hour Opus build of finished work, ahead of the partner's new ask. Whatever path closes a card, its
 * Mac jobs (QUEUED or CLAIMED) close with it here — at the claim and at the running job's ping — never one closer at a
 * time. A CLAIMED job whose ping is then refused is stopped by its claimer ("no longer ours"). Returns what it closed.
 *
 * NEVER A LANDING A MACHINE WAS HANDED (13 Dec 2026). Stopped there it could be cut off between the merge and the deploy,
 * with nobody told the site changed. It stops itself at the merge (`mayMergeNow` refuses a closed card) or it finishes,
 * and its report is read either way (`reopenClosedLandings`).
 */
export const LANDING_HANDED_OUT = `(json_extract(job_json, '$.phase') = 'LAND' AND EXISTS (SELECT 1 FROM subscription_seat_run h
  WHERE h.work_card_id = subscription_seat_run.work_card_id AND h.attempt_count > 0 AND json_extract(h.job_json, '$.phase') = 'LAND'))`;
export const CLOSED_CARD_RUN = `run_kind = 'LOCAL_JOB' AND status IN ('QUEUED', 'CLAIMED') AND NOT COALESCE(${LANDING_HANDED_OUT}, 0) AND EXISTS (SELECT 1 FROM work_card c
  WHERE c.id = subscription_seat_run.work_card_id AND (c.state IN ('DONE', 'CANCELLED') OR c.merged_into_card_id IS NOT NULL))`;

export async function closeRunsOfClosedCards(env: Env, now: Date, runId: string | null = null): Promise<number> {
  const res = await env.WP_OS_DB.prepare(
    `UPDATE subscription_seat_run SET status = 'ABANDONED', updated_at = ?1,
            resolution = 'Closed without running: its work card is ' || COALESCE((SELECT CASE WHEN c.merged_into_card_id IS NOT NULL THEN 'merged into ' || c.merged_into_card_id ELSE c.state END FROM work_card c WHERE c.id = subscription_seat_run.work_card_id), 'closed') || ', so this job would redo or race finished work.'
      WHERE ${CLOSED_CARD_RUN}${runId ? " AND id = ?2" : ""}`,
  )
    .bind(...(runId ? [now.toISOString(), runId] : [now.toISOString()]))
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Hand the oldest queued run to a device.
 *
 * THE CLAIM IS A CONDITIONAL UPDATE, not a read followed by a write. Two claimers polling the same
 * second must not both get the same row, and `WHERE status = 'QUEUED'` inside the UPDATE is what
 * makes that true without a transaction — the loser updates zero rows and takes the next one.
 */
export async function claimRun(
  env: Env,
  deviceId: string,
  seats: Seat[],
  now: Date = new Date(),
  /**
   * WHICH KINDS THIS MACHINE CAN RUN. Defaults to ANSWER, so the claimer that shipped with 0187 —
   * which runs `claude -p` with no tools — is never handed a job that needs a worktree, and a
   * job claimer is never handed a question it would try to answer by editing a repository.
   */
  kinds: readonly RunKind[] = ["ANSWER"],
  /**
   * 0246. Whether this claimer can run a seat in live-search mode. FALSE unless it said so: a claimer
   * that cannot search must never be handed a search row, because it would answer from memory and the
   * answer would read as research. (The proof rule in `reportRun` is the second wall, not the first.)
   */
  canSearch = false,
  /** 14 Dec 2026: which machine is asking (`laneCondition`). Absent: an older claimer, no lane filter. */
  lane: ClaimLane | null = null,
): Promise<SeatRunRow | null> {
  /*
   * ONLY THE SEATS THIS MACHINE CAN ACTUALLY SERVE. A laptop with Claude Code installed and Codex
   * not must never be handed a Codex run: it would take it, fail, and the reaper would spend two
   * attempts discovering what the claimer already knew. The claimer declares its seats; the queue
   * believes it, because being wrong here costs a failed run rather than any authority.
   */
  if (seats.length === 0 || kinds.length === 0) return null;
  if (kinds.includes("LOCAL_JOB")) await closeRunsOfClosedCards(env, now);
  const placeholders = seats.map((_, i) => `?${i + 1}`).join(", ");
  const kindPlaceholders = kinds.map((_, i) => `?${seats.length + i + 1}`).join(", ");
  // The GitHub lane does not wait out its fallback when the Mac is known to be away (services/runnerKick.ts).
  const macAway = lane === "github" && (await macIsAway(env, now));
  // WHILE CLAUDE IS OUT: the GitHub runner takes no chief session (Claude is the only model it has), and a routine one
  // waits on every lane. A partner's ask, an alert or a deadline goes to the Mac, which has Codex and Antigravity.
  const claudeOut = await claudeOutUntil(env, now);
  const heldBack =
    (claudeOut ? ` AND NOT (${CHIEF_SESSION_RUN}${lane === "github" ? "" : ` AND NOT ${IMPORTANT_SESSION}`})` : "") +
    (lane === "github" ? ` AND COALESCE(json_extract(job_json, '$.github_barred_until'), '') <= '${now.toISOString()}'` : "");
  for (let attempt = 0; attempt < 5; attempt++) {
    /*
     * A RUN THAT CARRIES FILES (0249) IS CLAIMABLE ONLY BY THE DEVICE THAT PROVED IT CAN READ EVERY KIND IN IT, ON THAT
     * SEAT. Judged per candidate from the claiming device's own stored capabilities for the run's own seat — never from
     * a flag in the claim request, and never as one aggregate yes/no: a device whose proof covers pictures must not
     * claim (and fail) a PDF, nor a run routed to another device's capability.
     */
    const candidates =
      (
        await env.WP_OS_DB.prepare(
          `SELECT id, seat, attachments_json FROM subscription_seat_run WHERE ${OPERATIONS_ENABLED} AND status = 'QUEUED' AND seat IN (${placeholders}) AND run_kind IN (${kindPlaceholders})${canSearch ? "" : " AND needs_search = 0"}${laneCondition(lane, now.toISOString(), macAway)}${heldBack} ORDER BY ${LANDING_FIRST}, ${PARTNER_ASK_FIRST}, ${LOOK_RUN_LAST}, created_at ASC LIMIT 25`,
        )
          .bind(...seats, ...kinds)
          .all<{ id: string; seat: string; attachments_json: string | null }>()
      ).results ?? [];
    let next: { id: string } | null = null;
    for (const c of candidates) {
      if (!c.attachments_json || (await deviceMayReadRunFiles(env, deviceId, c.seat, c.id, c.attachments_json))) {
        next = c;
        break;
      }
    }
    if (!next) return null;
    const res = await env.WP_OS_DB.prepare(
      `UPDATE subscription_seat_run
          SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3,
              attempt_count = attempt_count + 1, updated_at = ?3
        WHERE id = ?1 AND status = 'QUEUED' AND ${OPERATIONS_ENABLED}`,
    )
      .bind(next.id, deviceId, now.toISOString())
      .run();
    if ((res.meta?.changes ?? 0) > 0) {
      return env.WP_OS_DB.prepare("SELECT * FROM subscription_seat_run WHERE id = ?1").bind(next.id).first<SeatRunRow>();
    }
    // Somebody else took it between the read and the write. Try the next one.
  }
  return null;
}

/** Did THIS device, for THIS seat, declare it can read every kind of file the run carries? Unreadable means no. */
async function deviceMayReadRunFiles(env: Env, deviceId: string, seat: string, runId: string, attachmentsJson: string): Promise<boolean> {
  const refs = readRefs(attachmentsJson, runId);
  if (!refs) return false; // an unreadable file list: no device is offered what nobody can name
  if (refs.length === 0) return true;
  const row = await env.WP_OS_DB.prepare("SELECT capabilities_json FROM subscription_seat_device WHERE seat = ?1 AND device_id = ?2")
    .bind(seat, deviceId)
    .first<{ capabilities_json: string | null }>();
  return refs.every((r) => capabilitiesAllow(row?.capabilities_json, seat, r.kind));
}

/**
 * The device reported. Terminal either way.
 *
 * SCOPED TO THE CLAIMING DEVICE, so a claimer that comes back from the dead after the reaper
 * returned its run to the pool cannot overwrite the answer a second device has since produced.
 * `changes === 0` means exactly that, and it is reported rather than swallowed.
 */
export async function reportRun(
  env: Env,
  input: {
    runId: string;
    deviceId: string;
    outputText?: string | null;
    error?: string | null;
    /** 0246. What the claimer counted in the CLI's own event stream. Only meaningful on a search row. */
    searchEvents?: number | null;
    searchQueries?: string[] | null;
  },
  now: Date = new Date(),
): Promise<{ accepted: boolean; detail: string }> {
  const hasOutput = typeof input.outputText === "string" && input.outputText.length > 0;
  /*
   * THE PROOF RULE (0246). A search row is believed only with counted search events. An answer with
   * none is a model talking from memory about something it was asked to look up — fluent, plausible,
   * and indistinguishable from research once it is on a card. It is recorded as a FAILURE with that
   * sentence, so the adapter throws and the chain moves on to the paid search lane. The claimer also
   * checks this before it reports; this is the wall that does not depend on the claimer being right.
   */
  const row = await env.WP_OS_DB.prepare("SELECT needs_search, task_class, run_kind FROM subscription_seat_run WHERE id = ?1")
    .bind(input.runId).first<{ needs_search: number; task_class: string | null; run_kind: string }>();
  let output = input.outputText;
  let chiefFailure: string | null = null;
  // Diagnostics can distinguish rejections without writing the parser's raw details or the claimer's error.
  let chiefProblemCode: string | null = null;
  if (row?.task_class === "partner-session" && hasOutput) {
    const { report, problemCode } = readPartnerSessionReport(output);
    if (!report) {
      chiefFailure = "The chief returned an invalid session report.";
      chiefProblemCode = problemCode;
    } else if (scrubInputs([
      report.reply ?? "", report.reason ?? "", ...report.remember,
      ...report.asks.flatMap((ask) => [ask.words, ask.why ?? "", ask.proof ?? "", ask.wait?.who ?? "", ask.wait?.card_id ?? "", ...ask.options]),
    ]).blocked) {
      chiefFailure = "The chief report contained material that could not be shared.";
      chiefProblemCode = "CHIEF_REPORT_PRIVACY_REJECTED";
    } else output = JSON.stringify(report);
  } else if (row?.task_class === "partner-session") {
    // No output: keep the runner's category only when it is a known fixed code, never its free text.
    chiefProblemCode = Object.values(chiefRunnerFailures).find((value) => value === input.error) ?? "CHIEF_REPORT_MISSING";
  }
  const events = Math.max(0, Math.floor(input.searchEvents ?? 0));
  const unproven = Boolean(row && row.needs_search === 1 && events < SEARCH_MIN_EVENTS);
  const ok = hasOutput && !unproven && !chiefFailure;
  const failure = chiefFailure ?? (unproven
    ? "the seat answered without running a single web search, so its answer was thrown away: a search call is believed only with search events counted in the CLI's own record"
    : row?.task_class === "partner-session" ? "The chief run exited without a report."
    : (input.error ?? "the claimer reported no output and no reason"));
  const queries = (input.searchQueries ?? []).map((q) => String(q).slice(0, 300)).slice(0, 60);
  // The resolution is diagnostic. Keep the session's existing failure message for downstream notices.
  const resolution = ok ? `${input.deviceId} completed this run` : `${input.deviceId} could not complete this run`;
  const res = await env.WP_OS_DB.prepare(
    `UPDATE subscription_seat_run
        SET status = ?2, output_text = ?3, error = ?4, reported_at = ?5, updated_at = ?5,
            resolution = ?6, search_events = ?8, search_queries_json = ?9
      WHERE id = ?1 AND status = 'CLAIMED' AND claimed_by = ?7 AND ${OPERATIONS_ENABLED}`,
  )
    .bind(
      input.runId,
      ok ? "REPORTED" : "FAILED",
      ok ? output : null,
      ok ? null : failure,
      now.toISOString(),
      chiefProblemCode ? `${resolution} (${chiefProblemCode})` : resolution,
      input.deviceId,
      // Only a SEARCH row carries a count; an ordinary row keeps NULL so "was this a search" stays a fact.
      row?.needs_search === 1 ? events : null,
      row?.needs_search === 1 && queries.length > 0 ? JSON.stringify(queries) : null,
    )
    .run();
  if ((res.meta?.changes ?? 0) === 0) {
    return {
      accepted: false,
      detail:
        "this run is no longer claimed by you — it was most likely returned to the pool after going quiet, " +
        "and the work has already been answered elsewhere. Nothing was recorded.",
    };
  }
  // The files this run carried were for this run alone; they go now, and the sweep catches any that did not.
  await clearRunAttachments(env, input.runId, now);
  /*
   * THE CARD IS READ AS SOON AS ITS RUN ENDS (11 Dec 2026, wc_dffc9730). While the Mac held a card the sweep leased it
   * for HELD_MINUTES so other cards got the tick; that lease outlived the run. Wren's one line was reported at 20:58:42
   * and the card stayed leased, then queued behind an older card, until 21:09. The hold is for a run in flight, so it
   * ends with the run: the next tick reads the report.
   */
  await env.WP_OS_DB.prepare(
    `UPDATE work_card SET lease_until = NULL
      WHERE id = (SELECT work_card_id FROM subscription_seat_run WHERE id = ?1 AND run_kind = 'LOCAL_JOB')
        AND state IN ('OPEN', 'IN_PROGRESS') AND lease_until > ?2`,
  ).bind(input.runId, now.toISOString()).run().catch(() => undefined);
  // …and that tick is the next minute's, not up to five minutes away (13 Dec 2026, wc_55eb94a3).
  if (row?.run_kind === "LOCAL_JOB") await workSweepDueNow(env, now);
  if (ok) {
    // A real answer proves the plan has usage again; do not make it wait out a cooldown it no longer needs.
    const seatRow = await env.WP_OS_DB.prepare("SELECT seat, run_kind FROM subscription_seat_run WHERE id = ?1")
      .bind(input.runId)
      .first<{ seat: string; run_kind: string }>();
    // A LOCAL_JOB proves nothing about the seat it is filed under: the duty runs its own chain, so Codex or
    // Antigravity may have answered. Clearing on it called a spent Claude back (1 Jan 2027). Only a session that says
    // West Peek's own Claude seat answered clears it, so usage back early is noticed; else the mark expires by itself.
    if (seatRow && (seatRow.run_kind !== "LOCAL_JOB" || answeredBy(input.outputText) === "claude_code")) await clearSeatExhaustion(env, seatRow.seat, input.deviceId);
  }
  return { accepted: true, detail: ok ? "recorded" : "recorded as a failure" };
}

/** The engine the Mac's own script names beside a session's result (scripts/duties/partner-session.mjs); null when it names none. */
function answeredBy(text: string | null | undefined): string | null {
  try { return String((JSON.parse(text ?? "") as { answered_by?: unknown } | null)?.answered_by ?? "") || null; } catch { return null; }
}

/**
 * "STILL HERE." A long job's claimer pings while the child runs; the reaper reads the last ping.
 *
 * Scoped to the claiming device and to CLAIMED rows, like `reportRun`: a machine pinging for a run
 * it no longer holds is told so and stops. Never raises the row's status — a ping cannot revive an
 * abandoned run.
 */
export async function progressRun(
  env: Env,
  input: { runId: string; deviceId: string; note?: string | null },
  now: Date = new Date(),
): Promise<{ accepted: boolean; detail: string }> {
  await closeRunsOfClosedCards(env, now, input.runId);
  const res = await env.WP_OS_DB.prepare(
    `UPDATE subscription_seat_run SET progressed_at = ?3, progress_note = ?4, updated_at = ?3
      WHERE id = ?1 AND status = 'CLAIMED' AND claimed_by = ?2 AND ${OPERATIONS_ENABLED}`,
  )
    .bind(input.runId, input.deviceId, now.toISOString(), (input.note ?? "").slice(0, 400) || null)
    .run();
  if ((res.meta?.changes ?? 0) === 0) {
    return { accepted: false, detail: "this run is no longer claimed by you — stop working on it; it was returned to the pool or closed" };
  }
  return { accepted: true, detail: "noted" };
}

/**
 * NOBODY IS WAITING FOR THIS ANY MORE. Called by the router when it stops waiting.
 *
 * Terminal on purpose, and this is the decision that stops the lane doing duplicate work: the chain
 * is about to answer this card on another lane, so a claimer finding the row ten seconds later
 * would spend the owner's subscription producing an answer nothing will ever read.
 *
 * Narrowed to rows that are still QUEUED or CLAIMED, so a report that landed in the same instant
 * wins the race and is kept.
 */
export async function abandonRun(env: Env, runId: string, resolution: string, now: Date = new Date()): Promise<boolean> {
  const res = await env.WP_OS_DB.prepare(
    `UPDATE subscription_seat_run SET status = 'ABANDONED', resolution = ?2, updated_at = ?3
      WHERE id = ?1 AND status IN ('QUEUED', 'CLAIMED')`,
  )
    .bind(runId, resolution, now.toISOString())
    .run();
  const changed = (res.meta?.changes ?? 0) > 0;
  if (changed) await clearRunAttachments(env, runId, now);
  return changed;
}

/**
 * WITHDRAWN BEFORE ANY MACHINE EVER HAD IT (13 Dec 2026). One conditional write, so a claim in the same second wins and
 * this says false. A job that was handed out and went back to the pool has been touched too: it may have acted.
 */
export async function withdrawUntouchedRun(env: Env, runId: string, resolution: string, now: Date = new Date()): Promise<boolean> {
  const res = await env.WP_OS_DB.prepare(
    `UPDATE subscription_seat_run SET status = 'ABANDONED', resolution = ?2, updated_at = ?3
      WHERE id = ?1 AND status = 'QUEUED' AND attempt_count = 0`,
  )
    .bind(runId, resolution, now.toISOString())
    .run();
  const changed = (res.meta?.changes ?? 0) > 0;
  if (changed) await clearRunAttachments(env, runId, now);
  return changed;
}

/** Read one queue row. Used by the router's wait and by the report route's checks. */
export async function readRun(env: Env, runId: string): Promise<SeatRunRow | null> {
  return env.WP_OS_DB.prepare("SELECT * FROM subscription_seat_run WHERE id = ?1").bind(runId).first<SeatRunRow>();
}

export interface ReapResult {
  /** Rule 0: what the sweep actually looked at, so a pass over nothing is visible. */
  examined: number;
  returnedToPool: string[];
  abandoned: string[];
}

/**
 * A CLAIM THAT GOES QUIET RETURNS TO THE POOL, AND A QUEUE ROW NOBODY WANTS IS CLOSED.
 *
 * This is the third party that did not exist in the sister system, where a run claimed at 22:10 was
 * never reported and its task read "running" for two days and eleven hours — the report route
 * refused a run that was not running, the claim route skipped a run that was claimed, and nothing
 * anywhere could end it.
 *
 * Two rules, and both are reachable:
 *
 *   1. A CLAIMED row silent past `CLAIM_TTL_MS` goes back to QUEUED, so a machine that wakes up can
 *      finish the work. Only rows with NO LIVE WAITER ever get here — the router gives up at
 *      the attempt's deadline and marks its own rows ABANDONED — so this is the evicted-isolate and
 *      dropped-request case, which is real and is exactly what stranded work before.
 *   2. The SECOND silence, or a QUEUED row older than `QUEUE_TTL_MS`, is ABANDONED with a sentence.
 *      Nothing loops for ever, and nothing terminal is ever reopened.
 *
 * Runs on the every-minute tick beside the other sweeps. NEVER THROWS: housekeeping that can break
 * the tick is worse than housekeeping that skips a minute.
 */
export async function reapSeatRuns(env: Env, now: Date = new Date()): Promise<ReapResult> {
  const out: ReapResult = { examined: 0, returnedToPool: [], abandoned: [] };
  let rows: SeatRunRow[] = [];
  try {
    rows =
      (
        await env.WP_OS_DB.prepare(
          "SELECT * FROM subscription_seat_run WHERE status IN ('QUEUED', 'CLAIMED') ORDER BY created_at ASC LIMIT 200",
        ).all<SeatRunRow>()
      ).results ?? [];
  } catch {
    return out;
  }

  for (const row of rows) {
    out.examined += 1;
    const nowMs = now.getTime();
    if (row.status === "CLAIMED") {
      const claimedMs = Date.parse(row.claimed_at ?? row.created_at);
      /*
       * A LOCAL JOB IS JUDGED BY ITS LAST PING AND ITS OWN CEILING, not by 0187's five minutes.
       * A build takes thirty; the claimer pings every minute while the child runs. Silence past
       * `JOB_SILENCE_MS` from the last ping, or the row's `max_seconds` from the claim whatever it
       * says, and it is returned or closed exactly like an answer.
       */
      if (row.run_kind === "LOCAL_JOB") {
        const lastMs = Date.parse(row.progressed_at ?? row.claimed_at ?? row.created_at);
        const silentFor = nowMs - (Number.isFinite(lastMs) ? lastMs : claimedMs);
        const overCeiling = Number.isFinite(claimedMs) && nowMs - claimedMs > row.max_seconds * 1000;
        if (!overCeiling && silentFor <= JOB_SILENCE_MS) continue;
        if (overCeiling) {
          // Past its own ceiling while still pinging is a hang, not a nap: closed, and the card decides.
          await abandonRun(
            env,
            row.id,
            `${row.claimed_by ?? "a machine"} has held this job for ${describeAge(nowMs - claimedMs)}, past its ${describeAge(row.max_seconds * 1000)} ceiling. It is closed; the card records the failed attempt and decides what happens next.`,
            now,
          );
          out.abandoned.push(row.id);
          continue;
        }
        /*
         * ── SILENCE IS THE MAC ASLEEP, AND A SLEEPING MAC IS NOT A FAILED ATTEMPT (28 Sep 2026) ──
         *
         * WHAT HAPPENED. Her lid closed at 22:42 the night before. All night the Mac woke for five
         * seconds at a time (Power Nap), the claimer took a job in each blip and launched the
         * child, the Mac slept again, and ten minutes later this branch closed the run as "went
         * quiet". Thirteen runs across five cards died that way; each one counted as a failed
         * attempt, three attempts blocked every card on the owner with "tried and could not
         * finish", and the partner got five "Blocked" emails for a laptop lid. Her ruling: the
         * closed-lid case never blocks a card and never emails "Blocked" — the job WAITS and is
         * tried again when the Mac wakes.
         *
         * So a silent job goes BACK TO THE QUEUE, not to the grave: the same row, the same job,
         * no attempt spent on the card. The claimer that held it has already been told 409 on its
         * next pulse and has stopped the child. `created_at` is untouched, so the queue ceiling
         * (`queue_max_seconds`, eighteen hours for a website job) still bounds the whole wait, and
         * `isWaitingForMac` lets the card's status line and the partner's one notice say what
         * this is. A job that has now gone quiet MAX_JOB_NAPS times is closed: something other
         * than sleep keeps killing it, and a queue that retries for ever is "runs but inert".
         */
        if (row.attempt_count >= MAX_JOB_NAPS) {
          await abandonRun(
            env,
            row.id,
            `${row.claimed_by ?? "a machine"} took this job and went quiet for ${describeAge(silentFor)}, and it had already been handed out ${row.attempt_count} times. It is closed rather than offered again: something other than sleep keeps stopping it. The card records the failed attempt and decides what happens next.`,
            now,
          );
          out.abandoned.push(row.id);
          continue;
        }
        const napped = await env.WP_OS_DB.prepare(
          `UPDATE subscription_seat_run
              SET status = 'QUEUED', claimed_by = NULL, claimed_at = NULL, progressed_at = NULL, progress_note = NULL,
                  github_rung_at = NULL, github_ring_error = NULL, updated_at = ?2, resolution = ?3
            WHERE id = ?1 AND status = 'CLAIMED'`,
        )
          .bind(row.id, now.toISOString(), waitingForMacResolution(row.claimed_by, silentFor))
          .run();
        if ((napped.meta?.changes ?? 0) > 0) out.returnedToPool.push(row.id);
        continue;
      }
      /*
       * A ROUTER MAY STILL BE WAITING FOR IT (24 Nov 2026). A deck edit's waiter holds its row for up to 450 s, longer
       * than five minutes; handing the row back to the pool under a live waiter would throw the Mac's work away.
       */
      const quietFor = Math.max(CLAIM_TTL_MS, (Number(row.max_seconds) || 0) * 1000 + SEAT_RUN_GRACE_MS);
      if (!Number.isFinite(claimedMs) || nowMs - claimedMs <= quietFor) continue;
      const silent = describeAge(nowMs - claimedMs);
      if (row.attempt_count >= MAX_CLAIM_ATTEMPTS) {
        await abandonRun(
          env,
          row.id,
          `${row.claimed_by ?? "a machine"} took this run and went quiet for ${silent}, and it had already been handed ` +
            `out ${row.attempt_count} times. It is closed rather than offered again: a job that stops two claimers will ` +
            `stop a third. The work itself was answered on another lane at the time.`,
          now,
        );
        out.abandoned.push(row.id);
        continue;
      }
      const res = await env.WP_OS_DB.prepare(
        `UPDATE subscription_seat_run
            SET status = 'QUEUED', claimed_by = NULL, claimed_at = NULL, updated_at = ?2,
                resolution = ?3
          WHERE id = ?1 AND status = 'CLAIMED'`,
      )
        .bind(
          row.id,
          now.toISOString(),
          `${row.claimed_by ?? "a machine"} took this run and went quiet for ${silent} — most likely the lid closed. ` +
            `Returned to the pool for the next machine that wakes up.`,
        )
        .run();
      if ((res.meta?.changes ?? 0) > 0) out.returnedToPool.push(row.id);
      continue;
    }

    // QUEUED, and nobody has taken it.
    let createdMs = Date.parse(row.created_at);
    if (row.run_kind === "LOCAL_JOB") {
      // A CHIEF SESSION WAITING OUT CLAUDE IS NOT STALE: it is stamped with when Claude is back and its clock starts
      // there, so a long outage never closes it as unclaimed, and nothing reads it as stuck the minute Claude returns.
      const job = readJob(row.job_json);
      if (job?.card_kind === "PARTNER_SESSION") {
        const out = await claudeOutUntil(env, now);
        if (out) {
          if (job.claude_out_until !== out) {
            await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET job_json = json_set(job_json, '$.claude_out_until', ?2) WHERE id = ?1 AND status = 'QUEUED'")
              .bind(row.id, out)
              .run();
          }
          continue;
        }
        const back = Date.parse(job.claude_out_until ?? "");
        if (back > createdMs) createdMs = back;
      }
      // A card is not a run: a job waits for the Mac to wake, up to the ceiling the kind set on
      // the row (`job_json.queue_max_seconds`), and the card's own runner blocks it after that.
      // Never short of a Mac left asleep overnight: today's LOCAL_JOB_QUEUE_SECONDS is the floor for an older, shorter one.
      const ceiling = Math.max(queueCeilingSeconds(row.job_json), LOCAL_JOB_QUEUE_SECONDS);
      if (!Number.isFinite(createdMs) || nowMs - createdMs <= ceiling * 1000) continue;
      await abandonRun(
        env,
        row.id,
        `No machine claimed this job in ${describeAge(nowMs - createdMs)}. The card it belongs to says so and waits for a person.`,
        now,
      );
      out.abandoned.push(row.id);
      continue;
    }
    if (!Number.isFinite(createdMs) || nowMs - createdMs <= QUEUE_TTL_MS) continue;
    await abandonRun(
      env,
      row.id,
      `No machine claimed this run in ${describeAge(nowMs - createdMs)}. The card it belongs to was answered on ` +
        `another lane long ago, so running it now would spend the subscription on an answer nobody will read.`,
      now,
    );
    out.abandoned.push(row.id);
  }
  // Files parked for runs that have ended (0249) are deleted whatever ended them.
  await clearEndedAttachments(env, now);
  return out;
}

function readJob(jobJson: string | null): { card_kind?: string; claude_out_until?: string } | null {
  try {
    return JSON.parse(jobJson ?? "null");
  } catch {
    return null;
  }
}

/** The queue ceiling a LOCAL_JOB carries on its own payload; the answer queue's ten minutes otherwise. */
export function queueCeilingSeconds(jobJson: string | null): number {
  try {
    const n = (JSON.parse(jobJson ?? "{}") as { queue_max_seconds?: unknown }).queue_max_seconds;
    if (typeof n === "number" && Number.isFinite(n) && n > 0) return n;
  } catch {
    /* fall through */
  }
  return QUEUE_TTL_MS / 1000;
}
