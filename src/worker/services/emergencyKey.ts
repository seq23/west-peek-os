/**
 * HER EMERGENCY SWITCH for her own Claude key (her ask, 26 Dec 2026): "i fel like i want to have an emergency switch
 * in the UX to use my personal claude key ---if needed ; it would bea rare case".
 *
 * The switch is Boss OS's setting `claude_api_emergency_her_key_until` and Boss OS holds the money and the cap. This
 * file asks Boss OS to flip it (the door takes on or off, never a time, so nothing here can make it longer than 24 h),
 * keeps West Peek OS's own record of each run, and emails the developer once when it goes on and once when it ends.
 *
 * Nothing unread is ever called off: a read that failed is "unknown", and spend that could not be read is NULL.
 */
import type { Env } from "../env";
import { json, type RouteContext } from "../router";
import { appendEvent } from "../events";
import { HOME_FIRM_SCOPE, actorFromIdentity } from "./authorize";
import { holdsDeveloper } from "./developerDirection";
import { sendDeveloperNotice } from "./execEmail";
import { boundedText } from "../effects/chiefGoogleWorkspace";
import { DEVELOPER_ALARM_TO } from "../../shared/work/stuckAlarm";

/** The longest one turn-on lasts. Boss OS sets the end; a longer answer than this is not believed. */
export const EMERGENCY_MAX_MS = 24 * 3_600_000;
const POOL = "https://boss-os/api/boss/model-ledger/claude-api";
const TIMEOUT_MS = 5_000;
/** An off email that would not send is tried again on the next ticks for this long, then left as recorded. */
const OFF_EMAIL_RETRY_MS = 15 * 60_000;
/** Boss OS answers spend for at most the last 7 days. */
const SINCE_MAX_MS = 7 * 86_400_000 - 60_000;

export interface HerKeyState { on: boolean | null; until: number | null; cents: number | null }

interface LogRow {
  id: string; turned_on_at: number; until_ms: number; turned_on_by: string; ended_at: number | null;
  end_reason: string | null; spent_cents: number | null; off_email_at: number | null;
}

function readState(body: unknown): HerKeyState | null {
  const e = (body as { ok?: unknown; data?: { emergency?: Record<string, unknown> } } | null);
  const s = e && e.ok === true ? e.data?.emergency : undefined;
  if (!s || typeof s !== "object" || typeof s.on !== "boolean") return null;
  const until = typeof s.until === "number" && Number.isFinite(s.until) ? s.until : null;
  const cents = typeof s.cents === "number" && Number.isFinite(s.cents) ? s.cents : null;
  return { on: s.on, until, cents };
}

/** `state` null = not read; `refused` = Boss OS answered no, so nothing changed there. */
async function askBoss(env: Env, path: string, init: RequestInit = {}): Promise<{ state: HerKeyState | null; refused: boolean }> {
  const binding = env.WP_OS_BOSS_LEDGER;
  const token = env.WP_OS_BOSS_LEDGER_TOKEN?.trim();
  if (!binding || !token) return { state: null, refused: true };
  try {
    const res = await binding.fetch(`${POOL}${path}`, {
      ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return { state: null, refused: true };
    return { state: readState(await res.json().catch(() => null)), refused: false };
  } catch {
    return { state: null, refused: false };
  }
}

export async function readHerKey(env: Env, since?: number): Promise<HerKeyState | null> {
  const from = since === undefined ? "" : `&since=${Math.max(Math.floor(since), Date.now() - SINCE_MAX_MS)}`;
  return (await askBoss(env, `?scope=west-peek${from}`)).state;
}

const CENTRAL = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});
const dollars = (cents: number | null) => (cents === null ? "could not be read (see Boss OS)" : `$${(cents / 100).toFixed(2)}`);

async function notice(env: Env, objectId: string, subject: string, lines: string[]): Promise<boolean> {
  const text = lines.join("\n");
  const html = lines.map((l) => `<p>${l}</p>`).join("");
  const out = await sendDeveloperNotice(env, {
    to: DEVELOPER_ALARM_TO, employee: "wren", rendered: { subject, text, html }, objectId, firmScope: HOME_FIRM_SCOPE,
  });
  return out.sent;
}

async function event(env: Env, eventType: string, actorId: string, objectId: string, payload: Record<string, unknown>): Promise<void> {
  await appendEvent(env, {
    eventType, actorType: actorId === "work_sweep" ? "system" : "human", actorId,
    objectType: "emergency_key", objectId, firmScope: HOME_FIRM_SCOPE, payload,
  });
}

