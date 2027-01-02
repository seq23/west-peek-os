/**
 * THE FREE MINUTE CHECK AND THE FOUR-HOUR LOOK (1 Jan 2027). Runs on the one-minute tick, before the due job is
 * picked, and asks no model and sends no email.
 *
 * THE CHECK: a claimable card, a blocked card nobody was told of, or a failed job run nobody was told of pulls the
 * five-minute work sweep forward, so it is worked and rung now. Once per item state (the event id is the claim), never
 * for the sweep's own failed run, and no further once the sweep has run WAKE.sweepRunsPerHour times in an hour;
 * after that the sweep's own lease and retry wait apply. Queued chief sessions are handed to GitHub by
 * services/runnerKick.ts.
 *
 * THE LOOK: a chief with nothing queued who has finished no turn for four hours gets one short turn on a digest of
 * ids and titles. Never two waiting, claimed after all other work, and it emails nobody.
 */
import type { Env } from "../env";
import { LOOK_CHIEFS, TURN_FINISHED, WAKE, lookTitle } from "../../shared/work/agentWake";
import { claimEvent } from "../events";
import { claudeOutUntil } from "./runnerKick";
import { MAX_WORK_ATTEMPTS, UNRUNG_BLOCKED_SQL, UNRUNG_RUNS_SQL, claimableCards, sweepIdentity } from "./workSweep";

type Item = { wake_id: string; object_type: "work_card" | "job_run"; object_id: string; firm_scope: string; since: string | null };

