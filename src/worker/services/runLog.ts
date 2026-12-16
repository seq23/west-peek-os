import type { Env } from "../env";
import { MINUTES_SAVED, type MinutesEstimate } from "../../shared/registry/minutesSaved";
import { COMMITTED_RUN_STATUSES } from "../ai/spend";

/**
 * THE RUN AND COST LOG (16 Dec 2026; the owner's operating map, build step 5): the last 24 hours of scheduled job runs
 * per owner (each employee, and the firm's own system jobs), the AI spend tied to each employee, and an estimate of
 * the partner time those runs saved (`shared/registry/minutesSaved.ts`). Wren's daily session email to Sequoia
 * carries it as its own section, in place of the narrower "Chief activity" line.
 *
 * Read-only plain SQL, no model, no card. Each of its two parts is read or says "not read"; never a quiet zero.
 */
const DAY = 86_400_000;
export const RUN_LOG_MAX_LINES = 6;
const FIRM = "Firm jobs";
const BAD = new Set(["FAILED", "DEAD_LETTER", "REFUSED"]);
/** Refused or blocked AI runs bought nothing, so they are not spend (same rule as ai/spend.ts). */
const COMMITTED_SQL = COMMITTED_RUN_STATUSES.map((st) => `'${st}'`).join(",");

/** `produced` is 1 when the run left at least one output record; only those earn a time-saved estimate. */
export interface RunRow { job_key: string; status: string; owner: string | null; produced?: number | boolean | null }
export interface SpendRow { owner: string; runs: number; spend_usd: number; seat_runs: number }
export interface RunLogFacts { runs: RunRow[] | null; runsError?: string; spend: SpendRow[] | null; spendError?: string }

export function minutesText(m: number): string {
  const n = Math.round(m);
  if (n < 60) return `${n} min`;
  const h = Math.floor(n / 60), r = n % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}
