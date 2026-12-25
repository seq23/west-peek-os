import { z } from "zod";
import { roomChoices } from "../../shared/tlc/roomChoices";
import { HANDS_OFF_SETTING } from "../../shared/tlc/handsOff";
import type { Env } from "../env";
import { appendEvent } from "../events";
import { json, type RouteContext } from "../router";
import { actorFromIdentity, authorize, type Actor } from "./authorize";
import { partnerByEmail } from "../../shared/registry/partners";
import {
  assertStageAllowsOutbound,
  cancelEvent,
  lockEvent,
  readinessPills,
  resolveEventStage,
  TlcStateError,
  unlockEvent,
  type ReadinessPills,
  type TlcEventStage,
  type TlcEventStateRow,
  type TlcOutboundKind,
} from "./tlcState";
import { withBrandFooter } from "../../shared/tlc/brandFooter";
import { withPilotLine } from "../../shared/tlc/pilot";
import { BRAND_RESUME_SETTING, BRAND_SEND_SETTING, brandRestartHold, TLC_DRIP_DAYS } from "../../shared/tlc/learningClub";
import { followupsOf } from "./tlcWords";
import { dripHoldReason } from "./tlcSendChecks";
import { TLC_BRAND_SALES_JOB } from "../../shared/policy/outsideEmail";
import { employeeSenderHeader } from "../../shared/registry/employeeMail";
import { formatExternalEmailApproval, type ExternalEmailApprovalSpec } from "../../shared/email/execEmail";
import { sendPartnerEmail } from "./execEmail";
import { TLC_OWNER } from "../../shared/tlc/learningClub";
import { PARTNERS } from "../../shared/registry/partners";

export const TLC_DRAFTS_QUEUE_URL = "https://os.joinwestpeek.com/#/learning-club";

/** Hard local-part blocklist for role/shared inboxes unless owner-supplied/owner-contacted/brand-reply:. */
export const ROLE_INBOX_LOCAL_PARTS = [
  "info",
  "hello",
  "press",
  "partnerships",
  "marketing",
  "events",
  "team",
  "contact",
  "support",
  "sales",
] as const;

const ROLE_INBOX_SET = new Set<string>(ROLE_INBOX_LOCAL_PARTS);
export const EXEMPT_CONTACT_SOURCES = ["owner-supplied", "owner-contacted", "brand-reply:"] as const;

/** Maximum active named sponsor prospects allowed per TLC event. */
export const MAX_ACTIVE_PROSPECTS = 10;

export class TlcOutreachError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = "TlcOutreachError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function isExemptContactSource(contactSourceUrl: string | null | undefined): boolean {
  const src = (contactSourceUrl ?? "").trim();
  return EXEMPT_CONTACT_SOURCES.some((prefix) => src.startsWith(prefix));
}

export function isRoleInbox(email: string): boolean {
  const normalized = (email ?? "").trim().toLowerCase();
  const at = normalized.indexOf("@");
  if (at <= 0) return false;
  const localPart = normalized.slice(0, at);
  return ROLE_INBOX_SET.has(localPart);
}

export interface NamedContactCheck {
  ok: boolean;
  code?: "ROLE_INBOX_BLOCKED" | "MISSING_CONTACT_NAME";
  reason?: string;
}

/**
 * Enforces named-person + hard role-inbox gate unless `contact_source_url` is
 * `owner-supplied`, `owner-contacted`, or `brand-reply:`.
 */
export function checkNamedContact(contact: {
  contact_name: string | null | undefined;
  contact_email: string;
  contact_source_url: string | null | undefined;
}): NamedContactCheck {
  if (isExemptContactSource(contact.contact_source_url)) {
    return { ok: true };
  }
  if (isRoleInbox(contact.contact_email)) {
    return {
      ok: false,
      code: "ROLE_INBOX_BLOCKED",
      reason: `Role inbox "${contact.contact_email}" is blocked; provide a named person's direct email`,
    };
  }
  const name = (contact.contact_name ?? "").trim();
  if (!name) {
    return {
      ok: false,
      code: "MISSING_CONTACT_NAME",
      reason: `No named person on contact "${contact.contact_email}"`,
    };
  }
  return { ok: true };
}

export function assertNamedContactAllowed(contact: {
  contact_name: string | null | undefined;
  contact_email: string;
  contact_source_url: string | null | undefined;
}): void {
  const check = checkNamedContact(contact);
  if (!check.ok) {
    throw new TlcOutreachError(check.code ?? "CONTACT_BLOCKED", check.reason ?? "Contact blocked");
  }
}

