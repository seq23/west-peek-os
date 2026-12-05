import { z } from "zod";
import type { Env } from "../env";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { employeeSenderAddress } from "../../shared/registry/employeeMail";
import { EffectError, executeExternalEffect } from "../effects/executor";
import { requestApproval } from "./approvals";
import { HOME_FIRM_SCOPE, verifyAuthorizationReceipt, type Actor } from "./authorize";
import { outsideEmailAllowed } from "./outsideEmail";
import { notifyQuietly } from "./notifications";
import { PARTNERS } from "../../shared/registry/partners";
import { appendEvent } from "../events";

export const correspondenceArgs = z.discriminatedUnion("op", [
  z.object({ op: z.literal("prepare"), to: z.string().trim().email().max(254).transform(s => s.toLowerCase()),
    subject: z.string().trim().min(1).max(160).refine(s => !/[\r\n]/.test(s)),
    text: z.string().trim().min(1).max(12000) }).strict(),
  z.object({ op: z.literal("send"), id: z.string().regex(/^ccr_[a-f0-9-]{36}$/) }).strict(),
]);
export const CORRESPONDENCE_DAILY_LIMIT = 20;
/** A reservation older than this belongs to a run that died before its review card was written. */
const RESERVATION_STALE_MS = 10 * 60_000;
/** Refusals the executor raises before any delivery attempt: the message was certainly not sent. */
const NOT_ATTEMPTED = new Set(["operations_paused", "preview_cannot_send", "not_found", "denied", "unknown_effect_type", "ai_email_disabled", "authorization_required"]);
type Row = { id: string; chief_id: string; work_card_id: string; effect_id: string; approval_id: string | null; state: string; recipient: string };
/** Codes that mean an approved message did not go: each is recorded on the row and told to the owner. */
const FAILED = new Set(["DELIVERY_REFUSED", "DELIVERY_UNCONFIRMED", "OUTSIDE_EMAIL_NOT_ALLOWED", "APPROVAL_DOES_NOT_MATCH"]);
const OWNER = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;
const aiActor = (chief: string): Actor => ({ type: "AI", aiEmployeeId: chief, roles: [], firmScopes: [HOME_FIRM_SCOPE] });