const usd = (n: number) => `$${Math.max(0, n).toFixed(2)}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Pure: the total line first, then one line per owner, at most six lines. */
export function describeRunLog(f: RunLogFacts, estimates: Readonly<Record<string, MinutesEstimate>> = MINUTES_SAVED): string[] {
  type Row = { owner: string; runs: number; failed: number; minutes: number; spend: number; aiRuns: number };
  const by = new Map<string, Row>();
  const get = (owner: string) => by.get(owner) ?? (by.set(owner, { owner, runs: 0, failed: 0, minutes: 0, spend: 0, aiRuns: 0 }), by.get(owner)!);
  const clean = new Map<string, string>();
  const seen = new Set<string>();
  for (const r of f.runs ?? []) {
    if (r.status === "QUEUED" || r.status === "RUNNING" || r.status === "CANCELLED") continue;
    const row = get(r.owner || FIRM);
    row.runs++;
    if (BAD.has(r.status)) row.failed++;
    // A run earns its estimate only when it finished and left real output; a no-op poll saves nobody time.
    if (r.status === "SUCCEEDED" && r.produced) clean.set(r.job_key, row.owner);
    seen.add(r.job_key);
  }
  for (const [key, owner] of clean) {
    const m = Number(estimates[key]?.minutes);
    if (Number.isFinite(m) && m > 0) get(owner).minutes += m;
  }
  for (const s of f.spend ?? []) {
    const row = get(s.owner || FIRM);
    row.spend += Number(s.spend_usd) || 0;
    row.aiRuns += (Number(s.runs) || 0) + (Number(s.seat_runs) || 0);
  }
  const rows = [...by.values()].sort((a, b) => b.minutes - a.minutes || b.runs - a.runs || b.spend - a.spend || a.owner.localeCompare(b.owner));
  const t = rows.reduce((s, r) => ({ runs: s.runs + r.runs, failed: s.failed + r.failed, minutes: s.minutes + r.minutes, spend: s.spend + r.spend }), { runs: 0, failed: 0, minutes: 0, spend: 0 });
  const unestimated = [...seen].filter((k) => !(Number(estimates[k]?.minutes) > 0)).length;

  const runPart = f.runs ? `${plural(t.runs, "job run")}${t.failed ? ` (${t.failed} failed)` : ""}` : `job runs not read (${f.runsError ?? "no answer"})`;
  const spendPart = f.spend ? `${usd(t.spend)} AI spend` : `AI spend not read (${f.spendError ?? "no answer"})`;
  const minPart = f.runs
    ? `about ${minutesText(t.minutes)} of partner time saved (estimate${unestimated ? `; ${unestimated} job${unestimated === 1 ? " has" : "s have"} no estimate yet` : ""})`
    : "time saved not read";
  const lines = [`Last 24h: ${runPart}, ${spendPart}, ${minPart}.`];
  const shown = rows.filter((r) => r.runs || r.aiRuns || r.spend);
  const room = RUN_LOG_MAX_LINES - 1;
  for (const r of shown.slice(0, shown.length > room ? room - 1 : room)) {
    const bits = [
      r.runs ? `${plural(r.runs, "job run")}${r.failed ? ` (${r.failed} failed)` : ""}` : null,
      r.aiRuns ? `${plural(r.aiRuns, "AI run")}` : null,
      f.spend ? usd(r.spend) : null,
      r.minutes ? `about ${minutesText(r.minutes)} saved` : null,
    ].filter(Boolean);
    lines.push(`${r.owner}: ${bits.join(", ")}.`);
  }
  if (shown.length > room) lines.push(`And ${shown.length - (room - 1)} more.`);
  return lines;
}

const why = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 120);

/** Reads the last 24 hours. Each part fails on its own. */
export async function readRunLog(env: Env, now: Date = new Date(), firmScope = "west-peek"): Promise<RunLogFacts> {
  const since = new Date(now.getTime() - DAY).toISOString();
  const db = env.WP_OS_DB;
  const [runs, spend] = await Promise.all([
    db.prepare(
      `SELECT j.job_key, r.status, CASE WHEN j.target_kind = 'EMPLOYEE' THEN COALESCE(e.name, j.target_id) END AS owner,
              EXISTS (SELECT 1 FROM job_run_artifact a WHERE a.run_id = r.id) AS produced
         FROM job_run r JOIN scheduled_job j ON j.id = r.job_id
         LEFT JOIN ai_employee e ON e.id = j.target_id
        WHERE j.firm_scope = ?1 AND r.started_at >= ?2`,
    ).bind(firmScope, since).all<RunRow>().then((x) => ({ rows: x.results ?? [] }), (e) => ({ error: why(e) })),
    (async () => {
      const ai = await db.prepare(
        `SELECT ai_employee_id AS id, COUNT(*) AS runs,
                COALESCE(SUM(CASE WHEN actual_usage_json IS NOT NULL
                                  THEN COALESCE(CAST(json_extract(actual_usage_json, '$.cost_usd') AS REAL), 0)
                                  ELSE COALESCE(CAST(json_extract(cost_estimate_json, '$.estimated_cost_usd') AS REAL), 0) END), 0) AS spend_usd
           FROM ai_run WHERE firm_scope = ?1 AND created_at >= ?2 AND status IN (${COMMITTED_SQL})
          GROUP BY ai_employee_id`,
      ).bind(firmScope, since).all<{ id: string | null; runs: number; spend_usd: number }>();
      const seats = await db.prepare(
        `SELECT ai_employee_id AS id, COUNT(*) AS seat_runs FROM subscription_seat_run
          WHERE firm_scope = ?1 AND created_at >= ?2 AND status IN ('CLAIMED', 'REPORTED') GROUP BY ai_employee_id`,
      ).bind(firmScope, since).all<{ id: string | null; seat_runs: number }>().catch(() => ({ results: [] as { id: string | null; seat_runs: number }[] }));
      const names = await db.prepare("SELECT id, name FROM ai_employee").all<{ id: string; name: string }>();
      const nameOf = new Map((names.results ?? []).map((n) => [n.id, n.name]));
      const out = new Map<string, SpendRow>();
      // A run no employee owns (e.g. intelligence synthesis) still cost money: it counts under the firm's own jobs.
      const row = (id: string | null) => {
        const owner = id == null ? FIRM : nameOf.get(id) ?? id;
        return out.get(owner) ?? (out.set(owner, { owner, runs: 0, spend_usd: 0, seat_runs: 0 }), out.get(owner)!);
      };
      for (const a of ai.results ?? []) { const r = row(a.id); r.runs += Number(a.runs) || 0; r.spend_usd += Number(a.spend_usd) || 0; }
      for (const s of seats.results ?? []) row(s.id).seat_runs += Number(s.seat_runs) || 0;
      return { rows: [...out.values()] };
    })().catch((e) => ({ error: why(e) })),
  ]);
  return {
    runs: "rows" in runs ? runs.rows : null, ...("error" in runs ? { runsError: runs.error } : {}),
    spend: "rows" in spend ? spend.rows : null, ...("error" in spend ? { spendError: spend.error } : {}),
  };
}

/** The lines for Wren's daily email, or null when neither part could be read. */
export async function runLogLines(env: Env, now: Date = new Date(), firmScope = "west-peek"): Promise<string[] | null> {
  const f = await readRunLog(env, now, firmScope);
  if (!f.runs && !f.spend) return null;
  return describeRunLog(f);
}
