import type { Env } from "../env";
import { appendEvent } from "../events";
import { CHIEF_NAME } from "../../shared/work/supervision";
import { DEVELOPER_ALARM_TO, stuckAlarmEmail } from "../../shared/work/stuckAlarm";

/**
 * A SEND GATE THAT CANNOT BE READ IS SAID OUT LOUD (26 Dec 2026).
 *
 * Every gate an outside email passes through refuses when it cannot be read. Refusing alone looks like a quiet day,
 * so each of those places also calls this: Wren gets a turn, and the developer gets the stuck alarm, each once in
 * 24 hours per gate. It never throws and never changes the gate's answer; a refusal stays a refusal.
 */
export const GATE_NAMES = {
  outside_email_switch: "the outside-email switch and allow list",
  outgoing_check: "the check every chief's outgoing email passes",
  stop_list: "the list of people who asked us to stop",
  unsubscribe_link: "the unsubscribe link every outside email carries",
  // The developer's own trip, to see the alarm arrive: its own name, so it never silences a real gate for a day.
  test_gate: "the TEST gate (tripped on purpose, nothing is broken)",
} as const;
export type GateName = keyof typeof GATE_NAMES;

const AGAIN_AFTER_MS = 24 * 3600 * 1000;
/** Per database, in this isolate: what keeps one outage from mailing on every call when the record cannot be kept. */
const memory = new WeakMap<object, Map<string, number>>();

async function doneLately(env: Env, firmScope: string, eventType: string, gate: GateName): Promise<boolean> {
  const held = memory.get(env.WP_OS_DB)?.get(`${eventType}:${gate}`);
  if (held !== undefined && Date.now() - held < AGAIN_AFTER_MS) return true;
  const row = await env.WP_OS_DB.prepare(
    `SELECT MAX(json_extract(payload_json, '$.at')) AS at FROM event_record
      WHERE firm_scope = ?1 AND event_type = ?2 AND object_id = ?3`,
  ).bind(firmScope, eventType, gate).first<{ at: string | null }>().catch(() => null);
  return !!row?.at && Date.now() - Date.parse(row.at) < AGAIN_AFTER_MS;
}

function remember(env: Env, eventType: string, gate: GateName): void {
  const seen = memory.get(env.WP_OS_DB) ?? new Map<string, number>();
  memory.set(env.WP_OS_DB, seen.set(`${eventType}:${gate}`, Date.now()));
}

async function markDone(env: Env, firmScope: string, eventType: string, gate: GateName, payload: Record<string, unknown> = {}): Promise<void> {
  remember(env, eventType, gate);
  await appendEvent(env, { eventType, actorType: "system", actorId: "gate_alarm", objectType: "gate", objectId: gate, firmScope,
    payload: { ...payload, at: new Date().toISOString() } }).catch(() => undefined);
}

/** In flight, per database: sending the alarm must not read the same gate and raise it again underneath itself. */
const raising = new WeakMap<object, Set<GateName>>();

export async function alarmGateUnreadable(env: Env, gate: GateName, error: unknown, firmScope = "west-peek"): Promise<void> {
  const busy = raising.get(env.WP_OS_DB) ?? new Set<GateName>();
  if (busy.has(gate)) return;
  raising.set(env.WP_OS_DB, busy.add(gate));
  const name = GATE_NAMES[gate];
  const detail = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  const why = `Nothing that needs ${name} is sent until it can be read again.`;
  let card = "";
  try {
    if (gate !== "test_gate" && !(await doneLately(env, firmScope, "gate.alarm_turn", gate))) {
      try {
        const { fileChiefTurn } = await import("./partnerSession");
        const { sweepIdentity } = await import("./workSweep");
        const turn = await fileChiefTurn(env, sweepIdentity(firmScope), "aie_wren", "SCHEDULE",
          `A send gate cannot be read: ${name}. ${why} The error: ${detail}. Find the cause, fix it or get it fixed, and check daily until a send passes this gate again.`,
          firmScope, `Stuck: ${name} cannot be read`, undefined,
          // Nothing is sent until it is read, so it never waits for a spent Claude.
          { also: (cardId) => [env.WP_OS_DB.prepare("UPDATE work_card SET priority = 'HIGH' WHERE id = ?1").bind(cardId)] });
        card = turn.card;
        await markDone(env, firmScope, "gate.alarm_turn", gate, { card });
      } catch { /* Wren is off or her turn cannot be filed: the developer is still told below. */ }
    }
    if (await doneLately(env, firmScope, "gate.alarm_sent", gate)) return;
    const { sendDeveloperAlarm } = await import("./execEmail");
    const rendered = stuckAlarmEmail({
      employee: CHIEF_NAME.aie_wren, title: `${gate === "test_gate" ? "TEST: " : ""}Read ${name}`, attempts: 1, why, lastFailure: detail, refusal: null,
      cardUrl: `https://os.joinwestpeek.com/#/work${card ? `/${encodeURIComponent(card)}` : ""}`,
    });
    // Held from before the send: if the database is down, the send can go out and only its record fail, and the
    // next call must not send it again. A send that says it did not go is forgotten, so it is tried again.
    remember(env, "gate.alarm_sent", gate);
    const out = await sendDeveloperAlarm(env, { kind: "security", to: DEVELOPER_ALARM_TO, employee: CHIEF_NAME.aie_wren, rendered, objectId: `gate:${gate}`, firmScope });
    if (out.sent) await markDone(env, firmScope, "gate.alarm_sent", gate);
    else memory.get(env.WP_OS_DB)?.delete(`gate.alarm_sent:${gate}`);
  } catch (e) {
    console.error(`gate alarm for ${gate} did not go: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    busy.delete(gate);
  }
}
