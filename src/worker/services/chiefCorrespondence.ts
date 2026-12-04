import { z } from "zod";
import type { Env } from "../env";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { employeeSenderAddress } from "../../shared/registry/employeeMail";
import { EffectError, executeExternalEffect } from "../effects/executor";
import { requestApproval } from "./approvals";
import { HOME_FIRM_SCOPE, verifyAuthorizationReceipt, type Actor } from "./authorize";
import { outsideEmailAllowed } from "./outsideEmail";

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
type Row = { id: string; effect_id: string; approval_id: string | null; state: string; recipient: string };

/** The existing executor owns sender resolution, outside-email policy, approval and delivery. */
export async function chiefCorrespondence(env: Env, chief: string, card: string, raw: unknown) {
  const parsed = correspondenceArgs.safeParse(raw);
  const seat = chiefSessionFor(chief);
  if (!parsed.success || !seat) return { ok: false, code: "CORRESPONDENCE_REQUEST_REQUIRED" };
  const owned = await env.WP_OS_DB.prepare(`SELECT 1 FROM work_card c JOIN partner_session s ON s.work_card_id=c.id
    WHERE c.id=?1 AND c.owner_id=?2 AND c.firm_scope=?3 AND s.requested_by=?4 AND s.source IN ('EMAIL','PAGE')`)
    .bind(card, chief, HOME_FIRM_SCOPE, seat.principal.email).first();
  if (!owned) return { ok: false, code: "PARTNER_TASK_REQUIRED" };
  const actor: Actor = { type: "AI", aiEmployeeId: chief, roles: [], firmScopes: [HOME_FIRM_SCOPE] };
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
    const row = await env.WP_OS_DB.prepare(`SELECT c.*, e.payload_json FROM chief_correspondence c
      JOIN external_effect_request e ON e.id=c.effect_id WHERE c.chief_id=?1 AND c.work_card_id=?2 AND c.recipient=?3`)
      .bind(chief, card, args.to).first<Row & { payload_json: string }>();
    if (!row) return { ok: false, code: "CORRESPONDENCE_DAILY_LIMIT" };
    if (row.payload_json !== payload) return { ok: false, code: "RECIPIENT_ALREADY_HAS_MESSAGE", id: row.id };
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
          await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET approval_id=?2 WHERE id=?1 AND approval_id=?3")
            .bind(row.id, approval.id, mark).run();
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
  if (row.state === "SENT") return { ok: true, id: row.id, sent: true, already: true };
  if (row.state !== "PREPARED") return { ok: false, code: "DELIVERY_UNCONFIRMED", id: row.id };
  if (!row.approval_id || !(await verifyAuthorizationReceipt(env,row.approval_id,"effect.email.send",
    { objectType: "external_effect_request", objectId: row.effect_id })).ok) return { ok: false, code: "APPROVAL_REQUIRED", id: row.id };
  if (!(await approvedExactly(env, row))) return { ok: false, code: "APPROVAL_DOES_NOT_MATCH", id: row.id };
  if (!(await outsideEmailAllowed(env,{cardId:card})).allowed) return { ok:false, code:"OUTSIDE_EMAIL_NOT_ALLOWED", id:row.id };
  const claimed = await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state='SENDING' WHERE id=?1 AND state='PREPARED'")
    .bind(row.id).run();
  if (!claimed.meta.changes) return { ok: false, code: "DELIVERY_UNCONFIRMED", id: row.id };
  try {
    const result = await executeExternalEffect(env,actor,row.effect_id,row.approval_id);
    const sent = !result.delivery.simulated && Boolean(result.delivery.provider_message_id);
    await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state=?2 WHERE id=?1").bind(row.id,sent ? "SENT" : "UNCONFIRMED").run();
    return { ok:sent, id:row.id, sent, ...(sent ? {} : { code:"DELIVERY_UNCONFIRMED" }) };
  } catch (err) {
    if (err instanceof EffectError && err.code === "already_executed") {
      // The effect row says it went: record what the executor recorded, never send again.
      const went = await env.WP_OS_DB.prepare("SELECT gmail_message_id FROM external_effect_request WHERE id=?1 AND state='EXECUTED'")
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
