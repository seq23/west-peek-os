/**
 * The Learning Club (TLC) clean 5-stage state machine (PR 1).
 *
 * Stages:
 *   IDEA -> SPONSOR_SEARCH -> LOCKED -> INVITING -> DONE | CANCELLED
 *
 * Pilot events (`pilot = 1`) transition `IDEA -> LOCKED` directly, skipping `SPONSOR_SEARCH`, only while Wynn does not
 * pitch them (shared/tlc/pilot.ts PILOT_TAKES_SPONSORS); since 16 Dec 2026 a pilot opens for sponsors like any club.
 * No guest/VIP invite may be drafted or sent until `LOCKED` with all 4 confirmed fields + `locked_at`.
 * No `SPONSOR_SEARCH` pitch may contain a calendar day or weekday string (month + year only).
 */

import { pilotHeldBack } from "../../shared/tlc/pilot";

export type TlcEventStage = "IDEA" | "SPONSOR_SEARCH" | "LOCKED" | "INVITING" | "DONE" | "CANCELLED";
export type TlcOutboundKind = "sponsor_pitch" | "guest_invite";

export const TLC_EVENT_STAGES: readonly TlcEventStage[] = [
  "IDEA",
  "SPONSOR_SEARCH",
  "LOCKED",
  "INVITING",
  "DONE",
  "CANCELLED",
] as const;

export interface TlcEventStateRow {
  id: string;
  month: string;
  event_date: string;
  slot?: string | null;
  topic: string | null;
  angle?: string | null;
  status: string;
  stage: string | null;
  pilot: number | null;
  confirmed_date: string | null;
  venue_name: string | null;
  venue_address: string | null;
  rsvp_url: string | null;
  locked_at: string | null;
  dropped_at?: string | null;
  firm_scope?: string;
}

export interface LockEventInput {
  venue_name: string;
  venue_address: string;
  confirmed_date: string;
  rsvp_url: string;
}

export interface ReadinessPills {
  topic: boolean;
  venue: boolean;
  date: boolean;
  rsvp: boolean;
  sponsor: boolean;
}

export class TlcStateError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = "TlcStateError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const VALID_STAGE_SET = new Set<string>(TLC_EVENT_STAGES);

export function resolveEventStage(event: Pick<TlcEventStateRow, "stage" | "status">): TlcEventStage {
  if (event.stage && VALID_STAGE_SET.has(event.stage)) {
    return event.stage as TlcEventStage;
  }
  if (event.status === "CANCELLED") return "CANCELLED";
  if (event.status === "DONE" || event.status === "COMPLETED") return "DONE";
  return "IDEA";
}

export function isNonEmpty(value: string | null | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function hasAllLockFields(
  event: Pick<TlcEventStateRow, "venue_name" | "venue_address" | "confirmed_date" | "rsvp_url" | "locked_at">,
): boolean {
  return (
    isNonEmpty(event.venue_name) &&
    isNonEmpty(event.venue_address) &&
    isNonEmpty(event.confirmed_date) &&
    isNonEmpty(event.rsvp_url) &&
    isNonEmpty(event.locked_at)
  );
}

const ISO_DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/;

export function validateLockInput(input: LockEventInput): LockEventInput {
  const venue_name = (input.venue_name ?? "").trim();
  const venue_address = (input.venue_address ?? "").trim();
  const confirmed_date = (input.confirmed_date ?? "").trim();
  const rsvp_url = (input.rsvp_url ?? "").trim();

  if (!venue_name) {
    throw new TlcStateError("INVALID_LOCK_INPUT", "venue_name is required to lock an event");
  }
  if (!venue_address) {
    throw new TlcStateError("INVALID_LOCK_INPUT", "venue_address is required to lock an event");
  }
  if (!confirmed_date || !ISO_DATE_TIME_RE.test(confirmed_date) || Number.isNaN(Date.parse(confirmed_date))) {
    throw new TlcStateError(
      "INVALID_LOCK_INPUT",
      "confirmed_date must be a valid ISO date+time string (e.g. 2027-02-11T18:00:00-05:00)",
    );
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rsvp_url);
  } catch {
    throw new TlcStateError("INVALID_LOCK_INPUT", "rsvp_url must be a valid https:// URL");
  }
  if (parsedUrl.protocol !== "https:" || !parsedUrl.hostname) {
    throw new TlcStateError("INVALID_LOCK_INPUT", "rsvp_url must use https://");
  }

  return { venue_name, venue_address, confirmed_date, rsvp_url };
}

