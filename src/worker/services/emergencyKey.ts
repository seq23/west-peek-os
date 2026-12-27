/**
 * HER EMERGENCY SWITCH for her own Claude key (her ask, 26 Dec 2026): "i fel like i want to have an emergency switch
 * in the UX to use my personal claude key ---if needed ; it would bea rare case".
 *
 * The switch is Boss OS's setting `claude_api_emergency_her_key_until` and Boss OS holds the money and the cap. This
 * file asks Boss OS to flip it (the door takes on or off, never a time, so nothing here can make it longer than 24 h),
 * keeps West Peek OS's own record of each run, and emails the developer once when it goes on and once when it ends.
 *
 * Every flip goes through `flip`: authorize() first, then the record, and only then Boss OS. So the key is never
 * turned on without a row already saying so. A turn-on or turn-off Boss OS does not confirm leaves the row `unsure`:
 * the developer is alarmed, and the minute tick asks for OFF until Boss OS says off.
 *
 * Nothing unread is ever called off: a read that failed is "unknown", and spend that could not be read is NULL.
 */
import type { Env } from "../env";
import { askHerKeySwitch, type HerKeyState } from "../ai/providers/claudePool";
import { json, type RouteContext } from "../router";
import { appendEvent } from "../events";
import { HOME_FIRM_SCOPE, actorFromIdentity, authorize, type Actor } from "./authorize";
import { holdsDeveloper } from "./developerDirection";
import { sendDeveloperNotice } from "./execEmail";
import { boundedText } from "../effects/chiefGoogleWorkspace";
import { DEVELOPER_ALARM_TO, STUCK_SUBJECT_PREFIX } from "../../shared/work/stuckAlarm";

/** The longest one turn-on lasts. Boss OS sets the end; a longer answer than this is not believed. */
export const EMERGENCY_MAX_MS = 24 * 3_600_000;
/** An off email that would not send is tried again on the next ticks for this long, then left as recorded. */
const EMAIL_RETRY_MS = 15 * 60_000;
/** A turn-on younger than this is a request still waiting for Boss OS (each call to it gives up after 5 s). */
const IN_FLIGHT_MS = 60_000;
/** Boss OS answers spend for at most the last 7 days. */
const SINCE_MAX_MS = 7 * 86_400_000 - 60_000;
/** The every-minute tick: it may only turn the switch off. */
const SWEEP: Actor = { type: "SYSTEM", roles: [], firmScopes: [HOME_FIRM_SCOPE] };

interface LogRow {
  id: string; turned_on_at: number; until_ms: number; turned_on_by: string; ended_at: number | null;
  end_reason: string | null; spent_cents: number | null; on_email_at: number | null; off_email_at: number | null;
  unsure: "on" | "off" | null; alarm_email_at: number | null;
}

export async function readHerKey(env: Env, since?: number): Promise<HerKeyState | null> {
  const from = since === undefined ? "" : `&since=${Math.max(Math.floor(since), Date.now() - SINCE_MAX_MS)}`;
  return (await askHerKeySwitch(env, `?scope=west-peek${from}`)).state;
}

const CENTRAL = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});
const dollars = (cents: number | null) => (cents === null ? "could not be read (see Boss OS)" : `$${(cents / 100).toFixed(2)}`);

async function notice(env: Env, objectId: string, subject: string, lines: string[]): Promise<boolean> {
  const text = lines.join("\n");
  const html = lines.map((l) => `<p>${l}</p>`).join("");
  const out = await sendDeveloperNotice(env, {
    kind: "safety_change",
    to: DEVELOPER_ALARM_TO, employee: "wren", rendered: { subject, text, html }, objectId, firmScope: HOME_FIRM_SCOPE,
  });
  return out.sent;
}

async function event(env: Env, eventType: string, actorId: string, objectId: string, payload: Record<string, unknown>): Promise<void> {
  await appendEvent(env, {
    eventType, actorType: actorId === "work_sweep" ? "system" : "firm_user", actorId,
    objectType: "emergency_key", objectId, firmScope: HOME_FIRM_SCOPE, payload,
  });
}