const NOT_WOKEN = (id: string) => `NOT EXISTS (SELECT 1 FROM event_record w WHERE w.id = ${id})`;
const ago = (now: Date, seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();

/** What could be woken for and has not been. Three bounded reads; a failed one throws and the caller records none. */
async function waitingItems(env: Env, now: Date): Promise<Item[]> {
  const dayAgo = ago(now, 24 * 3600);
  const { where, binds } = await claimableCards(now, MAX_WORK_ATTEMPTS);
  const cardId = `('evt_wake_card_' || work_card.id || '_' || COALESCE((SELECT n.id FROM work_card_note n
      WHERE n.work_card_id = work_card.id AND n.acknowledged_at IS NULL ORDER BY n.created_at DESC LIMIT 1), ''))`;
  const blockedId = `('evt_wake_blocked_' || c.id || '_' || COALESCE(c.blocked_at, ''))`;
  const runId = `('evt_wake_run_' || r.id)`;
  const reads = await Promise.all([
    env.WP_OS_DB.prepare(`SELECT ${cardId} AS wake_id, 'work_card' AS object_type, id AS object_id, firm_scope, created_at AS since
        FROM work_card INDEXED BY idx_wake_card_claimable
        WHERE ${where} AND COALESCE(work_attempts, 0) < ?2 AND ${NOT_WOKEN(cardId)} ORDER BY created_at DESC LIMIT 20`).bind(...binds).all<Item>(),
    env.WP_OS_DB.prepare(`SELECT ${blockedId} AS wake_id, 'work_card' AS object_type, c.id AS object_id, c.firm_scope, c.blocked_at AS since
        FROM work_card c WHERE ${UNRUNG_BLOCKED_SQL} AND ${NOT_WOKEN(blockedId)} ORDER BY c.blocked_at DESC LIMIT 20`)
      .bind(dayAgo).all<Item>(),
    env.WP_OS_DB.prepare(`SELECT ${runId} AS wake_id, 'job_run' AS object_type, r.id AS object_id, r.firm_scope, r.started_at AS since
        FROM job_run r JOIN scheduled_job j ON j.id = r.job_id
        WHERE ${UNRUNG_RUNS_SQL} AND j.job_key <> 'employee_work_sweep' AND ${NOT_WOKEN(runId)}
        ORDER BY r.started_at DESC LIMIT 20`).bind(dayAgo).all<Item>(),
  ]);
  return reads.flatMap((read) => read.results ?? []);
}

/** How many new items woke the sweep. */
async function wakeForItems(env: Env, now: Date): Promise<number> {
  let woken = 0;
  for (const item of await waitingItems(env, now)) {
    const fresh = item.since !== null && item.since > ago(now, 120);
    const mine = await claimEvent(env, item.wake_id, {
      eventType: "agent.wake", actorType: "system", actorId: "agent_wake", objectType: item.object_type,
      objectId: item.object_id, firmScope: item.firm_scope,
      payload: { reason: fresh ? "event" : "check", found: true, at: now.toISOString() },
    });
    if (mine) woken++;
  }
  if (woken > 0) {
    // AT MOST sweepRunsPerHour: past it the sweep keeps its own five minutes, so a stream of stops cannot run it every minute.
    await env.WP_OS_DB.prepare(`UPDATE scheduled_job SET next_run_at = ?1 WHERE job_key = 'employee_work_sweep' AND status = 'ACTIVE' AND next_run_at > ?1
        AND (SELECT COUNT(*) FROM job_run r WHERE r.job_id = scheduled_job.id AND r.started_at > ?2) < ?3`)
      .bind(ago(now, 5 * 60), ago(now, 3600), WAKE.sweepRunsPerHour).run();
  }
  return woken;
}

/** The ids and titles a look is handed. Titles stay in D1 and the session; nothing here reaches a log. */
async function digest(env: Env, chief: string, now: Date): Promise<{ text: string; items: number }> {
  const db = env.WP_OS_DB;
  const [own, blocked, runs] = await Promise.all([
    db.prepare("SELECT id, state, title FROM work_card WHERE owner_id = ?1 AND state NOT IN ('DONE', 'CANCELLED') AND COALESCE(kind, '') <> 'CHIEF_HEALTH' ORDER BY created_at LIMIT 10")
      .bind(chief).all<{ id: string; state: string; title: string }>(),
    db.prepare("SELECT id, state, title FROM work_card WHERE state = 'BLOCKED' AND COALESCE(owner_id, '') NOT IN ('aie_wren', 'aie_walker') ORDER BY blocked_at LIMIT 10")
      .all<{ id: string; state: string; title: string }>(),
    db.prepare("SELECT r.id, r.status AS state, j.name AS title FROM job_run r JOIN scheduled_job j ON j.id = r.job_id WHERE r.status IN ('FAILED', 'DEAD_LETTER') AND r.started_at > ?1 ORDER BY r.started_at DESC LIMIT 5")
      .bind(ago(now, 24 * 3600)).all<{ id: string; state: string; title: string }>(),
  ]);
  const part = (name: string, rows: Array<{ id: string; state: string; title: string }> = []) =>
    `${name}:\n${rows.map((r) => `- ${r.id} (${r.state}) ${r.title}`).join("\n") || "- none"}`;
  const items = (own.results?.length ?? 0) + (blocked.results?.length ?? 0) + (runs.results?.length ?? 0);
  return {
    items,
    text: [
      "A short look: you have finished no turn for four hours and nothing is queued for you. Below is what the system holds, ids and titles only.",
      "If something needs you, do it or move it on with your tools, keeping this turn short. If nothing does, answer with one line saying so.",
      "This look is no reason to email either partner.",
      "Your result names one ask, the look itself, marked DONE, with your one line as the reply.",
      part("Your open cards", own.results),
      part("Blocked cards of others", blocked.results),
      part("Jobs that failed in the last day", runs.results),
    ].join("\n\n"),
  };
}

/** File this chief's look if one is due. True when it was filed. */
async function lookIfDue(env: Env, chief: (typeof LOOK_CHIEFS)[number], now: Date): Promise<boolean> {
  const title = lookTitle(chief.name);
  // One read: the switch, the seat, a waiting run or look, the last finished turn and the looks of the last day.
  const s = await env.WP_OS_DB.prepare(`SELECT
      (SELECT status FROM ai_employee WHERE id = ?1) AS seat,
      (SELECT value FROM agent_wake_setting WHERE chief_id = ?1 AND key = 'looks_off') AS looks_off,
      (SELECT value FROM chief_setting WHERE chief_id = ?1 AND key = 'reminders_off') AS reminders_off,
      EXISTS (SELECT 1 FROM subscription_seat_run WHERE ai_employee_id = ?1 AND status IN ('QUEUED', 'CLAIMED')) AS waiting,
      EXISTS (SELECT 1 FROM work_card WHERE owner_id = ?1 AND title = ?2 AND state NOT IN ('DONE', 'CANCELLED')) AS open_look,
      (SELECT MAX(reported_at) FROM subscription_seat_run WHERE ai_employee_id = ?1 AND ${TURN_FINISHED}) AS finished,
      (SELECT COUNT(*) FROM event_record WHERE event_type = 'agent.look' AND object_id = ?1 AND json_extract(payload_json, '$.at') > ?3) AS today,
      (SELECT MAX(json_extract(payload_json, '$.at')) FROM event_record WHERE event_type = 'agent.look' AND object_id = ?1) AS last_look`)
    .bind(chief.id, title, ago(now, 24 * 3600))
    .first<{ seat: string | null; looks_off: string | null; reminders_off: string | null; waiting: number; open_look: number; finished: string | null; today: number; last_look: string | null }>();
  if (!s) throw new Error("the look's state could not be read");
  if (s.seat !== "ACTIVE" || s.looks_off === "1" || s.waiting || s.open_look) return false;
  // A look is unasked work: a partner who said stop gets none, as with every scheduled turn but Walker's daily check (0340, 0346).
  if (s.reminders_off === "1") return false;
  // A look is routine: it waits for Claude.
  if (await claudeOutUntil(env, now)) return false;
  if (s.finished && s.finished > ago(now, WAKE.lookAfterSeconds)) return false;
  if (s.today >= WAKE.looksPerDay || (s.last_look && s.last_look > ago(now, WAKE.lookRetrySeconds))) return false;

  const { text, items } = await digest(env, chief.id, now);
  // Claimed before it is filed: two ticks at once file one look, and a failed filing waits for the next hour.
  const mine = await claimEvent(env, `evt_look_${chief.id}_${now.toISOString().slice(0, 13)}`, {
    eventType: "agent.look", actorType: "system", actorId: "agent_wake", objectType: "ai_employee", objectId: chief.id,
    payload: { reason: "look", found: items > 0, items, at: now.toISOString() },
  });
  if (!mine) return false;
  const { openChiefTurn } = await import("./partnerSession");
  await openChiefTurn(env, sweepIdentity(), chief.id, "SCHEDULE", text, "west-peek", title);
  return true;
}

/**
 * One pass. Whatever could not be read is "unknown", never "nothing waiting": it is named in `failed`, and the
 * check's own stamp is left old so the hourly chief check raises it (services/chiefHealth.ts).
 */
export async function sweepAgentWake(env: Env, now: Date): Promise<{ woken: number; looks: string[]; failed: string[] }> {
  const out = { woken: 0, looks: [] as string[], failed: [] as string[] };
  const failed = (what: string) => (err: unknown) => {
    console.error(`agent_wake: ${what} could not be read`, err);
    out.failed.push(what);
  };
  await wakeForItems(env, now).then((woken) => { out.woken = woken; }, failed("waiting items"));
  for (const chief of LOOK_CHIEFS) {
    await lookIfDue(env, chief, now).then((filed) => { if (filed) out.looks.push(chief.name); }, failed(`${chief.name}'s look`));
  }
  if (!out.failed.length) {
    await env.WP_OS_DB.prepare(`INSERT INTO agent_wake_setting (chief_id, key, value, updated_by, updated_at) VALUES ('*', 'check_ok_at', ?1, 'agent_wake', ?1)
        ON CONFLICT (chief_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .bind(now.toISOString()).run().catch(failed("the check stamp"));
  }
  return out;
}
