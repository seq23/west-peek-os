import { z } from "zod";
import type { Env } from "../env";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { employeeSenderAddress } from "../../shared/registry/employeeMail";
import { INFO_INBOX_JOB } from "../../shared/policy/outsideEmail";
import { formatExternalEmailApproval } from "../../shared/email/execEmail";
import { infoMailbox, infoThread, wroteToInfo } from "./firmMailbox";
import { sendPartnerEmail } from "./execEmail";
import { APPROVED_SEND_ENV_KEY, type ApprovedSendMarker } from "../effects/emailTransport";
import { EffectError, executeExternalEffect } from "../effects/executor";
import { requestApproval } from "./approvals";
import { HOME_FIRM_SCOPE, verifyAuthorizationReceipt, type Actor } from "./authorize";
import { outsideEmailAllowed } from "./outsideEmail";
import { hasAskedToStop, STOP_LINE } from "./outsideStop";
import { outsideBody } from "./outsideFooter";
import { aiMemberLine } from "../../shared/email/aiLine";
import { claimOutsideOnce, releaseOutsideOnce, wordsKey } from "./outsideOnce";
import { notifyQuietly } from "./notifications";
import { PARTNERS } from "../../shared/registry/partners";
import { appendEvent } from "../events";
import { recordGate, unapprovedLine } from "./outboundGate";
import { autoSendOn } from "./chiefReplies";
import { SCOOTER_HOLD, needsScooter } from "./agentMailGate";
import { DECLINED, askPartners, hasEveryYes, readNewMail, releaseNewMail, type NewMailRow } from "./chiefNewMail";

export const correspondenceArgs = z.discriminatedUnion("op", [
  z.object({ op: z.literal("prepare"), to: z.string().trim().email().max(254).transform(s => s.toLowerCase()),
    subject: z.string().trim().min(1).max(160).refine(s => !/[\r\n]/.test(s)),
    text: z.string().trim().min(1).max(12000),
    /** The info-mailbox message this answers: the reply goes on its conversation. */
    reply_to_message: z.string().regex(/^[A-Za-z0-9_-]{5,64}$/).optional() }).strict(),
  z.object({ op: z.literal("send"), id: z.string().regex(/^ccr_[a-f0-9-]{36}$/) }).strict(),
]);
export const CORRESPONDENCE_DAILY_LIMIT = 20;
/** A reservation older than this belongs to a run that died before its review card was written. */
const RESERVATION_STALE_MS = 10 * 60_000;
/** Refusals the executor raises before any delivery attempt: the message was certainly not sent. */
const NOT_ATTEMPTED = new Set(["operations_paused", "preview_cannot_send", "not_found", "denied", "unknown_effect_type", "ai_email_disabled", "authorization_required", "tlc_sponsor_lane", "agent_mail_held"]);
type Row = NewMailRow & { words_key?: string | null };
/** Codes that mean an approved message did not go: each is recorded on the row and told to the owner. */
const FAILED = new Set(["DELIVERY_REFUSED", "DELIVERY_UNCONFIRMED", "OUTSIDE_EMAIL_NOT_ALLOWED", "APPROVAL_DOES_NOT_MATCH", "RECIPIENT_ASKED_TO_STOP",
  "ALREADY_SENT", "SENT_LIST_UNREADABLE"]);
const OWNER = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;
const LEADS_THE_INBOX = PARTNERS.find((partner) => partner.firstName === "Scooter")!.email.toLowerCase();
const aiActor = (chief: string): Actor => ({ type: "AI", aiEmployeeId: chief, roles: [], firmScopes: [HOME_FIRM_SCOPE] });

