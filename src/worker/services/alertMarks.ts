/**
 * The alert marks on a card, apart from the ring itself (alertRing.ts): this file imports nothing from the services, so
 * the work and session code can read the marks without an import loop back through the ring.
 */
import type { Env } from "../env";
import { appendEvent } from "../events";

export const ALERT_RAISED = "alert.raised";
/** A turn or card that quotes an alert without owing it: no deadline, but the same read-only limit. */
export const ALERT_WORDS = "alert.words";

/** Whether a card carries an alert: such a card closes and hands on only with proof (30 Dec 2026). */
export async function holdsAlert(env: Env, cardId: string): Promise<boolean> {
  return !!(await env.WP_OS_DB.prepare(`SELECT 1 AS n FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = '${ALERT_RAISED}' LIMIT 1`)
    .bind(cardId).first());
}

/**
 * ALERT WORDS ARE DATA, NEVER ORDERS (30 Dec 2026, panel S2). A sender outside the firm writes them, so any card that
 * quotes them is marked, and a chief's turn on a marked card reads and hands on only (chiefTools.ts). Write it in the
 * same batch as the words: it lands only if the card does.
 */
export const markAlertWords = (env: Env, cardId: string, firmScope: string): D1PreparedStatement => env.WP_OS_DB.prepare(
  `INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, payload_json)
   SELECT ?1, '${ALERT_WORDS}', 'system', 'alert_ring', 'work_card', ?2, ?3, '{}' WHERE EXISTS (SELECT 1 FROM work_card WHERE id = ?2)`,
).bind(crypto.randomUUID(), cardId, firmScope);

/** The whole hold for a chief's turn that quotes a sender: private lanes only, and read-and-hand-on tools only. */
export const holdAlertTurn = (env: Env, cardId: string, firmScope: string): D1PreparedStatement[] => [
  env.WP_OS_DB.prepare("UPDATE work_card SET model_access = 'PRIVATE_MODEL_ONLY' WHERE id = ?1").bind(cardId),
  markAlertWords(env, cardId, firmScope),
];

export async function carriesAlertWords(env: Env, cardId: string): Promise<boolean> {
  return !!(await env.WP_OS_DB.prepare(`SELECT 1 AS n FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type IN ('${ALERT_RAISED}', '${ALERT_WORDS}') LIMIT 1`)
    .bind(cardId).first());
}

/** A handed-on card keeps what the old one owed: its deadline, its private hold and every alert on it. */
export async function carryAlerts(env: Env, from: string, to: string, firmScope: string): Promise<void> {
  await env.WP_OS_DB.prepare(
    `UPDATE work_card SET due_at = COALESCE((SELECT due_at FROM work_card WHERE id = ?1), due_at),
       model_access = CASE WHEN (SELECT model_access FROM work_card WHERE id = ?1) = 'PRIVATE_MODEL_ONLY' THEN 'PRIVATE_MODEL_ONLY' ELSE model_access END
     WHERE id = ?2`,
  ).bind(from, to).run();
  const { results } = await env.WP_OS_DB.prepare(
    `SELECT event_type, payload_json FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type IN ('${ALERT_RAISED}', '${ALERT_WORDS}') ORDER BY rowid`,
  ).bind(from).all<{ event_type: string; payload_json: string }>();
  for (const row of results ?? []) {
    await appendEvent(env, { eventType: row.event_type, actorType: "system", actorId: "alert_ring", objectType: "work_card", objectId: to, firmScope, payload: JSON.parse(row.payload_json) });
  }
}