/** True when Boss OS once confirmed this run was on. */
async function wasConfirmed(env: Env, id: string): Promise<boolean> {
  return (await env.WP_OS_DB.prepare("SELECT 1 AS n FROM event_record WHERE event_type = 'emergency_key.turned_on' AND object_id = ?1")
    .bind(id).first()) !== null;
}

/** Claimed before it is sent, so two ticks never send two; a failed send gives the claim back for the next tick. */
async function sendOnEmail(env: Env, row: Pick<LogRow, "id" | "turned_on_at" | "until_ms">, now: number): Promise<void> {
  const claimed = await env.WP_OS_DB.prepare("UPDATE emergency_key_log SET on_email_at = ?2 WHERE id = ?1 AND on_email_at IS NULL")
    .bind(row.id, now).run();
  if (!claimed.meta.changes) return;
  const sent = await notice(env, row.id, "West Peek OS is now allowed to use your Claude key (24 hours at most)", [
    `The emergency switch went on at ${CENTRAL.format(row.turned_on_at)}.`,
    `It turns itself off at ${CENTRAL.format(row.until_ms)}.`,
    "West Peek's own Claude is still asked first. Your key's own cap still applies.",
    "To turn it off sooner: West Peek OS, Settings, Emergency Claude key.",
  ]);
  if (!sent) await env.WP_OS_DB.prepare("UPDATE emergency_key_log SET on_email_at = NULL WHERE id = ?1").bind(row.id).run();
}

/**
 * "Boss OS did not confirm it is off." Claimed like the others, so once per run. A database that will not take the
 * claim does not silence it: two alarms are better than none.
 */
async function alarm(env: Env, row: LogRow, now: number): Promise<void> {
  const claimed = await env.WP_OS_DB.prepare("UPDATE emergency_key_log SET alarm_email_at = ?2 WHERE id = ?1 AND alarm_email_at IS NULL")
    .bind(row.id, now).run().catch(() => null);
  if (claimed && !claimed.meta.changes) return;
  const sent = await notice(env, row.id, `${STUCK_SUBJECT_PREFIX} your Claude key may still be on`, [
    "Boss OS did not confirm that the emergency switch is off, so West Peek may still be able to use your Claude key.",
    `West Peek OS's record of this run starts at ${CENTRAL.format(row.turned_on_at)}.`,
    "West Peek OS asks Boss OS to turn it off every minute, and emails you when Boss OS confirms it is off.",
    "To stop it yourself: West Peek OS, Settings, Emergency Claude key; or set claude_api_emergency_her_key_until to 0 in Boss OS.",
    "Boss OS is built to end it after 24 hours at most.",
  ]).catch(() => false);
  if (!sent) await env.WP_OS_DB.prepare("UPDATE emergency_key_log SET alarm_email_at = NULL WHERE id = ?1").bind(row.id).run().catch(() => undefined);
}

async function sendOffEmail(env: Env, row: LogRow, now: number): Promise<void> {
  const claimed = await env.WP_OS_DB.prepare("UPDATE emergency_key_log SET off_email_at = ?2 WHERE id = ?1 AND off_email_at IS NULL")
    .bind(row.id, now).run();
  if (!claimed.meta.changes) return;
  const confirmed = await wasConfirmed(env, row.id);
  const subject = confirmed
    ? `The emergency Claude key switch is off: ${dollars(row.spent_cents)} on your key`
    : `🔴 Emergency Claude key switch: no clear answer from Boss OS, now off: ${dollars(row.spent_cents)} on your key`;
  const why = !confirmed
    ? "Boss OS never confirmed to West Peek OS that the switch went on. Boss OS now says it is off."
    : row.end_reason === "expired" ? "It ran its full time and turned itself off." : "It was switched off.";
  const sent = await notice(env, row.id, subject, [
    why,
    `${confirmed ? "On" : "It may have been on"} from ${CENTRAL.format(row.turned_on_at)} to ${CENTRAL.format(row.ended_at ?? now)}.`,
    `West Peek OS spend on your key in that time: ${dollars(row.spent_cents)}.`,
  ]);
  if (!sent) await env.WP_OS_DB.prepare("UPDATE emergency_key_log SET off_email_at = NULL WHERE id = ?1").bind(row.id).run();
}

