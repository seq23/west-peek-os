/**
 * The chiefs' daily supervision list, read from the run records and open cards (23 Dec 2026). The rule is
 * `shared/work/owed.ts` and the list is `shared/work/supervision.ts`; this file only reads and writes.
 *
 * A line holds job names, employee names and counts. A card title, a run's error text and anything about an LP
 * never goes into one.
 */
import type { Env } from "../env";
import { addWorkingDays, maxQuietMs, outcomeOf, parseWork, type LastRun } from "../../shared/work/owed";
import {
  holderOf, listText, namesOf, ownerOfJob, reconcile, safeJobName, unitsToTell, type Chief, type Line, type Unit,
} from "../../shared/work/supervision";
import { centralDateKey } from "./chiefAsks";
import { operatingStopped } from "./chiefControls";
import { remindersOff } from "./chiefReplies";
import { stuckChiefFor } from "./workSweep";

const PARTNER_BLOCKS = new Set(["SEQUOIA", "SCOOTER"]);
const WINDOW_MS = 40 * 24 * 3_600_000;

interface JobRow {
  id: string; job_key: string; name: string; status: string; schedule_kind: string; interval_minutes: number | null; created_at: string;
  created_by: string; target_id: string | null; target_name: string | null;
}
interface RunRow { job_id: string; status: string; outcome_summary: string; error: string | null; finished_at: string; work_json: string | null }
interface CardRow {
  owner_id: string; name: string | null; kind: string | null; requested_by_email: string | null; block_who: string | null;
  due_at: string | null; updated_at: string; waiting_until: string | null; held_at: string | null;
}

const future = (iso: string | null, now: Date): boolean => !!iso && Date.parse(iso) > now.getTime();

async function jobUnits(env: Env, firmScope: string, now: Date): Promise<{ units: Unit[]; walkerWakeActive: boolean }> {
  const jobs = (await env.WP_OS_DB.prepare(
    `SELECT j.id, j.job_key, j.name, j.status, j.schedule_kind, j.interval_minutes, j.created_at, j.created_by, j.target_id, e.name AS target_name
       FROM scheduled_job j LEFT JOIN ai_employee e ON e.id = j.target_id WHERE j.firm_scope = ?1`,
  ).bind(firmScope).all<JobRow>()).results ?? [];
  const latest = (await env.WP_OS_DB.prepare(
    `SELECT job_id, status, outcome_summary, error, finished_at, work_json FROM (
       SELECT job_id, status, outcome_summary, error, finished_at, work_json,
              ROW_NUMBER() OVER (PARTITION BY job_id ORDER BY finished_at DESC) AS n
         FROM job_run WHERE finished_at > ?1 AND status IN ('SUCCEEDED','FAILED','DEAD_LETTER','REFUSED'))
      WHERE n = 1`,
  ).bind(new Date(now.getTime() - WINDOW_MS).toISOString()).all<RunRow>()).results ?? [];
  const reporting = (await env.WP_OS_DB.prepare("SELECT DISTINCT job_id FROM job_run WHERE work_json IS NOT NULL")
    .all<{ job_id: string }>()).results ?? [];
  const runs = new Map(latest.map((r) => [r.job_id, r]));
  const reports = new Set(reporting.map((r) => r.job_id));

  const units = jobs.map((job): Unit => {
    const row = runs.get(job.id);
    const work = parseWork(row?.work_json);
    const run: LastRun | null = row
      ? {
          at: Date.parse(row.finished_at), ok: row.status === "SUCCEEDED", reason: `${row.outcome_summary} ${row.error ?? ""}`,
          owed: work?.owed ?? null, done: work?.done ?? null, off: work?.off === true,
          waitUntil: work?.waitUntil ? Date.parse(work.waitUntil) : null, waitFor: work?.waitFor ?? null,
        }
      : null;
    const outcome = outcomeOf({
      off: job.status !== "ACTIVE", run, reports: reports.has(job.id),
      quiet: maxQuietMs(job.schedule_kind, job.interval_minutes), since: Date.parse(job.created_at), now: now.getTime(),
    });
    const name = safeJobName({ key: job.job_key, name: job.name, createdBy: job.created_by, targetId: job.target_id, targetName: job.target_name });
    // A key a partner typed is their words too, so their job is followed by its row id.
    const id = ["system", "aie_wren", "aie_walker"].includes(job.created_by) ? job.job_key : job.id;
    return { id, name, chief: ownerOfJob(job.job_key), ...outcome };
  });
  return { units, walkerWakeActive: jobs.some((j) => j.job_key === "walker_daily_wake" && j.status === "ACTIVE") };
}

