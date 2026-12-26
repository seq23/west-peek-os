/**
 * A GITHUB JOB STARTS WHEN IT IS QUEUED (14 Dec 2026, her ask: "ok do the start-on-queue fix"). The GitHub runner
 * (.github/workflows/local-jobs-runner.yml) wakes on a five-minute schedule that GitHub may start 5 to 15 minutes
 * late. So when a job whose kind runs on GitHub is parked, the Worker asks GitHub to start a runner run at once
 * (workflow_dispatch). The schedule stays: it is the backstop when this call fails, and the Mac still takes a GitHub
 * job after its fallback wait. A start that finds the queue already taken exits on its own; the runner's concurrency
 * group keeps it to one at a time. A partner session is Mac-first (25 Dec 2026), so queueing one starts nothing: the
 * schedule picks it up if the Mac leaves it waiting.
 *
 * Never throws and never blocks the park for more than a few seconds: a failed start costs only the timer's wait.
 * The token (WP_OS_RUNNER_DISPATCH_TOKEN) may start workflows on west-peek-os; absent = nothing is sent.
 */
import { jobLane } from "../../shared/work/localJobs";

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
    if (res.status === 204) return "started";
    console.warn(`[runner-kick] GitHub refused the runner start: HTTP ${res.status}; the job waits for the schedule`);
    return `refused ${res.status}`;
  } catch (e) {
    console.warn(`[runner-kick] GitHub did not answer (${(e as Error).name}); the job waits for the schedule`);
    return "unreachable";
  }
}
