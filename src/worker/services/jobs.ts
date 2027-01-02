import { z } from "zod";
import { operatingStopped } from "./chiefControls";
import type { Env } from "../env";
import type { RouteContext } from "../router";
import { json } from "../router";
import { appendEvent } from "../events";
import { actorFromIdentity, authorize, type Actor } from "./authorize";
import { isMachinePaused } from "./machines";
import { notifyPartners } from "./notifications";
import { runIntelligence } from "./intelligence";
import { evaluateCompanyAlerts } from "./portfolio";
import { runAi } from "../ai/runAi";
import { privacyLabelSchema } from "../../shared/privacy";
import { fetchFeed } from "../effects/feedClient";
import { WORK_SWEEP_JOB } from "./sweepNow";
import { prepareChiefWatch } from "./chiefWatch";
import { prepareSupervision } from "./supervision";
import { OWED_UNREAD, type Work } from "../../shared/work/owed";
import { nextInZone, supportsTimeZone } from "../../shared/time/zonedClock";

/**
 * Governed orchestration + scheduled AI employees (P19; GAP-21, GAP-22).
 *
 * Architecture (ADR-017): D1 holds job and run state; ONE Cloudflare Cron Trigger provides the
 * clock; `POST /api/jobs/:key/run` provides an operator path that works offline. No Queues, no
 * Durable Objects.
 *
 * Refusals are first-class outcomes, not errors to be swallowed. A run that is refused because an
 * employee is not ACTIVE, a machine is paused, or the job is paused lands as `REFUSED` with the
 * reason recorded — it is not retried, because retrying a governance refusal would be wrong.
 * Genuine failures retry to the job's own limit and then land in `DEAD_LETTER`.
 */

export class JobError extends Error {
  constructor(
    public status: number,
    public code: string,
    detail?: string,
  ) {
    super(detail ?? code);
  }
}

function errorResponse(err: unknown): Response {
  if (err instanceof JobError) return json({ error: err.code, detail: err.message }, { status: err.status });
  throw err;
}

async function parseJsonBody(request: Request): Promise<unknown | null> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export interface ScheduledJobRow {
  id: string;
  job_key: string;
  name: string;
  kind: "INTELLIGENCE" | "PORTFOLIO_EVALUATION" | "EMPLOYEE_TASK";
  /**
   * INTERVAL every N minutes; DAILY_AT once a day at hh:mm UTC; WEEKLY once a week on day_of_week
   * (0 = Sunday … 6 = Saturday) at hh:mm UTC; MONTHLY once a month on day_of_month at hh:mm UTC;
   * ON_REQUEST never on a timer — only when a person or a card asks.
   */
  schedule_kind: "INTERVAL" | "DAILY_AT" | "WEEKLY" | "MONTHLY" | "ON_REQUEST";
  interval_minutes: number | null;
  daily_at_utc: string | null;
  /**
   * The zone `daily_at_utc` is a wall clock IN, when it is not UTC (0193).
   *
   * NULL keeps the original meaning exactly — the hour is UTC — so every job written before this
   * column existed is untouched. Set it, and the hour becomes the operator's own clock and survives
   * the clocks changing, which a fixed UTC hour cannot: America/Chicago is UTC-5 for eight months of
   * the year and UTC-6 for four, so one hour written for summer is an hour wrong all winter.
   */
  daily_at_tz: string | null;
  /** WEEKLY only (0172). 0 = Sunday … 6 = Saturday, matching `Date.getUTCDay()`. */
  day_of_week: number | null;
  day_of_month: number | null;
  target_kind: "SYSTEM" | "MACHINE" | "EMPLOYEE";
  target_id: string | null;
  capability_key: string | null;
  task_class: string | null;
  budget_usd: number;
  data_class: string;
  payload_json: string;
  max_attempts: number;
  status: string;
  next_run_at: string | null;
  last_run_at: string | null;
  pause_reason: string | null;
  created_by: string;
  firm_scope: string;
  created_at: string;
}

/**
 * Next occurrence for a job, from its own schedule. Pure, so it is directly testable.
 *
 * Null for ON_REQUEST: there is no next time, and `next_run_at` stays NULL. The due query
 * excludes ON_REQUEST explicitly, because NULL otherwise reads as "due now" (see runDueJobs).
 */
export function computeNextRun(
  job: Pick<ScheduledJobRow, "schedule_kind" | "interval_minutes" | "daily_at_utc"> & {
    day_of_month?: number | null;
    day_of_week?: number | null;
    daily_at_tz?: string | null;
  },
  from: Date,
): string | null {
  if (job.schedule_kind === "ON_REQUEST") return null;
  if (job.schedule_kind === "INTERVAL") {
    const minutes = job.interval_minutes ?? 60;
    return new Date(from.getTime() + minutes * 60_000).toISOString();
  }
  const [hh, mm] = (job.daily_at_utc ?? "06:00").split(":").map((n) => Number(n));
  /*
   * A JOB PINNED TO A PERSON'S CLOCK IS COMPUTED ON THAT CLOCK (0193).
   *
   * The operator asked for the deck lane "once per day … maybe like after 11am". Her 11am is 16:00Z
   * from March to November and 17:00Z from November to March, so a job written as a UTC hour honours
   * her sentence for part of the year and silently drifts an hour off it for the rest. With a zone
   * stored, the offset is taken from the platform's timezone database at the instant in question and
   * the clocks changing is not an event this scheduler has to know about.
   *
   * A ZONE THE RUNTIME CANNOT RESOLVE FALLS BACK TO UTC RATHER THAN THROWING: one bad zone must not
   * take the whole tick down with it. `validate:deck-cadence` is what keeps a real row from being
   * written against a zone the runtime cannot read — a wrong hour discovered at build time instead
   * of an unread deck discovered by a partner.
   */
  const tz = job.daily_at_tz ?? null;
  if (tz && supportsTimeZone(tz)) {
    const shape =
      job.schedule_kind === "WEEKLY"
        ? ({ kind: "WEEKLY", dayOfWeek: job.day_of_week ?? 1 } as const)
        : job.schedule_kind === "MONTHLY"
          ? ({ kind: "MONTHLY", dayOfMonth: job.day_of_month ?? 1 } as const)
          : ({ kind: "DAILY" } as const);
    return nextInZone(tz, shape, hh ?? 6, mm ?? 0, from).toISOString();
  }
  if (job.schedule_kind === "WEEKLY") {
    // The next day_of_week at hh:mm — today if it is that day and the time has not passed. Not an
    // INTERVAL of 10080: an interval counts from whenever it last ran (a manual run would move
    // Monday to Thursday), and it cannot say "Monday" on the Work page.
    const day = Math.min(6, Math.max(0, job.day_of_week ?? 1));
    const next = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), hh ?? 0, mm ?? 0, 0, 0));
    next.setUTCDate(next.getUTCDate() + ((day - next.getUTCDay() + 7) % 7));
    if (next.getTime() <= from.getTime()) next.setUTCDate(next.getUTCDate() + 7);
    return next.toISOString();
  }
  if (job.schedule_kind === "MONTHLY") {
    // Day 1–28 only (the CHECK says so), so every month has the day and no clock skips a month.
    const day = Math.min(28, Math.max(1, job.day_of_month ?? 1));
    const next = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), day, hh ?? 0, mm ?? 0, 0, 0));
    if (next.getTime() <= from.getTime()) next.setUTCMonth(next.getUTCMonth() + 1, day);
    return next.toISOString();
  }
  const next = new Date(from.getTime());
  next.setUTCSeconds(0, 0);
  next.setUTCHours(hh ?? 6, mm ?? 0);
  if (next.getTime() <= from.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString();
}

/**
 * The idempotency key for a scheduled occurrence: job + the window it belongs to. Two triggers
 * inside the same window produce the same key, and the UNIQUE constraint refuses the second.
 * A MONTHLY job's window is the month, so a second cron tick in the same month replays rather
 * than re-running; a manual run mints its own key (runJob) and is never caught by this.
 */
/**
 * The ISO 8601 week a moment falls in, as `YYYY-Www` (weeks start Monday; week 1 holds the year's
 * first Thursday). A WEEKLY job's occurrence window: Monday 14:00 and the following Sunday share
 * it, and the next Monday starts a new one.
 */
export function isoWeekOf(at: Date): string {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  // Move to the Thursday of this week (Monday = 0); its year is the ISO year.
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);
  const isoYear = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / 86_400_000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

export function occurrenceKey(job: ScheduledJobRow, at: Date): string {
  if (job.schedule_kind === "DAILY_AT") return `${job.job_key}:${at.toISOString().slice(0, 10)}`;
  if (job.schedule_kind === "WEEKLY") return `${job.job_key}:${isoWeekOf(at)}`;
  if (job.schedule_kind === "MONTHLY") return `${job.job_key}:${at.toISOString().slice(0, 7)}`;
  // ON_REQUEST is never due on a tick; if one is ever driven as SCHEDULED, each moment is its own occurrence.
  if (job.schedule_kind === "ON_REQUEST") return `${job.job_key}:req:${at.toISOString()}`;
  // The work sweep can be made due early (sweepNow.ts), so its slot is the tick's own minute, not its five-minute window.
  const minutes = job.job_key === WORK_SWEEP_JOB ? 1 : job.interval_minutes ?? 60;
  const window = Math.floor(at.getTime() / (minutes * 60_000));
  return `${job.job_key}:w${window}`;
}

async function getJob(env: Env, keyOrId: string): Promise<ScheduledJobRow | null> {
  return env.WP_OS_DB.prepare("SELECT * FROM scheduled_job WHERE job_key = ?1 OR id = ?1").bind(keyOrId).first<ScheduledJobRow>();
}

interface RunOutcome {
  status: "SUCCEEDED" | "FAILED" | "REFUSED";
  summary: string;
  error?: string;
  aiRunId?: string;
  artifacts: Array<{ kind: string; ref_type?: string; ref_id?: string; note?: string }>;
  /** What this run owed and did (shared/work/owed.ts). Left out, the run reads as unproven, never as done. */
  work?: Work;
}

/**
 * Find an employee by whichever way the caller addressed them, and return the CANONICAL row.
 *
 * THE RULE (migration 0087): a reference to an employee is their id; a byline is their name. Stored
 * references are ids, so this resolver exists for the boundary — a human typing "Parker" into the
 * job form, or a row written before the rule existed. It accepts either and hands back the id, so
 * nothing downstream has to care which form arrived.
 *
 * THIS EXISTS BECAUSE OF A REAL REFUSAL. `scheduled_job.target_id` holds the roster NAME —
 * "Parker" — which is how the rest of the system addresses an AI employee: the actor carries
 * `aiEmployeeId: "Pierce"`, the jobs list resolves status with `statusByName.get(target_id)`, and
 * the job's own display name is "Monthly Room proposal (Parker)". The precondition check queried
 * `WHERE id = ?1` instead, so it looked for an employee whose id was "Parker", found nothing, and
 * refused the job twice a day with "target employee Parker does not exist" — about an employee who
 * exists, is ACTIVE, and whose id is `aie_parker`.
 *
 * That is the fourth bug of this exact family: two pieces of code disagreeing about what a column
 * holds, both sides typed `string`, so nothing could catch it but running it. Matching on either
 * form is the honest fix — the column's contents are a convention, not a constraint — and it makes
 * a job addressed by id work too rather than trading one half of the bug for the other.
 */
async function resolveEmployee(
  env: Env,
  ref: string,
): Promise<{ id: string; name: string; status: string } | null> {
  return await env.WP_OS_DB.prepare("SELECT id, name, status FROM ai_employee WHERE name = ?1 OR id = ?1")
    .bind(ref)
    .first<{ id: string; name: string; status: string }>();
}

/**
 * Governance preconditions, checked before any work and before any spend. A refusal here is a
 * recorded outcome, never an exception: the operator needs to see WHY a scheduled job did nothing.
 */
async function checkPreconditions(
  env: Env,
  job: ScheduledJobRow,
  /**
   * WHY THE TRIGGER AND THE ACTOR ARE ARGUMENTS NOW.
   *
   * PAUSED MEANS "NOT ON A TIMER", NOT "NOBODY MAY ASK". Every pause_reason this repo seeds says so
   * in as many words — `deck_rebuild`'s reads "Rebuilt when the records move or when a partner asks,
   * not on a timer. Run it from Work, or POST /api/jobs/deck_rebuild/run." Following that sentence
   * returned `REFUSED: job is PAUSED`, confirmed by hitting it directly on 9 Sep 2026. A refusal
   * message that instructs an operator to do something the system then refuses is worse than a bare
   * refusal: it costs a person their time proving the software wrong.
   *
   * So a MANUAL run asked for by a HUMAN passes the pause check, and nothing else does. A scheduled
   * tick is still refused — which is the entire meaning of the pause — and so is an employee or any
   * other non-human actor, because switching a paused duty back on is not a thing an AI employee may
   * arrange for itself. Every other precondition below still applies to the manual path unchanged:
   * an INACTIVE employee, a paused machine and a missing target all still refuse.
   */
  opts: { trigger: "SCHEDULED" | "MANUAL"; actorType: Actor["type"] },
): Promise<string | null> {
  const askedByHand = opts.trigger === "MANUAL" && opts.actorType === "HUMAN";
  // RETIRED is not paused: it is a job that will never run again, kept so its runs still resolve.
  if (job.status === "RETIRED") {
    return `job is RETIRED: ${job.pause_reason ?? "no reason recorded"}`;
  }
  if (job.status === "PAUSED" && !askedByHand) {
    return `job is PAUSED: ${job.pause_reason ?? "no reason recorded"}`;
  }

  if (job.target_kind === "EMPLOYEE") {
    const employee = await resolveEmployee(env, job.target_id!);
    if (!employee) return `target employee ${job.target_id} does not exist`;
    if (employee.status !== "ACTIVE") {
      // GAP-22 in one line: existing is not the same as running.
      return `employee ${employee.name} is ${employee.status}, not ACTIVE — a scheduled job may never activate an employee (D10)`;
    }
  }

  const machineId =
    job.target_kind === "MACHINE" ? Number(job.target_id) : null;
  if (machineId !== null) {
    const paused = await isMachinePaused(env, machineId);
    if (paused.paused) return `machine ${machineId} is PAUSED: ${paused.reason ?? "no reason recorded"}`;
  }
  return null;
}