const CALENDAR_DATE_PATTERNS: readonly RegExp[] = [
  // Full weekday names
  /\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/i,
  // Abbreviated weekdays before a day number, comma, or month
  /\b(?:Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat)\.?(?=\s+\d{1,2}\b|,|\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\b)/i,
  // Month + calendar day (1-31, never 4-digit year like "March 2027")
  /\b(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(?:[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?\b/i,
  // Calendar day + Month (e.g. "11 February", "11th Feb")
  /\b(?:[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?\s+(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\b/i,
  // Numeric dates: "2/11", "02/11/2027", "2-11-2027". Never a range or a share ("10-15 people", "a 3-4 hour
  // evening", "1/2 day"; TLC fix 5, 15 Dec 2026: those blocked plain sponsor pitches), so a bare dash form needs its year.
  /\b(?:0?[1-9]|1[0-2])(?:\/(?:0?[1-9]|[12]\d|3[01])(?:\/(?:\d{2}|\d{4}))?|-(?:0?[1-9]|[12]\d|3[01])-(?:\d{2}|\d{4}))\b(?!\s*(?:-|hours?|hrs?|h\b|minutes?|mins?|days?|weeks?|months?|years?|people|persons?|guests?|attendees?|seats?|brands?|sponsors?|founders?|builders?|teams?|%|x\b))/i,
  // ISO full date (e.g. "2027-02-11"; does NOT match month-only "2027-02")
  /\b\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/,
  // Ordinal day numbers (e.g. "11th", "18th", "21st"), but not a count ("our 3rd club", "the 1st time").
  /\b(?:[1-9]|[12]\d|3[01])(?:st|nd|rd|th)\b(?!\s+(?:times?|events?|clubs?|years?|rounds?|editions?|cohorts?|places?|annual|anniversary|floors?|grades?|steps?|sessions?|parties|party|edition|issue|season|month)\b)/i,
];

/**
 * Returns the offending calendar day/weekday substring if `draftText` names a specific date,
 * or null when the text is month-only / date-free.
 */
export function findCalendarDateViolation(draftText: string): string | null {
  for (const re of CALENDAR_DATE_PATTERNS) {
    const m = re.exec(draftText);
    if (m) return m[0];
  }
  return null;
}

/**
 * Enforces the stage outbound gate before any draft is queued or sent.
 * Throws `TlcStateError` on any violation.
 */
export function assertStageAllowsOutbound(
  event: Pick<
    TlcEventStateRow,
    "id" | "stage" | "status" | "pilot" | "venue_name" | "venue_address" | "confirmed_date" | "rsvp_url" | "locked_at"
  >,
  kind: TlcOutboundKind,
  draftText: string,
): void {
  const stage = resolveEventStage(event);

  if (stage === "IDEA" || stage === "DONE" || stage === "CANCELLED") {
    throw new TlcStateError(
      "STAGE_BLOCKS_OUTBOUND",
      `Outbound "${kind}" is blocked while event ${event.id} is in stage ${stage}`,
    );
  }

  if (stage === "SPONSOR_SEARCH") {
    if (kind === "guest_invite") {
      throw new TlcStateError(
        "STAGE_BLOCKS_GUEST_INVITE",
        `Guest invites are blocked while event ${event.id} is in SPONSOR_SEARCH; lock the event first`,
      );
    }
    if (pilotHeldBack(event)) {
      throw new TlcStateError(
        "PILOT_NO_SPONSOR_PITCH",
        `Pilot event ${event.id} does not accept sponsor pitches`,
      );
    }
    const violation = findCalendarDateViolation(draftText);
    if (violation) {
      throw new TlcStateError(
        "SPONSOR_SEARCH_DATE_BLOCKED",
        `SPONSOR_SEARCH draft must use month + year only; found specific date/weekday "${violation}"`,
      );
    }
    return;
  }

  // LOCKED or INVITING
  if (kind === "sponsor_pitch" && pilotHeldBack(event)) {
    throw new TlcStateError(
      "PILOT_NO_SPONSOR_PITCH",
      `Pilot event ${event.id} does not accept sponsor pitches`,
    );
  }
  if (!hasAllLockFields(event)) {
    throw new TlcStateError(
      "EVENT_NOT_LOCKED",
      `Event ${event.id} in stage ${stage} is missing required lock fields (venue_name, venue_address, confirmed_date, rsvp_url, locked_at)`,
    );
  }
}

export function readinessPills(
  event: Pick<TlcEventStateRow, "topic" | "venue_name" | "venue_address" | "confirmed_date" | "rsvp_url" | "pilot">,
  activeSponsorCount: number,
): ReadinessPills {
  return {
    topic: isNonEmpty(event.topic),
    venue: isNonEmpty(event.venue_name) && isNonEmpty(event.venue_address),
    date: isNonEmpty(event.confirmed_date),
    rsvp: isNonEmpty(event.rsvp_url),
    sponsor: event.pilot === 1 ? true : activeSponsorCount > 0,
  };
}

async function loadEvent(db: D1Database, eventId: string): Promise<TlcEventStateRow> {
  const row = await db
    .prepare("SELECT * FROM tlc_event WHERE id = ?1")
    .bind(eventId)
    .first<TlcEventStateRow>();
  if (!row) {
    throw new TlcStateError("EVENT_NOT_FOUND", `TLC event ${eventId} not found`, 404);
  }
  return row;
}

/**
 * THE CONFIRMED DATE IS THE CLUB'S DATE (TLC fix 5, 15 Dec 2026). Lock stored the confirmed date beside the planned
 * `event_date`, and every email, page, countdown and go/no-go check kept reading the planned one. Lock now moves
 * `event_date` to the confirmed day, read in New York (every club is in New York).
 */
export function newYorkDay(confirmedDate: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(confirmedDate));
}

/**
 * Armed follow-up and pilot-invitation orders (tlc_setting rows keyed `brand_reply_resend:<reply id>` and
 * `brand_pilot_invite:<reply id>`) for the deals that $DEALS selects: cancelled with ?1 (why) at ?2 (TLC fix 4).
 */
export const CANCEL_ARMED_ORDERS_SQL = `UPDATE tlc_setting SET value = json_set(value, '$.state', 'CANCELLED', '$.reason', ?1, '$.at', ?2), set_at = ?2
  WHERE (key LIKE 'brand_reply_resend:%' OR key LIKE 'brand_pilot_invite:%') AND json_valid(value) AND json_extract(value, '$.state') = 'ARMED'
    AND substr(key, instr(key, ':') + 1) IN (SELECT r.id FROM tlc_brand_reply r WHERE r.deal_id IN ($DEALS))`;

/**
 * Transitions an event to `LOCKED` after validating all 4 required fields.
 * Works identically for `pilot = 1` (`IDEA -> LOCKED`) and sponsored (`SPONSOR_SEARCH -> LOCKED`).
 */
export async function lockEvent(
  db: D1Database,
  eventId: string,
  input: LockEventInput,
  now: Date = new Date(),
  /** The version the screen was showing. A screen's save always sends it; an older one writes nothing. */
  seenUpdatedAt: string | null = null,
): Promise<TlcEventStateRow> {
  const validated = validateLockInput(input);
  const existing = await loadEvent(db, eventId);
  const currentStage = resolveEventStage(existing);
  if (currentStage === "DONE" || currentStage === "CANCELLED") {
    throw new TlcStateError(
      "INVALID_STAGE_TRANSITION",
      `Cannot lock event ${eventId} from terminal stage ${currentStage}`,
    );
  }
  // LOCK NEVER BRINGS BACK A DROPPED CLUB (TLC fix 4): a club cancelled or dropped by the go-ahead check kept a stage
  // Lock accepted, and Lock set it to GO. Bringing one back is its own decision, not a side effect of booking a room.
  if (existing.status === "CANCELLED" || isNonEmpty(existing.dropped_at)) {
    throw new TlcStateError(
      "EVENT_DROPPED",
      `Cannot lock event ${eventId}: it was ${existing.status === "CANCELLED" ? "cancelled" : "dropped"}, so it is not brought back by a lock`,
    );
  }
  const nowIso = now.toISOString();
  const written = await db
    .prepare(
      `UPDATE tlc_event
          SET stage = 'LOCKED',
              status = 'GO',
              venue_name = ?2,
              venue_address = ?3,
              confirmed_date = ?4,
              event_date = ?7,
              rsvp_url = ?5,
              locked_at = ?6,
              updated_at = ?6
        WHERE id = ?1 AND (?8 IS NULL OR updated_at = ?8)`,
    )
    .bind(
      eventId,
      validated.venue_name,
      validated.venue_address,
      validated.confirmed_date,
      validated.rsvp_url,
      nowIso,
      newYorkDay(validated.confirmed_date),
      seenUpdatedAt,
    )
    .run();
  if (written.meta.changes === 0) {
    throw new TlcStateError(
      "EVENT_CHANGED",
      "Nothing was saved: this event changed since your screen read it. Check the boxes (reload the page if they look old), then press Lock Event again.",
      409,
    );
  }
  return loadEvent(db, eventId);
}

/**
 * Unlocks / reschedules a `LOCKED` or `INVITING` event.
 * Sets stage back to `IDEA` (a pilot Wynn does not pitch, see PILOT_TAKES_SPONSORS) or `SPONSOR_SEARCH`, clears `locked_at`,
 * and atomically voids/rejects all unexecuted approval_card / external_effect_request / tlc_drip_message rows for that event.
 */
export async function unlockEvent(
  db: D1Database,
  eventId: string,
  reason: string,
  now: Date = new Date(),
): Promise<{ event: TlcEventStateRow; voidedCards: number; voidedMessages: number }> {
  const existing = await loadEvent(db, eventId);
  const currentStage = resolveEventStage(existing);
  if (currentStage === "DONE" || currentStage === "CANCELLED") {
    throw new TlcStateError(
      "INVALID_STAGE_TRANSITION",
      `Cannot unlock event ${eventId} from terminal stage ${currentStage}`,
    );
  }
  const cleanReason = (reason ?? "").trim() || "Event unlocked for rescheduling";
  const note = `EVENT_UNLOCKED: ${cleanReason}`.slice(0, 300);
  const targetStage: TlcEventStage = pilotHeldBack(existing) ? "IDEA" : "SPONSOR_SEARCH";
  const legacyStatus = isNonEmpty(existing.topic) ? "TOPIC_READY" : "PLANNING";
  const nowIso = now.toISOString();

  const results = await db.batch([
    db
      .prepare(
        `UPDATE tlc_event
            SET stage = ?2,
                status = ?3,
                locked_at = NULL,
                updated_at = ?4
          WHERE id = ?1`,
      )
      .bind(eventId, targetStage, legacyStatus, nowIso),
    db
      .prepare(
        `UPDATE approval_card
            SET state = 'rejected',
                decision_note = ?2,
                decided_at = ?3
          WHERE state IN ('drafted','pending_review','approved','revise_requested')
            AND (
              id IN (
                SELECT m.approval_card_id
                  FROM tlc_drip_message m
                  JOIN tlc_deal d ON d.id = m.deal_id
                 WHERE d.event_id = ?1 AND m.approval_card_id IS NOT NULL AND m.state != 'SENT'
              )
              OR (object_type = 'tlc_event' AND object_id = ?1)
              OR json_extract(payload_json, '$.event_id') = ?1
            )`,
      )
      .bind(eventId, note, nowIso),
    db
      .prepare(
        `UPDATE external_effect_request
            SET state = 'DENIED'
          WHERE state IN ('REQUESTED','APPROVED')
            AND (
              id IN (
                SELECT m.effect_request_id
                  FROM tlc_drip_message m
                  JOIN tlc_deal d ON d.id = m.deal_id
                 WHERE d.event_id = ?1 AND m.effect_request_id IS NOT NULL AND m.state != 'SENT'
              )
              OR json_extract(payload_json, '$.event_id') = ?1
            )`,
      )
      .bind(eventId),
    db
      .prepare(
        `UPDATE tlc_drip_message
            SET state = 'HELD',
                held_reason = ?2
          WHERE state IN ('AWAITING_APPROVAL','HELD')
            AND deal_id IN (SELECT id FROM tlc_deal WHERE event_id = ?1)`,
      )
      .bind(eventId, note),
  ]);

  const voidedCards = results[1]?.meta?.changes ?? 0;
  const voidedMessages = results[3]?.meta?.changes ?? 0;
  return { event: await loadEvent(db, eventId), voidedCards, voidedMessages };
}

/**
 * Atomically cancels an event: sets `stage = 'CANCELLED'` and `status = 'CANCELLED'`,
 * stops active deals, and voids/rejects all unexecuted `approval_card`, `external_effect_request`,
 * and `tlc_drip_message` rows for that `event_id`.
 */
export async function cancelEvent(
  db: D1Database,
  eventId: string,
  reason: string,
  now: Date = new Date(),
): Promise<{ event: TlcEventStateRow; voidedCards: number; voidedMessages: number; voidedReplies: number }> {
  await loadEvent(db, eventId);
  const cleanReason = (reason ?? "").trim() || "Event cancelled";
  const note = `EVENT_CANCELLED: ${cleanReason}`.slice(0, 300);
  const nowIso = now.toISOString();

  const results = await db.batch([
    db
      .prepare(
        `UPDATE tlc_event
            SET stage = 'CANCELLED',
                status = 'CANCELLED',
                locked_at = NULL,
                dropped_at = COALESCE(dropped_at, ?2),
                dropped_reason = ?3,
                updated_at = ?2
          WHERE id = ?1`,
      )
      .bind(eventId, nowIso, cleanReason),
    db
      .prepare(
        `UPDATE tlc_deal
            SET stage = 'STOPPED',
                next_send_at = NULL,
                updated_at = ?2
          WHERE event_id = ?1
            AND stage IN ('PROSPECT','PITCHED','CALL','WAITING_ON_OWNERS')`,
      )
      .bind(eventId, nowIso),
    db
      .prepare(
        `UPDATE approval_card
            SET state = 'rejected',
                decision_note = ?2,
                decided_at = ?3
          WHERE state IN ('drafted','pending_review','approved','revise_requested')
            AND (
              id IN (
                SELECT m.approval_card_id
                  FROM tlc_drip_message m
                  JOIN tlc_deal d ON d.id = m.deal_id
                 WHERE d.event_id = ?1 AND m.approval_card_id IS NOT NULL AND m.state != 'SENT'
              )
              OR (object_type = 'tlc_event' AND object_id = ?1)
              OR json_extract(payload_json, '$.event_id') = ?1
            )`,
      )
      .bind(eventId, note, nowIso),
    db
      .prepare(
        `UPDATE external_effect_request
            SET state = 'DENIED'
          WHERE state IN ('REQUESTED','APPROVED')
            AND (
              id IN (
                SELECT m.effect_request_id
                  FROM tlc_drip_message m
                  JOIN tlc_deal d ON d.id = m.deal_id
                 WHERE d.event_id = ?1 AND m.effect_request_id IS NOT NULL AND m.state != 'SENT'
              )
              OR json_extract(payload_json, '$.event_id') = ?1
            )`,
      )
      .bind(eventId),
    db
      .prepare(
        `UPDATE tlc_drip_message
            SET state = 'HELD',
                held_reason = ?2
          WHERE state IN ('AWAITING_APPROVAL','HELD')
            AND deal_id IN (SELECT id FROM tlc_deal WHERE event_id = ?1)`,
      )
      .bind(eventId, note),
    // Its brands' answers waiting for approval or a retry, and their armed follow-ups and pilot invitations (TLC fix 4).
    db
      .prepare(
        `UPDATE tlc_brand_reply
            SET state = 'SKIPPED',
                send_retry_due = NULL,
                held_reason = ?2
          WHERE state IN ('DRAFTED','NOTIFIED','FAILED')
            AND deal_id IN (SELECT id FROM tlc_deal WHERE event_id = ?1)`,
      )
      .bind(eventId, note),
    db.prepare(CANCEL_ARMED_ORDERS_SQL.replace("$DEALS", "SELECT id FROM tlc_deal WHERE event_id = ?3")).bind(note, nowIso, eventId),
  ]);

  const voidedCards = results[2]?.meta?.changes ?? 0;
  const voidedMessages = results[4]?.meta?.changes ?? 0;
  const voidedReplies = results[5]?.meta?.changes ?? 0;
  return { event: await loadEvent(db, eventId), voidedCards, voidedMessages, voidedReplies };
}
