/**
 * A CHIEF'S NEW EMAIL GOES THROUGH THE SAME OUTGOING GATE AS A REPLY (her words, 25 Dec 2026: "i wnat my full agnts
 * to be albe to publish and send").
 *
 *  - Nothing holds it: it goes now, from the info mailbox, and the partner who asked is emailed the words.
 *  - First of its kind, or auto-send off: one approval card, as before.
 *  - Money, a lock-in or the fund deck (or the check could not read it): BOTH partners say yes.
 *  - About an LP or a brokerage: Sequoia says yes.
 *  - Signed as Scooter: he says yes too, asked here, so it is never approved and then stopped at the send.
 * The yeses are enforced again at the moment of sending (chiefGateCovers), never trusted from a card alone.
 */
import type { Env } from "../env";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { PARTNERS } from "../../shared/registry/partners";
import { committedLpNamedIn } from "../../shared/ai/contentClass";
import { committedLps } from "../ai/committedLps";
import { appendEvent } from "../events";
import { requestApproval } from "./approvals";
import { HOME_FIRM_SCOPE } from "./authorize";
import { CHIEF_GATE_POLICY } from "../../shared/chiefs/gatePolicy";
import { kindApproved, readOutbound } from "./outboundGate";
import { autoSendOn, whyTap } from "./chiefReplies";
import { needsScooter } from "./agentMailGate";
import { requestChiefApproval } from "./chiefApprovals";
import { sendOrPreview } from "./previewApproval";
import { sendOnApproval } from "./chiefCorrespondence";
import { infoMailbox } from "./firmMailbox";
import { employeeSenderAddress } from "../../shared/registry/employeeMail";

const OWNER_EMAIL = PARTNERS.find((partner) => partner.firstName === "Sequoia")!.email.toLowerCase();
const SCOOTER_EMAIL = PARTNERS.find((partner) => partner.firstName === "Scooter")!.email.toLowerCase();
export const DECLINED = "DECLINED_BY_PARTNER";
const RULE = "The chief's new email passed the outgoing gate and every yes it needs is recorded.";

export interface NewMailRow {
  id: string; chief_id: string; work_card_id: string; effect_id: string; approval_id: string | null; state: string;
  recipient: string; failure?: string | null; auto_effect_id?: string | null; needs_yes?: string | null;
}

const needed = (row: NewMailRow): string[] => (row.needs_yes ? (JSON.parse(row.needs_yes) as string[]) : []);

/** Read the draft before it is stored: may it go alone, and if not, whose yes does it need? */
export async function readNewMail(env: Env, chief: string, to: string, subject: string, body: string) {
  const lps = await committedLps(env, HOME_FIRM_SCOPE).catch(() => ({ readable: false as const, names: [] as string[] }));
  const lpNamed = lps.readable ? committedLpNamedIn([`${subject}\n${body}\n${to}`], lps.names) !== null : false;
  const gate = await readOutbound(env, { chief, to: [to], subject, body }, HOME_FIRM_SCOPE);
  const tap = whyTap({ autoSend: await autoSendOn(env, chief), aboutLpOrBrokerage: false, lpNamed, lpListReadable: lps.readable,
    words: `${subject}\n${body}`, gate, kindApproved: await kindApproved(env, chief, gate.kind) });
  const rule = !gate.read || gate.both ? PARTNERS.map((p) => p.email.toLowerCase()) : tap.lpOrBrokerage ? [OWNER_EMAIL] : [];
  const asked = (await needsScooter(env, { to: [to], text: body })) ? [...new Set([...rule, SCOOTER_EMAIL])] : rule;
  const needs = asked.length ? asked : null;
  return { gate, needs, why: tap.why, auto: tap.why.length === 0 && !needs };
}

/** Every named partner has said yes to THIS draft: an earlier draft's yes and the same partner twice do not count. */
export async function hasEveryYes(env: Env, row: NewMailRow): Promise<boolean> {
  const { results } = await env.WP_OS_DB.prepare(`SELECT DISTINCT LOWER(COALESCE(approver_email, ?3)) AS who FROM chief_action_approval
      WHERE chief_id = ?1 AND status IN ('APPROVED','USED') AND json_extract(action_json,'$.correspondence') = ?2
      AND json_extract(action_json,'$.effect') = ?4`)
    .bind(row.chief_id, row.id, OWNER_EMAIL, row.effect_id).all<{ who: string }>();
  const said = new Set(results.map((r) => r.who));
  const names = needed(row);
  return names.length > 0 && names.every((email) => said.has(email));
}