/** Each agent owes the open cards that are the team's to move: nobody waiting on a partner, held or not yet due. */
async function agentUnits(env: Env, firmScope: string, now: Date): Promise<Unit[]> {
  const cards = (await env.WP_OS_DB.prepare(
    `SELECT w.owner_id, e.name, w.kind, w.requested_by_email, w.block_who, w.due_at, w.updated_at, w.waiting_until, w.held_at
       FROM work_card w LEFT JOIN ai_employee e ON e.id = w.owner_id
      WHERE w.firm_scope = ?1 AND w.owner_type = 'AI' AND w.state NOT IN ('DONE','CANCELLED') AND w.merged_into_card_id IS NULL`,
  ).bind(firmScope).all<CardRow>()).results ?? [];
  const groups = new Map<string, { owner: string; chief: Chief; name: string; cards: CardRow[] }>();
  for (const card of cards) {
    const chief = stuckChiefFor(card);
    const id = `agent:${card.owner_id}:${chief}`;
    const group = groups.get(id) ?? { owner: card.owner_id, chief, name: card.name ?? "An employee", cards: [] };
    group.cards.push(card);
    groups.set(id, group);
  }
  return [...groups].map(([id, group]): Unit => {
    const owed = group.cards.filter((c) => !PARTNER_BLOCKS.has(c.block_who ?? "") && !c.held_at && !future(c.due_at, now));
    const waiting = owed.filter((c) => future(c.waiting_until, now)).length;
    const stalled = owed.filter((c) => !future(c.waiting_until, now) && now.getTime() >= addWorkingDays(Date.parse(c.updated_at), 1)).length;
    const base = {
      id, chief: group.chief,
      name: group.chief === "aie_walker" && group.owner !== "aie_walker" ? `${group.name}'s cards for Walker` : `${group.name}'s cards`,
    };
    if (!owed.length) return { ...base, state: "nothing_owed", proof: "No open card is the team's to move." };
    if (stalled) return { ...base, state: "stopped", code: "WORK_LEFT", proof: `${stalled} of ${owed.length} open cards have not moved in one working day.` };
    if (waiting) return { ...base, state: "waiting", proof: `${waiting} of ${owed.length} open cards are waiting for a set time.` };
    return { ...base, state: "done", proof: `All ${owed.length} open cards moved in the last working day.` };
  });
}

interface LineRow {
  id: string; cause: string; units_json: string; owner: Chief; text: string;
  first_seen_at: string; last_seen_at: string; routed_at: string | null; escalated_at: string | null; waiting: number;
}

async function openLines(env: Env, firmScope: string): Promise<Array<Line & { waiting: boolean }>> {
  const rows = (await env.WP_OS_DB.prepare("SELECT * FROM supervision_line WHERE firm_scope = ?1 AND closed_at IS NULL ORDER BY first_seen_at, cause")
    .bind(firmScope).all<LineRow>()).results ?? [];
  return rows.map((r) => ({
    id: r.id, cause: r.cause, units: JSON.parse(r.units_json) as Line["units"], owner: r.owner, text: r.text,
    firstSeenAt: r.first_seen_at, lastSeenAt: r.last_seen_at, routedAt: r.routed_at, escalatedAt: r.escalated_at, waiting: r.waiting === 1,
  }));
}

