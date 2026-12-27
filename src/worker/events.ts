import type { Env } from "./env";

/**
 * Event spine helper (D15): the ONLY way application code appends to event_record.
 * One append-only typed spine feeds Activity, Audit, and Diagnostics — do not create
 * a second event system. event_record itself rejects UPDATE/DELETE at the DB layer (P1).
 */
export interface AppendEventInput {
  eventType: string;
  actorType: "firm_user" | "ai_employee" | "system";
  actorId: string;
  objectType: string;
  objectId: string;
  firmScope?: string;
  payload?: unknown;
}

export async function appendEvent(env: Env, input: AppendEventInput): Promise<string> {
  const { id, statement } = eventStatement(env, input);
  await statement.run();
  return id;
}

/**
 * The same INSERT as a prepared statement, for a caller that must commit the event in ONE `db.batch`
 * with the change it records (the stowed-card purge: the trace and the deletion land together or not
 * at all). Still the one way to write event_record; `appendEvent` is this plus `.run()`.
 * With `afterChange`, place this immediately after the guarded write in the batch.
 */
export function eventStatement(env: Env, input: AppendEventInput, options?: { afterChange: true }): { id: string; statement: D1PreparedStatement } {
  const id = `evt_${crypto.randomUUID()}`;
  const statement = env.WP_OS_DB.prepare(
    `INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, payload_json)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8${options?.afterChange ? " WHERE changes() > 0" : ""}`,
  ).bind(
    id,
    input.eventType,
    input.actorType,
    input.actorId,
    input.objectType,
    input.objectId,
    input.firmScope ?? "west-peek",
    JSON.stringify(input.payload ?? {}),
  );
  return { id, statement };
}

/**
 * AN EVENT AS A ONCE-ONLY CLAIM: the caller names the id, and only the first writer of that id wins. It is how two
 * ticks at the same moment send one email, and how a finding asked twice is filed once. False when it was already there.
 */
export async function claimEvent(env: Env, id: string, input: AppendEventInput): Promise<boolean> {
  const out = await env.WP_OS_DB.prepare(
    `INSERT OR IGNORE INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, payload_json)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  ).bind(id, input.eventType, input.actorType, input.actorId, input.objectType, input.objectId, input.firmScope ?? "west-peek", JSON.stringify(input.payload ?? {})).run();
  return (out.meta?.changes ?? 0) > 0;
}
