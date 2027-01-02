/**
 * A GITHUB JOB STARTS WHEN IT IS QUEUED (14 Dec 2026, her ask: "ok do the start-on-queue fix"). The GitHub runner
 * (.github/workflows/local-jobs-runner.yml) wakes on a five-minute schedule that GitHub may start 5 to 15 minutes
 * late. So when a job whose kind runs on GitHub is parked, the Worker asks GitHub to start a runner run at once
 * (workflow_dispatch). The schedule stays: it is the backstop when this call fails, and the Mac still takes a GitHub
 * job after its fallback wait. A start that finds the queue already taken exits on its own; the runner's concurrency
 * group keeps it to one at a time. A partner session is Mac-first (25 Dec 2026), so queueing one starts nothing
 * while the Mac is up; with the Mac away (or after the handoff wait) `ringForSession` below starts the runner.
 *
 * Never throws and never blocks the park for more than a few seconds: a failed start costs only the timer's wait.
 * The token (WP_OS_RUNNER_DISPATCH_TOKEN) may start workflows on west-peek-os; absent = nothing is sent.
 */
import { FAST_PICKUP_ON, GITHUB_DEVICE, URGENT_SESSION, WAKE } from "../../shared/work/agentWake";
import { jobLane } from "../../shared/work/localJobs";
import { claimEvent } from "../events";
import type { Env } from "../env";

export const RUNNER_WORKFLOW_URL =
  "https://api.github.com/repos/seq23/west-peek-os/actions/workflows/local-jobs-runner.yml/dispatches";

type KickEnv = { WP_OS_RUNNER_DISPATCH_TOKEN?: string };
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type KickResult = "started" | "not a github job" | "no token" | `refused ${number}` | "unreachable";

/** Does this job (kind and phase) run on the GitHub lane? Kinds come from shared/work/localJobs.ts only. Pure. */
export function runsOnGithub(jobJson: string | null | undefined): boolean {
  if (!jobJson) return false;
  try {
    const j = JSON.parse(jobJson) as { card_kind?: string; phase?: string };
    return jobLane(j.card_kind, j.phase) === "github";
  } catch {
    return false;
  }
}

export async function kickGithubRunner(env: KickEnv, jobJson: string | null | undefined, fetchImpl: Fetch = fetch): Promise<KickResult> {
  if (!runsOnGithub(jobJson)) return "not a github job";
  const token = env.WP_OS_RUNNER_DISPATCH_TOKEN;
  if (!token) {
    console.warn("[runner-kick] WP_OS_RUNNER_DISPATCH_TOKEN is not set; the job waits for the runner's schedule");
    return "no token";
  }
  return dispatchRunner(token, fetchImpl);
}

/** Ask GitHub for one runner run on main. No inputs: nothing about the card leaves the Worker in this call. */
async function dispatchRunner(token: string, fetchImpl: Fetch): Promise<Exclude<KickResult, "not a github job" | "no token">> {
  try {
    const res = await fetchImpl(RUNNER_WORKFLOW_URL, {
      method: "POST",
      signal: AbortSignal.timeout(5000),
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "user-agent": "west-peek-os-worker",
        "content-type": "application/json",
      },
      body: JSON.stringify({ ref: "main" }),
    });
    if (res.status === 204 || res.status === 200) return "started";
    console.warn(`[runner-kick] GitHub refused the runner start: HTTP ${res.status}; the job waits for the schedule`);
    return `refused ${res.status}`;
  } catch (e) {
    console.warn(`[runner-kick] GitHub did not answer (${(e as Error).name}); the job waits for the schedule`);
    return "unreachable";
  }
}

/* ── THE MAC IS AWAY (26 Dec 2026, her ask: "ok great i want that setup") ───────────────────────────────────────── */

