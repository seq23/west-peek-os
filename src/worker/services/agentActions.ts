/**
 * THE ACTION LOG (Goal 1.5). One append-only table, agent_action_log (migration 0341), for every tool call Wren and
 * Walker make. A call writes a DECIDED row BEFORE it runs (allowed, or refused with a named reason) and a FINISHED row
 * after it. Nothing here stores text: ids, tool names, kinds, enums and a cost. Simone and Noelle are Boss OS's.
 *
 * FAIL CLOSED: if the DECIDED row cannot be written, the call does not run (ACTION_LOG_UNAVAILABLE). A cost that cannot
 * be read is stored as UNKNOWN with no number, never as zero.
 */
import type { Env } from "../env";
import { json, type RouteContext } from "../router";
import { centralDay, centralDayBounds } from "../../shared/centralDay";
import { committedCostOf } from "../ai/spend";
import { CHIEF_TOOL_KINDS } from "../../shared/chiefs/toolKinds";
import { HOME_FIRM_SCOPE } from "./authorize";

export type ChiefId = "aie_wren" | "aie_walker";

/**
 * THE WEEK'S REAL USE (parity gap G9). The capability checks only match text in files; this reads what Wren and Walker
 * actually ran to a good end. It goes in Wren's weekly wake prompt (chiefWatch.ts), never in mail, and fails nothing:
 * a log that cannot be read is said, never counted as used.
 */
export async function toolUseLine(env: Env, start: Date, end: Date): Promise<string> {
  try {
    const began = await env.WP_OS_DB.prepare("SELECT MIN(created_at) AS at FROM agent_action_log WHERE created_at < ?1")
      .bind(end.toISOString()).first<{ at: string | null }>();
    if (!began?.at) return "Tool use was not checked: the action log holds nothing yet.";
    const { results } = await env.WP_OS_DB.prepare(
      `SELECT tool, MAX(created_at) AS last FROM agent_action_log
        WHERE phase = 'FINISHED' AND outcome = 'OK' AND agent_id IN ('aie_wren', 'aie_walker') AND created_at < ?1 GROUP BY tool`,
    ).bind(end.toISOString()).all<{ tool: string; last: string }>();
    const last = new Map((results ?? []).map((r) => [r.tool, r.last]));
    const all = Object.keys(CHIEF_TOOL_KINDS);
    const idle = all.filter((tool) => (last.get(tool) ?? "") < start.toISOString()).sort((a, b) => (last.get(a) ?? "").localeCompare(last.get(b) ?? "") || a.localeCompare(b));
    if (!idle.length) return `Each of the ${all.length} tools Wren and Walker have had a good run this week.`;
    const each = idle.map((tool) => `${tool} ${last.has(tool) ? centralDay(new Date(last.get(tool)!)) : "never"}`).join(", ");
    return `Warning: ${idle.length} of the ${all.length} tools Wren and Walker have had no good run this week. Last good run of each: ${each}. ("never" means not since the log began, ${centralDay(new Date(began.at))}.) Try or repair the ones that should be working and leave the rest; this list is for you, not for your note.`;
  } catch (err) {
    console.error("tool_use_line: the action log could not be read", err);
    return "Tool use was not checked: the action log could not be read.";
  }
}

export interface Decided {
  callId: string;
  /** null when the lease could not be verified: the row is filed under UNATTRIBUTED and carries no run id. */
  chief: string | null;
  runId: string;
  tool: string;
  kind: "read" | "internal" | "outward" | "unknown";
  /** Only ever an agent id the database knows (checked at write time), never what the caller typed. */
  target?: string | null;
  decision: "ALLOW" | "DENY";
  reason: string;
}

