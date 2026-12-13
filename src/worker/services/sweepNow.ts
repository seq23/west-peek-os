import type { Env } from "../env";

/**
 * THE WORK SWEEP IS DUE NOW (13 Dec 2026, wc_55eb94a3). Scooter's button was built and reported at 19:44:26 and its
 * preview was emailed at 19:48:35; his card and his plan waited the same way, 11 of the job's 62 minutes. The sweep
 * runs every five minutes, and nothing told it work had arrived. Now a Mac report, a partner email and a settled first
 * read each make it due, and the next minute's tick runs it (jobs.ts#occurrenceKey gives the sweep one slot a minute,
 * so this is never read as a repeat). Only ever brings the time forward; a paused sweep stays paused. A failure costs
 * nothing: the five-minute clock is still there.
 */
export const WORK_SWEEP_JOB = "employee_work_sweep";
export async function workSweepDueNow(env: Env, now: Date): Promise<void> {
  await env.WP_OS_DB.prepare("UPDATE scheduled_job SET next_run_at = ?2 WHERE job_key = ?1 AND status = 'ACTIVE' AND next_run_at > ?2")
    .bind(WORK_SWEEP_JOB, now.toISOString())
    .run()
    .catch((err) => console.error("the work sweep could not be made due now; it runs on its own clock", err));
}