async function walkerAwake(env: Env, wakeActive: boolean): Promise<boolean> {
  return wakeActive && !(await remindersOff(env, "aie_walker"));
}

/**
 * Work the list for one chief's morning turn: read, close what is proven, keep the rest open. Call `filed` once the
 * turn's card exists: only then is a repair "asked for" and the day counted as written.
 */
export async function prepareSupervision(env: Env, chief: Chief, firmScope: string, now: Date): Promise<{ text: string; filed: (cardId: string) => Promise<void> }> {
  const { units: jobs, walkerWakeActive } = await jobUnits(env, firmScope, now);
  const units = [...jobs, ...(await agentUnits(env, firmScope, now))];
  const awake = await walkerAwake(env, walkerWakeActive);
  const { open, closed } = reconcile(await openLines(env, firmScope), units, now, () => `sup_${crypto.randomUUID()}`);
  const db = env.WP_OS_DB;
  const writes = [
    ...closed.map((c) => db.prepare("UPDATE supervision_line SET closed_at = ?2, closed_reason = ?3 WHERE id = ?1").bind(c.line.id, now.toISOString(), c.reason)),
    ...open.map((l) => db.prepare(
      `INSERT INTO supervision_line (id, firm_scope, cause, units_json, owner, text, first_seen_at, last_seen_at, routed_at, escalated_at, waiting)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
       ON CONFLICT (id) DO UPDATE SET units_json = ?4, text = ?6, last_seen_at = ?8, waiting = ?11`,
    ).bind(l.id, firmScope, l.cause, JSON.stringify(l.units), l.owner, l.text, l.firstSeenAt, l.lastSeenAt, l.routedAt, l.escalatedAt, l.waiting ? 1 : 0)),
  ];
  if (writes.length) await db.batch(writes);

  return {
    text: listText({ chief, open, closed, units, walkerAwake: awake, now }),
    filed: async (cardId: string) => {
      const mine = open.filter((l) => !l.waiting && holderOf(l, awake, now) === chief);
      const marks = [
        ...mine.map((l) => db.prepare("UPDATE supervision_line SET routed_at = COALESCE(routed_at, ?2), routed_card_id = COALESCE(routed_card_id, ?3) WHERE id = ?1")
          .bind(l.id, now.toISOString(), cardId)),
        ...(chief === "aie_wren"
          ? [db.prepare("INSERT OR REPLACE INTO supervision_day (firm_scope, day, written_at, card_id) VALUES (?1, ?2, ?3, ?4)")
              .bind(firmScope, centralDateKey(now), now.toISOString(), cardId)]
          : []),
      ];
      // Walker with nothing of his own writes nothing, and D1 refuses an empty batch.
      if (marks.length) await db.batch(marks);
    },
  };
}

/** The lines the managers could not clear, for the one place a partner hears of them: Wren's daily session email. */
export async function escalationsDue(env: Env, firmScope: string, now: Date): Promise<{ due: Told[]; lines: string[] }> {
  const wake = await env.WP_OS_DB.prepare("SELECT status FROM scheduled_job WHERE job_key = 'walker_daily_wake' AND firm_scope = ?1")
    .bind(firmScope).first<{ status: string }>();
  const awake = await walkerAwake(env, wake?.status === "ACTIVE");
  const lines = (await openLines(env, firmScope)).map((line) => ({ line, tell: unitsToTell(line, awake, now) })).filter((l) => l.tell.length);
  return {
    due: lines.map(({ line, tell }) => ({
      id: line.id,
      units: line.units.map((u) => (tell.some((t) => t.id === u.id) ? { id: u.id, name: u.name } : u)),
    })),
    lines: lines.map(({ line, tell }) => {
      if (!line.escalatedAt) return `${line.text} Not cleared since ${centralDateKey(new Date(line.firstSeenAt))}; Wren has it.`;
      const since = tell.map((u) => u.joinedAt!).sort()[0]!;
      return `Also not cleared, under a cause you were told about: ${namesOf(tell)}. ${line.text} Added ${centralDateKey(new Date(since))}; Wren has it.`;
    }),
  };
}