/** Writes the DECIDED row. False = it was NOT written (the caller must refuse). */
export async function recordDecision(env: Env, d: Decided): Promise<boolean> {
  try {
    const known = d.chief === "aie_wren" || d.chief === "aie_walker";
    const run = known ? d.runId : null;
    await env.WP_OS_DB.prepare(
      `INSERT INTO agent_action_log (id, call_id, phase, agent_id, run_id, work_card_id, tool, kind, target_id, decision, reason, outcome, central_day)
       VALUES (?1, ?2, 'DECIDED', ?3, ?4, (SELECT work_card_id FROM subscription_seat_run WHERE id = ?4), ?5, ?6,
               (SELECT id FROM ai_employee WHERE id = ?7), ?8, ?9, ?10, ?11)`,
    ).bind(`aal_${crypto.randomUUID()}`, d.callId, known ? d.chief : "UNATTRIBUTED", run, d.tool, d.kind, d.target ?? null, d.decision, d.reason,
      d.decision === "ALLOW" ? "PENDING" : "NOT_RUN", centralDay()).run();
    return true;
  } catch {
    return false;
  }
}

export type FinishResult = "WRITTEN" | "NO_DECISION" | "UNAVAILABLE";

/**
 * Writes the FINISHED row for an ALLOWED call, copying tool, kind and agent from the DECIDED row (never from the
 * caller), with the cost of the agent's model runs since the decision. `expect` is set for calls a Mac session reports
 * itself: a call id the caller invented, another agent's, another run's, or one already finished, writes nothing.
 */
export async function recordFinish(env: Env, callId: string, outcome: "OK" | "REFUSED" | "FAILED", code: string | null,
  expect?: { chief: string; runId: string }): Promise<FinishResult> {
  try {
    const decided = await env.WP_OS_DB.prepare(
      `SELECT agent_id, created_at FROM agent_action_log d WHERE d.call_id = ?1 AND d.phase = 'DECIDED' AND d.decision = 'ALLOW'
         AND (?2 IS NULL OR (d.agent_id = ?2 AND d.run_id = ?3))
         AND NOT EXISTS (SELECT 1 FROM agent_action_log f WHERE f.call_id = d.call_id AND f.phase = 'FINISHED')`,
    ).bind(callId, expect?.chief ?? null, expect?.runId ?? null).first<{ agent_id: string; created_at: string }>();
    if (!decided) return "NO_DECISION";
    let cost: number | null = null;
    try { cost = await modelCostSince(env, decided.agent_id, decided.created_at); } catch { cost = null; }
    await env.WP_OS_DB.prepare(
      `INSERT INTO agent_action_log (id, call_id, phase, agent_id, run_id, work_card_id, tool, kind, target_id, decision, reason, outcome, outcome_code, cost_usd, cost_basis, central_day)
       SELECT ?1, d.call_id, 'FINISHED', d.agent_id, d.run_id, d.work_card_id, d.tool, d.kind, d.target_id, 'ALLOW', d.reason, ?2, ?3, ?4, ?5, ?6
         FROM agent_action_log d WHERE d.call_id = ?7 AND d.phase = 'DECIDED'`,
    ).bind(`aal_${crypto.randomUUID()}`, outcome, code, cost, cost === null ? "UNKNOWN" : "AI_RUN_WINDOW", centralDay(), callId).run();
    return "WRITTEN";
  } catch {
    return "UNAVAILABLE";
  }
}

/** What the agent's governed model runs cost since a moment (the existing usage records: ai_run, committedCostOf). */
async function modelCostSince(env: Env, agentId: string, since: string): Promise<number> {
  const { results } = await env.WP_OS_DB.prepare(
    `SELECT status, cost_estimate_json, actual_usage_json FROM ai_run WHERE firm_scope = ?1 AND ai_employee_id = ?2 AND created_at >= ?3`,
  ).bind(HOME_FIRM_SCOPE, agentId, since).all<{ status: string; cost_estimate_json: string; actual_usage_json: string | null }>();
  return Math.round((results ?? []).reduce((sum, row) => sum + committedCostOf(row), 0) * 1e6) / 1e6;
}