const ago = (now: Date, seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();

/**
 * True only when a Mac jobs claimer (`mac-<host>-jobs`, scripts/claimer/local-job-claimer.mjs) has been seen before,
 * has been silent for `silentSeconds` (WAKE.macSilentSeconds), and holds no job it is still reporting progress on (a
 * busy claimer sends progress, not heartbeats). UNKNOWN IS NOT AWAY: never seen, an unreadable row or a read that
 * fails answers false, and the handoff wait still hands the card to GitHub.
 */
export async function macIsAway(env: Env, now: Date, silentSeconds: number = WAKE.macSilentSeconds): Promise<boolean> {
  try {
    const row = await env.WP_OS_DB.prepare("SELECT MAX(last_seen_at) AS seen FROM subscription_seat_device WHERE device_id LIKE 'mac-%-jobs'").first<{ seen: string | null }>();
    const seen = Date.parse(row?.seen ?? "");
    if (!Number.isFinite(seen) || now.getTime() - seen < silentSeconds * 1000) return false;
    const busy = await env.WP_OS_DB.prepare(
      "SELECT 1 AS held FROM subscription_seat_run WHERE status = 'CLAIMED' AND claimed_by LIKE 'mac-%-jobs' AND COALESCE(progressed_at, claimed_at) > ?1 LIMIT 1",
    )
      .bind(ago(now, WAKE.macBusySeconds))
      .first();
    return !busy;
  } catch (e) {
    console.warn(`[runner-kick] could not tell whether the Mac is away (${(e as Error).name})`);
    return false;
  }
}

/** A queued partner session GitHub may take. `mac_only`: it already asked for something only the Mac may do. */
export const QUEUED_SESSION =
  "status = 'QUEUED' AND run_kind = 'LOCAL_JOB' AND json_extract(job_json, '$.card_kind') = 'PARTNER_SESSION' AND json_extract(job_json, '$.mac_only') IS NULL";

export type RingResult = "rung" | "not now" | "no token" | `refused ${number}` | "unreachable" | "unknown";

/**
 * Until when West Peek's Claude is out of usage, as its seat claimers marked it (one plan, so any machine's mark
 * counts); null while it is not. A failed read throws, so no caller ever treats unknown as "Claude is there".
 */
export async function claudeOutUntil(env: Env, now: Date): Promise<string | null> {
  const row = await env.WP_OS_DB.prepare("SELECT MAX(exhausted_until) AS until FROM subscription_seat_device WHERE seat = 'claude_code' AND exhausted_until > ?1")
    .bind(now.toISOString())
    .first<{ until: string | null }>();
  return row?.until ?? null;
}

/**
 * THE DOORBELL: start one GitHub run for one queued partner session, when the Mac is away or the session has waited its
 * handoff (urgent: WAKE.urgentHandoffSeconds; routine: WAKE.routineHandoffSeconds). The Mac may still claim it first:
 * the claim is one conditional write, so exactly one of them gets it. ONE RING PER RUN: the ring is taken by a
 * conditional write before GitHub is called, so ticks that land together send one start. A refused start is kept on the
 * row and tried again after WAKE.ringAgainSeconds. A start GitHub accepted that no runner followed is sent again every
 * WAKE.ringUnstartedSeconds. Never throws.
 */
export async function ringForSession(env: Env, runId: string, now: Date = new Date(), fetchImpl: Fetch = fetch): Promise<RingResult> {
  try {
    const run = await env.WP_OS_DB.prepare(
      `SELECT created_at, github_rung_at, github_ring_error, json_extract(job_json, '$.github_barred_until') AS barred, ${URGENT_SESSION} AS urgent, ${FAST_PICKUP_ON} AS fast
         FROM subscription_seat_run WHERE id = ?1 AND ${QUEUED_SESSION}`,
    ).bind(runId).first<{ created_at: string; github_rung_at: string | null; github_ring_error: string | null; urgent: number; fast: number; barred: string | null }>();
    if (!run) return "not now";
    // Claude is out, or this session already found no model on GitHub: the runner has nothing to run it on, and the
    // Mac (Codex, then Antigravity) keeps it.
    if ((run.barred && run.barred > now.toISOString()) || (await claudeOutUntil(env, now))) return "not now";
    if (run.github_rung_at && !run.github_ring_error) return await ringAgainIfNothingStarted(env, runId, run.github_rung_at, run.fast === 1, now, fetchImpl);
    const wait = run.urgent === 1 && run.fast === 1 ? WAKE.urgentHandoffSeconds : WAKE.routineHandoffSeconds;
    const waited = now.getTime() - Date.parse(run.created_at) >= wait * 1000;
    if (!waited && !(await macIsAway(env, now, run.fast === 1 ? WAKE.macSilentSeconds : WAKE.macSilentSecondsOff))) return "not now";
    const took = await env.WP_OS_DB.prepare(
      "UPDATE subscription_seat_run SET github_rung_at = ?2, github_ring_error = NULL WHERE id = ?1 AND status = 'QUEUED' AND (github_rung_at IS NULL OR (github_ring_error IS NOT NULL AND github_rung_at <= ?3))",
    )
      .bind(runId, now.toISOString(), ago(now, WAKE.ringAgainSeconds))
      .run();
    if (!(took.meta?.changes ?? 0)) return "not now";
    const sent = await startForSession(env, fetchImpl);
    if (sent === "started") return "rung";
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET github_ring_error = ?2 WHERE id = ?1").bind(runId, sent).run();
    return sent;
  } catch (e) {
    console.warn(`[runner-kick] the doorbell failed (${(e as Error).name}); the runner's schedule is the backstop`);
    return "unknown";
  }
}

/**
 * WHERE A SESSION IS STARTED WHEN THE MAC DOES NOT TAKE IT: GitHub. A third place (Cloudflare) plugs in here, after
 * GitHub answers, and claims the same queued run through `claimRun`, so exactly one place wins. Not built.
 */
async function startForSession(env: Env, fetchImpl: Fetch): Promise<"started" | "no token" | `refused ${number}` | "unreachable"> {
  const token = env.WP_OS_WAKE_DISPATCH_TOKEN || env.WP_OS_RUNNER_DISPATCH_TOKEN;
  return token ? dispatchRunner(token, fetchImpl) : "no token";
}

/**
 * GITHUB TOOK THE CALL AND NOTHING CAME (1 Jan 2027). The run is still queued and no GitHub runner has checked in or
 * reported since the ring: send one more start. `github_rung_at` is left as it was, so the silent-lane alarm
 * (githubDoorbell.ts) keeps its own clock. One start per ten-minute slot, claimed as an event row, and at most
 * WAKE.ringUnstartedTries of them.
 */
async function ringAgainIfNothingStarted(env: Env, runId: string, rungAt: string, fast: boolean, now: Date, fetchImpl: Fetch): Promise<RingResult> {
  const slot = Math.floor((now.getTime() - Date.parse(rungAt)) / (WAKE.ringUnstartedSeconds * 1000));
  if (!fast || !(slot >= 1 && slot <= WAKE.ringUnstartedTries)) return "not now";
  const heard = await env.WP_OS_DB.prepare(
    `SELECT 1 AS heard FROM subscription_seat_device WHERE device_id = '${GITHUB_DEVICE}' AND last_seen_at > ?1
     UNION ALL SELECT 1 FROM subscription_seat_run WHERE claimed_by = '${GITHUB_DEVICE}' AND COALESCE(progressed_at, claimed_at) > ?1 LIMIT 1`,
  ).bind(rungAt).first();
  if (heard) return "not now";
  const mine = await claimEvent(env, `evt_rering_${runId}_${rungAt}_${slot}`, {
    eventType: "github_doorbell.rung_again", actorType: "system", actorId: "agent_wake", objectType: "subscription_seat_run", objectId: runId,
  });
  if (!mine) return "not now";
  const sent = await startForSession(env, fetchImpl);
  return sent === "started" ? "rung" : sent;
}
