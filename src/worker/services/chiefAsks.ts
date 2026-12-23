import { z } from "zod";
import type { Env } from "../env";
import { appendEvent } from "../events";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import {
  bookingProofSchema,
  CHIEF_TIMEZONE,
  validateBookingCompletion,
  type ChiefSlug,
} from "../../shared/work/chiefBooking";
import { operatingStopped } from "./chiefControls";

export type ChiefAskStatus = "OPEN" | "WAITING" | "DONE" | "CANCELLED";
export type ChiefAskKind = "ask" | "reminder";

export interface ChiefAskRow {
  id: string;
  chief: ChiefSlug;
  partner: string;
  subject: string;
  summary: string;
  status: ChiefAskStatus;
  proof: string | null;
  next_chase_at: string | null;
  remind_at: string | null;
  kind: ChiefAskKind;
  created_at: string;
  updated_at: string;
}

const CHIEF_SLUG_BY_ID: Record<string, ChiefSlug> = {
  aie_wren: "wren",
  aie_walker: "walker",
};

const WAKE_KEY_BY_CHIEF: Record<ChiefSlug, string> = {
  wren: "wren_daily_wake",
  walker: "walker_daily_wake",
};

/**
 * Convert a wall-clock date/time in `America/Chicago` (Central time) into an exact UTC ISO timestamp,
 * accounting for CST (-06:00) vs CDT (-05:00) via `Intl.DateTimeFormat`. Pure.
 */
function centralWallToIso(year: number, month: number, day: number, hour: number, minute: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  // Start with a UTC guess at the same components, then compute the actual America/Chicago offset at that instant.
  const guessMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const checkDate = new Date(guessMs);
  if (checkDate.getUTCFullYear() !== year || checkDate.getUTCMonth() + 1 !== month || checkDate.getUTCDate() !== day) {
    return null;
  }
  const offsetMinutesFor = (ms: number): number => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: CHIEF_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(new Date(ms));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const h = get("hour") === 24 ? 0 : get("hour");
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), h, get("minute"), get("second"));
    return (asUtc - ms) / 60_000;
  };
  // Two-pass convergence handles DST spring-forward / fall-back boundaries cleanly.
  const firstOffset = offsetMinutesFor(guessMs);
  const adjustedMs = guessMs - firstOffset * 60_000;
  const secondOffset = offsetMinutesFor(adjustedMs);
  const finalMs = guessMs - secondOffset * 60_000;
  return new Date(finalMs).toISOString();
}

/**
 * Parse a reminder/chase timestamp in Central time (`America/Chicago`) into a UTC ISO string.
 * Accepts:
 *  - ISO 8601 with explicit Z or ±HH:MM offset
 *  - `YYYY-MM-DD` (defaults to 09:00 Central time)
 *  - `YYYY-MM-DD HH:MM` or `YYYY-MM-DDTHH:MM` (interpreted in Central time)
 *  - Natural day-of-month phrase like `"on the 12th"` or `"the 12th"` (next occurrence at 09:00 Central)
 */
