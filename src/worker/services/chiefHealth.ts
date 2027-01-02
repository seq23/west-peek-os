/**
 * THE HOURLY LOOK AT WREN AND WALKER THEMSELVES. One stopped card per fault, on the faulty chief; the sweep's
 * `ladderChiefsOwnStops` carries it (Walker's to Wren, Wren's to Simone, then the developer). Nothing here sends.
 * The card names no requester and waits on an engineer, so no partner is mailed or reminded about it. A fact that
 * cannot be read is "not checked": it raises nothing and clears nothing.
 */
import {
  CHIEF_HEALTH_KIND, COSTLY_HISTORY_DAYS, QUIET_AFTER_HOURS, chiefHealthTitle, judgeAsleep, judgeCostly, judgeQuiet, judgeStuck, judgeTest,
  type ChiefCondition, type ChiefVerdict,
} from "../../shared/work/chiefHealth";
import { CHIEF_SESSION_RUN, IMPORTANT_SESSION, TURN_FINISHED } from "../../shared/work/agentWake";
import { claudeOutUntil } from "./runnerKick";
import { employeeCommittedUsd } from "../ai/spend";
import type { Env } from "../env";
import { appendEvent, claimEvent } from "../events";
import { blockCard } from "./blocks";
import { operatingStopped } from "./chiefControls";

export const HEALTH_CHIEFS = [
  { id: "aie_wren", name: "Wren", wake: "wren_daily_wake" },
  { id: "aie_walker", name: "Walker", wake: "walker_daily_wake" },
] as const;
export type Chief = (typeof HEALTH_CHIEFS)[number];

const HOUR = 3_600_000;
const AGAIN_AFTER = 12 * HOUR;

export async function quiet(env: Env, chief: Chief, now: Date): Promise<ChiefVerdict> {
  const db = env.WP_OS_DB;
  // A routine session waiting for Claude is waiting on purpose; its age starts when Claude is back. An important one
  // still counts, so it is seen.
  const out = await claudeOutUntil(env, now);
  const routine = `(${CHIEF_SESSION_RUN} AND NOT ${IMPORTANT_SESSION})`;
  const queued = await db.prepare(`SELECT MIN(CASE WHEN ${routine} THEN MAX(created_at, COALESCE(json_extract(job_json, '$.claude_out_until'), created_at)) ELSE created_at END) AS at
      FROM subscription_seat_run WHERE ai_employee_id = ?1 AND status = 'QUEUED'${out ? ` AND NOT ${routine}` : ""}`)
    .bind(chief.id).first<{ at: string | null }>();
  // Only a wake that filed a turn: one skipped (reminders off) owes no report.
  const wake = await db.prepare(
    `SELECT r.started_at AS at FROM job_run r JOIN scheduled_job j ON j.id = r.job_id
      WHERE j.job_key = ?1 AND r.trigger_kind = 'SCHEDULED' AND r.started_at < ?2
        AND EXISTS (SELECT 1 FROM job_run_artifact a WHERE a.run_id = r.id AND a.kind = 'WORK_CARD')
      ORDER BY r.started_at DESC LIMIT 1`,
  ).bind(chief.wake, new Date(now.getTime() - QUIET_AFTER_HOURS * HOUR).toISOString()).first<{ at: string }>();
  const reported = wake && (await db.prepare("SELECT 1 FROM subscription_seat_run WHERE ai_employee_id = ?1 AND task_class = 'partner-session' AND status = 'REPORTED' AND reported_at >= ?2 LIMIT 1")
    .bind(chief.id, wake.at).first());
  // The daily wake's turn is routine: no report is owed while Claude is out.
  return judgeQuiet({ oldestQueuedAt: queued?.at ?? null, wakeAt: out ? null : wake?.at ?? null, reportedSinceWake: Boolean(reported) }, now);
}