async function openRows(env: Env): Promise<LogRow[]> {
  const rows = await env.WP_OS_DB.prepare("SELECT * FROM emergency_key_log WHERE ended_at IS NULL ORDER BY turned_on_at").all<LogRow>();
  return rows.results ?? [];
}

/** The record written before Boss OS is asked. One open run at a time: null when there already is one. */
async function reserve(env: Env, by: string, now: number, unsure: "on" | "off"): Promise<string | null> {
  const id = `herkey-${now}-${crypto.randomUUID().slice(0, 8)}`;
  const inserted = await env.WP_OS_DB.prepare(
    `INSERT INTO emergency_key_log (id, turned_on_at, until_ms, turned_on_by, unsure)
     SELECT ?1, ?2, ?3, ?4, ?5 WHERE NOT EXISTS (SELECT 1 FROM emergency_key_log WHERE ended_at IS NULL)`,
  ).bind(id, now, now + EMERGENCY_MAX_MS + 60_000, by, unsure).run();
  return inserted.meta.changes ? id : null;
}

/** Boss OS confirmed the run is on. False: the record is gone or would not write, so the switch must go off. */
async function confirm(env: Env, id: string, until: number, by: string, now: number): Promise<boolean> {
  try {
    const first = await env.WP_OS_DB.prepare(
      "UPDATE emergency_key_log SET unsure = NULL, alarm_email_at = NULL, until_ms = ?2 WHERE id = ?1 AND ended_at IS NULL AND unsure IS NOT NULL",
    ).bind(id, until).run();
    if (first.meta.changes) {
      if (!(await wasConfirmed(env, id))) await event(env, "emergency_key.turned_on", by, id, { until });
    } else {
      const still = await env.WP_OS_DB.prepare("UPDATE emergency_key_log SET until_ms = ?2 WHERE id = ?1 AND ended_at IS NULL")
        .bind(id, until).run();
      if (!still.meta.changes) return false;
    }
    const row = await env.WP_OS_DB.prepare("SELECT * FROM emergency_key_log WHERE id = ?1").bind(id).first<LogRow>();
    if (row) await sendOnEmail(env, row, now);
    return true;
  } catch {
    return false;
  }
}

async function close(env: Env, row: LogRow, reason: "switched_off" | "expired", by: string, now: number): Promise<void> {
  const endedAt = reason === "expired" ? row.until_ms : now;
  const cents = (await readHerKey(env, row.turned_on_at))?.cents ?? null;
  const done = await env.WP_OS_DB.prepare(
    "UPDATE emergency_key_log SET ended_at = ?2, end_reason = ?3, spent_cents = ?4 WHERE id = ?1 AND ended_at IS NULL",
  ).bind(row.id, endedAt, reason, cents).run();
  if (!done.meta.changes) return;
  await event(env, "emergency_key.turned_off", by, row.id, { reason, spentCents: cents });
  await sendOffEmail(env, { ...row, ended_at: endedAt, end_reason: reason, spent_cents: cents }, now);
}

/**
 * The ONE door to the switch. authorize() first (AGENTS.md: every external effect), then West Peek OS's own record
 * (`before`), and only then is Boss OS asked. A denial, or a record that will not write, sends nothing.
 */
async function flip(
  env: Env, actor: Actor, on: boolean, before: () => Promise<unknown>,
): Promise<{ state: HerKeyState | null; refused: boolean } | "denied" | "unrecorded"> {
  const verdict = await authorize(env, actor, on ? "emergency_key.turn_on" : "emergency_key.turn_off", {
    objectType: "emergency_key", firmScope: HOME_FIRM_SCOPE,
  });
  if (verdict.decision !== "ALLOW") return "denied";
  try {
    await before();
  } catch {
    return "unrecorded";
  }
  const answer = await askHerKeySwitch(env, "/emergency", { method: "POST", body: JSON.stringify({ on }) });
  // A lost answer may still have changed the switch, so it is read back before anything is said.
  return { state: answer.state ?? (answer.refused ? null : await readHerKey(env)), refused: answer.refused };
}