export function parseCentralDate(input: string, now: Date = new Date()): string | null {
  const raw = String(input ?? "").trim();
  if (!raw) return null;

  // 1. Explicit ISO with offset or Z
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  // 2. Central date-only YYYY-MM-DD -> 09:00 Central
  const dateOnly = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    return centralWallToIso(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]), 9, 0);
  }

  // 3. Central date + time YYYY-MM-DD[ T]HH:MM
  const dateTime = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/);
  if (dateTime) {
    return centralWallToIso(
      Number(dateTime[1]),
      Number(dateTime[2]),
      Number(dateTime[3]),
      Number(dateTime[4]),
      Number(dateTime[5]),
    );
  }

  // 4. Short day-of-month reminder: "on the 12th", "the 12th", "12th"
  const dayPhrase = raw.match(/^(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?$/i);
  if (dayPhrase) {
    const targetDay = Number(dayPhrase[1]);
    if (targetDay < 1 || targetDay > 31) return null;
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: CHIEF_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    let year = Number(parts.find((p) => p.type === "year")?.value ?? now.getUTCFullYear());
    let month = Number(parts.find((p) => p.type === "month")?.value ?? now.getUTCMonth() + 1);
    const today = Number(parts.find((p) => p.type === "day")?.value ?? now.getUTCDate());
    if (targetDay <= today) {
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
    return centralWallToIso(year, month, targetDay, 9, 0);
  }

  return null;
}

export const chiefAsksArgs = z.object({
  op: z.enum(["log", "remind", "list", "complete", "cancel", "due"]),
  id: z.string().trim().min(1).max(80).optional(),
  subject: z.string().trim().min(1).max(240).optional(),
  summary: z.string().trim().max(2000).optional(),
  status: z.enum(["OPEN", "WAITING", "DONE", "CANCELLED"]).optional(),
  kind: z.enum(["ask", "reminder"]).optional(),
  proof: z.string().trim().max(4000).optional(),
  booking: bookingProofSchema.optional(),
  next_chase_at: z.string().trim().max(80).optional(),
  remind_at: z.string().trim().max(80).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();

export type ChiefAsksArgs = z.infer<typeof chiefAsksArgs>;

function chiefIdentity(chiefId: string): { chief: ChiefSlug; partner: string } | null {
  const chief = CHIEF_SLUG_BY_ID[chiefId];
  const seat = chiefSessionFor(chiefId);
  if (!chief || !seat) return null;
  return { chief, partner: seat.principal.email.toLowerCase() };
}

export async function logChiefAsk(
  env: Env,
  chiefId: string,
  input: {
    subject: string;
    summary?: string;
    kind?: ChiefAskKind;
    status?: "OPEN" | "WAITING";
    next_chase_at?: string | null;
    remind_at?: string | null;
  },
  now: Date = new Date(),
) {
  const idInfo = chiefIdentity(chiefId);
  if (!idInfo) return { ok: false as const, code: "NOT_A_CHIEF" };
  const kind: ChiefAskKind = input.kind ?? "ask";
  const nextChaseIso = input.next_chase_at ? parseCentralDate(input.next_chase_at, now) : null;
  if (input.next_chase_at && !nextChaseIso) {
    return { ok: false as const, code: "INVALID_CENTRAL_DATE", detail: "next_chase_at must be a valid Central time date or ISO timestamp." };
  }
  const remindIso = input.remind_at ? parseCentralDate(input.remind_at, now) : null;
  if (kind === "reminder" && !remindIso) {
    return { ok: false as const, code: "REMIND_AT_REQUIRED", detail: "A reminder requires a valid remind_at date in Central time (e.g. '2026-12-12' or 'on the 12th')." };
  }
  if (input.remind_at && !remindIso) {
    return { ok: false as const, code: "INVALID_CENTRAL_DATE", detail: "remind_at must be a valid Central time date or ISO timestamp." };
  }

  const id = `cask_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const ts = now.toISOString();
  const status = input.status ?? "OPEN";
  await env.WP_OS_DB.prepare(
    `INSERT INTO chief_asks (id, chief, partner, subject, summary, status, proof, next_chase_at, remind_at, kind, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, ?8, ?9, ?10, ?10)`,
  )
    .bind(id, idInfo.chief, idInfo.partner, input.subject.trim(), (input.summary ?? "").trim(), status, nextChaseIso, remindIso, kind, ts)
    .run();

  await appendEvent(env, {
    eventType: kind === "reminder" ? "chief_ask.reminder_set" : "chief_ask.logged",
    actorType: "ai_employee",
    actorId: chiefId,
    objectType: "chief_asks",
    objectId: id,
    payload: { chief: idInfo.chief, kind, next_chase_at: nextChaseIso, remind_at: remindIso },
  });

  const row = await env.WP_OS_DB.prepare("SELECT * FROM chief_asks WHERE id = ?1").bind(id).first<ChiefAskRow>();
  return { ok: true as const, ask: row! };
}

export async function listChiefAsks(
  env: Env,
  chiefId: string,
  opts: { status?: ChiefAskStatus; kind?: ChiefAskKind; limit?: number } = {},
) {
  const idInfo = chiefIdentity(chiefId);
  if (!idInfo) return { ok: false as const, code: "NOT_A_CHIEF", asks: [] as ChiefAskRow[] };
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  const clauses = ["chief = ?1"];
  const binds: unknown[] = [idInfo.chief];
  if (opts.status) {
    clauses.push(`status = ?${binds.length + 1}`);
    binds.push(opts.status);
  } else {
    clauses.push("status IN ('OPEN', 'WAITING')");
  }
  if (opts.kind) {
    clauses.push(`kind = ?${binds.length + 1}`);
    binds.push(opts.kind);
  }
  binds.push(limit);
  const { results } = await env.WP_OS_DB.prepare(
    `SELECT * FROM chief_asks WHERE ${clauses.join(" AND ")} ORDER BY COALESCE(remind_at, next_chase_at, created_at) ASC LIMIT ?${binds.length}`,
  )
    .bind(...binds)
    .all<ChiefAskRow>();
  return { ok: true as const, asks: results ?? [] };
}

export async function completeChiefAsk(
  env: Env,
  chiefId: string,
  input: { id: string; proof?: string; booking?: unknown },
  now: Date = new Date(),
) {
  const idInfo = chiefIdentity(chiefId);
  if (!idInfo) return { ok: false as const, code: "NOT_A_CHIEF" };
  let finalProof = (input.proof ?? "").trim();
  if (input.booking !== undefined) {
    const validated = validateBookingCompletion(input.booking);
    if (!validated.ok) {
      return { ok: false as const, code: validated.code, detail: validated.detail, missing: validated.missing };
    }
    finalProof = finalProof
      ? `${validated.summary} | ${finalProof}`
      : JSON.stringify({ ...validated.proof, summary: validated.summary });
  }
  if (!finalProof) {
    return { ok: false as const, code: "PROOF_REQUIRED", detail: "Marking an ask done requires proof of what was completed." };
  }
  const existing = await env.WP_OS_DB.prepare("SELECT * FROM chief_asks WHERE id = ?1 AND chief = ?2")
    .bind(input.id, idInfo.chief)
    .first<ChiefAskRow>();
  if (!existing) return { ok: false as const, code: "ASK_NOT_FOUND" };
  const ts = now.toISOString();
  await env.WP_OS_DB.prepare(
    "UPDATE chief_asks SET status = 'DONE', proof = ?3, updated_at = ?4 WHERE id = ?1 AND chief = ?2",
  )
    .bind(input.id, idInfo.chief, finalProof, ts)
    .run();
  await appendEvent(env, {
    eventType: "chief_ask.completed",
    actorType: "ai_employee",
    actorId: chiefId,
    objectType: "chief_asks",
    objectId: input.id,
    payload: { chief: idInfo.chief, has_booking_proof: input.booking !== undefined },
  });
  const updated = await env.WP_OS_DB.prepare("SELECT * FROM chief_asks WHERE id = ?1").bind(input.id).first<ChiefAskRow>();
  return { ok: true as const, ask: updated! };
}

export async function cancelChiefAsk(
  env: Env,
  chiefId: string,
  input: { id: string; proof?: string },
  now: Date = new Date(),
) {
  const idInfo = chiefIdentity(chiefId);
  if (!idInfo) return { ok: false as const, code: "NOT_A_CHIEF" };
  const existing = await env.WP_OS_DB.prepare("SELECT * FROM chief_asks WHERE id = ?1 AND chief = ?2")
    .bind(input.id, idInfo.chief)
    .first<ChiefAskRow>();
  if (!existing) return { ok: false as const, code: "ASK_NOT_FOUND" };
  const ts = now.toISOString();
  await env.WP_OS_DB.prepare(
    "UPDATE chief_asks SET status = 'CANCELLED', proof = ?3, updated_at = ?4 WHERE id = ?1 AND chief = ?2",
  )
    .bind(input.id, idInfo.chief, (input.proof ?? "Cancelled").trim(), ts)
    .run();
  const updated = await env.WP_OS_DB.prepare("SELECT * FROM chief_asks WHERE id = ?1").bind(input.id).first<ChiefAskRow>();
  return { ok: true as const, ask: updated! };
}

export async function dueChiefAsksForChief(env: Env, chiefId: string, now: Date = new Date()) {
  const idInfo = chiefIdentity(chiefId);
  if (!idInfo) return { ok: false as const, code: "NOT_A_CHIEF", due: [] as ChiefAskRow[] };
  const nowIso = now.toISOString();
  const { results } = await env.WP_OS_DB.prepare(
    `SELECT * FROM chief_asks
      WHERE chief = ?1
        AND status IN ('OPEN', 'WAITING')
        AND ((kind = 'ask' AND next_chase_at IS NOT NULL AND next_chase_at <= ?2)
          OR (kind = 'reminder' AND remind_at IS NOT NULL AND remind_at <= ?2))
      ORDER BY COALESCE(remind_at, next_chase_at) ASC
      LIMIT 50`,
  )
    .bind(idInfo.chief, nowIso)
    .all<ChiefAskRow>();
  return { ok: true as const, due: results ?? [] };
}

export async function handleChiefAsksOp(env: Env, chiefId: string, args: ChiefAsksArgs, now: Date = new Date()) {
  if (args.op === "list") {
    return listChiefAsks(env, chiefId, { status: args.status, kind: args.kind, limit: args.limit });
  }
  if (args.op === "due") {
    return dueChiefAsksForChief(env, chiefId, now);
  }
  if (args.op === "log" || args.op === "remind") {
    if (!args.subject) return { ok: false as const, code: "SUBJECT_REQUIRED", detail: "subject is required." };
    return logChiefAsk(
      env,
      chiefId,
      {
        subject: args.subject,
        summary: args.summary,
        kind: args.op === "remind" ? "reminder" : (args.kind ?? "ask"),
        status: args.status === "WAITING" ? "WAITING" : "OPEN",
        next_chase_at: args.next_chase_at ?? null,
        remind_at: args.remind_at ?? null,
      },
      now,
    );
  }
  if (args.op === "complete") {
    if (!args.id) return { ok: false as const, code: "ID_REQUIRED", detail: "id is required." };
    return completeChiefAsk(env, chiefId, { id: args.id, proof: args.proof, booking: args.booking }, now);
  }
  if (!args.id) return { ok: false as const, code: "ID_REQUIRED", detail: "id is required." };
  return cancelChiefAsk(env, chiefId, { id: args.id, proof: args.proof }, now);
}

export interface DailyChaserResult {
  ok: true;
  skipped: boolean;
  reason?: string;
  pausedChiefs: ChiefSlug[];
  activeChiefs: ChiefSlug[];
  due: ChiefAskRow[];
}

export function centralDateKey(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: CHIEF_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * Daily chaser helper: inspects due `next_chase_at` open asks and due `remind_at` one-off reminders.
 * Strictly respects `operatingStopped` AND `PAUSED` chief wake jobs (`wren_daily_wake`, `walker_daily_wake`)
 * so nothing fires until Sequoia turns them on. Idempotent per ask per Central-time day so repeated
 * cron ticks never double-chase.
 */
export async function runChiefDailyChaser(env: Env, opts: { now?: Date } = {}): Promise<DailyChaserResult> {
  const now = opts.now ?? new Date();
  if (await operatingStopped(env)) {
    return {
      ok: true,
      skipped: true,
      reason: "OPERATIONS_STOPPED",
      pausedChiefs: ["wren", "walker"],
      activeChiefs: [],
      due: [],
    };
  }
  const { results } = await env.WP_OS_DB.prepare(
    `SELECT job_key, status FROM scheduled_job WHERE job_key IN ('wren_daily_wake', 'walker_daily_wake')`,
  ).all<{ job_key: string; status: string }>();
  const statusByKey = new Map((results ?? []).map((r) => [r.job_key, r.status]));
  const pausedChiefs: ChiefSlug[] = [];
  const activeChiefs: ChiefSlug[] = [];
  // A chief whose partner (or the owner) said stop sends no chases or reminders (17 Dec 2026, chief_setting reminders_off).
  const { results: stopped } = await env.WP_OS_DB.prepare(
    "SELECT chief_id FROM chief_setting WHERE key = 'reminders_off' AND value = '1'",
  ).all<{ chief_id: string }>().catch(() => ({ results: [] as Array<{ chief_id: string }> }));
  const off = new Set((stopped ?? []).map((r) => r.chief_id));
  for (const chief of ["wren", "walker"] as const) {
    if (statusByKey.get(WAKE_KEY_BY_CHIEF[chief]) === "ACTIVE" && !off.has(`aie_${chief}`)) activeChiefs.push(chief);
    else pausedChiefs.push(chief);
  }
  if (activeChiefs.length === 0) {
    return {
      ok: true,
      skipped: true,
      reason: "CHIEFS_PAUSED",
      pausedChiefs,
      activeChiefs,
      due: [],
    };
  }
  const nowIso = now.toISOString();
  const placeholders = activeChiefs.map((_, i) => `?${i + 1}`).join(", ");
  const { results: dueRows } = await env.WP_OS_DB.prepare(
    `SELECT * FROM chief_asks
      WHERE chief IN (${placeholders})
        AND status IN ('OPEN', 'WAITING')
        AND ((kind = 'ask' AND next_chase_at IS NOT NULL AND next_chase_at <= ?${activeChiefs.length + 1})
          OR (kind = 'reminder' AND remind_at IS NOT NULL AND remind_at <= ?${activeChiefs.length + 1}))
      ORDER BY COALESCE(remind_at, next_chase_at) ASC
      LIMIT 100`,
  )
    .bind(...activeChiefs, nowIso)
    .all<ChiefAskRow>();

  const candidates = dueRows ?? [];
  if (candidates.length === 0) {
    return {
      ok: true,
      skipped: true,
      reason: "NOTHING_DUE",
      pausedChiefs,
      activeChiefs,
      due: [],
    };
  }

  const dayKey = centralDateKey(now);
  const chaseKeys = candidates.map((row) => `chase:${row.id}:${dayKey}`);
  const keyPlaceholders = chaseKeys.map((_, i) => `?${i + 1}`).join(", ");
  const { results: chasedRows } = await env.WP_OS_DB.prepare(
    `SELECT object_id FROM event_record
      WHERE event_type = 'chief.chaser_checked'
        AND object_type = 'chief_asks'
        AND object_id IN (${keyPlaceholders})`,
  )
    .bind(...chaseKeys)
    .all<{ object_id: string }>();
  const alreadyChased = new Set((chasedRows ?? []).map((r) => r.object_id));
  const due = candidates.filter((row) => !alreadyChased.has(`chase:${row.id}:${dayKey}`));

  if (due.length === 0) {
    return {
      ok: true,
      skipped: true,
      reason: "ALREADY_CHASED_TODAY",
      pausedChiefs,
      activeChiefs,
      due: [],
    };
  }

  for (const row of due) {
    await appendEvent(env, {
      eventType: "chief.chaser_checked",
      actorType: "system",
      actorId: "chief_daily_chaser",
      objectType: "chief_asks",
      objectId: `chase:${row.id}:${dayKey}`,
      payload: {
        ask_id: row.id,
        chief: row.chief,
        kind: row.kind,
        day: dayKey,
        active_chiefs: activeChiefs,
        paused_chiefs: pausedChiefs,
      },
    });
  }
  return { ok: true, skipped: false, pausedChiefs, activeChiefs, due };
}