/** A chief's finished turns, newest first. An answer read carries a chief's id too and is not a turn. */
export async function finishedTurns(env: Env, chiefId: string, since = ""): Promise<Array<{ status: string; output_text: string | null; at: string }>> {
  const rows = await env.WP_OS_DB.prepare(
    `SELECT status, output_text, COALESCE(reported_at, updated_at) AS at FROM subscription_seat_run
      WHERE ai_employee_id = ?1 AND task_class = 'partner-session' AND status IN ('REPORTED', 'FAILED')
        AND COALESCE(reported_at, updated_at) >= ?2
      ORDER BY at DESC LIMIT 50`,
  ).bind(chiefId, since).all<{ status: string; output_text: string | null; at: string }>();
  return rows.results ?? [];
}

async function stuck(env: Env, chief: Chief, now: Date): Promise<ChiefVerdict> {
  return judgeStuck(await finishedTurns(env, chief.id), now);
}

async function costly(env: Env, chief: Chief, now: Date): Promise<ChiefVerdict> {
  const day = new Date(now.getTime() - 24 * HOUR).toISOString();
  const from = new Date(now.getTime() - (COSTLY_HISTORY_DAYS + 1) * 24 * HOUR).toISOString();
  const runs = await env.WP_OS_DB.prepare(
    `SELECT COALESCE(SUM(created_at >= ?2), 0) AS day, COALESCE(SUM(created_at < ?2), 0) AS prior FROM subscription_seat_run
      WHERE ai_employee_id = ?1 AND created_at >= ?3 AND status IN ('REPORTED', 'FAILED')`,
  ).bind(chief.id, day, from).first<{ day: number; prior: number }>();
  return judgeCostly({
    dayUsd: await employeeCommittedUsd(env, chief.id, day, new Date(now.getTime() + HOUR).toISOString()),
    priorUsd: await employeeCommittedUsd(env, chief.id, from, day),
    dayRuns: runs?.day ?? 0,
    priorRuns: runs?.prior ?? 0,
  });
}

async function grader(env: Env, chief: Chief, now: Date): Promise<ChiefVerdict | null> {
  const last = await env.WP_OS_DB.prepare(
    "SELECT payload_json FROM event_record WHERE event_type = 'grader.tested' AND object_id = ?1 ORDER BY rowid DESC LIMIT 1",
  ).bind(chief.id).first<{ payload_json: string }>();
  return judgeTest(last ? (JSON.parse(last.payload_json) as { failed: string[]; at: string }) : null, now);
}

async function asleep(env: Env, chief: Chief, now: Date): Promise<ChiefVerdict> {
  const row = await env.WP_OS_DB.prepare(`WITH f AS (SELECT MAX(reported_at) AS at FROM subscription_seat_run WHERE ai_employee_id = ?1 AND ${TURN_FINISHED})
      SELECT (SELECT value FROM agent_wake_setting WHERE chief_id = '*' AND key = 'check_ok_at') AS checkOkAt, (SELECT at FROM f) AS finishedAt,
        (SELECT MIN(json_extract(payload_json, '$.at')) FROM event_record WHERE event_type = 'agent.look' AND object_id = ?1
            AND json_extract(payload_json, '$.at') > COALESCE((SELECT at FROM f), '')) AS lookAt`)
    .bind(chief.id).first<{ checkOkAt: string | null; finishedAt: string | null; lookAt: string | null }>();
  if (!row) throw new Error("the wake record could not be read");
  // No look is filed or taken while Claude is out, so a quiet stretch then says nothing about the wake.
  return judgeAsleep((await claudeOutUntil(env, now)) ? { ...row, lookAt: null } : row, now);
}

const CHECKS: Record<ChiefCondition, (env: Env, chief: Chief, now: Date) => Promise<ChiefVerdict | null>> = { quiet, stuck, costly, grader, asleep };