/**
 * Ask Boss OS to turn the switch off. Only a readable "off" closes anything. Anything else keeps a run open and
 * marked, so the minute tick asks again, and alarms the developer.
 */
async function turnOff(env: Env, actor: Actor, now: number): Promise<HerKeyState | "refused" | "unclear"> {
  const by = actor.firmUserId ?? "work_sweep";
  const answer = await flip(env, actor, false, () =>
    // Turning off is never held back by the record.
    env.WP_OS_DB.prepare("UPDATE emergency_key_log SET unsure = 'off' WHERE ended_at IS NULL AND unsure IS NULL").run().catch(() => undefined));
  const answered = typeof answer === "string" ? null : answer;
  if (answered?.state && !answered.state.on) {
    for (const row of await openRows(env)) await close(env, row, row.until_ms <= now ? "expired" : "switched_off", by, now);
    return answered.state;
  }
  const unclear = answered !== null && !answered.refused;
  // With no run on record, an unclear answer still gets one, so it is retried and alarmed.
  if (unclear) await reserve(env, by, now, "off");
  for (const row of await openRows(env)) await alarm(env, row, now);
  return unclear ? "unclear" : "refused";
}

export type SwitchResult = { ok: true; state: HerKeyState } | { ok: false; detail: string };

const RETRYING = " West Peek OS keeps trying to turn it off every minute.";

async function turnOn(env: Env, actor: Actor, now: number): Promise<SwitchResult> {
  const by = actor.firmUserId ?? "work_sweep";
  // A run whose OFF was never confirmed, or an unsettled one past its end, is confirmed off before a new one starts,
  // so every new run has its own record and its own email.
  const stale = (await openRows(env)).some((r) => r.unsure === "off" || (r.unsure === "on" && r.until_ms <= now));
  if (stale && typeof (await turnOff(env, actor, now)) !== "object") {
    return { ok: false, detail: `Boss OS has not confirmed the last run is off, so no new switch-on was sent.${RETRYING}` };
  }

  let id = "";
  let mine = false;
  const answer = await flip(env, actor, true, async () => {
    const made = await reserve(env, by, now, "on");
    mine = made !== null;
    id = made ?? (await openRows(env))[0]!.id;
  });
  if (answer === "denied") return { ok: false, detail: "West Peek OS's rules do not allow this, so nothing was sent to Boss OS." };
  if (answer === "unrecorded") return { ok: false, detail: "West Peek OS could not write its record, so nothing was sent to Boss OS." };
  if (answer.refused) {
    // Only the record this press made is taken back: a run that was already open stays.
    if (mine) await env.WP_OS_DB.prepare("DELETE FROM emergency_key_log WHERE id = ?1 AND unsure = 'on'").bind(id).run();
    return { ok: false, detail: "Boss OS refused or is not connected, so nothing changed." };
  }
  const { state } = answer;
  const believed = !!state?.on && state.until !== null && state.until > now && state.until <= now + EMERGENCY_MAX_MS + 60_000;
  if (state && believed && (await confirm(env, id, state.until!, by, now))) return { ok: true, state };

  // No clear answer, an end further than 24 hours, or a record that would not take it: the switch goes off.
  const off = await turnOff(env, actor, now);
  return {
    ok: false,
    detail: typeof off === "object"
      ? "Boss OS did not confirm a switch-on of 24 hours at most, so it is off."
      : `Boss OS did not answer, so it is not known whether the switch is on.${RETRYING}`,
  };
}