/**
 * How much one tick may take on, given ten milliseconds of CPU.
 *
 * These are the numbers that turn a job which cannot finish into one that finishes across a few
 * ticks of the cron that already runs. They are deliberately small: the cost of being too
 * conservative is that a brief lands twenty minutes later, and the cost of being too ambitious is
 * that it never lands at all — which is the state this is fixing.
 */
// ONE THING PER TICK (15 Sep 2026). Two feeds parsed plus a partner's brief in one invocation
// measured 37 ms of CPU (wrangler tail: `exceededCpu`) against the Free plan's 10 ms, and the
// platform killed it every run for seventeen hours — no brief, no intelligence. A tick now either
// reads ONE source per tick. The brief is not this job's work any more (19 Sep 2026): it is
// built when a partner asks, by the tick itself — see `serveBriefOnTick`.
const SOURCES_PER_TICK = 1;

async function executeJobBody(env: Env, job: ScheduledJobRow, actor: Actor, runId: string, now: Date, trigger: "MANUAL" | "SCHEDULED" = "SCHEDULED"): Promise<RunOutcome> {
  const artifacts: RunOutcome["artifacts"] = [];

  /*
   * "scooter or I can tell them to stop reminders and they just stop" (the owner, 17 Dec 2026; Scooter on 15 Dec: "Feel
   * free to have access to it all but no reminders"). A chief whose reminders were stopped runs none of its scheduled
   * work that would write to its partner unasked: the daily session, its own recurring notes, Walker's monthly and
   * weekly Productions emails. Access stays, a partner's own ask still runs, and a person can still run a job by hand.
   *
   * THE ONE EXCEPTION (her words, 24 Dec 2026): Walker's daily check runs, because it writes to Wren and never to
   * Scooter (`replyToRequester` refuses its reply while his reminders are off). Everything else of his stays stopped.
   */
  if (trigger === "SCHEDULED" && job.target_kind === "EMPLOYEE" && job.target_id && job.job_key !== "walker_daily_wake") {
    const chief = ["aie_wren", "Wren"].includes(job.target_id) ? "aie_wren" : ["aie_walker", "Walker"].includes(job.target_id) ? "aie_walker" : null;
    if (chief) {
      const { remindersOff } = await import("./chiefReplies");
      if (await remindersOff(env, chief)) {
        return { status: "SUCCEEDED", summary: "Skipped: this chief's partner stopped its reminders and unasked notes. Its access is unchanged.", artifacts, work: { owed: 0, done: 0, off: true } };
      }
    }
  }

  // job_key is checked BEFORE kind. `kind` is a CHECK constraint that cannot be widened in D1:
  // SQLite cannot alter a CHECK in place, job_run holds foreign keys into scheduled_job, and
  // `PRAGMA foreign_keys=OFF` is a no-op inside the transaction D1 wraps a migration in — tried and
  // confirmed, not assumed. Dropping the CHECK would remove what stops a typo becoming a job that
  // silently never runs, so one documented special case is the better trade. See migration 0043.
  if (job.job_key === "weekly_mp_review") {
    /*
     * ARCHIVED, 18 Sep 2026. Owner: "we don't need it anymore." The row is RETIRED (migration 0198)
     * and `checkPreconditions` refuses it before this line on every trigger, so this branch is not
     * reachable from a tick. It is kept as a REFUSAL rather than deleted, because deleting it would
     * make a hand-edited row fall through to the INTELLIGENCE path below and run the sweep under
     * this key — and a job that generates something other than what its name says is worse than one
     * that says no. The generator itself (services/weeklyReview.ts) is still reachable by a human
     * from the page's own button, behind `weekly_review.manage`; nothing on a clock reaches it.
     */
    return {
      status: "REFUSED",
      summary:
        "The weekly review is archived (18 Sep 2026): the per-person Wednesday prep packet replaced it. " +
        "This job is RETIRED and never generates again; every review already written is kept.",
      artifacts,
    };
  }

  /*
   * The Wednesday prep packets and the deck discrepancy register.
   *
   * ON THE SAME DAILY SHAPE AS `weekly_mp_review` and deliberately EARLIER in the day than the
   * meeting: a packet that lands at 11:05 is a minute of the meeting rather than preparation for
   * it. The job is idempotent — `deliver()` keys on (source_type, source_id) and the source is the
   * meeting date plus the partner — so firing more than once a day updates the same packet.
   *
   * A FAILURE HERE IS A FAILED RUN. `runWednesdayPrep` collects per-packet failures rather than
   * throwing on the first, because one partner's packet failing should not cost the other theirs;
   * the run then reports FAILED so the health board sees it. A job that returns SUCCEEDED having
   * written nothing is the exact stage Rule 0 forbids.
   */
  if (job.job_key === "wednesday_prep") {
    const { runWednesdayPrep } = await import("./meetingPrep");
    const out = await runWednesdayPrep(env, actor, now);
    for (const p of out.packets) {
      artifacts.push({ kind: "MEETING_PREP", ref_type: "firm_user", ref_id: p.firmUserId });
    }
    const empties = out.packets.filter((p) => p.empty).length;
    return {
      status: out.failures.length > 0 ? "FAILED" : "SUCCEEDED",
      // An empty packet is named as empty in the summary too, so the run log carries the same
      // distinction the packet does.
      summary:
        `${out.packets.length} prep packet(s) for ${out.meetingDate}` +
        `${empties > 0 ? ` (${empties} with nothing completed, delivered and marked as such)` : ""}` +
        `${out.register ? `; discrepancy register: ${out.register.recorded} recorded, ${out.register.derived} newly noticed` : "; NO discrepancy register"}` +
        `${out.failures.length > 0 ? `. FAILED: ${out.failures.map((f) => `${f.what} — ${f.detail}`).join("; ")}` : ""}`,
      artifacts,
      work: { owed: out.packets.length + out.failures.length, done: out.packets.length },
    };
  }

  /*
   * The night-before meeting briefs (Phase B, migration 0200). Same DAILY_AT shape as
   * `wednesday_prep`, dispatched by job_key for the same reason. One brief per SCHEDULED meeting in
   * the next 36 hours that has none; a meeting whose brief could not be built is a CRITICAL
   * notification and a FAILED run. A window with no meetings is SUCCEEDED and says how many it
   * examined — the named stop, not the inert one.
   */
  if (job.job_key === "meeting_brief") {
    const { runMeetingBriefs } = await import("./meetingBrief");
    const out = await runMeetingBriefs(env, actor, now);
    for (const b of out.built) artifacts.push({ kind: "MEETING_PREP", ref_type: "meeting", ref_id: b.meetingId });
    const unwritten = out.built.filter((b) => !b.whyWritten).length;
    return {
      status: out.failures.length > 0 ? "FAILED" : "SUCCEEDED",
      summary:
        `${out.examined} meeting(s) in the next 36h examined; ${out.built.length} brief(s) built` +
        `${out.alreadyBriefed > 0 ? `, ${out.alreadyBriefed} already had one` : ""}` +
        `${unwritten > 0 ? ` (${unwritten} with no why-line — the brief says so)` : ""}` +
        `${out.failures.length > 0 ? `. FAILED: ${out.failures.map((f) => `"${f.title}" — ${f.detail}`).join("; ")}` : "."}`,
      artifacts,
      work: { owed: out.examined, done: out.built.length + out.alreadyBriefed },
    };
  }

  /*
   * Preston rebuilding the deck. Assignable rather than a command she has to run.
   *
   * ON REQUEST, and deliberately: a deck is rebuilt when the records move or when a partner asks,
   * not every fifteen minutes. Since 0169 the row is schedule_kind ON_REQUEST — never due on a
   * tick — and `POST /api/jobs/deck_rebuild/run` is the path an assignment takes.
   *
   * A RENDER IS A PROPOSAL. The version arrives PROPOSED and both partners are told; only a human
   * moves it to CURRENT, because this is the document the firm shows limited partners.
   */
  if (job.job_key === "deck_rebuild") {
    // A REBUILD IS A PREVIEW ROUND (26 Oct 2026), never a PDF: the open preview is refreshed, or a
    // new round starts, and the round's one email goes on the next diagnostics sweep.
    const { startOrUpdatePreview } = await import("./deckPreview");
    const out = await startOrUpdatePreview(env, { reason: "Rebuilt on request", changes: ["Rebuilt from the latest fund records on request"] });
    return {
      status: "SUCCEEDED",
      summary: out.created
        ? `Deck preview round ${out.preview.round_no} built; it is emailed to both partners on the next sweep${out.preview.hold ? " once released" : ""}`
        : `Deck preview round ${out.preview.round_no} was already open; refreshed from the latest records`,
      artifacts,
      work: { owed: 1, done: 1 },
    };
  }

  /*
   * Diagnostics, on the clock. Item 22.
   *
   * INTERVAL DECIDED: every tick, fifteen minutes. The checks are a handful of COUNT queries and
   * cost nothing, and what they catch — a dead binding, a job whose employee is switched off, a
   * provider with no credential — is exactly the class that sits unnoticed for days. There is no
   * argument for checking less often than the cheapest thing on the schedule.
   */
  if (job.job_key === WORK_SWEEP_JOB) {
    // The waiting cards, worked through the same path the button runs. See workSweep.ts for the
    // review that put this here: assignment did not cause work, and "in progress" meant nothing.
    // Every card the tick has time for (sweepTick), each through that same path.
    const { sweepTick } = await import("./workSweep");
    const out = await sweepTick(env, now);
    for (const card of out.cards) artifacts.push({ kind: "WORK_CARD", ref_type: "work_card", ref_id: card.id });
    return { status: out.status, summary: out.summary, artifacts, work: { owed: 1, done: out.status === "SUCCEEDED" ? 1 : 0 } };
  }
  if (job.job_key === "diagnostics_sweep") {
    const { runHealthEscalation } = await import("./healthEscalation");
    const out = await runHealthEscalation(env, now);
    // THE DECK FOLLOWS THE RECORDS AS A PREVIEW (26 Oct 2026): a records move updates the deck
    // preview — never a PDF — partners' replies are applied to it, and each round's one email is
    // sent. A failure here is said in the summary and never stops the health sweep it rides on.
    const { deckPreviewTick } = await import("./deckPreview");
    const deck = await deckPreviewTick(env).catch((err: unknown) => `deck preview failed: ${err instanceof Error ? err.message : String(err)}`);
    const { sendProcessNoteOnce } = await import("./deckPreview");
    const processNote = await sendProcessNoteOnce(env).catch((err: unknown) => `NAMED STOP [DECK_PROCESS_NOTE_NOT_SENT] ${err instanceof Error ? err.message : String(err)}`);
    const deckNote = [deck, processNote].filter(Boolean).map((n) => ` · ${n}`).join("");
    return {
      status: "SUCCEEDED",
      // A clean sweep is a success worth recording quietly, not an alert. The interesting line is
      // the one that names what was escalated.
      summary:
        out.escalated.length > 0 || out.recovered.length > 0
          ? `${out.checked} checked · ${out.down} down · escalated ${out.escalated.join(", ") || "none"}${out.recovered.length ? ` · recovered ${out.recovered.join(", ")}` : ""}${deckNote}`
          : `${out.checked} checked · ${out.down} down · nothing new${deckNote}`,
      artifacts,
      work: { owed: out.checked, done: out.checked },
    };
  }

  /*
   * THE STOWED-CARD PURGE (Addendum 10, 22 Sep 2026). A banter card the intake classifier caught —
   * `work_card.auto_resolution = 'NO_ACTION_NEEDED'` — carries near-zero lasting value once nobody
   * has disputed the classification, unlike real finished work, which is kept forever. Daily, so a
   * card never sits stale for more than a day past its 30-day mark. See noActionPurge.ts for which
   * cards qualify, why the rows go in one batch, and why event_record is never touched. A card kept
   * whole or a blob the bucket refused fails the run, so a person sees it.
   */
  if (job.job_key === "no_action_card_purge") {
    const { purgeNoActionCards } = await import("./noActionPurge");
    const out = await purgeNoActionCards(env, now);
    const failed = out.kept.length > 0 || out.blobFailures.length > 0;
    return {
      status: failed ? "FAILED" : "SUCCEEDED",
      summary:
        `${out.examined} stowed card(s) untouched for 30 days examined; ${out.purged.length} purged` +
        `${out.spared.length > 0 ? `; ${out.spared.length} spared (another card reads its stored email)` : ""}` +
        `${out.kept.length > 0 ? `. KEPT ${out.kept.length} card(s): ${out.kept.map((k) => `${k.cardId} — ${k.detail}`).join("; ")}` : ""}` +
        `${out.blobFailures.length > 0 ? `. FAILED to delete ${out.blobFailures.length} stored blob(s): ${out.blobFailures.map((f) => `${f.r2Key} — ${f.detail}`).join("; ")}` : ""}`,
      artifacts,
      work: { owed: out.examined - out.spared.length, done: out.purged.length },
    };
  }

  /*
   * Wyatt reading the decks that arrived. Lazily imported like every other job body so the module
   * is not pulled into an invocation that will never run it.
   *
   * ON A JOB RATHER THAN ON ARRIVAL because reading a deck is a model call, and the email handler
   * has 10ms of CPU. The bytes were stored when the mail landed — nearly free — and this reads them
   * with its own budget. Store now, read later.
   */
  /*
   * THE COMMUNITY LOADS ON A TICK, because until now nothing loaded it at all.
   *
   * Every part of the Network OS pull was built — adapter, client, cursor, receipts, conflicts, and
   * a Community page with a progress bar reading "Reading your community from Network OS". No job
   * ever ran it. The single pull on record was triggered by hand to prove the connection worked.
   */
  if (job.job_key === "network_sync") {
    const { runNetworkSync } = await import("./networkAdapter");
    const out = await runNetworkSync(env);
    /*
     * A FAILED SYNC IS A FAILED RUN, and this returned SUCCEEDED unconditionally.
     *
     * `runNetworkSync` catches its own errors and returns them as `detail` — which is right, because
     * a sync that cannot reach Network OS must not kill the tick and take the other jobs with it.
     * But this then reported SUCCEEDED with the error sitting in the summary line, so every run for
     * two hours read as a success while the CHECK constraint below rejected the cursor write and the
     * community sat at 250. Nothing anywhere said otherwise.
     *
     * I wrote this dispatch, in this session, immediately after removing the same defect from four
     * other places. It is the easiest mistake in this codebase to make.
     */
    return {
      status: out.ok ? "SUCCEEDED" : "FAILED",
      // The detail is carried whether or not anything was applied: "nobody new" and "could not
      // reach Network OS" are opposite facts and a bare count says neither.
      summary: `${out.resource}: ${out.detail}`,
      artifacts,
      work: { owed: 1, done: out.ok ? 1 : 0 },
    };
  }

  if (job.job_key === "deck_reading") {
    const { runDeckReading } = await import("./deckQueue");
    const out = await runDeckReading(env);
    /*
     * AN EMPTY LANE IS SAID OUT LOUD, WITH ITS AGE.
     *
     * This reported the bare words "no decks waiting" 310 times in the seven days to 9 Sep 2026,
     * over a queue that has had no arrival since 23 August. Two green facts — "I read everything"
     * and "nothing has come in for a fortnight" — wearing one sentence. The operator discovered it
     * by asking Wyatt to start, which is the only way an inert lane CAN be discovered when its
     * status line looks like health.
     *
     * The health board carries the judgement (`deck_intake`); this makes the run log stop lying by
     * omission, because a run log that reads identically on day one and day sixteen is a log nobody
     * can learn anything from.
     */
    const quiet = await env.WP_OS_DB.prepare(
      "SELECT MAX(created_at) AS last FROM pending_deck",
    ).first<{ last: string | null }>().catch(() => null);
    const daysQuiet = quiet?.last
      ? Math.floor((now.getTime() - new Date(quiet.last).getTime()) / 86_400_000)
      : null;
    const emptyDetail =
      daysQuiet === null
        ? "no decks waiting — and none has ever arrived"
        : `no decks waiting — nothing has arrived for ${daysQuiet} day${daysQuiet === 1 ? "" : "s"}`;
    return {
      status: "SUCCEEDED",
      // A deck that could not be read is reported, never swallowed: "the deck said nothing about
      // revenue" and "nobody read the deck" look identical on a company card unless one is said.
      summary:
        out.skipped === -1
          ? "no document store is configured, so no deck can be read"
          : out.read === 0 && out.failed === 0 && out.skipped === 0 && out.retrying === 0
            ? emptyDetail
            // A deck waiting on a company nobody has opened yet is SAID. Reporting "no decks
            // waiting" while decks wait is a status line that is true of the query and false about
            // the firm.
            : `${out.read} read${out.failed ? ` · ${out.failed} could not be read` : ""}${out.retrying ? ` · ${out.retrying} not read yet, tried again on the next run` : ""}${out.skipped ? ` · ${out.skipped} waiting for a company to be opened` : ""}${out.deferred ? ` · ${out.deferred} left for the next run` : ""}`,
      artifacts,
      work: {
        owed: out.skipped === -1 ? OWED_UNREAD : out.read + out.failed + out.retrying,
        done: out.read,
        // Only when everything left over is waiting for a retry is there a restart to name; this lane is daily.
        ...(out.retrying > 0 && out.failed === 0
          ? { waitUntil: new Date(now.getTime() + 25 * 3_600_000).toISOString(), waitFor: "the next daily deck run" }
          : {}),
      },
    };
  }

  /*
   * Phase Meet (18 Sep 2026). Two INTERVAL jobs, neither runs a model.
   *
   * `calendar_sync` reads the firm calendar and keeps one meeting per event with a Meet link. A
   * door that fails is a FAILED run with the door named — "via iCal" in the summary is the fallback
   * being visible rather than silent.
   *
   * `meet_ingest` hears about ended conferences (Pub/Sub pulled, then polled) and reads each once:
   * participants, speaker-attributed transcript, recording pointer, through the governed import.
   * A tick with nothing to read says what it heard, because a run log that reads "nothing" on the
   * day the subscription silently expired is the failure this repo keeps finding.
   */
  if (job.job_key === "calendar_sync") {
    const { runCalendarSync } = await import("./calendarSync");
    const results = await runCalendarSync(env, { now });
    for (const r of results) artifacts.push({ kind: "CALENDAR_SYNC", ref_type: "google_calendar_sync", ref_id: r.calendarKey, note: r.detail });
    return {
      status: results.every((r) => r.ok) ? "SUCCEEDED" : "FAILED",
      summary: results.map((r) => `${r.calendarKey}${r.via ? ` (${r.via})` : ""}: ${r.detail}`).join(" · "),
      artifacts,
      work: { owed: results.length, done: results.filter((r) => r.ok).length },
    };
  }
  if (job.job_key === "meet_ingest") {
    const { runMeetIngest } = await import("./meetIngest");
    const out = await runMeetIngest(env, { now });
    for (const r of out.read) artifacts.push({ kind: "MEET_CONFERENCE", ref_type: "meet_event_inbox", ref_id: r.conference_record, note: `${r.state}: ${r.detail}` });
    return { status: out.ok ? "SUCCEEDED" : "FAILED", summary: out.summary, artifacts, work: { owed: out.read.length, done: out.ok ? out.read.length : 0 } };
  }

  if (job.job_key === "productions_intro_note") {
    const { runIntroNote } = await import("./productions");
    const out = await runIntroNote(env);
    return { status: out.status, summary: out.summary, artifacts, work: { owed: 1, done: out.status === "SUCCEEDED" ? 1 : 0 } };
  }

  /*
   * Parker's Rooms. ONE CHEAP THING per run, and since 0194 that run is HOURLY: it mints the
   * month's packets on the 1st of the month prior, and catches a draft the request path failed to
   * open a card for. The employee sweep runs the chain a stage per tick; no model runs here.
   *
   * THE JOB'S OWN ZONE GOES IN. "The 1st of the month prior" is a local-time boundary, and
   * `scheduled_job.daily_at_tz` — the column 0193 added for the deck lane — is where this job
   * records the clock it is written against. Read from the row rather than hardcoded, so moving
   * the firm's clock is an UPDATE rather than a deploy. Null keeps the UTC reading exactly.
   *
   * schedule_kind has no MONTHLY value and adding one would mean rebuilding scheduled_job's CHECK;
   * a month check in SQL costs one query.
   */
  if (job.job_key === "monthly_room_proposal") {
    const { runMonthlyRoomProposal } = await import("./roomPacket");
    const out = await runMonthlyRoomProposal(env, actor, now.toISOString(), job.daily_at_tz);
    if (out.packetId) {
      artifacts.push({ kind: "ROOM_PACKET", ref_type: "room_packet", ref_id: out.packetId });
    }
    return {
      // A BACKSTOP CATCH IS A FAILED RUN, and that is the point of it.
      //
      // The card gets opened either way — the work is never held hostage to the reporting. But a
      // run that says SUCCEEDED while quietly repairing a defect in the request path is how a
      // broken door stays broken for a month: the summary scrolls past, the graph stays green, and
      // nobody learns that asking for a Room stopped opening a card. Rule 0 in reverse — a stage
      // that had to clean up after another stage may not report the clean-up as its own success.
      status: out.backstopCaught ? "FAILED" : "SUCCEEDED",
      // A skipped month is a success, not a no-op worth alerting on — the shelf is already stocked.
      summary: out.generated ? `Rooms: ${out.detail}` : out.detail,
      artifacts,
      work: { owed: out.generated || out.backstopCaught ? 1 : 0, done: out.generated && !out.backstopCaught ? 1 : 0 },
    };
  }

  /*
   * Walker's monthly duty for West Peek Productions — Scooter's own agency, not the fund. The job
   * opens the month's card; the employee sweep does the work (search, verify, email Scooter) so
   * this tick does one cheap thing. Opening a card that is already open is still a success: the
   * card is month-unique by title, so "Run it now" twice in a month opens nothing the second time.
   * MONTHLY since 0169; the two folded keys are RETIRED and dispatch here only if run by hand.
   */
  if (job.job_key === "productions_monthly" || job.job_key === "productions_customer_ideas" || job.job_key === "productions_press_pitches") {
    const { openProductionsCard } = await import("./productions");
    const out = await openProductionsCard(env, job.job_key, now, job.firm_scope);
    artifacts.push({ kind: "WORK_CARD", ref_type: "work_card", ref_id: out.cardId });
    return {
      status: "SUCCEEDED",
      summary: out.opened
        ? `Opened "${out.title}" on Walker's desk; the employee sweep works it within minutes and emails Scooter.`
        : `This month's card is already open or done: "${out.title}".`,
      artifacts,
      work: { owed: 1, done: 1 },
    };
  }

  /*
   * Walker's WEEKLY hire search for West Peek Productions (16 Sep 2026): the agency wants a senior
   * experiential producer, freelance, to bring in brand deals. Same shape as the monthly note: the
   * job opens the week's card, the sweep does the search, the checks, the judgement, the
   * deliverable and the one email. The card is week-unique by title.
   */
  if (job.job_key === "productions_hire_search") {
    const { openHireSearchCard } = await import("./productionsHire");
    const out = await openHireSearchCard(env, now, job.firm_scope);
    artifacts.push({ kind: "WORK_CARD", ref_type: "work_card", ref_id: out.cardId });
    return {
      status: "SUCCEEDED",
      summary: out.opened
        ? `Opened "${out.title}" on Walker's desk; the employee sweep works it within minutes and emails Scooter.`
        : `This week's card is already open or done: "${out.title}".`,
      artifacts,
      work: { owed: 1, done: 1 },
    };
  }

  /*
   * Wren's weekly learn (0339, 16 Dec 2026): a deterministic read of the last seven days, at most six lines, as
   * the run's summary. No model, no card, no email: Monday's session email to Sequoia carries the lines.
   */
  /*
   * The end-of-day note of replies the chiefs sent from their partners' mailboxes (0340, 17 Dec 2026). No model, no
   * card; an email only to a partner whose chief sent or failed to send something that day.
   */
  if (job.job_key === "chief_sent_today") {
    const { sendTodaysSentNotes } = await import("./chiefReplies");
    const notes = await sendTodaysSentNotes(env, now);
    return { status: "SUCCEEDED", summary: notes.lines.join("\n"), artifacts, work: { owed: notes.due, done: notes.emailed } };
  }

  if (job.job_key === "injection_canary") {
    const { runInjectionCanary } = await import("./injectionCanary");
    const out = await runInjectionCanary(env, now);
    return { status: out.passed ? "SUCCEEDED" : "FAILED", summary: out.summary, artifacts, work: { owed: 1, done: out.passed ? 1 : 0 } };
  }

  if (job.job_key === "wren_weekly_learn") {
    const { readWeeklyLearn, describeWeeklyLearn } = await import("./weeklyLearn");
    const lines = describeWeeklyLearn(await readWeeklyLearn(env, now, job.firm_scope));
    const unread = lines.filter((l) => /: not read \(/.test(l)).length;
    const work = { owed: 3, done: 3 - unread };
    if (unread === 3) return { status: "FAILED", summary: lines.join("\n"), artifacts, work };
    return { status: "SUCCEEDED", summary: lines.join("\n"), artifacts, work };
  }

  /*
   * Preston's weekly first-close readiness (0287, 31 Oct 2026). Same shape as Walker's duties: the
   * job reads the fund records and opens the week's card; the employee sweep does the writing.
   */
  if (job.job_key === "fund_first_close_readiness") {
    const { openFirstCloseCard } = await import("./fundFirstClose");
    const out = await openFirstCloseCard(env, now, job.firm_scope);
    artifacts.push({ kind: "WORK_CARD", ref_type: "work_card", ref_id: out.cardId });
    return {
      status: "SUCCEEDED",
      summary: out.opened
        ? `Opened "${out.title}" on Preston's desk; the employee sweep works it within minutes.`
        : `This week's card is already open or done: "${out.title}".`,
      artifacts,
      work: { owed: 1, done: 1 },
    };
  }

  /*
   * THE LEARNING CLUB (0259, owner-approved 22 Oct 2026). Three openers and one daily pass; the
   * employee sweep works each card (services/learningClub.ts). A month with nothing to open is a
   * SUCCEEDED run that says why — the named stop, never an inert green.
   */
  if (job.job_key === "tlc_topics" || job.job_key === "tlc_brand_batch" || job.job_key === "tlc_trend_story") {
    const tlc = await import("./learningClub");
    const open = job.job_key === "tlc_topics" ? tlc.openTopicsCard : job.job_key === "tlc_brand_batch" ? tlc.openBrandBatchCard : tlc.openTrendStoryCard;
    const out = await open(env, now, job.firm_scope);
    if (out.cardId) artifacts.push({ kind: "WORK_CARD", ref_type: "work_card", ref_id: out.cardId });
    return { status: "SUCCEEDED", summary: `The Learning Club: ${out.detail}.`, artifacts, work: { owed: out.cardId ? 1 : 0, done: out.cardId ? 1 : 0 } };
  }
  if (job.job_key === "tlc_drip") {
    const { runDripPass, claimDripPass } = await import("./learningClub");
    // One pass at a time; a pass killed at the platform's limit is closed here, not left RUNNING for 30 minutes.
    const claim = await claimDripPass(env, job.id, runId);
    if (!claim.ok) return { status: "SUCCEEDED", summary: `The Learning Club drip: ${claim.why}.`, artifacts, work: { owed: 1, done: 0, waitUntil: new Date(now.getTime() + 24 * 3_600_000).toISOString(), waitFor: "the drip pass already running" } };
    const out = await runDripPass(env, now, job.firm_scope);
    const d = out.drip;
    return {
      // A due email that ended the pass with no record is not a clean run (Rule 0): the run fails and names the deals.
      status: d.unaccounted?.length ? "FAILED" : "SUCCEEDED",
      summary:
        `The Learning Club drip: ${out.batch ? `first batch — ${out.batch}; ` : ""}${d.due} due, ${d.sent} sent, ${d.awaitingApproval} awaiting approval, ${d.held} HELD` +
        `${d.unaccounted?.length ? `; NAMED STOP [DRIP_DUE_UNACCOUNTED] ${d.unaccounted.length} due email(s) ended the pass with no draft, no HELD row and no named wait: ${d.unaccounted.join(", ")}` : ""}` +
        `${d.followUpsQueued ? `, ${d.followUpsQueued} follow-up(s) queued` : ""}` +
        `${d.sequenceEnded?.length ? `; past day 14, never sent (HELD): ${d.sequenceEnded.join(", ")}` : ""}` +
        `${d.heldForName?.length ? `; held, nobody named: ${d.heldForName.join(", ")}` : ""}${d.nameWaiting?.length ? `; ${d.nameWaiting.length} waiting for their contact's name to be checked` : ""}${out.prospects.needsName.length ? `; ${out.prospects.needsName.length} listed brand(s) wait for a named person` : ""}` +
        `${d.noTopic?.length ? `; ${d.noTopic.length} waiting for their club's topic` : ""}` +
        `${d.ownerWrites?.length ? `; ${d.ownerWrites.length} first email(s) left to her (she contacted the brand)` : ""}` +
        `${d.heldForCategory?.length ? `, ${d.heldForCategory.length} waiting for their category: ${d.heldForCategory.join(", ")}` : ""}` +
        `${out.prospects.promoted.length ? `; ${out.prospects.promoted.length} new from Parker's list: ${out.prospects.promoted.join(", ")}` : ""}` +
        `${out.prospects.dropped.length ? `; ${out.prospects.dropped.length} listed brand(s) left out` : ""}` +
        `${d.goalStopped?.length ? `; goal reached, outreach stopped: ${d.goalStopped.join(", ")}` : ""}` +
        `${d.addressRefused?.length ? `; address failed NeverBounce: ${d.addressRefused.join(", ")}` : ""}` +
        `${d.followUpsOff?.length ? `; follow-ups are off, not written: ${d.followUpsOff.join(", ")}` : ""}` +
        `${d.threadHeld?.length ? `; NAMED STOP [TLC_BRAND_THREAD_NOT_FOUND] follow-up not sent, no conversation to reply on in her mailbox: ${d.threadHeld.join(", ")}` : ""}` +
        `${d.addressWaiting ? `; ${d.addressWaiting} first email(s) waiting for NeverBounce` : ""}` +
        `${d.ruleHeld?.length ? `; held by the club's stage, the pilot rule or a shared inbox: ${d.ruleHeld.join(", ")}` : ""}` +
        `${d.capWaiting?.length ? `; ${d.capWaiting.length} first email(s) waiting for a slot (ten brands in play per club): ${d.capWaiting.join(", ")}` : ""}` +
        `${d.leftForNextPass?.length ? `; ${d.leftForNextPass.length} left for the next pass (time budget): ${d.leftForNextPass.join(", ")}` : ""}` +
        `${d.gate.open ? "" : ` (nothing can go: ${d.gate.reasons.join("; ")})`}; notice: ${out.notice}${d.replies ? `; ${d.replies}` : ""}` +
        `${claim.released ? `; closed ${claim.released} earlier pass(es) killed at the 15-minute limit` : ""}.`,
      artifacts,
      work: d.work,
    };
  }
  if (job.job_key === "tlc_daily") {
    const { runTlcDaily } = await import("./learningClub");
    const out = await runTlcDaily(env, now, job.firm_scope);
    return {
      status: out.failures.length ? "FAILED" : "SUCCEEDED",
      summary:
        `The Learning Club: ${out.bookingPacksOpened.length} booking pack card(s) opened, ${out.swapFlagged.length} topic(s) flagged for swap, ` +
        `${out.goChecks.length} go-ahead check(s) (${out.goChecks.map((g) => `${g.month} ${g.checkpoint}d ${g.verdict}`).join(", ") || "none due"}); ` +
        `brand email goes on the drip pass only` +
        `${out.failures.length ? `. FAILED: ${out.failures.join("; ")}` : "."}`,
      artifacts,
      work: { owed: out.bookingPacksOpened.length + out.swapFlagged.length + out.goChecks.length + out.failures.length, done: out.bookingPacksOpened.length + out.swapFlagged.length + out.goChecks.length },
    };
  }

  if (job.kind === "INTELLIGENCE") {
    /*
     * THIS JOB READS SOURCES AND NOTHING ELSE (19 Sep 2026). The morning brief used to ride inside
     * it — one stage per fifteen-minute run — so a brief took half an hour, a button press waited
     * for the next quarter-hour, and on the mornings it failed this job's history read "10
     * duplicate". The brief is now served by the tick itself, every minute, in
     * `dailyIntelligence.serveBrief` (see `runDueJobs`). `validate:brief-lands` fails if a brief
     * call ever comes back into this branch.
     */
    /*
     * A BOUNDED SWEEP, because this tick has ten milliseconds of CPU.
     *
     * Parsing a feed is the most CPU-expensive thing this codebase does, and sweeping every source
     * in one invocation is what killed the scheduled brief before it ever reached the brief. Two
     * sources per tick, least recently checked first, rotates through all of them on the existing
     * fifteen-minute cron without any tick doing enough work to be killed.
     *
     * Kept out of the argument list deliberately: `tests/feed-client.test.ts` proves every call
     * site injects `feedFetch` by scanning a window from `await runIntelligence(`, and a comment
     * inside the arguments pushes the deps object out of it.
     */
    const result = await runIntelligence(
      env,
      actor,
      { idempotencyKey: `job:${runId}`, triggerKind: "SCHEDULED", maxSources: SOURCES_PER_TICK },
      {
        now,
        // The SECOND call site. P29 wired the feed client into the manual sweep only, so a
        // SCHEDULED sweep silently kept the old behaviour and reported every HTTP_FEED source as
        // "no outbound feed client is configured" — which read like an egress policy, not a bug.
        // Both entry points must inject the same client or the two paths disagree.
        feedFetch: (source) =>
          fetchFeed({ source_key: source.source_key, url: source.url, category: source.category }),
      },
    );
    artifacts.push({ kind: "INTELLIGENCE_RUN", ref_type: "intelligence_run", ref_id: result.run.id });
    for (const item of result.items.slice(0, 20)) {
      artifacts.push({ kind: "INTELLIGENCE_ITEM", ref_type: "intelligence_item", ref_id: item.id, note: item.title });
    }
    const briefingNote = "";
    return {
      status: result.run.status === "FAILED" ? "FAILED" : "SUCCEEDED",
      summary: `${result.run.status}: ${result.run.items_kept} item(s) kept, ${result.run.items_duplicate} duplicate, ${result.run.sources_failed} source failure(s).${briefingNote}`,
      error: result.run.failure_reason ?? undefined,
      artifacts,
      work: { owed: result.run.sources_attempted, done: result.run.sources_attempted - result.run.sources_failed },
    };
  }

  if (job.kind === "PORTFOLIO_EVALUATION") {
    const companies = (
      await env.WP_OS_DB.prepare("SELECT DISTINCT company_id FROM portfolio_metric_snapshot").all<{ company_id: string }>()
    ).results ?? [];
    let alerts = 0;
    for (const c of companies) {
      const result = await evaluateCompanyAlerts(env, actor, c.company_id, now);
      alerts += result.length;
      for (const r of result.slice(0, 10)) {
        artifacts.push({
          kind: "PORTFOLIO_ALERT",
          ref_type: "portfolio_alert",
          ref_id: r.alert.id,
          note: `${r.alert.severity} ${r.alert.alert_type} (${r.disposition})`,
        });
      }
    }
    return {
      status: "SUCCEEDED",
      summary: `evaluated ${companies.length} portfolio company/companies; ${alerts} alert row(s) touched`,
      artifacts,
      work: { owed: companies.length, done: companies.length },
    };
  }

  // EMPLOYEE_TASK: the employee does governed work through run_ai, with the job's own budget,
  // data class, capability, and task class applied.
  let payload: { prompt?: string; session?: string; words?: string } = {};
  try {
    payload = JSON.parse(job.payload_json) ?? {};
  } catch {
    payload = {};
  }
  // Resolved here rather than read from the row, so attribution is the canonical id whichever
  // form the column happens to carry. Preconditions already proved the employee exists and is on.
  const employeeId =
    job.target_kind === "EMPLOYEE" && job.target_id
      ? (await resolveEmployee(env, job.target_id))?.id ?? job.target_id
      : null;

  if (payload.session === "DAILY_WAKE" && employeeId) {
    const { openChiefTurn } = await import("./partnerSession");
    const { sweepIdentity } = await import("./workSweep");
    let request = "Start your day. Work from your mandate, your partner’s standing direction and what you can verify this run. Leave a short note with what moved and what needs attention.";
    // The chiefs' morning turn carries the supervision list: what did not do the work it owed (23 Dec 2026).
    let supervision: Awaited<ReturnType<typeof prepareSupervision>> | null = null;
    if (employeeId === "aie_wren" || employeeId === "aie_walker") {
      try {
        supervision = await prepareSupervision(env, employeeId, job.firm_scope, now);
        request = `${request}\n\n${supervision.text}`;
      } catch (err) {
        console.error("supervision list not built", err instanceof Error ? err.message : String(err));
        request = `${request}\n\nCOULD NOT CHECK: today's supervision list could not be built (NAMED STOP [SUPERVISION_UNREAD]). Nothing is proven; find why first.`;
      }
    }
    // The daily watch (24 Dec 2026): sponsor sending and its alarm, paused jobs, whether Walker ran, the plan review.
    let watch: Awaited<ReturnType<typeof prepareChiefWatch>> | null = null;
    if (employeeId === "aie_wren" || employeeId === "aie_walker") {
      try {
        watch = await prepareChiefWatch(env, employeeId, job.firm_scope, now);
        request = `${request}\n\n${watch.text}`;
      } catch (err) {
        console.error("daily watch not built", err instanceof Error ? err.message : String(err));
        request = `${request}\n\nCOULD NOT CHECK: today's daily watch could not be built (NAMED STOP [WATCH_UNREAD]). Nothing is proven; find why first.`;
      }
    }
    // A PAUSE NEVER SITS UNNOTICED (24 Dec 2026): held brand email is in the chiefs' morning note until approved.
    if (employeeId === "aie_wren" || employeeId === "aie_walker") {
      const { sendPauseLine } = await import("./tlcSendPause");
      const paused = await sendPauseLine(env, now).catch(() => "COULD NOT CHECK whether brand emails are paused for approval.");
      if (paused) request = `${request}\n\nSAY THIS FIRST IN YOUR NOTE, in these words: ${paused}`;
    }
    // A daily session that stopped is picked up by the next one, never left for the owner to clear (27 Dec 2026), and
    // the open partner requests on it are carried here word for word (dailySessions.ts closes it once this one is done).
    const { earlierDailySessions } = await import("./dailySessions");
    const earlier = await earlierDailySessions(env, employeeId, job.firm_scope).catch((err: unknown) => {
      console.error("earlier daily sessions not read", err instanceof Error ? err.message : String(err));
      return "COULD NOT CHECK whether your earlier daily sessions finished (NAMED STOP [EARLIER_SESSIONS_UNREAD]). Nothing is proven; find why first.";
    });
    if (earlier) request = `${request}\n\n${earlier}`;
    const cardId = await openChiefTurn(env, sweepIdentity(job.firm_scope), employeeId, "SCHEDULE", request, job.firm_scope);
    await supervision?.filed(cardId);
    await watch?.filed();
    return { status: "SUCCEEDED", summary: "Filed the daily session for the work sweep.", artifacts: [{ kind: "WORK_CARD", ref_type: "work_card", ref_id: cardId }], work: { owed: 1, done: 1 } };
  }
  // A CHIEF'S OWN RECURRING WORK (chiefWork.ts): her words, run as an ordinary session for her partner.
  if (payload.session === "OWN" && employeeId && typeof payload.words === "string" && payload.words.trim()) {
    const { openChiefTurn } = await import("./partnerSession");
    const { sweepIdentity } = await import("./workSweep");
    const request = `Your own recurring work, set up at your partner's direction:\n"""\n${payload.words.trim()}\n"""`;
    const { closeOwnCheckCopies, continueOwnCheck } = await import("./dailySessions");
    const open = await continueOwnCheck(env, employeeId, request, job.firm_scope, now);
    const cardId = open?.id ?? await openChiefTurn(env, sweepIdentity(job.firm_scope), employeeId, "SCHEDULE", request, job.firm_scope, payload.words);
    const closed = await closeOwnCheckCopies(env, cardId, now);
    return { status: "SUCCEEDED", summary: `${open ? (open.due ? "Carried on the chief's own recurring session on its open card." : "A session is already working on the chief's own recurring card, so it was left alone.") : "Filed the chief's own recurring session."}${closed.length ? ` Closed ${closed.length} older ${closed.length === 1 ? "copy" : "copies"} of it.` : ""}`, artifacts: [{ kind: "WORK_CARD", ref_type: "work_card", ref_id: cardId }], work: { owed: 1, done: 1 } };
  }

  const { run } = await runAi(env, {
    purpose: `scheduled job ${job.job_key}: ${job.name}`,
    /*
     * THE CANONICAL ID, resolved, never the raw column. This passed `target_id` straight through,
     * so a scheduled job that succeeded would have written "Parker" into `ai_run.ai_employee_id`
     * where every other writer puts "aie_parker" — splitting one employee's spend across two keys
     * on the cost centre. It had never shown up because the job had never once succeeded.
     */
    actor: { type: "AI", aiEmployeeId: employeeId ?? undefined, roles: [], firmScopes: [job.firm_scope] },
    inputs: [payload.prompt ?? job.name],
    sensitivity: (job.data_class as never) ?? "INTERNAL",
    capabilityRequirement: job.capability_key ?? undefined,
    aiEmployeeId: employeeId ?? undefined,
    budgetContext: { judgement: true, expectedOutputTokens: 512 },
    routing: {
      taskClass: job.task_class ?? undefined,
      machineId: job.target_kind === "MACHINE" ? Number(job.target_id) : undefined,
      category: "PROACTIVE",
    },
  });
  artifacts.push({ kind: "AI_RUN", ref_type: "ai_run", ref_id: run.id, note: run.status });
  return {
    status: run.status === "COMPLETED" ? "SUCCEEDED" : "FAILED",
    summary: `governed run ${run.status}${run.model ? ` on ${run.model}` : ""}`,
    error: run.failure_reason ?? undefined,
    work: { owed: 1, done: run.status === "COMPLETED" ? 1 : 0 },
    aiRunId: run.id,
    artifacts,
  };
}

export interface RunJobResult {
  run: Record<string, unknown>;
  replayed: boolean;
}

/**
 * Run one occurrence. Idempotent by (job, window) for scheduled triggers; a manual run always
 * gets its own key so an operator can deliberately re-run.
 */
export async function runJob(
  env: Env,
  actor: Actor,
  jobKeyOrId: string,
  opts: { trigger: "SCHEDULED" | "MANUAL"; now?: Date; idempotencyKey?: string } ,
): Promise<RunJobResult> {
  if (await operatingStopped(env)) throw new JobError(409, "operations_paused", "The owner paused West Peek OS agents.");
  const job = await getJob(env, jobKeyOrId);
  if (!job) throw new JobError(404, "not_found");
  const authz = await authorize(env, actor, "job_run.execute", { objectType: "scheduled_job", objectId: job.id });
  if (authz.decision !== "ALLOW") throw new JobError(403, "forbidden", authz.reason);

  const now = opts.now ?? new Date();
  const key =
    opts.idempotencyKey ??
    (opts.trigger === "SCHEDULED" ? occurrenceKey(job, now) : `${job.job_key}:manual:${crypto.randomUUID()}`);

  /*
   * A REPLAY IS A FINISHED OCCURRENCE, NOT ANY OCCURRENCE.
   *
   * `occurrenceKey` for a DAILY_AT job is `job_key:YYYY-MM-DD`, and this used to return `replayed`
   * for a row with that key whatever its status. So the first failure of the day claimed the key
   * and every later tick answered "already ran" — which made the max_attempts and DEAD_LETTER
   * machinery below unreachable code for every daily job in the firm. The morning brief failed at
   * 06:00 and was never retried, not because retrying was refused but because nothing asked.
   *
   * A run that SUCCEEDED or was REFUSED is genuinely done and must not repeat. One that FAILED or
   * was abandoned should be retried, up to max_attempts. The sweeper does not help here: a swept
   * row is FAILED and still holds the key.
   */
  const existing = await env.WP_OS_DB.prepare(
    "SELECT * FROM job_run WHERE idempotency_key = ?1 ORDER BY started_at DESC LIMIT 1",
  )
    .bind(key)
    .first<Record<string, unknown>>();
  if (existing && (existing.status === "SUCCEEDED" || existing.status === "REFUSED")) {
    /*
     * A REPLAY STILL MOVES THE CLOCK. Production, 15 Sep 2026, 20:17–20:29 UTC: two DAILY_AT jobs
     * that had already SUCCEEDED that day had their `next_run_at` put back to "now". Every tick
     * took the most overdue job — one of those two — found the finished occurrence, answered
     * "already ran", and returned without touching `next_run_at`. So the same job was the most
     * overdue job on the next tick too, and with one job per tick nothing else in the firm ran:
     * no employee sweep, no brief, no sources, for as long as it would have stayed that way.
     *
     * A finished occurrence that is still marked due is a schedule that is wrong, and the job that
     * knows it is wrong is the one to put it right: advance to the next occurrence, exactly as a
     * claimed run does. Only when the job is actually due — a manual replay of a future job must
     * not push its schedule out.
     */
    if (opts.trigger === "SCHEDULED" && (job.next_run_at === null || job.next_run_at <= now.toISOString())) {
      await env.WP_OS_DB.prepare("UPDATE scheduled_job SET next_run_at = ?2 WHERE id = ?1 AND (next_run_at IS NULL OR next_run_at <= ?3)")
        .bind(job.id, computeNextRun(job, now), now.toISOString())
        .run();
    }
    return { run: existing, replayed: true };
  }
  if (existing && (existing.status === "RUNNING" || existing.status === "QUEUED")) {
    // Somebody else holds this occurrence right now. The sweeper releases a dead one after
    // ABANDONED_AFTER_MINUTES; until then, leave it alone rather than running it twice.
    return { run: existing, replayed: true };
  }

  const refusal = await checkPreconditions(env, job, { trigger: opts.trigger, actorType: actor.type });
  // A paused duty run by hand is a normal, allowed thing — and it is recorded as such, so the run
  // log never leaves a reader wondering why a paused job produced work.
  const ranWhilePaused = job.status === "PAUSED" && refusal === null;
  const runId = `jrun_${crypto.randomUUID()}`;
  /*
   * TWO DIFFERENT QUESTIONS WERE BEING ANSWERED BY ONE NUMBER.
   *
   * `attempt` is how many consecutive tries this JOB has had - what max_attempts is compared
   * against and what sends a job to DEAD_LETTER. A manual re-run mints a fresh occurrence key every
   * time, so that count must chain off the job's last run or the dead-letter machinery can never
   * reach its limit.
   *
   * The idempotency KEY suffix is a different question: how many rows this OCCURRENCE already has.
   * The two coincide for a daily job retried the same day, which is why one number served both,
   * and they come apart the moment a job has run on more than one day. Retrying an earlier failed
   * occurrence read a LATER run, usually SUCCEEDED, numbered the retry 1, and rebuilt the key the
   * failed row still holds: UNIQUE constraint failed: job_run.idempotency_key.
   *
   * The consequence is worse than a lost retry. The insert throws out of runJob, so one old failed
   * occurrence takes down the tick that was trying to recover it and every job behind it in that
   * sweep.
   *
   * Counted separately now, and `attempt` prefers the occurrence's own history when it has one -
   * a scheduled retry continues that day's numbering - falling back to the job's last run when the
   * occurrence is empty, which is the manual path DEAD_LETTER depends on.
   */
  const previous = await env.WP_OS_DB.prepare(
    "SELECT attempt, status FROM job_run WHERE job_id = ?1 ORDER BY started_at DESC LIMIT 1",
  )
    .bind(job.id)
    .first<{ attempt: number; status: string }>();

  /*
   * `instr(...) = 1` rather than `LIKE ?2 || '#%'`: D1 rejects a LIKE whose pattern is built by
   * concatenation with "LIKE or GLOB pattern too complex", and a prefix test is what was meant.
   * The `#` is part of the needle so `key#2` matches while a different key that merely begins with
   * the same characters does not.
   */
  const family = await env.WP_OS_DB.prepare(
    `SELECT COUNT(*) AS n, MAX(attempt) AS max_attempt FROM job_run
      WHERE job_id = ?1 AND (idempotency_key = ?2 OR instr(idempotency_key, ?2 || '#') = 1)`,
  )
    .bind(job.id, key)
    .first<{ n: number; max_attempt: number | null }>();
  const priorInFamily = family?.n ?? 0;
  const attempt =
    priorInFamily > 0
      ? (family?.max_attempt ?? 0) + 1
      : previous && previous.status === "FAILED"
        ? previous.attempt + 1
        : 1;

  await env.WP_OS_DB.prepare(
    `INSERT INTO job_run (id, job_id, idempotency_key, trigger_kind, status, attempt, requested_by, firm_scope)
     VALUES (?1, ?2, ?3, ?4, 'RUNNING', ?5, ?6, ?7)`,
  )
    .bind(
      runId,
      job.id,
      // The occurrence key is UNIQUE, so a retry carries a suffix counted from that OCCURRENCE's
      // own rows - not from `attempt`, which counts the job's consecutive failures and can be 1
      // while the occurrence already holds a row. The occurrence stays identifiable by its prefix.
      priorInFamily > 0 ? `${key}#${priorInFamily + 1}` : key,
      opts.trigger,
      attempt,
      actor.firmUserId ?? actor.aiEmployeeId ?? "system",
      job.firm_scope,
    )
    .run();

  /*
   * THE CLOCK MOVES WHEN THE WORK IS CLAIMED, NOT WHEN IT FINISHES.
   *
   * `next_run_at` used to advance only on the completion path. A run that died mid-flight never
   * reached it, so the job stayed permanently due — production had daily_intelligence pinned at
   * 06:00 for thirteen hours while every tick declined to re-run it. Advancing here means a job
   * that dies is due again tomorrow rather than wedged in yesterday.
   */
  await env.WP_OS_DB.prepare("UPDATE scheduled_job SET last_run_at = ?2, next_run_at = ?3 WHERE id = ?1")
    .bind(job.id, now.toISOString(), computeNextRun(job, now))
    .run();

  if (refusal) {
    await finishRun(env, runId, "REFUSED", refusal, refusal, null);
    await appendEvent(env, {
      eventType: "job_run.refused",
      actorType: "system",
      actorId: "scheduler",
      objectType: "scheduled_job",
      objectId: job.id,
      payload: { run_id: runId, reason: refusal },
    });
    return { run: (await env.WP_OS_DB.prepare("SELECT * FROM job_run WHERE id = ?1").bind(runId).first())!, replayed: false };
  }

  let outcome: RunOutcome;
  try {
    outcome = await executeJobBody(env, job, actor, runId, now, opts.trigger);
  } catch (err) {
    outcome = {
      status: "FAILED",
      summary: "job body threw",
      error: err instanceof Error ? err.message : String(err),
      artifacts: [],
    };
  }

  if (ranWhilePaused) {
    outcome = {
      ...outcome,
      summary: `Asked for by hand while the job is PAUSED (a pause stops the timer, not a partner). ${outcome.summary}`,
    };
  }

  // A genuine failure that has exhausted the job's attempts becomes a DEAD_LETTER: visible,
  // stopped, and waiting for a human rather than looping forever.
  const finalStatus =
    outcome.status === "FAILED" && attempt >= job.max_attempts ? "DEAD_LETTER" : outcome.status;

  for (const a of outcome.artifacts) {
    await env.WP_OS_DB.prepare(
      "INSERT INTO job_run_artifact (id, run_id, kind, ref_type, ref_id, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )
      .bind(`jart_${crypto.randomUUID()}`, runId, a.kind, a.ref_type ?? null, a.ref_id ?? null, a.note ?? "")
      .run();
  }

  await finishRun(env, runId, finalStatus, outcome.summary, outcome.error ?? null, outcome.aiRunId ?? null, outcome.work);
  // The schedule already advanced when this run was claimed. Advancing again here would skip a day
  // every time a job completed normally.

  if (finalStatus === "DEAD_LETTER") {
    // NOT "STOPPED". The job is still ACTIVE and its next occurrence still runs — a dead-lettered
    // run is one occurrence given up on, not the job switched off. "Scheduled job stopped:
    // Loading the community" reached both partners on 14 Sep for a job that ran again sixteen
    // minutes later. Say what is true, say the reason, and say it once an hour, not once a run.
    await notifyPartners(env, {
      kind: "PROVIDER_FAILURE",
      severity: "CRITICAL",
      title: `Scheduled job keeps failing: ${job.name}`,
      body: `${job.job_key} has failed ${attempt} time(s) in a row. Last: ${outcome.error ?? outcome.summary} It is still scheduled and will try again; this notice repeats hourly while it keeps failing.`,
      objectType: "scheduled_job",
      objectId: job.id,
      dedupeKey: `job_dead_letter:${job.id}:${new Date().toISOString().slice(0, 13)}`,
      firmScope: job.firm_scope,
    });
  }

  await appendEvent(env, {
    eventType: finalStatus === "SUCCEEDED" ? "job_run.succeeded" : "job_run.failed",
    actorType: "system",
    actorId: "scheduler",
    objectType: "scheduled_job",
    objectId: job.id,
    payload: { run_id: runId, status: finalStatus, attempt, summary: outcome.summary },
  });

  return { run: (await env.WP_OS_DB.prepare("SELECT * FROM job_run WHERE id = ?1").bind(runId).first())!, replayed: false };
}

async function finishRun(
  env: Env,
  runId: string,
  status: string,
  summary: string,
  error: string | null,
  aiRunId: string | null,
  work?: Work,
): Promise<void> {
  await env.WP_OS_DB.prepare(
    "UPDATE job_run SET status = ?2, outcome_summary = ?3, error = ?4, ai_run_id = ?5, finished_at = ?6, work_json = ?7 WHERE id = ?1",
  )
    .bind(runId, status, summary, error, aiRunId, new Date().toISOString(), work ? JSON.stringify(work) : null)
    .run();
}

/**
 * The scheduled tick. Selects due ACTIVE jobs and runs each one. Called by the Worker's
 * `scheduled()` handler in deployed environments; callable directly in tests, which is how the
 * whole path is proven offline (a Cron Trigger cannot fire in local `wrangler dev`).
 */
/**
 * How long a RUNNING row may plausibly still be running.
 *
 * A Worker invocation — cron or request — is bounded far below this. A row still marked RUNNING
 * half an hour later is therefore not slow; the invocation that owned it is gone and will never
 * come back to write a terminal state. Thirty minutes is deliberately generous: the cost of
 * reaping late is a stale row for a few extra minutes, and the cost of reaping early would be
 * marking live work dead.
 */
const ABANDONED_AFTER_MINUTES = 30;

/**
 * Close out work whose invocation died mid-flight.
 *
 * WHY THIS EXISTS. `daily_intelligence` takes roughly four and a half minutes and `runDueJobs`
 * runs jobs one after another inside a single `ctx.waitUntil`. The invocation ends before the job
 * does, so nothing ever writes the closing row — and the evidence is in production: scheduled
 * `job_run` rows sitting in RUNNING with no error and an empty summary, one of them from the
 * previous day, alongside `ai_run` rows RUNNING for over twenty-four hours.
 *
 * That is not only untidy. A RUNNING ai_run counts as COMMITTED spend at its estimate for as long
 * as it exists, so an abandoned row inflates the firm's committed total and eats the daily cap
 * permanently. And a job that never finishes never reports failure, which is why four of the last
 * eight morning briefs failed on the cron and nothing anywhere said so.
 *
 * This is the sweeper, not the cure. The cure is that the brief should not need to finish inside
 * one invocation at all — recorded in BACKLOG.md. Until then the firm at least learns that it
 * failed instead of believing it ran.
 *
 * `abandoned` is kept as a distinct reason from an ordinary failure, matching the vocabulary
 * `closeAbandonedReports` already uses: "this stopped part-way" and "this ran and failed on its
 * merits" are different facts and a reader should not have to guess which happened.
 */
export async function closeAbandonedRuns(
  env: Env,
  now: Date = new Date(),
): Promise<{ jobRuns: number; aiRuns: number; rescheduled: number; unrepairable: string[] }> {
  const cutoff = new Date(now.getTime() - ABANDONED_AFTER_MINUTES * 60_000).toISOString();

  // The database's own clock, read before the sweep, so "reaped just now" means exactly the rows
  // this call stamped. A JS timestamp would be a different clock from the one the UPDATE uses.
  const sweepStart = (
    await env.WP_OS_DB.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS t").first<{ t: string }>()
  )!.t;

  const jobs = await env.WP_OS_DB.prepare(
    `UPDATE job_run
        SET status = 'FAILED',
            finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            error = 'abandoned: the run stopped part-way through and never finished',
            outcome_summary = CASE WHEN outcome_summary = '' THEN 'FAILED: abandoned part-way' ELSE outcome_summary END
      WHERE status IN ('QUEUED','RUNNING') AND started_at < ?1`,
  )
    .bind(cutoff)
    .run();

  // Left RUNNING, an ai_run is counted as committed spend for ever — see costCenter.
  const ai = await env.WP_OS_DB.prepare(
    `UPDATE ai_run
        SET status = 'FAILED',
            completed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            failure_reason = 'abandoned: the invocation ended before this call returned'
      WHERE status IN ('QUEUED','RUNNING') AND created_at < ?1`,
  )
    .bind(cutoff)
    .run();

  /*
   * RELEASING THE RUN IS NOT ENOUGH; THE SCHEDULE HAS TO BE REPAIRED TOO.
   *
   * A job whose run died before the claim-time advance existed still has `next_run_at` in the past.
   * Closing the run without moving the clock leaves it permanently due and re-attempted on every
   * tick for ever. Any job still overdue after its runs were swept is moved to its next real
   * occurrence.
   */
  /*
   * ONLY THE JOBS WHOSE RUNS WERE JUST REAPED. Rescheduling every overdue job would push a healthy
   * one — one that is merely due and waiting for this very tick to run it — into tomorrow, and the
   * job would never run again.
   *
   * THE COMMENT SAID THAT; THE QUERY DID NOT. The EXISTS matched an abandoned run from ANY point in
   * history, so a job abandoned once in March and legitimately due today was treated as freshly
   * reaped and pushed to tomorrow — the precise failure this paragraph exists to prevent, on the
   * jobs most likely to have died before. `r.finished_at >= sweepStart` is what makes the code say
   * what the comment claims: only rows THIS call stamped.
   */
  const overdue =
    (
      await env.WP_OS_DB.prepare(
        `SELECT j.* FROM scheduled_job j
          WHERE j.status = 'ACTIVE'
            AND j.next_run_at IS NOT NULL
            AND j.next_run_at < ?1
            AND EXISTS (
              SELECT 1 FROM job_run r
               WHERE r.job_id = j.id
                 AND r.error = 'abandoned: the run stopped part-way through and never finished'
                 AND r.finished_at >= ?2
            )`,
      )
        .bind(cutoff, sweepStart)
        .all<ScheduledJobRow>()
    ).results ?? [];
  let rescheduled = 0;
  const unrepairable: string[] = [];
  for (const job of overdue) {
    const next = computeNextRun(job, now);
    if (next && next > now.toISOString()) {
      await env.WP_OS_DB.prepare("UPDATE scheduled_job SET next_run_at = ?2 WHERE id = ?1").bind(job.id, next).run();
      rescheduled += 1;
    } else {
      // A job whose schedule cannot produce a future time stays overdue for ever and is retried on
      // every tick. Silently skipping it is how a permanently broken job looks like a working one.
      unrepairable.push(job.job_key);
    }
  }

  return { jobRuns: jobs.meta?.changes ?? 0, aiRuns: ai.meta?.changes ?? 0, rescheduled, unrepairable };
}

/**
 * ONE JOB PER TICK. Until 14 Sep 2026 a tick ran every due job in sequence inside one cron
 * invocation, and the invocation has a CPU budget: `wrangler tail` showed the tick ending
 * `exceededCpu` at 10 ms with a 7-second wall clock, four jobs deep. The jobs it never reached were
 * closed as "abandoned: the run stopped part-way through and never finished" — thirty-four of them
 * in three days — and a job that was killed mid-run looked, in the queue, exactly like one that
 * had crashed. Nothing was wrong with any job.
 *
 * So the cron fires every minute and each tick runs the ONE most overdue job in its own
 * invocation, with its own budget. The sweeps run on a tick that has nothing due. A job that is
 * itself over the budget still dies, but alone, and its own run says so.
 */
export async function runDueJobs(
  env: Env,
  now: Date,
  opts: { limit?: number } = {},
): Promise<Array<{ job_key: string; status: string; summary: string }>> {
  if (await operatingStopped(env)) return [];
  // MAIL HELD IN HER PAUSE IS WORKED FIRST after a resume (review of #618, F2).
  const { replayHeldMail } = await import("./chiefControls");
  const held = await replayHeldMail(env, undefined, now).catch((err: unknown) => [{ job_key: "held_mail_replay", status: "ERROR", summary: err instanceof Error ? err.message : String(err) }]);
  // A failure here never stops the tick: the check's old stamp is what raises it (services/agentWake.ts).
  await import("./agentWake").then((m) => m.sweepAgentWake(env, now)).catch((err: unknown) => console.error("agent wake check failed", err));
  const limit = opts.limit ?? 1;
  if (limit === 0) return [...held, ...await runDueJobsAll(env, now)];
  const dueFirst = (
    await env.WP_OS_DB.prepare(
      // ON_REQUEST has no clock: its next_run_at is NULL by CHECK, and NULL otherwise reads as due.
      "SELECT * FROM scheduled_job WHERE status = 'ACTIVE' AND schedule_kind <> 'ON_REQUEST' AND (next_run_at IS NULL OR next_run_at <= ?1) ORDER BY next_run_at ASC LIMIT ?2",
    )
      .bind(now.toISOString(), limit)
      .all<ScheduledJobRow>()
  ).results ?? [];
  if (dueFirst.length === 0) return [...held, ...await runDueJobsAll(env, now)];
  const systemActor: Actor = { type: "SYSTEM", roles: [], firmScopes: ["west-peek"] };
  const results: Array<{ job_key: string; status: string; summary: string }> = [...held];
  await serveBriefOnTick(env, now, results);
  await serveArtifactsOnTickSafely(env, now, results);
  // The partner waits ride every tick, a scheduled job due or not: "every 15 minutes" is a promise (22 Nov 2026).
  await sweepWaitsOnTick(env, now, results);
  await sweepChiefDailyChaserOnTick(env, now, results);
  await sweepChiefAskRemindersOnTick(env, now, results);
  await sweepEmergencyKeyOnTick(env, now, results);
  await sweepSimoneAsksOnTick(env, now, results);
  await sweepGithubDoorbellOnTick(env, now, results);
  await sweepChiefHealthOnTick(env, now, results);
  for (const job of dueFirst) {
    try {
      const { run } = await runJob(env, systemActor, job.id, { trigger: "SCHEDULED", now });
      results.push({ job_key: job.job_key, status: String(run.status), summary: String(run.outcome_summary ?? "") });
    } catch (err) {
      results.push({ job_key: job.job_key, status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

/**
 * A REQUESTED BRIEF IS SERVED BEFORE ANY JOB, ON EVERY TICK (19 Sep 2026).
 *
 * The brief is on demand only, by the owner's decision; the clock never starts one. It ADVANCES
 * the one a partner pressed for, every stage that is ready, inside this invocation. One call, one
 * indexed read when nothing was requested, and a `_morning_brief` line in the tick's results only
 * when it did something — so the Jobs page never fills with 1,440 inert rows a day
 * (the deck lane's lesson, 0193) and a tick that built a brief says so. Never throws: a brief that
 * cannot be built is a FAILED row with a reason and a notice, and the rest of the tick still runs.
 */
async function serveBriefOnTick(env: Env, now: Date, results: Array<{ job_key: string; status: string; summary: string }>): Promise<void> {
  try {
    const { serveBrief } = await import("./dailyIntelligence");
    const brief = await serveBrief(env, now);
    if (brief.served) results.push({ job_key: "_morning_brief", status: brief.status, summary: brief.summary });
  } catch (err) {
    const { recordSwallowed } = await import("./swallowed");
    await recordSwallowed(env, "jobs.serveBriefOnTick", err).catch(() => undefined);
    results.push({ job_key: "_morning_brief", status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * A REQUESTED ARTIFACT IS ADVANCED ON EVERY TICK, the same way as the brief (19 Sep 2026). The
 * room asks for a dashboard, a deck or a document; the stages that need no model ran inside her
 * request, and the ones that do — planning from a brief, writing the findings — run here, on the
 * clock, with the router's own chain budget. A card's build is advanced by its own sweep turn
 * instead (`workSweep.ts` → `runArtifactCard`), so a card is never built twice. One line in the
 * tick's results only when something moved; never throws.
 */
async function serveArtifactsOnTickSafely(env: Env, now: Date, results: Array<{ job_key: string; status: string; summary: string }>): Promise<void> {
  try {
    const { serveArtifactsOnTick } = await import("./artifacts");
    const out = await serveArtifactsOnTick(env, now);
    if (out.served) results.push({ job_key: "_artifacts", status: out.outcomes.some((o) => o.status === "failed") ? "FAILED" : "SUCCEEDED", summary: out.summary });
  } catch (err) {
    const { recordSwallowed } = await import("./swallowed");
    await recordSwallowed(env, "jobs.serveArtifactsOnTick", err).catch(() => undefined);
    results.push({ job_key: "_artifacts", status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
  }
}

/** The whole-tick behaviour this replaced: sweeps, then every due job. The manual route keeps it. */
export async function runDueJobsAll(env: Env, now: Date): Promise<Array<{ job_key: string; status: string; summary: string }>> {
  if (await operatingStopped(env)) return [];
  /*
   * SWEEP BEFORE RUNNING, every tick. `closeAbandonedReports` was already written and correct, but
   * its only caller was the top of the once-daily brief — so a brief that died at 06:00 stayed
   * "still generating" until the next morning, and Home showed a half-finished report as though it
   * were the whole thing. Running the sweep on the tick that already exists costs two statements
   * and closes that window to fifteen minutes.
   */
  const swept = await closeAbandonedRuns(env, now);
  /*
   * ── AND THE CLAIMABLE QUEUE, ON THE SAME TICK ──────────────────────────────────────────────
   *
   * A run claimed by a machine that then stopped must not sit there. This is the exact failure the
   * sister system had in production: a run claimed at 22:10 and never reported, its task reading
   * "running" for two days and eleven hours, with nothing anywhere able to end it — the report
   * route refused a run that was not running, the claim route skipped a run that was claimed, and
   * no third party existed. This is the third party.
   *
   * ON THE TICK THAT ALREADY EXISTS, beside the other sweeps, for the same reason `closeAbandonedRuns`
   * is here: a reaper that needs its own schedule is a reaper somebody forgets to schedule.
   *
   * Never throws — see `reapClaudeCodeRuns`. Housekeeping that can break the tick is worse than
   * housekeeping that skips a minute.
   */
  const { reapSeatRuns } = await import("../ai/subscriptionSeats");
  const claimed = await reapSeatRuns(env, now);
  // Dynamic, matching the runDailyForAll import below — dailyIntelligence reaches back into this
  // module, and a top-level import here would close that cycle at load time.
  const { closeAbandonedReports } = await import("./dailyIntelligence");
  const sweptReports = await closeAbandonedReports(env, now);
  const results: Array<{ job_key: string; status: string; summary: string }> = [];
  await serveBriefOnTick(env, now, results);
  await serveArtifactsOnTickSafely(env, now, results);
  await sweepWaitsOnTick(env, now, results);
  await sweepChiefDailyChaserOnTick(env, now, results);
  await sweepChiefAskRemindersOnTick(env, now, results);
  await sweepEmergencyKeyOnTick(env, now, results);
  await sweepSimoneAsksOnTick(env, now, results);
  await sweepGithubDoorbellOnTick(env, now, results);
  await sweepChiefHealthOnTick(env, now, results);

  const due = (
    await env.WP_OS_DB.prepare(
      "SELECT * FROM scheduled_job WHERE status = 'ACTIVE' AND schedule_kind <> 'ON_REQUEST' AND (next_run_at IS NULL OR next_run_at <= ?1)",
    )
      .bind(now.toISOString())
      .all<ScheduledJobRow>()
  ).results ?? [];

  const systemActor: Actor = { type: "SYSTEM", roles: [], firmScopes: ["west-peek"] };

  // Reported rather than done quietly: a tick that closed abandoned work is a fact the operator
  // wants, and a tick that closes some every time is a symptom rather than housekeeping.
  if (claimed.returnedToPool.length > 0 || claimed.abandoned.length > 0) {
    /*
     * REPORTED SEPARATELY FROM `_sweep`, because it means something different. A returned claim is
     * a laptop that closed mid-run and the queue recovering from it, which is the design working.
     * An abandoned one is work that will never run here — always harmless, since the card was
     * answered on another lane at the time, and always worth seeing if it becomes a pattern.
     */
    results.push({
      job_key: "_subscription_seat_queue",
      status: "SWEPT",
      summary:
        `returned ${claimed.returnedToPool.length} silent claim(s) to the pool and closed ` +
        `${claimed.abandoned.length} run(s) nobody will serve, from ${claimed.examined} open row(s)`,
    });
  }
  if (swept.jobRuns > 0 || swept.aiRuns > 0 || sweptReports > 0 || swept.rescheduled > 0 || swept.unrepairable.length > 0) {
    results.push({
      job_key: "_sweep",
      // A job whose schedule cannot yield a future time is not housekeeping — it will be retried on
      // every tick for ever and nothing else would say so.
      status: swept.unrepairable.length > 0 ? "SWEPT_WITH_PROBLEM" : "SWEPT",
      summary:
        `closed ${swept.jobRuns} abandoned job run(s), ${swept.aiRuns} AI run(s), ${sweptReports} report(s); ` +
        `rescheduled ${swept.rescheduled} overdue job(s)` +
        (swept.unrepairable.length > 0
          ? `. Could NOT reschedule ${swept.unrepairable.join(", ")} — the schedule produced no future time, so it stays overdue and is retried every tick.`
          : ""),
    });
  }
  for (const job of due) {
    try {
      const { run } = await runJob(env, systemActor, job.id, { trigger: "SCHEDULED", now });
      results.push({ job_key: job.job_key, status: String(run.status), summary: String(run.outcome_summary ?? "") });
    } catch (err) {
      results.push({ job_key: job.job_key, status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

/**
 * THE WAITS THAT NEED NO MAC, ON THE TICK THAT ALREADY EXISTS (22 Nov 2026). The DNS re-check and the Drive watch
 * promise partners "every 15 minutes"; on the Mac's claimer they stopped at 22:00 CT (#572). Here they run day and
 * night; each sweep takes only the rows due, so most ticks are two indexed reads. A line in the tick's results only
 * when something was looked at. Never throws: a sweep that breaks is a line, and the rest of the tick still runs.
 */
export async function sweepWaitsOnTick(env: Env, now: Date, results: Array<{ job_key: string; status: string; summary: string }>, fetchImpl: typeof fetch = fetch): Promise<void> {
  try {
    const { sweepDnsWaits } = await import("./dnsWaits");
    const dns = await sweepDnsWaits(env, now, fetchImpl);
    if (dns.length) results.push({ job_key: "_dns_waits", status: "SWEPT", summary: dns.map((d) => `${d.host}: ${d.status} (${d.did})`).join("; ").slice(0, 500) });
  } catch (err) {
    results.push({ job_key: "_dns_waits", status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
  }
  try {
    const { sweepDriveWatches } = await import("./driveWatches");
    const drive = await sweepDriveWatches(env, now, fetchImpl);
    if (drive.length) results.push({ job_key: "_drive_watches", status: "SWEPT", summary: drive.map((d) => `${d.folder}: ${d.did}`).join("; ").slice(0, 500) });
  } catch (err) {
    results.push({ job_key: "_drive_watches", status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
  }
  try {
    // A requested briefing still open past its deadline is closed by name and the partner told; never a request gone quiet.
    const { sweepBriefings } = await import("./briefings");
    const b = await sweepBriefings(env, now);
    if (b.failed || b.resent) results.push({ job_key: "_briefings", status: "SWEPT", summary: `${b.failed} closed past the deadline, ${b.resent} notices resent` });
  } catch (err) {
    results.push({ job_key: "_briefings", status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
  }
  try {
    const { sweepInfoInbox } = await import("./firmMailbox");
    const mail = await sweepInfoInbox(env, now, fetchImpl);
    if (mail.length) results.push({ job_key: "_info_inbox", status: "SWEPT", summary: mail.map((m) => `${m.id}: ${m.did}`).join("; ").slice(0, 500) });
  } catch (err) {
    results.push({ job_key: "_info_inbox", status: "ERROR", summary: `the info mailbox was not read this time, which is not "no mail": ${err instanceof Error ? err.message : String(err)}` });
  }
  try {
    // An "Unclear email" card whose sender already has our reply closes itself, with that reply as the proof.
    const { closeAnsweredEmailCards } = await import("./answeredEmailCards");
    const answered = await closeAnsweredEmailCards(env, now, fetchImpl);
    if (answered.closed.length) results.push({ job_key: "_answered_email_cards", status: "SWEPT", summary: `closed on a sent reply: ${answered.closed.join(", ")}`.slice(0, 500) });
    if (answered.unread.length) results.push({ job_key: "_answered_email_cards", status: "ERROR", summary: `could not check for a sent reply, so left blocked: ${answered.unread.join("; ")}`.slice(0, 500) });
  } catch (err) {
    results.push({ job_key: "_answered_email_cards", status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
  }
  try {
    // The chiefs' daytime inbox watch (17 Dec 2026, "Add the watch switch"): off unless the partner switched it on.
    const { sweepChiefWatches } = await import("./chiefReplies");
    const watched = await sweepChiefWatches(env, now);
    if (watched.length) results.push({ job_key: "_chief_watch", status: "SWEPT", summary: watched.map((w) => `${w.chief}: ${w.did}`).join("; ").slice(0, 500) });
  } catch (err) {
    results.push({ job_key: "_chief_watch", status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Chief daily chaser on the scheduled tick: surfaces due asks and one-off Central-time reminders
 * only for chiefs whose wake job is ACTIVE (PAUSED chiefs are skipped) and at most once per ask
 * per Central-time day. Never throws so a chaser fault cannot break the rest of the tick.
 */
async function sweepChiefDailyChaserOnTick(
  env: Env,
  now: Date,
  results: Array<{ job_key: string; status: string; summary: string }>,
): Promise<void> {
  try {
    const { runChiefDailyChaser } = await import("./chiefAsks");
    const out = await runChiefDailyChaser(env, { now });
    if (!out.skipped) {
      results.push({
        job_key: "_chief_daily_chaser",
        status: "SWEPT",
        summary: `checked ${out.activeChiefs.join(", ")}: ${out.due.length} due ask(s)/reminder(s)`,
      });
    }
  } catch (err) {
    results.push({
      job_key: "_chief_daily_chaser",
      status: "ERROR",
      summary: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Reminders on the asks a partner gave a chief by copying or tagging them. Reports only when it did something. */
async function sweepChiefAskRemindersOnTick(
  env: Env,
  now: Date,
  results: Array<{ job_key: string; status: string; summary: string }>,
): Promise<void> {
  try {
    const { runChiefAskReminders } = await import("./chiefAskReminders");
    const out = await runChiefAskReminders(env, { now });
    if (out.sent + out.stopped + out.failed > 0) {
      results.push({
        job_key: "_chief_ask_reminders",
        status: out.failed > 0 ? "ERROR" : "SWEPT",
        summary: `${out.sent} reminder(s), ${out.stopped} stopped, ${out.failed} not sent`,
      });
    }
  } catch (err) {
    results.push({
      job_key: "_chief_ask_reminders",
      status: "ERROR",
      summary: err instanceof Error ? err.message : String(err),
    });
  }
}

/** The emergency Claude key switch: end a run that ran out and send its off email. Reports only when one ended. */
async function sweepEmergencyKeyOnTick(
  env: Env,
  now: Date,
  results: Array<{ job_key: string; status: string; summary: string }>,
): Promise<void> {
  try {
    const { sweepEmergencyKey } = await import("./emergencyKey");
    const out = await sweepEmergencyKey(env, now.getTime());
    if (out.ended > 0) results.push({ job_key: "_emergency_key", status: "SWEPT", summary: `${out.ended} emergency key run(s) ended` });
  } catch (err) {
    results.push({ job_key: "_emergency_key", status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
  }
}

/** Asks for Simone that did not reach her, and the answers still owed (simoneAsk.ts). Reports only when one was tried. */
async function sweepSimoneAsksOnTick(
  env: Env,
  now: Date,
  results: Array<{ job_key: string; status: string; summary: string }>,
): Promise<void> {
  try {
    const { sweepSimoneAsks } = await import("./simoneAsk");
    const out = await sweepSimoneAsks(env, now);
    if (out.tried > 0) results.push({ job_key: "_simone_line", status: "SWEPT", summary: `${out.tried} ask(s) to Simone checked` });
  } catch (err) {
    results.push({ job_key: "_simone_line", status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
  }
}

/** A partner session the Mac is not there to take starts a GitHub runner (githubDoorbell.ts). Reports only when it did something. */
async function sweepChiefHealthOnTick(
  env: Env,
  now: Date,
  results: Array<{ job_key: string; status: string; summary: string }>,
): Promise<void> {
  try {
    const { sweepChiefHealth } = await import("./chiefHealth");
    const out = await sweepChiefHealth(env, now);
    const summary = Object.entries(out).filter(([, v]) => v.length > 0).map(([k, v]) => `${k}: ${v.join(", ")}`).join("; ");
    if (summary) results.push({ job_key: "_chief_health", status: out.notChecked.length > 0 ? "ERROR" : "SWEPT", summary });
  } catch (err) {
    results.push({ job_key: "_chief_health", status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
  }
}

async function sweepGithubDoorbellOnTick(
  env: Env,
  now: Date,
  results: Array<{ job_key: string; status: string; summary: string }>,
): Promise<void> {
  try {
    const { sweepGithubDoorbell } = await import("./githubDoorbell");
    const out = await sweepGithubDoorbell(env, now);
    if (out.rung + out.alarmed > 0) results.push({ job_key: "_github_doorbell", status: "SWEPT", summary: `${out.rung} GitHub run(s) started, ${out.alarmed} developer alarm(s)` });
  } catch (err) {
    results.push({ job_key: "_github_doorbell", status: "ERROR", summary: err instanceof Error ? err.message : String(err) });
  }
}

// ── HTTP handlers ──

const jobSchema = z.object({
  job_key: z.string().trim().min(1),
  name: z.string().trim().min(1),
  kind: z.enum(["INTELLIGENCE", "PORTFOLIO_EVALUATION", "EMPLOYEE_TASK"]),
  schedule_kind: z.enum(["INTERVAL", "DAILY_AT", "WEEKLY", "MONTHLY", "ON_REQUEST"]),
  interval_minutes: z.number().int().positive().optional(),
  daily_at_utc: z.string().trim().regex(/^\d{2}:\d{2}$/).optional(),
  /*
   * The zone that hour is read in (0193). Omitted means UTC, which is what every job written before
   * 0193 meant. Validated against the runtime's own timezone database rather than a regex: a zone
   * the platform cannot resolve would be accepted, stored, and then silently scheduled in UTC — the
   * drift this column exists to remove, reintroduced by the door that writes it.
   */
  daily_at_tz: z.string().trim().min(1).refine(supportsTimeZone, "not a timezone this runtime knows").optional(),
  day_of_week: z.number().int().min(0).max(6).optional(),
  day_of_month: z.number().int().min(1).max(28).optional(),
  target_kind: z.enum(["SYSTEM", "MACHINE", "EMPLOYEE"]),
  target_id: z.string().trim().min(1).optional(),
  capability_key: z.string().trim().min(1).optional(),
  task_class: z.string().trim().min(1).optional(),
  budget_usd: z.number().nonnegative().default(0),
  data_class: privacyLabelSchema.default("INTERNAL"),
  payload: z.record(z.unknown()).default({}),
  max_attempts: z.number().int().min(1).max(10).default(3),
});

export async function handleCreateJob(ctx: RouteContext): Promise<Response> {
  const parsed = jobSchema.safeParse(await parseJsonBody(ctx.request));
  if (!parsed.success) return json({ error: "invalid_input", issues: parsed.error.issues }, { status: 400 });
  const actor = actorFromIdentity(ctx.identity!);
  if (actor.type !== "HUMAN") return errorResponse(new JobError(403, "forbidden", "recurring work is defined by humans"));
  const authz = await authorize(ctx.env, actor, "scheduled_job.create", { objectType: "scheduled_job" });
  if (authz.decision !== "ALLOW") return json({ error: "forbidden", detail: authz.reason }, { status: 403 });

  const b = parsed.data;
  if (b.schedule_kind === "INTERVAL" && !b.interval_minutes) {
    return json({ error: "invalid_input", detail: "INTERVAL schedules need interval_minutes" }, { status: 400 });
  }
  if (b.schedule_kind === "DAILY_AT" && !b.daily_at_utc) {
    return json({ error: "invalid_input", detail: "DAILY_AT schedules need daily_at_utc" }, { status: 400 });
  }
  if (b.schedule_kind === "WEEKLY" && (!b.daily_at_utc || b.day_of_week === undefined)) {
    return json({ error: "invalid_input", detail: "WEEKLY schedules need day_of_week (0 = Sunday … 6 = Saturday) and daily_at_utc" }, { status: 400 });
  }
  if (b.schedule_kind === "MONTHLY" && (!b.daily_at_utc || !b.day_of_month)) {
    return json({ error: "invalid_input", detail: "MONTHLY schedules need day_of_month (1–28) and daily_at_utc" }, { status: 400 });
  }
  if (b.target_kind !== "SYSTEM" && !b.target_id) {
    return json({ error: "invalid_input", detail: `${b.target_kind} jobs need a target_id` }, { status: 400 });
  }
  if (b.target_kind === "EMPLOYEE") {
    const employee = await resolveEmployee(ctx.env, b.target_id!);
    if (!employee) return json({ error: "employee_not_found" }, { status: 404 });
  }
  if (b.target_kind === "MACHINE") {
    const machine = await ctx.env.WP_OS_DB.prepare("SELECT id FROM machine WHERE id = ?1").bind(Number(b.target_id)).first();
    if (!machine) return json({ error: "machine_not_found" }, { status: 404 });
  }

  const id = `sjob_${crypto.randomUUID()}`;
  try {
    await ctx.env.WP_OS_DB.prepare(
      `INSERT INTO scheduled_job
         (id, job_key, name, kind, schedule_kind, interval_minutes, daily_at_utc, day_of_week, day_of_month, target_kind, target_id,
          capability_key, task_class, budget_usd, data_class, payload_json, max_attempts, status, pause_reason, next_run_at, created_by, daily_at_tz)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?19, ?18, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 'PAUSED', ?16, NULL, ?17, ?20)`,
    )
      .bind(
        id,
        b.job_key,
        b.name,
        b.kind,
        b.schedule_kind,
        b.interval_minutes ?? null,
        b.daily_at_utc ?? null,
        b.target_kind,
        b.target_id ?? null,
        b.capability_key ?? null,
        b.task_class ?? null,
        b.budget_usd,
        b.data_class,
        JSON.stringify(b.payload),
        b.max_attempts,
        "created paused: recurring work starts only when an operator switches it on",
        ctx.identity!.id,
        b.day_of_month ?? null,
        b.day_of_week ?? null,
        b.daily_at_tz ?? null,
      )
      .run();
  } catch (err) {
    if (String(err).includes("UNIQUE")) return json({ error: "duplicate_job_key" }, { status: 409 });
    throw err;
  }

  return json(await ctx.env.WP_OS_DB.prepare("SELECT * FROM scheduled_job WHERE id = ?1").bind(id).first(), { status: 201 });
}

const pauseSchema = z.object({ status: z.enum(["ACTIVE", "PAUSED"]), reason: z.string().trim().min(1) });

export async function handlePauseJob(ctx: RouteContext): Promise<Response> {
  const parsed = pauseSchema.safeParse(await parseJsonBody(ctx.request));
  if (!parsed.success) return json({ error: "invalid_input", issues: parsed.error.issues }, { status: 400 });
  const actor = actorFromIdentity(ctx.identity!);
  if (actor.type !== "HUMAN") return json({ error: "forbidden", detail: "only a human may start or stop recurring work" }, { status: 403 });
  const job = await getJob(ctx.env, ctx.params.key!);
  if (!job) return json({ error: "not_found" }, { status: 404 });
  const authz = await authorize(ctx.env, actor, "scheduled_job.pause", { objectType: "scheduled_job", objectId: job.id });
  if (authz.decision !== "ALLOW") return json({ error: "forbidden", detail: authz.reason }, { status: 403 });
  if (job.status === parsed.data.status) return json({ error: "already_in_state" }, { status: 409 });
  if (job.status === "RETIRED") return json({ error: "retired", detail: "a retired job is kept for its history and never runs again" }, { status: 409 });

  const now = new Date();
  await ctx.env.WP_OS_DB.prepare("UPDATE scheduled_job SET status = ?2, pause_reason = ?3, next_run_at = ?4 WHERE id = ?1")
    .bind(
      job.id,
      parsed.data.status,
      parsed.data.status === "PAUSED" ? parsed.data.reason : null,
      parsed.data.status === "ACTIVE" ? computeNextRun(job, now) : null,
    )
    .run();

  await appendEvent(ctx.env, {
    eventType: parsed.data.status === "ACTIVE" ? "scheduled_job.activated" : "scheduled_job.paused",
    actorType: "firm_user",
    actorId: actor.firmUserId!,
    objectType: "scheduled_job",
    objectId: job.id,
    payload: { reason: parsed.data.reason },
  });
  return json(await ctx.env.WP_OS_DB.prepare("SELECT * FROM scheduled_job WHERE id = ?1").bind(job.id).first());
}

export async function handleListJobs(ctx: RouteContext): Promise<Response> {
  // RETIRED rows are kept for their runs and cards, and are not the firm's work any more.
  const jobs = (await ctx.env.WP_OS_DB.prepare("SELECT * FROM scheduled_job WHERE status <> 'RETIRED' ORDER BY job_key").all<ScheduledJobRow>()).results ?? [];
  const runs = (
    await ctx.env.WP_OS_DB.prepare("SELECT * FROM job_run ORDER BY started_at DESC LIMIT 200").all<Record<string, unknown>>()
  ).results ?? [];
  // WHETHER THE EMPLOYEE THIS JOB DEPENDS ON IS ACTUALLY SWITCHED ON. An EMPLOYEE_TASK job whose
  // employee is INACTIVE is enabled and cannot run, and until this was returned the page had no way
  // to say so — it showed a green ACTIVE badge on a job that does nothing. Parker's Monthly Room
  // proposal had been in exactly that state.
  const employees = (
    await ctx.env.WP_OS_DB.prepare("SELECT id, name, status FROM ai_employee").all<{ id: string; name: string; status: string }>()
  ).results ?? [];
  /*
   * Keyed by BOTH id and name. The column holds ids after 0087, and the map used to be keyed on
   * name alone — which is the same disagreement in the other direction, and would have blanked
   * every job's employee status the moment the migration landed.
   */
  const statusByRef = new Map<string, string>();
  for (const e of employees) {
    statusByRef.set(e.id, e.status);
    statusByRef.set(e.name, e.status);
  }

  return json({
    jobs: jobs.map((j) => ({
      ...j,
      target_employee_status: j.target_kind === "EMPLOYEE" && j.target_id ? statusByRef.get(j.target_id) ?? null : null,
      recent_runs: runs.filter((r) => r.job_id === j.id).slice(0, 5),
      dead_letters: runs.filter((r) => r.job_id === j.id && r.status === "DEAD_LETTER").length,
    })),
    runs,
    architecture:
      "D1 for durable state, one Cloudflare Cron Trigger for the clock, and a manual run route so the path is provable offline (ADR-017). No Queues, no Durable Objects.",
  });
}

export async function handleRunJob(ctx: RouteContext): Promise<Response> {
  try {
    const result = await runJob(ctx.env, actorFromIdentity(ctx.identity!), ctx.params.key!, { trigger: "MANUAL" });
    return json(result, { status: result.replayed ? 200 : 201 });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleGetJobRun(ctx: RouteContext): Promise<Response> {
  const run = await ctx.env.WP_OS_DB.prepare("SELECT * FROM job_run WHERE id = ?1").bind(ctx.params.id!).first();
  if (!run) return json({ error: "not_found" }, { status: 404 });
  const artifacts = (
    await ctx.env.WP_OS_DB.prepare("SELECT * FROM job_run_artifact WHERE run_id = ?1 ORDER BY created_at").bind(ctx.params.id!).all()
  ).results ?? [];
  return json({ run, artifacts });
}

export async function handleCancelJobRun(ctx: RouteContext): Promise<Response> {
  const actor = actorFromIdentity(ctx.identity!);
  const run = await ctx.env.WP_OS_DB.prepare("SELECT id, status FROM job_run WHERE id = ?1").bind(ctx.params.id!).first<{ id: string; status: string }>();
  if (!run) return json({ error: "not_found" }, { status: 404 });
  if (run.status !== "QUEUED" && run.status !== "RUNNING") {
    return json({ error: "illegal_state", detail: `a ${run.status} run cannot be cancelled` }, { status: 409 });
  }
  const authz = await authorize(ctx.env, actor, "job_run.cancel", { objectType: "job_run", objectId: run.id });
  if (authz.decision !== "ALLOW") return json({ error: "forbidden", detail: authz.reason }, { status: 403 });

  await ctx.env.WP_OS_DB.prepare(
    "UPDATE job_run SET status = 'CANCELLED', finished_at = ?2, outcome_summary = ?3 WHERE id = ?1",
  )
    .bind(run.id, new Date().toISOString(), `cancelled by ${actor.firmUserId}`)
    .run();
  return json(await ctx.env.WP_OS_DB.prepare("SELECT * FROM job_run WHERE id = ?1").bind(run.id).first());
}

/** Operator-triggered tick, so the scheduled path is exercisable without waiting for cron. */
export async function handleRunDueJobs(ctx: RouteContext): Promise<Response> {
  const actor = actorFromIdentity(ctx.identity!);
  if (actor.type !== "HUMAN") return json({ error: "forbidden" }, { status: 403 });
  const results = await runDueJobsAll(ctx.env, new Date());
  return json({
    ran: results,
    note: "This is the same code path the Cron Trigger calls. Running it here proves the path locally; it does not prove that Cloudflare fired it.",
  });
}
