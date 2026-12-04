import { z } from "zod";
import type { Env } from "../env";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { employeeSenderAddress } from "../../shared/registry/employeeMail";
import { executeExternalEffect } from "../effects/executor";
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
type Row = { id: string; effect_id: string; approval_id: string | null; state: string };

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
    if (!row.approval_id) {
      const approval = await requestApproval(env, actor, { action_key: "effect.email.send", object_type: "external_effect_request",
        object_id: row.effect_id, title: `${seat.employee.name} correspondence`, summary: "Review the exact recipient and message before delivery.",
        payload: { to: args.to, from: employeeSenderAddress(seat.employee.name), subject: args.subject, text: args.text },
        firm_scope: HOME_FIRM_SCOPE, submit: true });
      await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET approval_id=?2 WHERE id=?1 AND approval_id IS NULL")
        .bind(row.id, approval.id).run();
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
  if (!(await outsideEmailAllowed(env,{cardId:card})).allowed) return { ok:false, code:"OUTSIDE_EMAIL_NOT_ALLOWED", id:row.id };
  const claimed = await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state='SENDING' WHERE id=?1 AND state='PREPARED'")
    .bind(row.id).run();
  if (!claimed.meta.changes) return { ok: false, code: "DELIVERY_UNCONFIRMED", id: row.id };
  try {
    const result = await executeExternalEffect(env,actor,row.effect_id,row.approval_id);
    const sent = !result.delivery.simulated && Boolean(result.delivery.provider_message_id);
    await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state=?2 WHERE id=?1").bind(row.id,sent ? "SENT" : "UNCONFIRMED").run();
    return { ok:sent, id:row.id, sent, ...(sent ? {} : { code:"DELIVERY_UNCONFIRMED" }) };
  } catch {
    await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state='UNCONFIRMED' WHERE id=?1").bind(row.id).run();
    return { ok:false, id:row.id, code:"DELIVERY_UNCONFIRMED" };
  }
}