/** Does the gate (not a person's card tap) authorize this exact effect right now? authorize.ts asks before any send. */
export async function chiefGateCovers(env: Env, effectId: string): Promise<boolean> {
  const row = await env.WP_OS_DB.prepare("SELECT * FROM chief_correspondence WHERE effect_id = ?1").bind(effectId).first<NewMailRow>();
  if (!row || row.failure === DECLINED) return false;
  if (row.needs_yes) return hasEveryYes(env, row);
  if (row.auto_effect_id !== effectId) return false;
  const gate = await env.WP_OS_DB.prepare("SELECT passed, both FROM chief_gate WHERE id = ?1 AND surface = 'new'").bind(row.id).first<{ passed: number; both: number }>();
  // The switch is read again here: turned off a second ago is off.
  return gate?.passed === 1 && gate.both === 0 && (await autoSendOn(env, row.chief_id));
}

/** One email to each partner whose yes is needed, each with its own approve link. */
export async function askPartners(env: Env, row: NewMailRow, mail: { from: string; subject: string; text: string }, alreadySaid: string | null = null) {
  const names = needed(row);
  for (const approver of names.filter((email) => email !== alreadySaid)) {
    // `for` keeps the two requests apart: identical actions are one request.
    const asked = await requestChiefApproval(env, { chief: row.chief_id, cardId: null, kind: "send", approver,
      what: `New email from ${mail.from} to ${row.recipient}: ${mail.subject}${names.length > 1 ? " (needs both partners)" : ""}`,
      action: { correspondence: row.id, effect: row.effect_id, from: mail.from, to: row.recipient, subject: mail.subject, body: mail.text, for: approver },
      effect: { kind: "chief_reply", id: row.id, preview: { from: mail.from, to: row.recipient, cc: null, subject: mail.subject, body: mail.text } } });
    if (!asked.ok) return { ok: false as const, code: asked.code };
  }
  return { ok: true as const };
}

/** The gate's yes, on an approval card like any other, then the one send path. A second caller finds it reserved. */
export async function releaseNewMail(env: Env, row: NewMailRow) {
  const mark = `reserving:${new Date().toISOString()}`;
  // A reservation older than ten minutes belongs to a run that died before its card was written.
  const reserved = await env.WP_OS_DB.prepare(`UPDATE chief_correspondence SET approval_id = ?2 WHERE id = ?1 AND effect_id = ?3 AND state = 'PREPARED'
      AND (approval_id IS NULL OR (approval_id LIKE 'reserving:%' AND approval_id < ?4))`)
    .bind(row.id, mark, row.effect_id, `reserving:${new Date(Date.now() - 10 * 60_000).toISOString()}`).run();
  if (!reserved.meta.changes) return null;
  const effect = await env.WP_OS_DB.prepare("SELECT payload_json FROM external_effect_request WHERE id = ?1").bind(row.effect_id).first<string>("payload_json");
  const mail = JSON.parse(effect ?? "{}") as { subject?: string; text?: string; mailbox?: string };
  const name = chiefSessionFor(row.chief_id)?.employee.name ?? row.chief_id;
  try {
    const card = await requestApproval(env, { type: "AI", aiEmployeeId: row.chief_id, roles: [], firmScopes: [HOME_FIRM_SCOPE] }, {
      action_key: "effect.email.send", object_type: "external_effect_request", object_id: row.effect_id, title: `${name}: email to ${row.recipient}`,
      summary: RULE, payload: { to: row.recipient, subject: mail.subject, text: mail.text }, firm_scope: HOME_FIRM_SCOPE, submit: true });
    const at = new Date().toISOString();
    await env.WP_OS_DB.batch([
      env.WP_OS_DB.prepare("UPDATE chief_correspondence SET approval_id = ?2 WHERE id = ?1 AND approval_id = ?3").bind(row.id, card.id, mark),
      env.WP_OS_DB.prepare("INSERT INTO approval_decision (id, approval_card_id, decision, decided_by, note) VALUES (?1, ?2, 'approved', ?3, ?4)")
        .bind(`apd_${crypto.randomUUID()}`, card.id, CHIEF_GATE_POLICY, RULE),
      env.WP_OS_DB.prepare("UPDATE approval_card SET state = 'approved', decided_by = ?2, decided_at = ?3, decision_note = ?4 WHERE id = ?1 AND state IN ('drafted','pending_review')")
        .bind(card.id, CHIEF_GATE_POLICY, at, RULE),
    ]);
    await appendEvent(env, { eventType: "approval.decided_by_policy", actorType: "system", actorId: CHIEF_GATE_POLICY, objectType: "approval_card", objectId: card.id,
      firmScope: HOME_FIRM_SCOPE, payload: { policy: CHIEF_GATE_POLICY, rule: RULE } });
    const sent = await sendOnApproval(env, card.id, row.effect_id);
    if (sent?.sent && !row.needs_yes) await tellPartner(env, row, { from: (mail.mailbox ? infoMailbox(env) : null) ?? employeeSenderAddress(name), subject: mail.subject ?? "", text: mail.text ?? "" });
    return sent;
  } catch (err) {
    await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET approval_id = NULL WHERE id = ?1 AND approval_id = ?2").bind(row.id, mark).run();
    return { ok: false, id: row.id, code: "APPROVAL_REQUEST_FAILED", why: err instanceof Error ? err.message : String(err) };
  }
}

