/**
 * THE DOORBELL'S MINUTE TICK (26 Dec 2026): ring GitHub for every partner session the Mac is not there to take
 * (services/runnerKick.ts), and tell the developer once when the lane cannot answer: the start was refused, or a run
 * was started and nothing on GitHub has been heard since. The card stays queued either way; nothing is dropped.
 */
import type { Env } from "../env";
import { QUEUED_SESSION, ringForSession } from "./runnerKick";
import { emailDeveloperStuck, type SweepCard } from "./workSweep";

/** The claimer's name on the runner (.github/workflows/local-jobs-runner.yml). */
export const GITHUB_DEVICE = "gh-runner-jobs";
/** A started run that has said nothing after this long is a silent lane (a runner installs and claims in a few minutes). */
export const SILENT_AFTER_SECONDS = 20 * 60;

type Ringing = { id: string; work_card_id: string | null };

export async function sweepGithubDoorbell(env: Env, now: Date = new Date(), fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>): Promise<{ rung: number; alarmed: number }> {
  const queued = (await env.WP_OS_DB.prepare(`SELECT id, work_card_id FROM subscription_seat_run WHERE ${QUEUED_SESSION} ORDER BY created_at ASC LIMIT 20`).all<Ringing>()).results ?? [];
  let rung = 0;
  let alarmed = 0;
  for (const run of queued) {
    if ((await ringForSession(env, run.id, now, fetchImpl)) === "rung") rung += 1;
    const why = await laneProblem(env, run.id, now);
    if (why && run.work_card_id && (await tellDeveloper(env, run.work_card_id, why, now))) alarmed += 1;
  }
  return { rung, alarmed };
}

/** Why the GitHub lane is not answering for this queued run, or null while it may still be on its way. */
async function laneProblem(env: Env, runId: string, now: Date): Promise<string | null> {
  const row = await env.WP_OS_DB.prepare("SELECT github_rung_at, github_ring_error FROM subscription_seat_run WHERE id = ?1 AND status = 'QUEUED'")
    .bind(runId)
    .first<{ github_rung_at: string | null; github_ring_error: string | null }>();
  if (!row?.github_rung_at) return null;
  if (row.github_ring_error) return `The GitHub runner could not be started (${row.github_ring_error}).`;
  if (now.getTime() - Date.parse(row.github_rung_at) < SILENT_AFTER_SECONDS * 1000) return null;
  const heard = await env.WP_OS_DB.prepare(
    `SELECT 1 AS heard FROM subscription_seat_device WHERE device_id = ?1 AND last_seen_at > ?2
     UNION ALL SELECT 1 FROM subscription_seat_run WHERE claimed_by = ?1 AND COALESCE(progressed_at, claimed_at) > ?2 LIMIT 1`,
  )
    .bind(GITHUB_DEVICE, row.github_rung_at)
    .first();
  return heard ? null : "A GitHub runner was started and nothing has been heard from it since. The GitHub lane is silent.";
}

async function tellDeveloper(env: Env, cardId: string, why: string, now: Date): Promise<boolean> {
  const card = await env.WP_OS_DB.prepare("SELECT id, title, kind, owner_id, state, work_attempts, firm_scope FROM work_card WHERE id = ?1").bind(cardId).first<SweepCard>();
  if (!card) return false;
  const employee = (await env.WP_OS_DB.prepare("SELECT name FROM ai_employee WHERE id = ?1").bind(card.owner_id).first<{ name: string }>())?.name ?? "Porter";
  return emailDeveloperStuck(
    env,
    card,
    {
      employee,
      why: "The Mac is away and the GitHub lane is not taking the card.",
      detail: `${why} The card stays queued: the Mac takes it when it wakes, and GitHub is tried again.`,
      refusal: null,
    },
    now,
  );
}