/** A line a partner was told about, with its units as they stand once told. */
export interface Told { id: string; units: Line["units"] }

export async function markEscalated(env: Env, due: readonly Told[], now: Date): Promise<void> {
  if (!due.length) return;
  await env.WP_OS_DB.batch(due.map((l) => env.WP_OS_DB.prepare("UPDATE supervision_line SET escalated_at = ?2, units_json = ?3 WHERE id = ?1")
    .bind(l.id, now.toISOString(), JSON.stringify(l.units))));
}

/** Were operations or Wren's wake off now, or switched either way since the due day began (05:00Z, Central midnight or an hour before)? */
async function switchedOffOn(env: Env, wakeId: string, due: string, now: Date): Promise<boolean> {
  if (await operatingStopped(env)) return true;
  const hit = await env.WP_OS_DB.prepare(
    `SELECT 1 AS hit FROM event_record WHERE created_at >= ?1 AND created_at <= ?2 AND (event_type IN ('operations.stopped','operations.resumed')
        OR (event_type IN ('scheduled_job.paused','scheduled_job.activated') AND object_id = ?3))
      UNION ALL SELECT 1 FROM chief_setting WHERE chief_id = 'aie_wren' AND key = 'reminders_off' AND updated_at >= ?1 AND updated_at <= ?2 LIMIT 1`,
  ).bind(`${due}T05:00:00.000Z`, now.toISOString(), wakeId).first();
  return hit !== null;
}

/**
 * The watcher outside Wren's run: if her list was not written, something that is not Wren says so. Read by the
 * health board, whose own escalation already tells a partner when a check is DOWN.
 */
export async function supervisionHealth(env: Env, now: Date, firmScope = "west-peek"): Promise<{ state: "OK" | "DEGRADED" | "DOWN"; reading: string }> {
  try {
    const wake = await env.WP_OS_DB.prepare("SELECT id, status FROM scheduled_job WHERE job_key = 'wren_daily_wake' AND firm_scope = ?1")
      .bind(firmScope).first<{ id: string; status: string }>();
    if (!wake) return { state: "DOWN", reading: "Wren's daily wake is not on the schedule, so nobody writes the supervision list." };
    if (wake.status !== "ACTIVE" || await remindersOff(env, "aie_wren")) return { state: "OK", reading: "Wren's daily wake is switched off, so no list is due." };
    const since = await env.WP_OS_DB.prepare("SELECT applied_at FROM schema_version WHERE migration = '0343_supervision'").first<{ applied_at: string }>();
    const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", hourCycle: "h23" }).format(now));
    const due = centralDateKey(hour >= 12 ? now : new Date(now.getTime() - 24 * 3_600_000));
    if (!since || due <= centralDateKey(new Date(since.applied_at))) return { state: "OK", reading: "The first supervision list is not due yet." };
    const day = await env.WP_OS_DB.prepare(
      `SELECT c.state FROM supervision_day d LEFT JOIN work_card c ON c.id = d.card_id WHERE d.firm_scope = ?1 AND d.day = ?2`,
    ).bind(firmScope, due).first<{ state: string | null }>();
    if (!day) {
      return await switchedOffOn(env, wake.id, due, now)
        ? { state: "OK", reading: `The work or Wren's wake was switched off on or after ${due}, so no list is owed for that day.` }
        : { state: "DOWN", reading: `No supervision list was written on ${due}, so missed work went unchecked.` };
    }
    if (day.state === "BLOCKED") return { state: "DOWN", reading: `Wren's turn holding the ${due} supervision list is blocked.` };
    return { state: "OK", reading: `The ${due} supervision list was written.` };
  } catch {
    return { state: "DEGRADED", reading: "The supervision list could not be read, so it is not known to exist." };
  }
}