/** The existing executor owns sender resolution, outside-email policy, approval and delivery. */
export async function chiefCorrespondence(env: Env, chief: string, card: string, raw: unknown) {
  const parsed = correspondenceArgs.safeParse(raw);
  const seat = chiefSessionFor(chief);
  if (!parsed.success || !seat) return { ok: false, code: "CORRESPONDENCE_REQUEST_REQUIRED" };
  const owned = await env.WP_OS_DB.prepare(`SELECT 1 FROM work_card c JOIN partner_session s ON s.work_card_id=c.id
    WHERE c.id=?1 AND c.owner_id=?2 AND c.firm_scope=?3 AND s.requested_by=?4 AND s.source IN ('EMAIL','PAGE')`)
    .bind(card, chief, HOME_FIRM_SCOPE, seat.principal.email).first();
  if (!owned) return { ok: false, code: "PARTNER_TASK_REQUIRED" };
  const actor = aiActor(chief);
  const args = parsed.data;
  if (args.op === "prepare") {
    const id = `ccr_${crypto.randomUUID()}`;
    const effect = `eer_${crypto.randomUUID()}`;
    const payload = JSON.stringify({ subject: args.subject, text: args.text });
    // The atomic insert enforces both the daily limit and one immutable message per task/recipient.
    await env.WP_OS_DB.batch([
      env.WP_OS_DB.prepare(`INSERT OR IGNORE INTO chief_correspondence(id,chief_id,work_card_id,recipient,effect_id)
        SELECT ?1,?2,?3,?4,?5 WHERE (SELECT COUNT(*) FROM chief_correspondence
          WHERE chief_id=?2 AND created_at>=strftime('%Y-%m-%dT00:00:00.000Z','now')) < ?6`)
        .bind(id, chief, card, args.to, effect, CORRESPONDENCE_DAILY_LIMIT),
      env.WP_OS_DB.prepare(`INSERT INTO external_effect_request(id,effect_type,destination,payload_json,requested_by_type,requested_by_id,work_card_id)
        SELECT ?1,'email.send',?2,?3,'AI',?4,?5 WHERE EXISTS(SELECT 1 FROM chief_correspondence WHERE id=?6)`)
        .bind(effect, args.to, payload, chief, card, id),
    ]);
    const find = () => env.WP_OS_DB.prepare(`SELECT c.*, e.payload_json FROM chief_correspondence c
      JOIN external_effect_request e ON e.id=c.effect_id WHERE c.chief_id=?1 AND c.work_card_id=?2 AND c.recipient=?3`)
      .bind(chief, card, args.to).first<Row & { payload_json: string }>();
    let row = await find();
    if (!row) return { ok: false, code: "CORRESPONDENCE_DAILY_LIMIT" };
    if (row.payload_json !== payload) {
      // New words for the same recipient replace a draft that has not gone out; anything sending or sent stays as it is.
      if (!(await replaceDraft(env, row, chief, card, payload))) return { ok: false, code: "RECIPIENT_ALREADY_HAS_MESSAGE", id: row.id, state: row.state };
      row = (await find())!;
    }
    if (!row.approval_id || staleReservation(row.approval_id)) {
      // Reserve the one review card first, so overlapping prepares never put two cards in front of the partner.
      const mark = `reserving:${new Date().toISOString()}`;
      const reserved = await env.WP_OS_DB.prepare(`UPDATE chief_correspondence SET approval_id=?2 WHERE id=?1
        AND (approval_id IS NULL OR (approval_id LIKE 'reserving:%' AND approval_id < ?3))`)
        .bind(row.id, mark, `reserving:${new Date(Date.now() - RESERVATION_STALE_MS).toISOString()}`).run();
      if (reserved.meta.changes) {
        try {
          const approval = await requestApproval(env, actor, { action_key: "effect.email.send", object_type: "external_effect_request",
            object_id: row.effect_id, title: `${seat.employee.name} correspondence`, summary: "Review the exact recipient and message before delivery.",
            payload: { to: args.to, from: employeeSenderAddress(seat.employee.name), subject: args.subject, text: args.text },
            firm_scope: HOME_FIRM_SCOPE, submit: true });
          const kept = await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET approval_id=?2 WHERE id=?1 AND approval_id=?3")
            .bind(row.id, approval.id, mark).run();
          // A run that stalled past 10 minutes lost its reservation to another: its late card is withdrawn, never a second one.
          if (!kept.meta.changes) await withdrawCard(env, approval.id, "Withdrawn: another run already holds this message's card.");
        } catch (err) {
          await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET approval_id=NULL WHERE id=?1 AND approval_id=?2").bind(row.id, mark).run();
          return { ok: false, id: row.id, code: "APPROVAL_REQUEST_FAILED", why: err instanceof Error ? err.message : String(err) };
        }
      }
    }
    return { ok: true, id: row.id, state: row.state, sent: row.state === "SENT", approval_required: row.state === "PREPARED" };
  }
  const row = await env.WP_OS_DB.prepare("SELECT * FROM chief_correspondence WHERE id=?1 AND chief_id=?2 AND work_card_id=?3")
    .bind(args.id, chief, card).first<Row>();
  if (!row) return { ok: false, code: "CORRESPONDENCE_NOT_YOURS" };
  return deliver(env, actor, row);
}

/**
 * THE PARTNER APPROVED THE CARD: the message goes now (decideApproval calls this). A message that does not go is
 * recorded on its row by name and the owner is told; the chief's own send stays possible once the cause is fixed.
 */
export async function sendOnApproval(env: Env, approvalId: string, effectId: string) {
  const row = await env.WP_OS_DB.prepare("SELECT * FROM chief_correspondence WHERE effect_id=?1 AND approval_id=?2")
    .bind(effectId, approvalId).first<Row>();
  if (!row) return null;
  try {
    return await deliver(env, aiActor(row.chief_id), row);
  } catch (err) {
    // A store failure before the claim: nothing went, and the owner hears it rather than a silent approval.
    const why = err instanceof Error ? err.message : String(err);
    await reportFailure(env, row, "SEND_NOT_STARTED", why).catch(() => null);
    return { ok: false, id: row.id, code: "SEND_NOT_STARTED", why };
  }
}

type Delivery = { ok: boolean; id: string; sent?: boolean; already?: boolean; code?: string; why?: string };

async function deliver(env: Env, actor: Actor, row: Row): Promise<Delivery> {
  const result = await attempt(env, actor, row);
  if (result.code && FAILED.has(result.code)) await reportFailure(env, row, result.code, result.why);
  return result;
}