/** Counts active named sponsor prospects for an event. */
export async function countActiveNamedProspects(db: D1Database, eventId: string): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n
         FROM tlc_deal
        WHERE event_id = ?1
          AND stage NOT IN ('DECLINED', 'STOPPED')
          AND stop_reason IS NULL
          AND hold_reason IS NULL
          AND contact_name IS NOT NULL
          AND TRIM(contact_name) != ''`,
    )
    .bind(eventId)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** Throws `TlcOutreachError("PROSPECT_CAP_REACHED")` when an event already has `MAX_ACTIVE_PROSPECTS` active named prospects. */
export async function assertActiveProspectCap(db: D1Database, eventId: string): Promise<void> {
  const active = await countActiveNamedProspects(db, eventId);
  if (active >= MAX_ACTIVE_PROSPECTS) {
    throw new TlcOutreachError(
      "PROSPECT_CAP_REACHED",
      `Event ${eventId} already has ${active} active named prospects (max ${MAX_ACTIVE_PROSPECTS})`,
    );
  }
}

/**
 * Checks global opt-out suppression across ALL TLC events (by email or brand)
 * before queueing any draft.
 */
export async function isGloballyOptedOut(
  db: D1Database,
  input: { email: string; brand?: string | null },
): Promise<{ suppressed: boolean; reason: string | null }> {
  const email = (input.email ?? "").trim().toLowerCase();
  const brand = (input.brand ?? "").trim().toLowerCase();
  const row = brand
    ? await db
        .prepare(
          `SELECT brand, contact_email, stop_reason
             FROM tlc_deal
            WHERE stop_reason = 'UNSUBSCRIBED'
              AND (lower(contact_email) = ?1 OR lower(trim(brand)) = ?2)
            LIMIT 1`,
        )
        .bind(email, brand)
        .first<{ brand: string; contact_email: string; stop_reason: string }>()
    : await db
        .prepare(
          `SELECT brand, contact_email, stop_reason
             FROM tlc_deal
            WHERE stop_reason = 'UNSUBSCRIBED'
              AND lower(contact_email) = ?1
            LIMIT 1`,
        )
        .bind(email)
        .first<{ brand: string; contact_email: string; stop_reason: string }>();

  if (!row) return { suppressed: false, reason: null };
  return {
    suppressed: true,
    reason: `Global opt-out active for ${row.brand} (${row.contact_email})`,
  };
}

export interface AddNamedProspectInput {
  eventId: string;
  brand: string;
  contactName: string | null;
  contactEmail: string;
  contactSourceUrl: string;
  category?: string | null;
  whyFit?: string | null;
  firmScope?: string;
  now?: Date;
}

/**
 * Adds an active named prospect to an event after enforcing:
 *   1. Global opt-out suppression
 *   2. Named-person + hard role-inbox gate
 *   3. Max 10 active named prospects cap per event
 */
export async function addNamedProspect(
  db: D1Database,
  input: AddNamedProspectInput,
): Promise<{ id: string }> {
  const email = input.contactEmail.trim().toLowerCase();
  const optOut = await isGloballyOptedOut(db, { email, brand: input.brand });
  if (optOut.suppressed) {
    throw new TlcOutreachError("GLOBAL_OPT_OUT", optOut.reason ?? "Recipient has globally opted out");
  }
  assertNamedContactAllowed({
    contact_name: input.contactName,
    contact_email: email,
    contact_source_url: input.contactSourceUrl,
  });
  await assertActiveProspectCap(db, input.eventId);

  const id = `tld_${crypto.randomUUID()}`;
  const nowIso = (input.now ?? new Date()).toISOString();
  await db
    .prepare(
      `INSERT INTO tlc_deal
         (id, event_id, brand, category, contact_name, contact_email, contact_source_url, why_fit, stage, firm_scope, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'PROSPECT', ?9, ?10, ?10)`,
    )
    .bind(
      id,
      input.eventId,
      input.brand.trim(),
      input.category?.trim() ?? null,
      input.contactName?.trim() ?? null,
      email,
      input.contactSourceUrl.trim(),
      input.whyFit?.trim() ?? null,
      input.firmScope ?? "west-peek",
      nowIso,
    )
    .run();
  return { id };
}

export interface QueueDraftInput {
  eventId: string;
  dealId: string;
  kind: TlcOutboundKind;
  step?: number;
  subject: string;
  body: string;
  from?: string;
  cc?: readonly string[];
  actorId?: string;
  firmScope?: string;
  now?: Date;
}

export interface QueuedDraftResult {
  draftId: string;
  approvalCardId: string;
  effectRequestId: string;
  from: string;
  to: string;
  cc: string[];
  subject: string;
  body: string;
  state: "AWAITING_APPROVAL";
}

interface DealWithEventRow {
  id: string;
  event_id: string;
  brand: string;
  contact_name: string | null;
  contact_email: string;
  contact_source_url: string;
  stage: string;
  stop_reason: string | null;
  hold_reason: string | null;
  firm_scope: string;
}

/**
 * Queues a TLC outbound email draft into the Drafts Queue (`external_effect_request` + `approval_card` + `tlc_drip_message`).
 * Enforces:
 *   1. Global opt-out suppression across all TLC events
 *   2. Named-person + hard role-inbox gate
 *   3. Event stage outbound gate (`assertStageAllowsOutbound`)
 *   4. Pilot line (if pilot) + mandatory `withBrandFooter` (CAN-SPAM mailing address)
 */
export async function queueDraft(env: Env, input: QueueDraftInput): Promise<QueuedDraftResult> {
  const db = env.WP_OS_DB;
  const event = await db
    .prepare("SELECT * FROM tlc_event WHERE id = ?1")
    .bind(input.eventId)
    .first<TlcEventStateRow>();
  if (!event) {
    throw new TlcStateError("EVENT_NOT_FOUND", `TLC event ${input.eventId} not found`, 404);
  }

  const deal = await db
    .prepare("SELECT * FROM tlc_deal WHERE id = ?1 AND event_id = ?2")
    .bind(input.dealId, input.eventId)
    .first<DealWithEventRow>();
  if (!deal) {
    throw new TlcOutreachError("DEAL_NOT_FOUND", `TLC deal ${input.dealId} not found for event ${input.eventId}`, 404);
  }

  // 1. Global opt-out suppression
  const optOut = await isGloballyOptedOut(db, { email: deal.contact_email, brand: deal.brand });
  if (optOut.suppressed) {
    throw new TlcOutreachError("GLOBAL_OPT_OUT", optOut.reason ?? "Recipient has globally opted out");
  }

  // 2. Named-person + hard role-inbox gate
  assertNamedContactAllowed(deal);

  // 3. Stage gate (checks stage, lock fields, and SPONSOR_SEARCH date-string ban)
  const subject = input.subject.trim();
  const rawBody = input.body.trim();
  if (!subject || !rawBody) {
    throw new TlcOutreachError("EMPTY_DRAFT", "Draft subject and body are required");
  }
  assertStageAllowsOutbound(event, input.kind, `${subject}\n${rawBody}`);

  // 4. Pilot disclosure + CAN-SPAM mailing address footer
  const body = withBrandFooter(withPilotLine(rawBody, event));
  const from = (input.from ?? "").trim() || employeeSenderHeader("Wynn");
  const to = deal.contact_email.trim().toLowerCase();
  const cc = [...new Set((input.cc ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean))];
  const step = input.step ?? 0;
  const nowIso = (input.now ?? new Date()).toISOString();
  const firmScope = input.firmScope ?? deal.firm_scope ?? "west-peek";
  const actorId = input.actorId ?? "aie_wynn";

  const effectRequestId = `eer_${crypto.randomUUID()}`;
  const approvalCardId = `apc_${crypto.randomUUID()}`;
  const draftId = `tdm_${crypto.randomUUID()}`;

  const payload = {
    event_id: event.id,
    deal_id: deal.id,
    brand: deal.brand,
    kind: input.kind,
    step,
    from,
    to,
    cc,
    subject,
    body,
  };
  const payloadJson = JSON.stringify(payload);
  const title = `TLC ${input.kind === "guest_invite" ? "invite" : "sponsor pitch"}: ${deal.brand} (${to})`;

  await db.batch([
    db
      .prepare(
        `INSERT INTO external_effect_request
           (id, effect_type, destination, payload_json, state, requested_by_type, requested_by_id, outside_job, sender_address, created_at)
         VALUES (?1, 'email.send', ?2, ?3, 'REQUESTED', 'AI', ?4, ?5, ?6, ?7)`,
      )
      .bind(effectRequestId, to, payloadJson, actorId, TLC_BRAND_SALES_JOB, from, nowIso),
    db
      .prepare(
        `INSERT INTO approval_card
           (id, action_key, object_type, object_id, title, summary, payload_json, requested_by_type, requested_by_id, required_approver_roles_json, state, firm_scope, created_at)
         VALUES (?1, 'effect.email.send', 'external_effect_request', ?2, ?3, ?4, ?5, 'AI', ?6, '["MANAGING_PARTNER"]', 'pending_review', ?7, ?8)`,
      )
      .bind(approvalCardId, effectRequestId, title, subject, payloadJson, actorId, firmScope, nowIso),
    db
      .prepare("UPDATE external_effect_request SET approval_card_id = ?2 WHERE id = ?1")
      .bind(effectRequestId, approvalCardId),
    db
      .prepare(
        `INSERT INTO tlc_drip_message
           (id, deal_id, step, subject, body, state, held_reason, effect_request_id, approval_card_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'AWAITING_APPROVAL', NULL, ?6, ?7, ?8)
         ON CONFLICT (deal_id, step) DO UPDATE SET
           subject = excluded.subject,
           body = excluded.body,
           state = 'AWAITING_APPROVAL',
           held_reason = NULL,
           effect_request_id = excluded.effect_request_id,
           approval_card_id = excluded.approval_card_id`,
      )
      .bind(draftId, deal.id, step, subject, body, effectRequestId, approvalCardId, nowIso),
  ]);

  const saved = await db
    .prepare("SELECT id FROM tlc_drip_message WHERE deal_id = ?1 AND step = ?2")
    .bind(deal.id, step)
    .first<{ id: string }>();

  return {
    draftId: saved?.id ?? draftId,
    approvalCardId,
    effectRequestId,
    from,
    to,
    cc,
    subject,
    body,
    state: "AWAITING_APPROVAL",
  };
}

export interface DraftQueueItem {
  id: string;
  deal_id: string;
  event_id: string;
  event_month: string;
  event_stage: TlcEventStage;
  brand: string;
  kind: TlcOutboundKind;
  step: number;
  from: string;
  to: string;
  cc: string[];
  subject: string;
  body: string;
  /** Approving email 1 approves these too, so they are shown with it. */
  followups: Array<{ day: number; text: string }>;
  state: string;
  held_reason: string | null;
  approval_card_id: string | null;
  approval_state: string | null;
  effect_request_id: string | null;
  neverbounce_result: string | null;
  created_at: string;
  gate: {
    can_approve: boolean;
    reasons: string[];
  };
}

async function isGlobalSendingOn(db: D1Database): Promise<boolean> {
  const row = await db
    .prepare("SELECT value FROM tlc_setting WHERE key = ?1")
    .bind(BRAND_SEND_SETTING)
    .first<{ value: string | null }>();
  return (row?.value ?? "off").trim().toLowerCase() === "on";
}

/** Lists all pending/held drafts in the Drafts Queue with verbatim email content and live gate status. */
export async function listDraftsQueue(env: Env, firmScope = "west-peek"): Promise<DraftQueueItem[]> {
  const db = env.WP_OS_DB;
  const sendingOn = await isGlobalSendingOn(db);
  const resume = await db.prepare("SELECT value FROM tlc_setting WHERE key = ?1").bind(BRAND_RESUME_SETTING).first<{ value: string | null }>();
  const restartHold = brandRestartHold(resume ? { [BRAND_RESUME_SETTING]: resume.value } : {}, new Date());
  const rows =
    (
      await db
        .prepare(
          `SELECT m.id, m.deal_id, m.step, m.subject, m.body, m.state, m.held_reason,
                  m.effect_request_id, m.approval_card_id, m.created_at,
                  d.event_id, d.brand, d.contact_name, d.contact_email, d.contact_source_url, d.stop_reason,
                  e.month AS event_month, e.event_date, e.topic, e.status AS event_status, e.stage AS event_stage,
                  e.pilot, e.confirmed_date, e.venue_name, e.venue_address, e.rsvp_url, e.locked_at,
                  a.state AS approval_state, a.payload_json AS card_payload_json,
                  r.sender_address, r.outside_job, r.payload_json AS effect_payload_json,
                  ac.result AS neverbounce_result
             FROM tlc_drip_message m
             JOIN tlc_deal d ON d.id = m.deal_id
             JOIN tlc_event e ON e.id = d.event_id
             LEFT JOIN approval_card a ON a.id = m.approval_card_id
             LEFT JOIN external_effect_request r ON r.id = m.effect_request_id
             LEFT JOIN tlc_address_check ac ON lower(ac.email) = lower(d.contact_email)
            WHERE d.firm_scope = ?1
              AND m.state IN ('AWAITING_APPROVAL', 'HELD')
            ORDER BY m.created_at DESC`,
        )
        .bind(firmScope)
        .all<{
          id: string;
          deal_id: string;
          step: number;
          subject: string;
          body: string;
          state: string;
          held_reason: string | null;
          effect_request_id: string | null;
          approval_card_id: string | null;
          created_at: string;
          event_id: string;
          brand: string;
          contact_name: string | null;
          contact_email: string;
          contact_source_url: string;
          stop_reason: string | null;
          event_month: string;
          event_date: string;
          topic: string | null;
          event_status: string;
          event_stage: string | null;
          pilot: number | null;
          confirmed_date: string | null;
          venue_name: string | null;
          venue_address: string | null;
          rsvp_url: string | null;
          locked_at: string | null;
          approval_state: string | null;
          card_payload_json: string | null;
          effect_payload_json: string | null;
          sender_address: string | null;
          outside_job: string | null;
          neverbounce_result: string | null;
        }>()
    ).results ?? [];

  const out: DraftQueueItem[] = [];
  for (const row of rows) {
    let parsedPayload: { kind?: TlcOutboundKind; from?: string; cc?: string[] } = {};
    try {
      if (row.card_payload_json) parsedPayload = JSON.parse(row.card_payload_json) as typeof parsedPayload;
    } catch {
      parsedPayload = {};
    }
    const kind: TlcOutboundKind = parsedPayload.kind === "guest_invite" ? "guest_invite" : "sponsor_pitch";
    const eventStage = resolveEventStage({ stage: row.event_stage, status: row.event_status });
    const reasons: string[] = [];

    if (!sendingOn) reasons.push("Global Sending switch is OFF");
    if (restartHold) reasons.push(`Brand emails ${restartHold}`);
    if (row.neverbounce_result === "invalid") reasons.push("NeverBounce marked recipient invalid");
    if (row.neverbounce_result === "bounced") reasons.push("Recipient address previously bounced");
    if (row.state !== "AWAITING_APPROVAL") reasons.push(row.held_reason || `Draft is ${row.state}`);
    if (row.approval_state && row.approval_state !== "pending_review" && row.approval_state !== "drafted") {
      reasons.push(`Approval card is ${row.approval_state}`);
    }
    const optOut = await isGloballyOptedOut(db, { email: row.contact_email, brand: row.brand });
    if (optOut.suppressed) reasons.push(optOut.reason ?? "Global opt-out active");

    const contactCheck = checkNamedContact({
      contact_name: row.contact_name,
      contact_email: row.contact_email,
      contact_source_url: row.contact_source_url,
    });
    if (!contactCheck.ok) reasons.push(contactCheck.reason ?? "Contact blocked");

    const club = {
      id: row.event_id,
      stage: row.event_stage,
      status: row.event_status,
      pilot: row.pilot,
      venue_name: row.venue_name,
      venue_address: row.venue_address,
      confirmed_date: row.confirmed_date,
      rsvp_url: row.rsvp_url,
      locked_at: row.locked_at,
    };
    if (kind === "sponsor_pitch") {
      // The very check the send step runs, so this queue never blocks, or allows, what the send would not.
      const rule = dripHoldReason(club, row, `${row.subject}\n${row.body}`);
      if (rule) reasons.push(rule);
    } else {
      try {
        assertStageAllowsOutbound({ ...club, stage: club.stage as Parameters<typeof assertStageAllowsOutbound>[0]["stage"] }, kind, `${row.subject}\n${row.body}`);
      } catch (err) {
        reasons.push(err instanceof Error ? err.message : String(err));
      }
    }

    out.push({
      id: row.id,
      deal_id: row.deal_id,
      event_id: row.event_id,
      event_month: row.event_month,
      event_stage: eventStage,
      brand: row.brand,
      kind,
      step: row.step,
      // Brand mail leaves from the owner's own address (effects/executor.ts), so that is what an unsent one shows.
      from: row.outside_job === TLC_BRAND_SALES_JOB ? `${TLC_OWNER.name} <${TLC_OWNER.email}>` : parsedPayload.from || row.sender_address || employeeSenderHeader("Wynn"),
      to: row.contact_email,
      cc: Array.isArray(parsedPayload.cc) ? parsedPayload.cc : [],
      subject: row.subject,
      body: row.body,
      followups: followupsOf(row.effect_payload_json).map((f) => ({ day: TLC_DRIP_DAYS[f.step]!, text: withBrandFooter(f.text) })),
      state: row.state,
      held_reason: row.held_reason,
      approval_card_id: row.approval_card_id,
      approval_state: row.approval_state,
      effect_request_id: row.effect_request_id,
      neverbounce_result: row.neverbounce_result ?? null,
      created_at: row.created_at,
      gate: {
        can_approve: reasons.length === 0,
        reasons,
      },
    });
  }
  return out;
}

/**
 * Kills/rejects a pending draft in the Drafts Queue atomically across `tlc_drip_message`,
 * `approval_card` (+ append-only `approval_decision`), and `external_effect_request`.
 */
export async function killDraft(
  env: Env,
  draftId: string,
  actorId: string,
  reason = "Killed in Drafts Queue",
  now: Date = new Date(),
): Promise<{ ok: true; draftId: string; approvalCardId: string | null; effectRequestId: string | null }> {
  const db = env.WP_OS_DB;
  const row = await db
    .prepare(
      `SELECT m.id, m.deal_id, m.state, m.approval_card_id, m.effect_request_id, d.firm_scope
         FROM tlc_drip_message m
         JOIN tlc_deal d ON d.id = m.deal_id
        WHERE m.id = ?1 OR m.approval_card_id = ?1
        LIMIT 1`,
    )
    .bind(draftId)
    .first<{
      id: string;
      deal_id: string;
      state: string;
      approval_card_id: string | null;
      effect_request_id: string | null;
      firm_scope: string;
    }>();

  if (!row) {
    throw new TlcOutreachError("DRAFT_NOT_FOUND", `TLC draft ${draftId} not found`, 404);
  }
  if (row.state === "SENT") {
    throw new TlcOutreachError("DRAFT_ALREADY_SENT", `TLC draft ${row.id} has already been sent`, 409);
  }

  const cleanReason = (reason ?? "").trim() || "Killed in Drafts Queue";
  const note = `KILLED: ${cleanReason}`.slice(0, 300);
  const nowIso = now.toISOString();

  const stmts: D1PreparedStatement[] = [
    db
      .prepare("UPDATE tlc_drip_message SET state = 'HELD', held_reason = ?2 WHERE id = ?1 AND state != 'SENT'")
      .bind(row.id, note),
    // A KILLED DRAFT STAYS GONE (TLC fix 4): the brand's next pass found its step due again and filed it back. Its
    // clock stops here, and the drip never files a step she killed (learningClub.ts, step 2).
    db
      .prepare("UPDATE tlc_deal SET next_send_at = NULL, updated_at = ?3 WHERE id = ?1 AND drip_step = (SELECT step FROM tlc_drip_message WHERE id = ?2)")
      .bind(row.deal_id, row.id, nowIso),
  ];

  if (row.approval_card_id) {
    stmts.push(
      db
        .prepare(
          "INSERT INTO approval_decision (id, approval_card_id, decision, decided_by, note, created_at) VALUES (?1, ?2, 'rejected', ?3, ?4, ?5)",
        )
        .bind(`apd_${crypto.randomUUID()}`, row.approval_card_id, actorId, note, nowIso),
      db
        .prepare(
          "UPDATE approval_card SET state = 'rejected', decided_by = ?2, decided_at = ?3, decision_note = ?4 WHERE id = ?1 AND state NOT IN ('executed')",
        )
        .bind(row.approval_card_id, actorId, nowIso, note),
    );
  }

  if (row.effect_request_id) {
    stmts.push(
      db
        .prepare("UPDATE external_effect_request SET state = 'DENIED' WHERE id = ?1 AND state IN ('REQUESTED','APPROVED')")
        .bind(row.effect_request_id),
    );
  }

  await db.batch(stmts);
  await appendEvent(env, {
    eventType: "tlc.draft_killed",
    actorType: "firm_user",
    actorId,
    objectType: "tlc_drip_message",
    objectId: row.id,
    firmScope: row.firm_scope,
    payload: { reason: cleanReason, approval_card_id: row.approval_card_id, effect_request_id: row.effect_request_id },
  });

  return {
    ok: true,
    draftId: row.id,
    approvalCardId: row.approval_card_id,
    effectRequestId: row.effect_request_id,
  };
}

// ── Clean v2 API route handlers ─────────────────────────────────────────────────────────────────

async function requireTlcManage(ctx: RouteContext): Promise<Actor | Response> {
  const actor = actorFromIdentity(ctx.identity!);
  const authz = await authorize(ctx.env, actor, "sponsor.manage", {
    objectType: "sponsor_prospect",
    firmScope: "west-peek",
  });
  if (authz.decision !== "ALLOW") {
    return json({ error: "forbidden", detail: authz.reason }, { status: 403 });
  }
  return actor;
}

/**
 * LOCK, UNLOCK, CANCEL AND KILL ARE THE PARTNERS' (TLC fix 5, 15 Dec 2026). "sponsor.manage" let anyone with that
 * permission lock a club, cancel one, or kill a brand's email. These four now also need a Managing Partner; reading
 * the overview does not.
 */
async function requireTlcPartner(ctx: RouteContext): Promise<Actor | Response> {
  const actor = await requireTlcManage(ctx);
  if (actor instanceof Response) return actor;
  if (actor.type !== "HUMAN" || !partnerByEmail(ctx.identity!.email)) {
    return json({ error: "forbidden", detail: "Only a Managing Partner can lock, unlock or cancel a club, or kill a draft." }, { status: 403 });
  }
  return actor;
}

function errorResponse(err: unknown): Response {
  if (err instanceof TlcStateError || err instanceof TlcOutreachError) {
    return json({ error: err.code, detail: err.message }, { status: err.httpStatus });
  }
  return json(
    { error: "internal_error", detail: err instanceof Error ? err.message : String(err) },
    { status: 500 },
  );
}

/** GET /api/tlc/v2/overview — global sending switch, events with readiness pills, active named sponsors, drafts queue. */
export async function handleTlcV2Overview(ctx: RouteContext): Promise<Response> {
  const actor = await requireTlcManage(ctx);
  if (actor instanceof Response) return actor;

  const db = ctx.env.WP_OS_DB;
  const globalSendingOn = await isGlobalSendingOn(db);
  const events =
    (
      await db
        .prepare("SELECT * FROM tlc_event WHERE firm_scope = 'west-peek' ORDER BY month ASC")
        .all<TlcEventStateRow>()
    ).results ?? [];

  const activeSponsors =
    (
      await db
        .prepare(
          `SELECT id, event_id, brand, category, contact_name, contact_email, contact_source_url,
                  stage, cash_offer_usd, in_kind_offer, in_kind_value_usd, drip_step, next_send_at,
                  last_sent_at, replied_at, stop_reason, hold_reason
             FROM tlc_deal
            WHERE firm_scope = 'west-peek'
              AND stage NOT IN ('DECLINED', 'STOPPED')
              AND stop_reason IS NULL
              AND hold_reason IS NULL
              AND contact_name IS NOT NULL
              AND TRIM(contact_name) != ''
            ORDER BY event_id ASC, brand ASC`,
        )
        .all<{
          id: string;
          event_id: string;
          brand: string;
          category: string | null;
          contact_name: string | null;
          contact_email: string;
          contact_source_url: string;
          stage: string;
          cash_offer_usd: number | null;
          in_kind_offer: string | null;
          in_kind_value_usd: number | null;
          drip_step: number;
          next_send_at: string | null;
          last_sent_at: string | null;
          replied_at: string | null;
          stop_reason: string | null;
          hold_reason: string | null;
        }>()
    ).results ?? [];

  const sponsorCountByEvent = new Map<string, number>();
  for (const s of activeSponsors) {
    sponsorCountByEvent.set(s.event_id, (sponsorCountByEvent.get(s.event_id) ?? 0) + 1);
  }

  const eventViews = events.map((ev) => {
    const activeCount = sponsorCountByEvent.get(ev.id) ?? 0;
    const pills: ReadinessPills = readinessPills(ev, activeCount);
    return {
      ...ev,
      stage: resolveEventStage(ev),
      active_named_sponsors: activeCount,
      max_active_prospects: MAX_ACTIVE_PROSPECTS,
      readiness: pills,
      // Parker's rooms, to pick on the card: picking one fills Lock's venue name and address (16 Dec 2026).
      room_choices: roomChoices((ev as { booking_pack_json?: string | null }).booking_pack_json),
    };
  });

  const drafts = await listDraftsQueue(ctx.env, "west-peek");
  // THE REAL SEND GATE (15 Dec 2026): the switch alone said ON while an unapproved pitch kept every email from going.
  // The page shows the gate's own answer and its reasons, and the approvals it rests on, with their buttons.
  const { approvalsView, brandGateFor, tlcSettings } = await import("./learningClub");
  const { listReplyQueue } = await import("./tlcBrandReply");
  const sendGate = await brandGateFor(ctx.env);
  const approvals = await approvalsView(ctx.env, await tlcSettings(ctx.env));
  const replies = await listReplyQueue(ctx.env, "west-peek");

  return json({
    global_sending_on: globalSendingOn,
    send_gate: sendGate,
    approvals,
    replies,
    is_partner: partnerIdOf(ctx) !== null,
    // Hands off until money or booking (owner, 15 Dec 2026; shared/tlc/handsOff.ts).
    hands_off_on: (await ctx.env.WP_OS_DB.prepare("SELECT value FROM tlc_setting WHERE key = ?1").bind(HANDS_OFF_SETTING).first<{ value: string | null }>())?.value === "on",
    max_active_prospects: MAX_ACTIVE_PROSPECTS,
    events: eventViews,
    sponsors: activeSponsors,
    drafts,
  });
}

const lockBodySchema = z.object({
  venue_name: z.string(),
  venue_address: z.string(),
  confirmed_date: z.string(),
  rsvp_url: z.string(),
});

/** POST /api/tlc/v2/events/:id/lock */
export async function handleTlcV2Lock(ctx: RouteContext): Promise<Response> {
  const actor = await requireTlcPartner(ctx);
  if (actor instanceof Response) return actor;
  const parsed = lockBodySchema.safeParse(await ctx.request.json().catch(() => null));
  if (!parsed.success) {
    return json(
      { error: "INVALID_LOCK_INPUT", detail: "venue_name, venue_address, confirmed_date, and rsvp_url are required" },
      { status: 400 },
    );
  }
  try {
    const event = await lockEvent(ctx.env.WP_OS_DB, ctx.params.id!, parsed.data);
    await appendEvent(ctx.env, {
      eventType: "tlc.event_locked",
      actorType: "firm_user",
      actorId: actor.firmUserId ?? "unknown",
      objectType: "tlc_event",
      objectId: event.id,
      firmScope: event.firm_scope ?? "west-peek",
      payload: {
        venue_name: event.venue_name,
        confirmed_date: event.confirmed_date,
        rsvp_url: event.rsvp_url,
      },
    });
    return json({ ok: true, event });
  } catch (err) {
    return errorResponse(err);
  }
}

const reasonBodySchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

/** POST /api/tlc/v2/events/:id/unlock */
export async function handleTlcV2Unlock(ctx: RouteContext): Promise<Response> {
  const actor = await requireTlcPartner(ctx);
  if (actor instanceof Response) return actor;
  const parsed = reasonBodySchema.safeParse((await ctx.request.json().catch(() => ({}))) ?? {});
  const reason = parsed.success ? parsed.data.reason ?? "Unlocked by operator" : "Unlocked by operator";
  try {
    const result = await unlockEvent(ctx.env.WP_OS_DB, ctx.params.id!, reason);
    await appendEvent(ctx.env, {
      eventType: "tlc.event_unlocked",
      actorType: "firm_user",
      actorId: actor.firmUserId ?? "unknown",
      objectType: "tlc_event",
      objectId: result.event.id,
      firmScope: result.event.firm_scope ?? "west-peek",
      payload: { reason, voided_cards: result.voidedCards, voided_messages: result.voidedMessages },
    });
    return json({ ok: true, ...result });
  } catch (err) {
    return errorResponse(err);
  }
}

/** POST /api/tlc/v2/events/:id/cancel */
export async function handleTlcV2Cancel(ctx: RouteContext): Promise<Response> {
  const actor = await requireTlcPartner(ctx);
  if (actor instanceof Response) return actor;
  const parsed = reasonBodySchema.safeParse((await ctx.request.json().catch(() => ({}))) ?? {});
  const reason = parsed.success ? parsed.data.reason ?? "Cancelled by operator" : "Cancelled by operator";
  try {
    const result = await cancelEvent(ctx.env.WP_OS_DB, ctx.params.id!, reason);
    await appendEvent(ctx.env, {
      eventType: "tlc.event_cancelled",
      actorType: "firm_user",
      actorId: actor.firmUserId ?? "unknown",
      objectType: "tlc_event",
      objectId: result.event.id,
      firmScope: result.event.firm_scope ?? "west-peek",
      payload: { reason, voided_cards: result.voidedCards, voided_messages: result.voidedMessages, voided_replies: result.voidedReplies },
    });
    return json({ ok: true, ...result });
  } catch (err) {
    return errorResponse(err);
  }
}

/** POST /api/tlc/v2/drafts/:id/kill */
export async function handleTlcV2KillDraft(ctx: RouteContext): Promise<Response> {
  const actor = await requireTlcPartner(ctx);
  if (actor instanceof Response) return actor;
  const parsed = reasonBodySchema.safeParse((await ctx.request.json().catch(() => ({}))) ?? {});
  const reason = parsed.success ? parsed.data.reason ?? "Killed in Drafts Queue" : "Killed in Drafts Queue";
  try {
    const result = await killDraft(ctx.env, ctx.params.id!, actor.firmUserId ?? "unknown", reason);
    return json(result);
  } catch (err) {
    return errorResponse(err);
  }
}

/** The partner signed in, by firm user id, or null: only the two partners decide what goes to a brand. */
function partnerIdOf(ctx: RouteContext): string | null {
  const actor = actorFromIdentity(ctx.identity!);
  if (actor.type !== "HUMAN") return null;
  return PARTNERS.find((p) => p.firmUserId === actor.firmUserId)?.firmUserId ?? null;
}

const replyDecisionSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("approve") }),
  z.object({ decision: z.literal("skip") }),
  z.object({ decision: z.literal("notes"), note: z.string().trim().min(1).max(4000) }),
]);

/**
 * POST /api/tlc/v2/replies/:id/decide — a partner approves, skips or sends notes on one of Wynn's answers to a brand.
 * Partners only. The rules are the email answer's (tlcBrandReply.decideBrandReplyInApp): two rounds for anything priced.
 */
export async function handleTlcV2ReplyDecide(ctx: RouteContext): Promise<Response> {
  const partnerId = partnerIdOf(ctx);
  if (!partnerId) return json({ error: "forbidden", detail: "only a partner decides what goes to a brand" }, { status: 403 });
  const parsed = replyDecisionSchema.safeParse(await ctx.request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input", detail: "decision is approve, skip, or notes with a note" }, { status: 400 });
  const { decideBrandReplyInApp } = await import("./tlcBrandReply");
  try {
    const out = await decideBrandReplyInApp(ctx.env, ctx.params.id!, partnerId, parsed.data);
    return out.ok ? json(out) : json({ error: "not_decided", detail: out.detail }, { status: out.status });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Sends a governed approval notification email for a pending TLC external email.
 * Links to `#/learning-club` Drafts Queue (no email-reply approval traps) and passes
 * `externalEmailApproval` so `sendPartnerEmail` enforces `[ACTION: WILL SEND EXTERNAL EMAIL]`
 * plus exact verbatim From/To/Cc/Subject/body.
 */
