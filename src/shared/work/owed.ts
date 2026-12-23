/**
 * Was the work that was owed really done? One rule for every West Peek OS job and agent (23 Dec 2026). Pure.
 *
 * Copied from: boss-os src/shared/boss/supervision/owed.mjs @ e65b45d7 (a copy of the method, never an import).
 * A run says what it owed and what it did. A run that exits fine and says neither is "unproven", never "done",
 * so a job nobody wired up is seen by default. A count that could not be read is -1, never 0.
 */

export const OWED_UNREAD = -1;

/** What a job run says about its own work. */
export interface Work {
  owed: number;
  done: number | null;
  /** When the work left over restarts by itself, and on what. */
  waitUntil?: string | null;
  waitFor?: string | null;
  /** Switched off by a partner: nothing is owed and nobody is told. */
  off?: boolean;
}

export type OutcomeState = "off" | "nothing_owed" | "done" | "waiting" | "stopped" | "unread" | "unproven";

export interface Outcome {
  state: OutcomeState;
  code?: string;
  proof: string;
}

export interface LastRun {
  at: number;
  ok: boolean;
  reason: string;
  owed: number | null;
  done: number | null;
  waitUntil: number | null;
  waitFor: string | null;
  off: boolean;
}

const HOUR = 3_600_000;

/** The longest a job may go without a finished run before it is stopped. Null: it only runs when asked. */
export function maxQuietMs(scheduleKind: string, intervalMinutes: number | null): number | null {
  if (scheduleKind === "DAILY_AT") return 36 * HOUR;
  if (scheduleKind === "WEEKLY") return (7 * 24 + 12) * HOUR;
  if (scheduleKind === "MONTHLY") return 32 * 24 * HOUR;
  if (scheduleKind === "INTERVAL") return Math.max(36 * HOUR, (intervalMinutes ?? 60) * 60_000 + 12 * HOUR);
  return null;
}

/** A stored `work_json`, or null when the run said nothing. Unreadable text is a count that could not be read. */
export function parseWork(json: string | null | undefined): Work | null {
  if (!json) return null;
  try {
    const work = JSON.parse(json) as Work;
    if (work && work.off === true) return { owed: 0, done: 0, off: true };
    if (work && Number.isInteger(work.owed) && work.owed >= OWED_UNREAD) return work;
  } catch {
    /* falls through: unreadable */
  }
  return { owed: OWED_UNREAD, done: null };
}

const stop = (code: string, proof: string): Outcome => ({ state: "stopped", code, proof });
const CENTRAL = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true,
});
/** A moment as a partner reads it: "Mon 4 Jan, 10:00 am Central". */
function minute(ms: number): string {
  const p = Object.fromEntries(CENTRAL.formatToParts(ms).map((part) => [part.type, part.value]));
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute} ${p.dayPeriod!.toLowerCase()} Central`;
}

export function outcomeOf(a: {
  off: boolean;
  run: LastRun | null;
  /** Has this job ever been seen to say what it owed? */
  reports: boolean;
  quiet: number | null;
  since: number | null;
  now: number;
}): Outcome {
  const { off, run, reports, quiet, since, now } = a;
  if (off || run?.off) return { state: "off", proof: "Switched off by a partner." };
  if (!run) {
    if (reports && quiet !== null && since !== null && now - since > quiet) return stop("NO_RUN", "It was due and no run is recorded.");
    return { state: "unproven", proof: "No run has said what work was owed." };
  }
  if (quiet !== null && now - run.at > quiet) return stop("NO_RUN", `No finished run since ${minute(run.at)}.`);
  if (!run.ok) {
    const named = /NAMED (?:STOP|WAIT) \[([A-Z0-9_]{1,50})\]/.exec(run.reason)?.[1];
    return stop(named ?? "FAILED", named ? `The last run stopped: ${named.toLowerCase().replace(/_/g, " ")}.` : "The last run failed.");
  }
  if (run.owed === OWED_UNREAD) return { state: "unread", proof: "The last run could not read how much work was owed." };
  if (run.owed === null) {
    return reports
      ? { state: "unread", proof: "The last run could not read how much work was owed." }
      : { state: "unproven", proof: "It ran, but does not say how much work was owed." };
  }
  if (run.owed === 0) return { state: "nothing_owed", proof: "It read the work owed: 0." };
  if (run.done === null) return { state: "unread", proof: `${run.owed} were owed; what got done was not read.` };
  if (run.done >= run.owed) return { state: "done", proof: `${run.done} of ${run.owed} done.` };
  const left = `${run.done} of ${run.owed} done, ${run.owed - run.done} left`;
  if (run.waitUntil === null) return stop("WORK_LEFT", `${left}, and nothing named restarts it.`);
  return run.waitUntil > now
    ? { state: "waiting", proof: `${left}; restarts by ${minute(run.waitUntil)} on ${run.waitFor}.` }
    : stop("WAIT_OVERDUE", `${left}; it should have restarted by ${minute(run.waitUntil)}.`);
}

/** Weekends are not working days. Central dates are close enough: the list is read in the morning. */
export function addWorkingDays(from: number, days: number): number {
  const weekend = (ms: number): boolean => [0, 6].includes(new Date(ms - 6 * HOUR).getUTCDay());
  let at = from;
  // Found on a weekend starts its clock on Monday, so a whole working day still passes.
  while (weekend(at)) at += 24 * HOUR;
  for (let i = 0; i < days; i += 1) {
    at += 24 * HOUR;
    while (weekend(at)) at += 24 * HOUR;
  }
  return at;
}