export async function setHerKey(env: Env, on: boolean, actor: Actor, now = Date.now()): Promise<SwitchResult> {
  // A run that already ran out is closed first, so its spend is not counted into the next one.
  for (const row of await openRows(env)) {
    if (row.unsure === null && row.until_ms <= now) await close(env, row, "expired", "work_sweep", now);
  }
  if (on) return turnOn(env, actor, now);
  const off = await turnOff(env, actor, now);
  if (typeof off === "object") return { ok: true, state: off };
  const said = off === "refused"
    ? "Boss OS refused or is not connected, so nothing changed."
    : "Boss OS did not answer, so it is not known whether the switch changed.";
  return { ok: false, detail: (await openRows(env)).length ? `${said}${RETRYING}` : said };
}

/**
 * The every-minute tick: ask again for OFF on an unsure run, end a run whose time passed (or that was turned off in
 * Boss OS itself), and send an email that did not go. No open run and nothing unsent: nothing is asked of Boss OS.
 */
export async function sweepEmergencyKey(env: Env, now = Date.now()): Promise<{ ended: number }> {
  let ended = 0;
  const open = await openRows(env);
  const unsure = open.filter((r) => r.unsure !== null && !(r.unsure === "on" && r.turned_on_at > now - IN_FLIGHT_MS));
  const settled = open.filter((r) => r.unsure === null);
  if (unsure.length) {
    if (typeof (await turnOff(env, SWEEP, now)) === "object") ended = open.length;
  } else {
    const live = settled.some((r) => r.until_ms > now) ? await readHerKey(env) : null;
    for (const row of settled) {
      if (row.until_ms <= now) await close(env, row, "expired", "work_sweep", now);
      else if (live?.on === false) await close(env, row, "switched_off", "work_sweep", now);
      else {
        if (row.on_email_at === null && row.turned_on_at > now - EMAIL_RETRY_MS) await sendOnEmail(env, row, now);
        continue;
      }
      ended++;
    }
  }
  const unsent = await env.WP_OS_DB.prepare(
    "SELECT * FROM emergency_key_log WHERE ended_at IS NOT NULL AND off_email_at IS NULL AND ended_at > ?1",
  ).bind(now - EMAIL_RETRY_MS).all<LogRow>();
  for (const row of unsent.results ?? []) await sendOffEmail(env, row, now);
  return { ended };
}

const privateHeaders = { "cache-control": "no-store" };

/** GET shows it; POST { on } flips it. The developer only: anyone else, a Managing Partner included, gets a 404. */
export async function handleEmergencyKey({ env, identity, request }: RouteContext): Promise<Response> {
  const fail = (status: number, detail: string) => json({ detail }, { status, headers: privateHeaders });
  if (!identity || !actorFromIdentity(identity).firmScopes.includes(HOME_FIRM_SCOPE) || !(await holdsDeveloper(env, identity.id))) {
    return fail(404, "Not found.");
  }
  if (request.method === "POST") {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return fail(403, "Open West Peek OS to use this switch.");
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return fail(415, "Choose on or off.");
    let body: unknown = null;
    try {
      body = JSON.parse((await boundedText(request.body, 256)) ?? "null");
    } catch { /* refused below */ }
    const b = body as Record<string, unknown> | null;
    if (!b || typeof b.on !== "boolean" || Object.keys(b).length !== 1) return fail(400, "Choose on or off.");
    const out = await setHerKey(env, b.on, actorFromIdentity(identity));
    if (!out.ok) return fail(503, out.detail);
  }
  const state = await readHerKey(env);
  const last = await env.WP_OS_DB.prepare("SELECT * FROM emergency_key_log ORDER BY turned_on_at DESC LIMIT 1").first<LogRow>();
  return json({
    state: state === null ? "unknown" : state.on ? "on" : "off",
    until: state?.on ? state.until : null,
    spentCents: state?.on ? state.cents : null,
    now: Date.now(),
    last: last
      ? { turnedOnAt: last.turned_on_at, until: last.until_ms, endedAt: last.ended_at, endReason: last.end_reason, spentCents: last.spent_cents }
      : null,
  }, { headers: privateHeaders });
}