/** It went without a tap: the partner who asked hears it now, with the words and how to stop the next ones. */
export async function tellPartner(env: Env, row: NewMailRow, mail: { from: string; subject: string; text: string }) {
  const seat = chiefSessionFor(row.chief_id);
  if (!seat) return;
  await sendOrPreview(env, {
    kind: "daily_note",
    to: seat.principal.email, cardAsked: null, objectType: "chief_new_mail_sent", objectId: row.effect_id, firmScope: HOME_FIRM_SCOPE, actorId: row.chief_id,
    finished: true,
    events: { sent: "chief.new_mail_note_sent", notSent: "chief.new_mail_note_not_sent" },
    email: {
      employee: seat.employee.name, what: `an email I sent to ${row.recipient}`,
      tldr: `${seat.employee.name} sent an email to ${row.recipient}. It passed the outgoing check, so it went without a tap.`,
      sections: [
        { label: "What went", bullets: [`From: ${mail.from}`, `To: ${row.recipient}`, `Subject: ${mail.subject}`, mail.text] },
        { label: "Stopping the next ones", bullets: [`A sent email cannot be recalled. To have the next ones wait for your tap, turn off Auto-send replies on ${seat.employee.name}'s page: https://os.joinwestpeek.com`] },
      ],
    },
  }).catch(() => null);
}

/** A partner tapped Approve or Decline on a new email's request. */
export async function decideNewMail(env: Env, actionJson: string, approved: boolean) {
  const action = JSON.parse(actionJson) as { correspondence: string; effect: string };
  const row = await env.WP_OS_DB.prepare("SELECT * FROM chief_correspondence WHERE id = ?1").bind(action.correspondence).first<NewMailRow>();
  // A newer draft replaced the words this tap read: it decides nothing.
  if (!row || row.effect_id !== action.effect || row.state !== "PREPARED") return "stale" as const;
  if (!approved) {
    await env.WP_OS_DB.prepare("UPDATE chief_correspondence SET failure = ?2 WHERE id = ?1 AND state = 'PREPARED'").bind(row.id, DECLINED).run();
    return "declined" as const;
  }
  if (row.failure === DECLINED) return "declined" as const;
  if (!(await hasEveryYes(env, row))) return "waiting" as const;
  const sent = await releaseNewMail(env, row);
  if (!sent) return "stale" as const;
  if (sent.ok) return "sent" as const;
  // Refused before anything left is not "unconfirmed": the partner is told nothing went out, and why when it is the sponsor gate.
  if ("code" in sent && sent.code === "DELIVERY_REFUSED") return { refused: "why" in sent ? String(sent.why) : "" };
  return "unconfirmed" as const;
}