async function attempt(env: Env, actor: Actor, row: Row): Promise<Delivery> {
  const card = row.work_card_id;
  if (row.state === "SENT") return { ok: true, id: row.id, sent: true, already: true };
  if (row.state !== "PREPARED") return { ok: false, code: "DELIVERY_UNCONFIRMED", id: row.id };
  if (!row.approval_id || !(await verifyAuthorizationReceipt(env,row.approval_id,"effect.email.send",
    { objectType: "external_effect_request", objectId: row.effect_id })).ok) return { ok: false, code: "APPROVAL_REQUIRED", id: row.id };
  if (!(await approvedExactly(env, row))) return { ok: false, code: "APPROVAL_DOES_NOT_MATCH", id: row.id };
  if (!(await outsideEmailAllowed(env,{cardId:card})).allowed) return { ok:false, code:"OUTSIDE_EMAIL_NOT_ALLOWED", id:row.id };
  // The claim names the exact effect and card checked above, so a replacement draft can never be sent under the old yes.
  const claimed = await env.WP_OS_DB.prepare(`UPDATE chief_correspondence SET state='SENDING', failure=NULL
    WHERE id=?1 AND state='PREPARED' AND effect_id=?2 AND approval_id=?3`).bind(row.id, row.effect_id, row.approval_id).run();
  if (!claimed.meta.changes) return { ok: false, code: "DELIVERY_UNCONFIRMED", id: row.id };
  try {
    const result = await executeExternalEffect(env,actor,row.effect_id,row.approval_id);
    const sent = !result.delivery.simulated && Boolean(result.delivery.provider_message_id);
    await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state=?2 WHERE id=?1").bind(row.id,sent ? "SENT" : "UNCONFIRMED").run();
    return { ok:sent, id:row.id, sent, ...(sent ? {} : { code:"DELIVERY_UNCONFIRMED" }) };
  } catch (err) {
    if (err instanceof EffectError && err.code === "already_executed") {
      // The executor already ran this effect: record the provider id it kept, never send again.
      const went = await env.WP_OS_DB.prepare("SELECT gmail_message_id FROM external_effect_request WHERE id=?1")
        .bind(row.effect_id).first<string>("gmail_message_id");
      await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state=?2 WHERE id=?1").bind(row.id, went ? "SENT" : "UNCONFIRMED").run();
      return went ? { ok: true, id: row.id, sent: true, already: true } : { ok: false, id: row.id, code: "DELIVERY_UNCONFIRMED" };
    }
    if (err instanceof EffectError && NOT_ATTEMPTED.has(err.code)) {
      // Refused before any delivery attempt: release the claim so the same approved message can go once permission returns.
      await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state='PREPARED' WHERE id=?1 AND state='SENDING'").bind(row.id).run();
      return { ok: false, id: row.id, code: "DELIVERY_REFUSED", why: err.code };
    }
    // Anything else may have happened after the provider accepted the mail: never retry blind.
    await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state='UNCONFIRMED' WHERE id=?1").bind(row.id).run();
    return { ok:false, id:row.id, code:"DELIVERY_UNCONFIRMED" };
  }
}

async function reportFailure(env: Env, row: Row, code: string, why?: string) {
  const failure = why ? `${code}: ${why}` : code;
  await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET failure=?2 WHERE id=?1").bind(row.id, failure).run();
  await appendEvent(env, { eventType: "chief.correspondence_failed", actorType: "ai_employee", actorId: row.chief_id,
    objectType: "chief_correspondence", objectId: row.id, firmScope: HOME_FIRM_SCOPE, payload: { code, why: why ?? null } });
  const seat = chiefSessionFor(row.chief_id);
  const told = new Set([OWNER.firmUserId, seat?.principal.firmUserId ?? OWNER.firmUserId]);
  for (const firmUserId of told) {
    await notifyQuietly(env, { firmUserId, kind: "EMPLOYEE_EXCEPTION", severity: "WARNING",
      title: `${seat?.employee.name ?? "A chief"}'s approved email did not go: ${code}`,
      body: `${WHY[code] ?? code}${why ? ` (${why})` : ""}. Nothing was sent twice; the message stays on its task.`,
      objectType: "chief_correspondence", objectId: row.id, dedupeKey: `chief_correspondence:${row.id}:${code}:${firmUserId}`, firmScope: HOME_FIRM_SCOPE });
  }
}