/** GET /api/agent-actions?day=YYYY-MM-DD (default: today, Central). Managing partners only. Any failure is an error, never zeros. */
export async function handleAgentActions(ctx: RouteContext): Promise<Response> {
  if (!ctx.identity?.roles.includes("MANAGING_PARTNER")) return json({ ok: false, code: "MANAGING_PARTNER_REQUIRED" }, { status: 403 });
  const asked = new URL(ctx.request.url).searchParams.get("day");
  const day = asked ?? centralDay();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || centralDay(new Date(`${day}T12:00:00Z`)) !== day) return json({ ok: false, code: "DAY_INVALID" }, { status: 400 });
  try {
    const db = ctx.env.WP_OS_DB;
    const { start, end } = centralDayBounds(day);
    const [counts, reasons, costs, recent] = await Promise.all([
      db.prepare(
        `SELECT agent_id,
                SUM(phase = 'DECIDED') AS calls,
                SUM(phase = 'DECIDED' AND decision = 'ALLOW') AS allowed,
                SUM(phase = 'DECIDED' AND decision = 'DENY') AS denied,
                SUM(phase = 'FINISHED' AND outcome = 'REFUSED') AS tool_refused,
                SUM(phase = 'FINISHED' AND outcome = 'FAILED') AS failed,
                SUM(phase = 'DECIDED' AND decision = 'ALLOW' AND NOT EXISTS (SELECT 1 FROM agent_action_log f WHERE f.call_id = agent_action_log.call_id AND f.phase = 'FINISHED')) AS unfinished,
                SUM(phase = 'FINISHED' AND cost_basis = 'UNKNOWN') AS cost_unknown
           FROM agent_action_log WHERE central_day = ?1 GROUP BY agent_id`).bind(day).all<Record<string, string | number>>(),
      db.prepare(`SELECT agent_id, reason, COUNT(*) AS n FROM agent_action_log WHERE central_day = ?1 AND phase = 'DECIDED' AND decision = 'DENY'
                   GROUP BY agent_id, reason ORDER BY n DESC`).bind(day).all<{ agent_id: string; reason: string; n: number }>(),
      // The day's model spend per agent comes from the usage records for the whole day, so overlapping calls never count twice.
      db.prepare(`SELECT ai_employee_id AS agent_id, status, cost_estimate_json, actual_usage_json FROM ai_run
                   WHERE firm_scope = ?1 AND ai_employee_id IN ('aie_wren', 'aie_walker') AND created_at >= ?2 AND created_at < ?3`)
        .bind(HOME_FIRM_SCOPE, start, end).all<{ agent_id: string; status: string; cost_estimate_json: string; actual_usage_json: string | null }>(),
      db.prepare(`SELECT call_id, phase, agent_id, run_id, tool, kind, target_id, decision, reason, outcome, outcome_code, cost_usd, cost_basis, created_at
                    FROM agent_action_log WHERE central_day = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 100`).bind(day).all(),
    ]);
    const byAgent = new Map<string, Record<string, string | number>>((counts.results ?? []).map((row) => [String(row.agent_id), row]));
    const spend = new Map<string, number>();
    for (const row of costs.results ?? []) spend.set(row.agent_id, (spend.get(row.agent_id) ?? 0) + committedCostOf(row));
    const ids = ["aie_wren", "aie_walker", ...(byAgent.has("UNATTRIBUTED") ? ["UNATTRIBUTED"] : [])];
    return json({
      ok: true, day,
      agents: ids.map((id) => {
        const c = byAgent.get(id) ?? {};
        return { agent_id: id, calls: Number(c.calls ?? 0), allowed: Number(c.allowed ?? 0), refused: Number(c.denied ?? 0),
          refused_by_tool: Number(c.tool_refused ?? 0), failed: Number(c.failed ?? 0), unfinished: Number(c.unfinished ?? 0),
          model_cost_usd: id === "UNATTRIBUTED" ? null : Math.round((spend.get(id) ?? 0) * 1e6) / 1e6, cost_unknown_calls: Number(c.cost_unknown ?? 0),
          refusals: (reasons.results ?? []).filter((r) => r.agent_id === id).map((r) => ({ reason: r.reason, count: r.n })) };
      }),
      recent: recent.results ?? [],
    }, { headers: { "cache-control": "no-store" } });
  } catch {
    return json({ ok: false, code: "ACTION_LOG_UNREADABLE" }, { status: 502, headers: { "cache-control": "no-store" } });
  }
}
