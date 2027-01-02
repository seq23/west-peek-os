/**
 * IS A CHIEF QUIET, STUCK OR COSTLY? (her ruling 26 Dec 2026: "walker and wren never stand down they ar always on 24/7
 * and checking everyone's work and getting alerts"). The method is Boss OS's `agents/heartbeat.ts`, over this repo's
 * own tables; nothing of Boss OS is read or moved. Pure judging: the service reads, this decides.
 */
import { readPartnerSessionReport } from "./localJobs";
import { WAKE } from "./agentWake";

export const QUIET_AFTER_HOURS = 6; // The longest real claim wait measured (27 Dec 2026) was 3.2 h.
export const STUCK_RUNS = 3;
export const COSTLY_TIMES = 3;
export const COSTLY_FLOOR_USD = 2; // A busy day measured $0.17.
export const COSTLY_FLOOR_RUNS = 150; // The busiest 24 hours measured (27 Dec 2026) had 69 finished turns.
export const COSTLY_HISTORY_DAYS = 14;

export const CHIEF_HEALTH_KIND = "CHIEF_HEALTH" as const;
export type ChiefCondition = "quiet" | "stuck" | "costly" | "grader" | "asleep";
/** `detail` is for whoever repairs it: times and counts only, never a title or anything a person wrote. */
export type ChiefVerdict = { faulty: false } | { faulty: true; detail: string };

export const chiefHealthTitle = (chief: string, condition: ChiefCondition): string =>
  ({ quiet: `${chief} has gone quiet`, stuck: `${chief}'s last runs all failed`, costly: `${chief} is working far more than usual`, grader: `${chief}'s morning TEST failed`, asleep: `${chief} is not being woken` })[condition];

const hoursSince = (iso: string, now: Date) => (now.getTime() - Date.parse(iso)) / 3_600_000;
const FINE: ChiefVerdict = { faulty: false };

export const TEST_SETTLES_MINUTES = 30; // The grader asks again 15 minutes after a TEST it could not do.

/** The outside grader's last TEST of a chief (services/graderDoor.ts). null = just failed, and about to be asked again. */
export function judgeTest(last: { failed: readonly string[]; at: string } | null, now: Date): ChiefVerdict | null {
  if (!last?.failed.length) return FINE;
  if (now.getTime() - Date.parse(last.at) < TEST_SETTLES_MINUTES * 60_000) return null;
  return { faulty: true, detail: `The morning TEST of ${last.at} could not do: ${last.failed.join(", ")}.` };
}

/** `lookAt` is the oldest look filed since the last finished turn. */
export function judgeAsleep(f: { checkOkAt: string | null; finishedAt: string | null; lookAt: string | null }, now: Date): ChiefVerdict {
  if (f.checkOkAt && (now.getTime() - Date.parse(f.checkOkAt)) / 1000 > WAKE.checkSilentAlarmSeconds) {
    return { faulty: true, detail: `The one-minute wake check last read everything at ${f.checkOkAt}.` };
  }
  const quietFor = f.finishedAt ? (now.getTime() - Date.parse(f.finishedAt)) / 1000 : Infinity;
  if (f.lookAt && quietFor > WAKE.noLookAlarmSeconds && (now.getTime() - Date.parse(f.lookAt)) / 1000 > WAKE.lookAfterSeconds) {
    return { faulty: true, detail: `No turn has finished since ${f.finishedAt ?? "the start"}, though a look was filed at ${f.lookAt}.` };
  }
  return FINE;
}

/** `wakeAt` is the newest daily wake that filed work and is older than the window. */
export function judgeQuiet(f: { oldestQueuedAt: string | null; wakeAt: string | null; reportedSinceWake: boolean }, now: Date): ChiefVerdict {
  if (f.oldestQueuedAt && hoursSince(f.oldestQueuedAt, now) > QUIET_AFTER_HOURS) {
    return { faulty: true, detail: `A turn has waited since ${f.oldestQueuedAt} and nothing has picked it up.` };
  }
  if (f.wakeAt && !f.reportedSinceWake) return { faulty: true, detail: `The daily wake of ${f.wakeAt} filed a turn and no turn has reported since.` };
  return FINE;
}

export type TurnOutcome = "ok" | "failed" | "waiting";

/**
 * How a finished turn (a `partner-session` run, REPORTED or FAILED) really ended. A session that failed is still
 * stored REPORTED, with `failed` inside its report, so the run's status alone never says it worked. A report that
 * says the plan is spent is a wait: neither a success nor a failure. No readable report is a failure.
 */
export function turnOutcome(run: { status: string; output_text: string | null }): TurnOutcome {
  const report = run.status === "REPORTED" ? readPartnerSessionReport(run.output_text).report : null;
  if (!report) return "failed";
  if (report.status === "ok") return "ok";
  return report.model_unavailable || report.waits_seconds ? "waiting" : "failed";
}

/** `finished` is newest first: this chief's finished turns. A wait is passed over. */
export function judgeStuck(finished: Array<{ status: string; output_text: string | null; at: string }>, now: Date): ChiefVerdict {
  const last = finished.map((r) => ({ at: r.at, outcome: turnOutcome(r) })).filter((r) => r.outcome !== "waiting").slice(0, STUCK_RUNS);
  if (last.length < STUCK_RUNS || last.some((r) => r.outcome !== "failed") || hoursSince(last[0]!.at, now) > 24) return FINE;
  return { faulty: true, detail: `The last ${STUCK_RUNS} finished turns all failed, the newest at ${last[0]!.at}.` };
}

export function judgeCostly(f: { dayUsd: number; priorUsd: number; dayRuns: number; priorRuns: number }): ChiefVerdict {
  const usdLimit = Math.max(COSTLY_TIMES * (f.priorUsd / COSTLY_HISTORY_DAYS), COSTLY_FLOOR_USD);
  const runLimit = Math.max(COSTLY_TIMES * (f.priorRuns / COSTLY_HISTORY_DAYS), COSTLY_FLOOR_RUNS);
  if (f.dayUsd <= usdLimit && f.dayRuns <= runLimit) return FINE;
  return { faulty: true, detail: `In 24 hours: $${f.dayUsd.toFixed(2)} (limit $${usdLimit.toFixed(2)}) and ${f.dayRuns} turns (limit ${Math.round(runLimit)}).` };
}