const WHY: Record<string, string> = {
  DELIVERY_REFUSED: "The send was refused before anything left; it can go once the cause is cleared",
  DELIVERY_UNCONFIRMED: "Delivery could not be confirmed; check the receipt before anything is sent again",
  OUTSIDE_EMAIL_NOT_ALLOWED: "This task is not allowed to email outside the firm",
  APPROVAL_DOES_NOT_MATCH: "The approved card does not match the message that would go out",
  SEND_NOT_STARTED: "The send could not start; nothing went out",
};

/** An undecided card nobody should act on leaves the queue and stops asking; a decided card is never touched. */
async function withdrawCard(env: Env, approvalId: string, note: string) {
  const now = new Date().toISOString();
  await env.WP_OS_DB.batch([
    env.WP_OS_DB.prepare(`UPDATE approval_card SET state='rejected', decided_at=?2, decision_note=?3
      WHERE id=?1 AND state IN ('drafted','pending_review','revise_requested')`).bind(approvalId, now, note),
    env.WP_OS_DB.prepare("UPDATE notification SET read_at=?2 WHERE object_type='approval_card' AND object_id=?1 AND read_at IS NULL").bind(approvalId, now),
  ]);
}

/** Swap a not-yet-sent draft for new words: a new effect row, the old one denied and its undecided card withdrawn. */
async function replaceDraft(env: Env, row: Row, chief: string, card: string, payload: string): Promise<boolean> {
  if (row.state !== "PREPARED") return false;
  const effect = `eer_${crypto.randomUUID()}`;
  const stale = `reserving:${new Date(Date.now() - RESERVATION_STALE_MS).toISOString()}`;
  const free = "state='PREPARED' AND effect_id=?2 AND (approval_id IS NULL OR approval_id NOT LIKE 'reserving:%' OR approval_id < ?3)";
  const [, swapped] = await env.WP_OS_DB.batch([
    env.WP_OS_DB.prepare(`INSERT INTO external_effect_request(id,effect_type,destination,payload_json,requested_by_type,requested_by_id,work_card_id)
      SELECT ?4,'email.send',?5,?6,'AI',?7,?8 WHERE EXISTS(SELECT 1 FROM chief_correspondence WHERE id=?1 AND ${free})`)
      .bind(row.id, row.effect_id, stale, effect, row.recipient, payload, chief, card),
    env.WP_OS_DB.prepare(`UPDATE chief_correspondence SET effect_id=?4, approval_id=NULL, failure=NULL WHERE id=?1 AND ${free}`)
      .bind(row.id, row.effect_id, stale, effect),
  ]);
  if (!swapped?.meta.changes) return false;
  await env.WP_OS_DB.prepare("UPDATE external_effect_request SET state='DENIED' WHERE id=?1 AND executed_at IS NULL AND state IN ('REQUESTED','APPROVED')")
    .bind(row.effect_id).run();
  if (row.approval_id?.startsWith("apc_")) await withdrawCard(env, row.approval_id, "Withdrawn: replaced by a newer draft.");
  await appendEvent(env, { eventType: "chief.correspondence_replaced", actorType: "ai_employee", actorId: chief,
    objectType: "chief_correspondence", objectId: row.id, firmScope: HOME_FIRM_SCOPE, payload: { old_effect: row.effect_id, new_effect: effect } });
  return true;
}

function staleReservation(approvalId: string): boolean {
  if (!approvalId.startsWith("reserving:")) return false;
  return Date.parse(approvalId.slice("reserving:".length)) < Date.now() - RESERVATION_STALE_MS;
}

/** The approved card must show the very recipient and words the effect row will deliver. */
async function approvedExactly(env: Env, row: Row): Promise<boolean> {
  const both = await env.WP_OS_DB.prepare(`SELECT a.payload_json AS approved, a.object_id, e.destination, e.payload_json AS effect
    FROM approval_card a JOIN external_effect_request e ON e.id=?2 WHERE a.id=?1`)
    .bind(row.approval_id, row.effect_id).first<{ approved: string; object_id: string; destination: string; effect: string }>();
  if (!both || both.object_id !== row.effect_id) return false;
  try {
    const approved = JSON.parse(both.approved) as { to?: string; subject?: string; text?: string };
    const effect = JSON.parse(both.effect) as { subject?: string; text?: string };
    return approved.to === both.destination && both.destination === row.recipient
      && approved.subject === effect.subject && approved.text === effect.text;
  } catch { return false; }
}
