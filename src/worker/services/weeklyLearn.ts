import type { Env } from "../env";

/**
 * WREN'S WEEKLY LEARN (16 Dec 2026, migration 0339; the owner's operating map, build step 3: "Simone and Wren each
 * run a Monday look at what worked, move kept ideas to built, and check a week later whether they helped").
 *
 * Every Monday 14:00 UTC, before Wren's daily wake, the job reads the last seven days from the firm's own records
 * and writes at most six plain lines as the run's summary:
 *
 *   1. What worked: scheduled jobs whose runs all succeeded, most runs first.
 *   2. What did not: jobs with a failed, dead-lettered or refused run, with the first error.
 *   3. Your feedback: the verdicts partners gave on deliverables this week (GOOD against the rest).
 *   4. Skills on trial a week: firm skills adopted 7 to 14 days ago, asked "did it help?".
 *
 * Deterministic and read-only: plain SQL, no `runAi`, no card, no email, no authorize-gated effect, so the
 * governing law holds (AI prepares, partners decide). Wren's next daily session email to Sequoia carries the lines
 * as its own section on Mondays (partnerSession.ts). A part that cannot be read says so; never a quiet zero.
 */
export const WEEKLY_LEARN_JOB = "wren_weekly_learn";
export const WEEKLY_LEARN_MAX_LINES = 6;
const DAY = 86_400_000;

export interface JobWeekRow { job_key: string; name: string; status: string; error: string | null }
export interface WeeklyLearnFacts {
  runs: JobWeekRow[] | null; runsError?: string;
  feedback: { verdict: string; n: number }[] | null; feedbackError?: string;
  adopted: { title: string }[] | null; adoptedError?: string;
}

const BAD = new Set(["FAILED", "DEAD_LETTER", "REFUSED"]);

/** Pure: the six lines at most, every unread part named as unread. */
export function describeWeeklyLearn(f: WeeklyLearnFacts): string[] {
  const lines: string[] = [];
  if (f.runs) {
    const by = new Map<string, { name: string; ok: number; bad: number; error: string | null }>();
    for (const r of f.runs) {
      const j = by.get(r.job_key) ?? { name: r.name || r.job_key, ok: 0, bad: 0, error: null };
      if (r.status === "SUCCEEDED") j.ok++;
      else if (BAD.has(r.status)) { j.bad++; j.error = j.error ?? (r.error ? r.error.replace(/\s+/g, " ").slice(0, 70) : null); }
      by.set(r.job_key, j);
    }
    const all = [...by.values()];
    const worked = all.filter((j) => j.ok && !j.bad).sort((a, b) => b.ok - a.ok || a.name.localeCompare(b.name));
    const missed = all.filter((j) => j.bad).sort((a, b) => b.bad - a.bad || a.name.localeCompare(b.name));
    if (!worked.length && !missed.length) lines.push("What worked: no scheduled job ran this week.");
    else {
      lines.push(worked.length
        ? `What worked: ${worked.slice(0, 3).map((j) => `${j.name} (${j.ok} runs)`).join("; ")}${worked.length > 3 ? `, and ${worked.length - 3} more` : ""}.`
        : "What worked: no job ran clean this week.");
      if (missed.length) lines.push(`What did not: ${missed.slice(0, 3).map((j) => `${j.name}, ${j.bad} failed${j.error ? ` (${j.error})` : ""}`).join("; ")}${missed.length > 3 ? `, and ${missed.length - 3} more` : ""}.`);
    }
  } else lines.push(`What worked: not read (${f.runsError ?? "no answer"}).`);

  if (f.feedback) {
    const total = f.feedback.reduce((s, r) => s + Number(r.n || 0), 0);
    const good = f.feedback.find((r) => r.verdict === "GOOD")?.n ?? 0;
    lines.push(total ? `Your feedback: ${good} of ${total} deliverables marked good this week.` : "Your feedback: none given this week.");
  } else lines.push(`Your feedback: not read (${f.feedbackError ?? "no answer"}).`);

  if (f.adopted) {
    if (f.adopted.length) lines.push(`Skills adopted a week ago, did they help? ${f.adopted.slice(0, 3).map((s) => s.title).join(", ")}${f.adopted.length > 3 ? `, and ${f.adopted.length - 3} more` : ""}.`);
  } else lines.push(`Skills adopted a week ago: not read (${f.adoptedError ?? "no answer"}).`);

  return lines.slice(0, WEEKLY_LEARN_MAX_LINES);
}

const why = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 120);

/** Reads the last seven days. Each part fails on its own. */
export async function readWeeklyLearn(env: Env, now: Date, firmScope = "west-peek"): Promise<WeeklyLearnFacts> {
  const weekAgo = new Date(now.getTime() - 7 * DAY).toISOString();
  const twoWeeksAgo = new Date(now.getTime() - 14 * DAY).toISOString();
  const db = env.WP_OS_DB;
  const [runs, feedback, adopted] = await Promise.all([
    db.prepare(
      `SELECT j.job_key, j.name, r.status, r.error
         FROM job_run r JOIN scheduled_job j ON j.id = r.job_id
        WHERE j.firm_scope = ?1 AND r.started_at >= ?2 AND j.job_key <> ?3`,
    ).bind(firmScope, weekAgo, WEEKLY_LEARN_JOB).all<JobWeekRow>().then((x) => ({ rows: x.results ?? [] }), (e) => ({ error: why(e) })),
    db.prepare(
      `SELECT verdict, COUNT(*) AS n FROM deliverable_feedback WHERE firm_scope = ?1 AND created_at >= ?2 GROUP BY verdict`,
    ).bind(firmScope, weekAgo).all<{ verdict: string; n: number }>().then((x) => ({ rows: x.results ?? [] }), (e) => ({ error: why(e) })),
    db.prepare(
      `SELECT title FROM firm_skill WHERE firm_scope = ?1 AND status = 'ADOPTED' AND adopted_at > ?2 AND adopted_at <= ?3 ORDER BY adopted_at LIMIT 10`,
    ).bind(firmScope, twoWeeksAgo, weekAgo).all<{ title: string }>().then((x) => ({ rows: x.results ?? [] }), (e) => ({ error: why(e) })),
  ]);
  return {
    runs: "rows" in runs ? runs.rows : null, ...("error" in runs ? { runsError: runs.error } : {}),
    feedback: "rows" in feedback ? feedback.rows : null, ...("error" in feedback ? { feedbackError: feedback.error } : {}),
    adopted: "rows" in adopted ? adopted.rows : null, ...("error" in adopted ? { adoptedError: adopted.error } : {}),
  };
}

/** The newest SUCCEEDED weekly-learn summary from the last day, split into lines, or null. For Monday's email. */
export async function latestWeeklyLearnLines(env: Env, now: Date, firmScope = "west-peek"): Promise<string[] | null> {
  const since = new Date(now.getTime() - DAY).toISOString();
  const row = await env.WP_OS_DB.prepare(
    `SELECT r.outcome_summary FROM job_run r JOIN scheduled_job j ON j.id = r.job_id
      WHERE j.job_key = ?1 AND j.firm_scope = ?2 AND r.status = 'SUCCEEDED' AND r.started_at >= ?3
      ORDER BY r.started_at DESC LIMIT 1`,
  ).bind(WEEKLY_LEARN_JOB, firmScope, since).first<{ outcome_summary: string }>().catch(() => null);
  const lines = (row?.outcome_summary ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines.slice(0, WEEKLY_LEARN_MAX_LINES) : null;
}