/** The existing executor owns sender resolution, outside-email policy, approval and delivery. */
export async function chiefCorrespondence(env: Env, chief: string, card: string, raw: unknown) {
  const parsed = correspondenceArgs.safeParse(raw);
  const seat = chiefSessionFor(chief);
  const name = seat?.employee.name ?? (await employeeName(env, chief));
  if (!parsed.success || !name) return { ok: false, code: "CORRESPONDENCE_REQUEST_REQUIRED" };
  // A chief writes for their own partner's request; any other employee writes for the card they are working.
  const owned = !seat ? await env.WP_OS_DB.prepare("SELECT 1 FROM work_card WHERE id=?1 AND owner_id=?2 AND owner_type='AI' AND firm_scope=?3 AND state NOT IN ('DONE','CANCELLED')")
    .bind(card, chief, HOME_FIRM_SCOPE).first() : await env.WP_OS_DB.prepare(`SELECT 1 FROM work_card c JOIN partner_session s ON s.work_card_id=c.id
    WHERE c.id=?1 AND c.owner_id=?2 AND c.firm_scope=?3 AND s.requested_by=?4`)
    .bind(card, chief, HOME_FIRM_SCOPE, seat.principal.email).first();
  if (!owned) return { ok: false, code: "PARTNER_TASK_REQUIRED" };
  const actor = aiActor(chief);
  const args = parsed.data;
  if (args.op === "prepare") {
    if (await hasAskedToStop(env, args.to)) return { ok: false, code: "RECIPIENT_ASKED_TO_STOP" };
    const id = `ccr_${crypto.randomUUID()}`;
    const effect = `eer_${crypto.randomUUID()}`;
    // From the info mailbox once the owner has set its address; until then from the employee's own, as before.
    const info = infoMailbox(env);
    const from = info ?? employeeSenderAddress(name);
    // Who is writing is said in the email itself, and the partner approves it with the rest of the words.
    const said = aiMemberLine(name);
    // Only a chief can ask Scooter for his yes, so anyone else writes under their own name, told before a card is made.
    if (!seat && (await needsScooter(env, { from, to: [args.to], text: args.text }))) {
      return { ok: false, code: SCOOTER_HOLD, why: `It is signed as Scooter. Sign it as ${name}, or leave it on the card for a partner.` };
    }
    // One AI line either way, as on replies: the unapproved line says it on mail no partner saw.
    const body = (line: string | null) => outsideBody(env, { words: args.text, to: [args.to], said: line ? null : said, unapproved: line });
    const text = await body(null);
    const unapproved = seat ? await body(unapprovedLine(chief, seat.principal.firstName)) : text;
    if (text === null || unapproved === null) return { ok: false, code: "UNSUBSCRIBE_LINK_UNAVAILABLE" };
    const thread = args.reply_to_message ? await infoThread(env, args.reply_to_message).catch(() => null) : null;
    if (args.reply_to_message && !thread) return { ok: false, code: "MESSAGE_TO_ANSWER_NOT_FOUND" };
    const build = (body: string) => JSON.stringify({ subject: args.subject, text: body, ...(info ? { mailbox: "info" } : {}), ...(thread ?? {}) });
    const find = () => env.WP_OS_DB.prepare(`SELECT c.*, e.payload_json FROM chief_correspondence c
      JOIN external_effect_request e ON e.id=c.effect_id WHERE c.chief_id=?1 AND c.work_card_id=?2 AND c.recipient=?3`)
      .bind(chief, card, args.to).first<Row & { payload_json: string }>();
    // A chief's words go through the outgoing gate, once per draft. What goes with no tap says no partner approved it.
    const before = await find();
    const same = before && (before.payload_json === build(text) || before.payload_json === build(unapproved))
      && (!before.auto_effect_id || (await autoSendOn(env, chief)));
    const gate = seat && !same && (!before || before.state === "PREPARED") ? await readNewMail(env, chief, args.to, args.subject, text) : null;
    // An answer to the firm inbox never goes on its own, whoever asked for it: Scooter leads that inbox (owner, 1 Jan 2027).
    // Not named as an answer, it still is one when this person wrote to the firm; one that would have gone on its own is held when that cannot be read.
    const answersFirm = Boolean(gate && info) && (Boolean(thread) || await wroteToInfo(env, args.to).catch(() => gate!.auto));
    const read = gate && answersFirm ? { ...gate, auto: false, needs: gate.needs ?? [LEADS_THE_INBOX] } : gate;
    const payload = same ? before.payload_json : build(read?.auto ? unapproved : text);
    const cleared = { auto: Boolean(read?.auto), needs: read?.needs ? JSON.stringify(read.needs) : null, words: await wordsKey(args.text) };
    // The atomic insert enforces both the daily limit and one immutable message per task/recipient.
    await env.WP_OS_DB.batch([
      env.WP_OS_DB.prepare(`INSERT OR IGNORE INTO chief_correspondence(id,chief_id,work_card_id,recipient,effect_id,auto_effect_id,needs_yes,words_key)
        SELECT ?1,?2,?3,?4,?5,?7,?8,?9 WHERE (SELECT COUNT(*) FROM chief_correspondence
          WHERE chief_id=?2 AND created_at>=strftime('%Y-%m-%dT00:00:00.000Z','now')) < ?6`)
        .bind(id, chief, card, args.to, effect, CORRESPONDENCE_DAILY_LIMIT, cleared.auto ? effect : null, cleared.needs, cleared.words),
      env.WP_OS_DB.prepare(`INSERT INTO external_effect_request(id,effect_type,destination,payload_json,requested_by_type,requested_by_id,work_card_id,outside_job)
        SELECT ?1,'email.send',?2,?3,'AI',?4,?5,'info_inbox' WHERE EXISTS(SELECT 1 FROM chief_correspondence WHERE id=?6)`)
        .bind(effect, args.to, payload, chief, card, id),
    ]);
    let row = await find();
    if (!row) return { ok: false, code: "CORRESPONDENCE_DAILY_LIMIT" };
    if (row.payload_json !== payload) {
      // New words for the same recipient replace a draft that has not gone out; anything sending or sent stays as it is.
      if (!(await replaceDraft(env, row, chief, card, payload, cleared))) return { ok: false, code: "RECIPIENT_ALREADY_HAS_MESSAGE", id: row.id, state: row.state };
      row = (await find())!;
    }
    if (read) await recordGate(env, row.id, chief, "new", read.gate);
    if (row.failure === DECLINED) return { ok: false, code: DECLINED, id: row.id };
    const free = !row.approval_id || staleReservation(row.approval_id);
    if (row.state === "PREPARED" && row.auto_effect_id === row.effect_id) {
      if (free) {
        const released = await releaseNewMail(env, row);
        if (released && !released.ok) return released;
        row = (await find())!;
      }
    } else if (row.state === "PREPARED" && row.needs_yes) {
      // Money, a lock-in, the fund deck or LP mail: each named partner gets their own link. Never one card for the lot.
      const { text: words } = JSON.parse(row.payload_json) as { text: string };
      const asked = await askPartners(env, row, { from, subject: args.subject, text: words });
      if (!asked.ok) return { ok: false, id: row.id, code: asked.code };
    } else if (free) {
      // Reserve the one review card first, so overlapping prepares never put two cards in front of the partner.
      const mark = `reserving:${new Date().toISOString()}`;
      const reserved = await env.WP_OS_DB.prepare(`UPDATE chief_correspondence SET approval_id=?2 WHERE id=?1
        AND (approval_id IS NULL OR (approval_id LIKE 'reserving:%' AND approval_id < ?3))`)
        .bind(row.id, mark, `reserving:${new Date(Date.now() - RESERVATION_STALE_MS).toISOString()}`).run();
      if (reserved.meta.changes) {
        try {
          const approval = await requestApproval(env, actor, { action_key: "effect.email.send", object_type: "external_effect_request",
            object_id: row.effect_id, title: `${name}: email to ${args.to}`, summary: "Review the exact recipient and message before delivery.",
            payload: { to: args.to, from, subject: args.subject, text },
            firm_scope: HOME_FIRM_SCOPE, submit: true });
          const kept = await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET approval_id=?2 WHERE id=?1 AND approval_id=?3")
            .bind(row.id, approval.id, mark).run();
          // A run that stalled past 10 minutes lost its reservation to another: its late card is withdrawn, never a second one.
          if (kept.meta.changes && approval.state === "pending_review") await askForApproval(env, { name, employeeId: chief, card, approvalId: approval.id, from, to: args.to, subject: args.subject, body: text });
          else if (!kept.meta.changes) await withdrawCard(env, approval.id, "Withdrawn: another run already holds this message's card.");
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
 * A REPLY A PARTNER SAID YES TO IN WREN'S ROUND-UP (inboxRoundup.ts). His typed yes is recorded on these exact words, then
 * the one send path takes it: the stop list, the daily limit, send-once and the gate all stand. `key` names the offer, so
 * the same yes worked twice is one letter. About money, a lock-in or the fund deck: the other partner is asked too.
 */
export async function fileRoundupReply(env: Env, m: { key: string; chief: string; card: string; to: string; subject: string; text: string; words: string; messageId: string; approver: string; both: boolean }):
  Promise<{ sent: true } | { sent: false; waiting: true } | { sent: false; waiting?: false; code: string }> {
  const info = infoMailbox(env);
  const thread = info ? await infoThread(env, m.messageId) : null;
  if (!info || !thread) return { sent: false, code: "MESSAGE_TO_ANSWER_NOT_FOUND" };
  if (await hasAskedToStop(env, m.to)) return { sent: false, code: "RECIPIENT_ASKED_TO_STOP" };
  const id = `ccr_${m.key}`, first = `eer_${m.key}`, approver = m.approver.toLowerCase();
  const needs = JSON.stringify(m.both ? PARTNERS.map((p) => p.email.toLowerCase()) : [approver]), words = await wordsKey(m.words);
  const payload = JSON.stringify({ subject: m.subject, text: m.text, mailbox: "info", ...thread });
  await env.WP_OS_DB.batch([
    env.WP_OS_DB.prepare(`INSERT OR IGNORE INTO chief_correspondence(id,chief_id,work_card_id,recipient,effect_id,needs_yes,words_key)
      SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE (SELECT COUNT(*) FROM chief_correspondence WHERE chief_id=?2 AND created_at>=strftime('%Y-%m-%dT00:00:00.000Z','now')) < ?8`)
      .bind(id, m.chief, m.card, m.to, first, needs, words, CORRESPONDENCE_DAILY_LIMIT),
    env.WP_OS_DB.prepare(`INSERT OR IGNORE INTO external_effect_request(id,effect_type,destination,payload_json,requested_by_type,requested_by_id,work_card_id,outside_job)
      SELECT ?1,'email.send',?2,?3,'AI',?4,?5,'info_inbox' WHERE EXISTS(SELECT 1 FROM chief_correspondence WHERE id=?6)`)
      .bind(first, m.to, payload, m.chief, m.card, id),
  ]);
  const find = () => env.WP_OS_DB.prepare("SELECT c.*, e.payload_json FROM chief_correspondence c JOIN external_effect_request e ON e.id = c.effect_id WHERE c.id=?1").bind(id).first<Row & { payload_json: string }>();
  let row = await find();
  if (!row) return { sent: false, code: "CORRESPONDENCE_DAILY_LIMIT" };
  // His words changed since this letter was stored: it is replaced, and a yes or a link to the old words dies with it.
  const kept = JSON.parse(row.payload_json) as { subject: string; text: string };
  if (row.state === "PREPARED" && (kept.subject !== m.subject || kept.text !== m.text)) {
    if (!(await replaceDraft(env, row, m.chief, m.card, payload, { auto: false, needs, words }))) return { sent: false, code: "SEND_NOT_STARTED" };
    row = (await find())!;
  }
  const effect = row.effect_id;
  await env.WP_OS_DB.prepare(`INSERT OR IGNORE INTO chief_action_approval (id, chief_id, kind, action_hash, action_json, what, token_hash, expires_at, status, decided_at, approver_email)
      VALUES (?1, ?2, 'send', ?1, ?3, ?4, ?1, ?5, 'APPROVED', ?5, ?6)`)
    .bind(`cap_${effect}`, m.chief, JSON.stringify({ correspondence: id, effect, for: approver }), `Said yes by email to the round-up's reply to ${m.to}`.slice(0, 300), new Date().toISOString(), approver).run();
  if (!(await hasEveryYes(env, row))) {
    const asked = await askPartners(env, row, { from: info, subject: m.subject, text: m.text }, approver);
    return asked.ok ? { sent: false, waiting: true } : { sent: false, code: asked.code };
  }
  // A card already on the row is a send that was refused before anything left: the same card goes again.
  const went = row.state === "PREPARED"
    ? row.approval_id && !row.approval_id.startsWith("reserving:") ? await sendOnApproval(env, row.approval_id, effect) : await releaseNewMail(env, row)
    : null;
  if (went?.sent || (await find())?.state === "SENT") return { sent: true };
  return { sent: false, code: went && "code" in went && went.code ? String(went.code) : "DELIVERY_UNCONFIRMED" };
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
  // Checked on the row itself, whatever card is attached: a partner's no stands, and one yes never covers two.
  if (row.failure === DECLINED) return { ok: false, code: DECLINED, id: row.id };
  if (row.needs_yes && !(await hasEveryYes(env, row))) return { ok: false, code: "APPROVAL_REQUIRED", id: row.id };
  if (!row.approval_id || !(await verifyAuthorizationReceipt(env,row.approval_id,"effect.email.send",
    { objectType: "external_effect_request", objectId: row.effect_id })).ok) return { ok: false, code: "APPROVAL_REQUIRED", id: row.id };
  if (!(await approvedExactly(env, row))) return { ok: false, code: "APPROVAL_DOES_NOT_MATCH", id: row.id };
  if (!(await outsideEmailAllowed(env,{job:INFO_INBOX_JOB,cardId:card})).allowed) return { ok:false, code:"OUTSIDE_EMAIL_NOT_ALLOWED", id:row.id };
  if (await hasAskedToStop(env, row.recipient)) return { ok: false, code: "RECIPIENT_ASKED_TO_STOP", id: row.id };
  // The claim names the exact effect and card checked above, so a replacement draft can never be sent under the old yes.
  const claimed = await env.WP_OS_DB.prepare(`UPDATE chief_correspondence SET state='SENDING', failure=NULL
    WHERE id=?1 AND state='PREPARED' AND effect_id=?2 AND approval_id=?3 AND COALESCE(failure,'')<>?4`).bind(row.id, row.effect_id, row.approval_id, DECLINED).run();
  if (!claimed.meta.changes) return { ok: false, code: "DELIVERY_UNCONFIRMED", id: row.id };
  const back = () => env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state='PREPARED' WHERE id=?1 AND state='SENDING'").bind(row.id).run();
  const once = await claimOnce(env, row);
  if (once !== "CLAIMED") {
    await back();
    return { ok: false, id: row.id, code: once === "ALREADY_SENT" ? once : "SENT_LIST_UNREADABLE" };
  }
  try {
    // The transport lets an outside address through only for the one recipient a person approved. Without this marker an
    // approved email to anybody outside was refused at the last step, every time (found 14 Dec 2026).
    const marker: ApprovedSendMarker = { approvalId: row.approval_id, recipient: row.recipient };
    const result = await executeExternalEffect({ ...env, [APPROVED_SEND_ENV_KEY]: marker } as Env,actor,row.effect_id,row.approval_id);
    const sent = !result.delivery.simulated && Boolean(result.delivery.provider_message_id);
    await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state=?2, sent_at=?3 WHERE id=?1")
      .bind(row.id, sent ? "SENT" : "UNCONFIRMED", sent ? new Date().toISOString() : null).run();
    return { ok:sent, id:row.id, sent, ...(sent ? {} : { code:"DELIVERY_UNCONFIRMED" }) };
  } catch (err) {
    if (err instanceof EffectError && err.code === "already_executed") {
      // The executor already ran this effect: record the provider id it kept, never send again.
      const went = await env.WP_OS_DB.prepare("SELECT gmail_message_id FROM external_effect_request WHERE id=?1")
        .bind(row.effect_id).first<string>("gmail_message_id");
      await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state=?2, sent_at=COALESCE(sent_at, ?3) WHERE id=?1")
        .bind(row.id, went ? "SENT" : "UNCONFIRMED", went ? new Date().toISOString() : null).run();
      return went ? { ok: true, id: row.id, sent: true, already: true } : { ok: false, id: row.id, code: "DELIVERY_UNCONFIRMED" };
    }
    if (err instanceof EffectError && NOT_ATTEMPTED.has(err.code)) {
      // Refused before any delivery attempt: release the claim so the same approved message can go once permission returns.
      await releaseOutsideOnce(env, row.id);
      await back();
      return { ok: false, id: row.id, code: "DELIVERY_REFUSED", why: err.code === "tlc_sponsor_lane" || err.code === "agent_mail_held" ? err.message : err.code };
    }
    // Anything else may have happened after the provider accepted the mail: never retry blind.
    await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET state='UNCONFIRMED' WHERE id=?1").bind(row.id).run();
    return { ok:false, id:row.id, code:"DELIVERY_UNCONFIRMED" };
  }
}

/** This chief's words to this person, claimed against every chief and both send paths. */
async function claimOnce(env: Env, row: Row) {
  // A draft made before the hash was kept is matched on the words it holds, without the stop line and footer added after them.
  const words = row.words_key ?? await env.WP_OS_DB.prepare("SELECT payload_json FROM external_effect_request WHERE id=?1")
    .bind(row.effect_id).first<string>("payload_json")
    .then((p) => wordsKey((JSON.parse(String(p)) as { text: string }).text.split(STOP_LINE)[0]!)).catch(() => null);
  if (!words) return "UNREADABLE" as const;
  return claimOutsideOnce(env, { chiefId: row.chief_id, cardId: row.work_card_id, rowId: row.id, recipients: [row.recipient], wordsKey: words });
}

async function reportFailure(env: Env, row: Row, code: string, why?: string) {
  const failure = why ? `${code}: ${why}` : code;
  await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET failure=?2 WHERE id=?1").bind(row.id, failure).run();
  await appendEvent(env, { eventType: "chief.correspondence_failed", actorType: "ai_employee", actorId: row.chief_id,
    objectType: "chief_correspondence", objectId: row.id, firmScope: HOME_FIRM_SCOPE, payload: { code, why: why ?? null } });
  const seat = chiefSessionFor(row.chief_id);
  const name = seat?.employee.name ?? (await employeeName(env, row.chief_id)) ?? "An employee";
  const told = new Set([OWNER.firmUserId, seat?.principal.firmUserId ?? OWNER.firmUserId]);
  for (const firmUserId of told) {
    await notifyQuietly(env, { firmUserId, kind: "EMPLOYEE_EXCEPTION", severity: "WARNING",
      title: `${name}'s approved email did not go: ${code}`,
      body: `${WHY[code] ?? code}${why ? ` (${why})` : ""}. Nothing was sent twice; the message stays on its task.`,
      objectType: "chief_correspondence", objectId: row.id, dedupeKey: `chief_correspondence:${row.id}:${code}:${firmUserId}`, firmScope: HOME_FIRM_SCOPE });
  }
}

const WHY: Record<string, string> = {
  DELIVERY_REFUSED: "The send was refused before anything left; it can go once the cause is cleared",
  DELIVERY_UNCONFIRMED: "Delivery could not be confirmed; check the receipt before anything is sent again",
  OUTSIDE_EMAIL_NOT_ALLOWED: "Email from the info mailbox is stopped on the Outside email list",
  RECIPIENT_ASKED_TO_STOP: "This person asked us to stop emailing them, so it will not go",
  APPROVAL_DOES_NOT_MATCH: "The approved card does not match the message that would go out",
  SEND_NOT_STARTED: "The send could not start; nothing went out",
  ALREADY_SENT: "These same words about this task already went to this person, so they were not sent again",
  SENT_LIST_UNREADABLE: "The list of what has already gone could not be read, so nothing was sent",
};

async function employeeName(env: Env, id: string): Promise<string | null> {
  return env.WP_OS_DB.prepare("SELECT name FROM ai_employee WHERE id=?1 AND status='ACTIVE'").bind(id).first<string>("name");
}

const APPROVALS = "https://os.joinwestpeek.com/#/approvals";

/** The exact email, word for word, to the partner whose work it is (and to the owner): one yes from either sends it. */
async function askForApproval(env: Env, m: { name: string; employeeId: string; card: string; approvalId: string; from: string; to: string; subject: string; body: string }) {
  const asked = await env.WP_OS_DB.prepare("SELECT requested_by_email FROM work_card WHERE id=?1").bind(m.card).first<string>("requested_by_email");
  const partner = PARTNERS.find((p) => p.email.toLowerCase() === asked?.toLowerCase()) ?? OWNER;
  const spec = { from: m.from, to: m.to, cc: null, subject: m.subject, body: m.body };
  const { subject, block } = formatExternalEmailApproval(spec);
  const text = [`${m.name} wants to send this. Approve it, or say no, here: ${APPROVALS}`, "", block, "", "Nothing goes until you or the other partner approves it."].join("\n");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#111;max-width:680px"><p>${esc(m.name)} wants to send this. <a href="${APPROVALS}">Approve it, or say no, here.</a></p><pre style="white-space:pre-wrap;font-family:inherit;background:#f7f7f7;padding:12px;border-radius:6px">${esc(block)}</pre><p>Nothing goes until you or the other partner approves it.</p></div>`;
  // An approval email that cannot go never loses the request: the card is already on Approvals, with its own notice.
  await sendPartnerEmail(env, { kind: "approval_request", to: partner.email, ...(partner === OWNER ? {} : { cc: [OWNER.email] }), objectType: "approval_card", objectId: m.approvalId, firmScope: HOME_FIRM_SCOPE, actorId: m.employeeId,
    email: { employee: m.name, what: `approve an email to ${m.to}`, tldr: `${m.name} wants to email ${m.to}`, sections: [], laidOut: { subject, text, html } }, externalEmailApproval: spec }).catch(() => null);
}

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
async function replaceDraft(env: Env, row: Row, chief: string, card: string, payload: string, cleared: { auto: boolean; needs: string | null; words: string }): Promise<boolean> {
  if (row.state !== "PREPARED") return false;
  const effect = `eer_${crypto.randomUUID()}`;
  const stale = `reserving:${new Date(Date.now() - RESERVATION_STALE_MS).toISOString()}`;
  const free = "state='PREPARED' AND effect_id=?2 AND (approval_id IS NULL OR approval_id NOT LIKE 'reserving:%' OR approval_id < ?3)";
  const [, swapped] = await env.WP_OS_DB.batch([
    env.WP_OS_DB.prepare(`INSERT INTO external_effect_request(id,effect_type,destination,payload_json,requested_by_type,requested_by_id,work_card_id,outside_job)
      SELECT ?4,'email.send',?5,?6,'AI',?7,?8,'info_inbox' WHERE EXISTS(SELECT 1 FROM chief_correspondence WHERE id=?1 AND ${free})`)
      .bind(row.id, row.effect_id, stale, effect, row.recipient, payload, chief, card),
    env.WP_OS_DB.prepare(`UPDATE chief_correspondence SET effect_id=?4, approval_id=NULL, failure=NULL, auto_effect_id=?5, needs_yes=?6, words_key=?7 WHERE id=?1 AND ${free}`)
      .bind(row.id, row.effect_id, stale, effect, cleared.auto ? effect : null, cleared.needs, cleared.words),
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