/** Raise, keep or clear the one card for this chief and fault. */
async function settle(env: Env, chief: Chief, condition: ChiefCondition, verdict: ChiefVerdict, now: Date): Promise<"raised" | "cleared" | null> {
  const db = env.WP_OS_DB;
  const title = chiefHealthTitle(chief.name, condition);
  const open = await db.prepare(
    "SELECT id, state, held_at, updated_at FROM work_card WHERE kind = ?1 AND owner_id = ?2 AND title = ?3 AND state NOT IN ('DONE', 'CANCELLED') LIMIT 1",
  ).bind(CHIEF_HEALTH_KIND, chief.id, title).first<{ id: string; state: string; held_at: string | null; updated_at: string }>();
  // A held card is one a person put down: it is left exactly as it is.
  if (open?.held_at) return null;
  if (!verdict.faulty) {
    if (!open) return null;
    await db.prepare("UPDATE work_card SET state = 'DONE', next_action = 'The hourly check no longer sees this.', updated_at = ?2 WHERE id = ?1")
      .bind(open.id, now.toISOString()).run();
    await appendEvent(env, { eventType: "work_card.chief_health_cleared", actorType: "system", actorId: "chief_health", objectType: "work_card", objectId: open.id, payload: { condition } });
    return "cleared";
  }
  // Already stopped and on the ladder, or tried again today: one fault is one page.
  if (open && (open.state === "BLOCKED" || Date.parse(open.updated_at) > now.getTime() - AGAIN_AFTER)) return null;
  let id = open?.id;
  if (!id) {
    const since = new Date(now.getTime() - AGAIN_AFTER).toISOString();
    const lately = await db.prepare("SELECT 1 FROM work_card WHERE kind = ?1 AND owner_id = ?2 AND title = ?3 AND updated_at > ?4 LIMIT 1")
      .bind(CHIEF_HEALTH_KIND, chief.id, title, since).first();
    if (lately) return null;
    id = `wc_health_${chief.name.toLowerCase()}_${condition}_${now.getTime()}`;
    // Filed directly: the card-rate trip would drop this card exactly when a chief is looping.
    await db.prepare(
      `INSERT INTO work_card (id, firm_scope, title, kind, state, owner_type, owner_id, created_by, created_at, updated_at)
       VALUES (?1, 'west-peek', ?2, ?3, 'OPEN', 'AI', ?4, 'chief_health', ?5, ?5)`,
    ).bind(id, title, CHIEF_HEALTH_KIND, chief.id, now.toISOString()).run();
  }
  await blockCard(env, { id, title, firm_scope: "west-peek", owner_id: chief.id }, {
    reason: "found_not_working", trying: title, employee: chief.name, detail: verdict.detail,
  }, now);
  return "raised";
}

/** Once an hour per chief, and only while the chief is meant to be working. */
export async function sweepChiefHealth(env: Env, now: Date): Promise<{ raised: string[]; cleared: string[]; notChecked: string[] }> {
  const out = { raised: [] as string[], cleared: [] as string[], notChecked: [] as string[] };
  if (await operatingStopped(env)) return out;
  for (const chief of HEALTH_CHIEFS) {
    const job = await env.WP_OS_DB.prepare("SELECT status FROM scheduled_job WHERE job_key = ?1").bind(chief.wake).first<{ status: string }>();
    // The wake alarm does not depend on the daily wake being switched on.
    const conditions: readonly ChiefCondition[] = job?.status === "ACTIVE" ? ["quiet", "stuck", "costly", "grader", "asleep"] : ["asleep"];
    const hour = now.toISOString().slice(0, 13);
    const mine = await claimEvent(env, `evt_chiefhealth_${chief.id}_${hour}`, {
      eventType: "chief.health_checked", actorType: "system", actorId: "chief_health", objectType: "ai_employee", objectId: chief.id,
    });
    if (!mine) continue;
    for (const condition of conditions) {
      const key = `${chief.name} ${condition}`;
      try {
        const verdict = await CHECKS[condition](env, chief, now);
        const done = verdict && (await settle(env, chief, condition, verdict, now));
        if (done) out[done].push(key);
      } catch (err) {
        console.error("chief_health: not checked", key, err);
        out.notChecked.push(key);
      }
    }
  }
  return out;
}