/** One row per end time, so a double tap or a second "on" while running makes no second row and no second email. */
async function recordOn(env: Env, until: number, by: string, now: number): Promise<void> {
  const id = `herkey-${until}`;
  const inserted = await env.WP_OS_DB.prepare(
    "INSERT OR IGNORE INTO emergency_key_log (id, turned_on_at, until_ms, turned_on_by) VALUES (?1, ?2, ?3, ?4)",
  ).bind(id, now, until, by).run();
  if (!inserted.meta.changes) return;
  await event(env, "emergency_key.turned_on", by, id, { until });
  const sent = await notice(env, id, "West Peek OS is now allowed to use your Claude key (24 hours at most)", [
    `The emergency switch went on at ${CENTRAL.format(now)}.`,
    `It turns itself off at ${CENTRAL.format(until)}.`,
    "West Peek's own Claude is still asked first. Your key's own cap still applies.",
    "To turn it off sooner: West Peek OS, Settings, Emergency Claude key.",
  ]);
  if (sent) await env.WP_OS_DB.prepare("UPDATE emergency_key_log SET on_email_at = ?2 WHERE id = ?1").bind(id, now).run();
}

async function sendOffEmail(env: Env, row: LogRow, now: number): Promise<void> {
  const claimed = await env.WP_OS_DB.prepare("UPDATE emergency_key_log SET off_email_at = ?2 WHERE id = ?1 AND off_email_at IS NULL")
    .bind(row.id, now).run();
  if (!claimed.meta.changes) return;
  const why = row.end_reason === "expired" ? "It ran its full time and turned itself off." : "It was switched off.";
  const sent = await notice(env, row.id, `The emergency Claude key switch is off: ${dollars(row.spent_cents)} on your key`, [
    why,
    `On from ${CENTRAL.format(row.turned_on_at)} to ${CENTRAL.format(row.ended_at ?? now)}.`,
    `West Peek OS spend on your key in that time: ${dollars(row.spent_cents)}.`,
  ]);
  if (!sent) await env.WP_OS_DB.prepare("UPDATE emergency_key_log SET off_email_at = NULL WHERE id = ?1").bind(row.id).run();
}

async function openRows(env: Env): Promise<LogRow[]> {
  const rows = await env.WP_OS_DB.prepare("SELECT * FROM emergency_key_log WHERE ended_at IS NULL ORDER BY turned_on_at").all<LogRow>();
  return rows.results ?? [];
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

export type SwitchResult = { ok: true; state: HerKeyState } | { ok: false; detail: string };

export async function setHerKey(env: Env, on: boolean, by: string, now = Date.now()): Promise<SwitchResult> {
  // A run that already ran out is closed first, so its spend is not counted into the next one.
  for (const row of await openRows(env)) if (row.until_ms <= now) await close(env, row, "expired", "work_sweep", now);
  const answer = await askBoss(env, "/emergency", { method: "POST", body: JSON.stringify({ on }) });
  // A lost answer may still have changed the switch, so it is read back before anything is said.
  const state = answer.state ?? (answer.refused ? null : await readHerKey(env));
  if (!state || state.on !== on) {
    return {
      ok: false,
      detail: answer.refused
        ? "Boss OS refused or is not connected, so nothing changed."
        : "Boss OS did not answer, so it is not known whether the switch changed. Reload to check.",
    };
  }
  if (on) {
    if (state.until === null || state.until <= now || state.until > now + EMERGENCY_MAX_MS + 60_000) {
      return { ok: false, detail: "Boss OS gave an end time that is not within 24 hours. Turn the switch off and check Boss OS." };
    }
    await recordOn(env, state.until, by, now);
  } else {
    for (const row of await openRows(env)) await close(env, row, "switched_off", by, now);
  }
  return { ok: true, state };
}

/**
 * The every-minute tick: end a run whose time passed (or that was turned off in Boss OS itself), and send an off email
 * that did not go. No open run and nothing unsent: nothing is asked of Boss OS.
 */
export async function sweepEmergencyKey(env: Env, now = Date.now()): Promise<{ ended: number }> {
  let ended = 0;
  const open = await openRows(env);
  const live = open.some((r) => r.until_ms > now) ? await readHerKey(env) : null;
  for (const row of open) {
    if (row.until_ms <= now) await close(env, row, "expired", "work_sweep", now);
    else if (live?.on === false) await close(env, row, "switched_off", "work_sweep", now);
    else continue;
    ended++;
  }
  const unsent = await env.WP_OS_DB.prepare(
    "SELECT * FROM emergency_key_log WHERE ended_at IS NOT NULL AND off_email_at IS NULL AND ended_at > ?1",
  ).bind(now - OFF_EMAIL_RETRY_MS).all<LogRow>();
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
    const out = await setHerKey(env, b.on, identity.id);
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