export async function notifyPendingDraftForApproval(
  env: Env,
  draft: Pick<DraftQueueItem, "id" | "brand" | "from" | "to" | "cc" | "subject" | "body">,
  opts: { to?: string; cc?: readonly string[]; firmScope?: string; actorId?: string } = {},
) {
  const spec: ExternalEmailApprovalSpec = {
    from: draft.from,
    to: draft.to,
    cc: draft.cc,
    subject: draft.subject,
    body: draft.body,
  };
  const formatted = formatExternalEmailApproval(spec);
  const text = [
    `Review and approve this external TLC email to ${draft.brand} in the Drafts Queue: ${TLC_DRAFTS_QUEUE_URL}`,
    "",
    formatted.block,
    "",
    `Approve or kill in Drafts Queue: ${TLC_DRAFTS_QUEUE_URL}`,
  ].join("\n");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#111;max-width:680px"><p>Review and approve this external TLC email to <strong>${esc(draft.brand)}</strong> in the <a href="${TLC_DRAFTS_QUEUE_URL}">Drafts Queue</a>.</p><pre style="white-space:pre-wrap;font-family:inherit;background:#f7f7f7;padding:12px;border-radius:6px">${esc(formatted.block)}</pre><p><a href="${TLC_DRAFTS_QUEUE_URL}">Open Drafts Queue</a></p></div>`;
  return sendPartnerEmail(env, {
    to: opts.to ?? TLC_OWNER.email,
    ...(opts.cc?.length ? { cc: opts.cc } : {}),
    email: {
      employee: "Wynn",
      what: `Approve external TLC email to ${draft.brand}`,
      tldr: `Review and approve in Drafts Queue: ${TLC_DRAFTS_QUEUE_URL}`,
      sections: [],
      laidOut: {
        subject: formatted.subject,
        text,
        html,
      },
    },
    objectType: "tlc_draft_approval",
    objectId: draft.id,
    firmScope: opts.firmScope ?? "west-peek",
    actorId: opts.actorId ?? "aie_wynn",
    externalEmailApproval: spec,
  });
}
