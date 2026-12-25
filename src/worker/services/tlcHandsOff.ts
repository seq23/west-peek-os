import type { Env } from "../env";
import { appendEvent } from "../events";
import { TLC_BRAND_SALES_JOB } from "../../shared/policy/outsideEmail";
import { BRAND_SEND_SETTING, SPAM_PAUSE_SETTING } from "../../shared/tlc/learningClub";
import { withoutBrandFooter } from "../../shared/tlc/brandFooter";
import { AUTONOMOUS_SEND_LINE, HANDS_OFF_SETTING, TLC_HANDS_OFF_POLICY, TLC_HANDS_OFF_RULE, mentionsMoneyOrCommitment, replyWaitsForHer } from "../../shared/tlc/handsOff";
import { isPlanDeal } from "./tlcWords";
import { planAnswerStillWaits } from "./tlcPlanReply";
import { isOnePager } from "../../shared/tlc/sponsorSheet";

/**
 * HANDS-OFF MODE ON THE WORKER (shared/tlc/handsOff.ts says what it is and why).
 *
 * Three pieces, each small enough to read in one go:
 *   - `handsOffOn`: the partner's switch;
 *   - `handsOffCovers`: whether ONE `email.send` request may go on the policy's decision, re-checked from the database
 *     at the moment it would send (authorize.ts and the executor's owner guard both ask);
 *   - `approveByHandsOff`: decides one approval card by the policy, with the rule quoted.
 */

const settingValue = async (env: Env, key: string): Promise<string | null> =>
  (await env.WP_OS_DB.prepare("SELECT value FROM tlc_setting WHERE key = ?1").bind(key).first<{ value: string | null }>())?.value ?? null;

/** The partner's switch: on only when the row says exactly 'on'. */
export async function handsOffOn(env: Env): Promise<boolean> {
  return (await settingValue(env, HANDS_OFF_SETTING)) === "on";
}

export interface HandsOffCoverage { ok: boolean; reason: string }

/**
 * 1 when the reply's samples are READY and carry no price she put in, else 0 (for `replyWaitsForHer`'s samples_free).
 * Reads `r.samples_id` from a `tlc_brand_reply` aliased r.
 */
export const SAMPLES_FREE_SQL = `COALESCE((SELECT CASE WHEN s.state = 'READY' AND COALESCE(NULLIF(TRIM(s.approved_prices_json), ''), '[]') = '[]' THEN 1 ELSE 0 END FROM tlc_samples s WHERE s.id = r.samples_id), 0)`;

/**
 * May this request go on the hands-off policy's decision? Only when, read now:
 *   - hands-off mode is on, the brand-send switch is on and no spam pause stands;
 *   - it is an `email.send` on the TLC brand-sales lane;
 *   - it is a drafted answer that `replyWaitsForHer` lets through and whose request carries no words about money or
 *     terms and no file, except, on a free samples reply, that samples' own PDF. Never a drip email: not a first
 *     email, not a follow-up.
 */
export async function handsOffCovers(env: Env, requestId: string): Promise<HandsOffCoverage> {
  if (!(await handsOffOn(env))) return { ok: false, reason: "hands_off_mode_off" };
  if ((await settingValue(env, BRAND_SEND_SETTING)) !== "on") return { ok: false, reason: "brand_send_off" };
  if (await settingValue(env, SPAM_PAUSE_SETTING)) return { ok: false, reason: "spam_pause" };
  const req = await env.WP_OS_DB.prepare("SELECT effect_type, outside_job, payload_json FROM external_effect_request WHERE id = ?1")
    .bind(requestId).first<{ effect_type: string; outside_job: string | null; payload_json: string }>();
  if (!req) return { ok: false, reason: "request_not_found" };
  if (req.effect_type !== "email.send" || req.outside_job !== TLC_BRAND_SALES_JOB) return { ok: false, reason: "not_a_tlc_brand_email" };
  const drip = await env.WP_OS_DB.prepare("SELECT step, deal_id FROM tlc_drip_message WHERE effect_request_id = ?1").bind(requestId).first<{ step: number; deal_id: string }>();
  // No policy sends a drip email (owner, 24 Dec 2026): an email of the 2027 plan says so by name, a first email is
  // hers, and a follow-up waits for a partner's yes.
  if (drip && (await isPlanDeal(env, drip.deal_id))) return { ok: false, reason: "a_plan_email_waits_for_the_owner" };
  if (drip) return { ok: false, reason: drip.step === 0 ? "a_first_email_waits_for_the_owner" : "a_follow_up_waits_for_a_partner" };
  const reply = await env.WP_OS_DB.prepare(
    `SELECT r.id, r.deal_id, r.firm_scope, r.answer_kinds, r.change_note, r.kind, r.intent, r.draft_body, r.draft_subject, r.samples_id, r.agreed_slot, r.offered_slots_json, r.attachments_json, r.round,
            ${SAMPLES_FREE_SQL} AS samples_free, (SELECT s.pdf_name FROM tlc_samples s WHERE s.id = r.samples_id) AS samples_pdf_name
       FROM tlc_brand_reply r WHERE r.effect_request_id = ?1`,
  ).bind(requestId).first<Parameters<typeof replyWaitsForHer>[0] & {
    id: string; deal_id: string; firm_scope: string; answer_kinds: string | null; change_note: string | null;
    draft_body: string; draft_subject: string; samples_pdf_name: string | null;
  }>();
  if (!reply) return { ok: false, reason: "not_a_drip_email_or_answer" };
  // An answer of the 2027 plan has its own rules (first of each kind, money to both): the older ones never clear it.
  const plan = await isPlanDeal(env, reply.deal_id);
  const waits = plan ? await planAnswerStillWaits(env, reply) : replyWaitsForHer(reply);
  if (waits) return { ok: false, reason: `answer_waits_for_her: ${waits}` };
  let payload: { subject?: unknown; text?: unknown; attachments?: unknown };
  try { payload = JSON.parse(req.payload_json) as typeof payload; } catch { return { ok: false, reason: "payload_unreadable" }; }
  const files = Array.isArray(payload.attachments) ? (payload.attachments as Array<{ filename?: unknown; contentType?: unknown }>) : [];
  if (plan) {
    // Only the words the checks above read may leave: her draft, the AI line under it, and nothing but the sheet.
    const words = (t: unknown) => (typeof t === "string" ? withoutBrandFooter(t).trim() : "");
    if (payload.subject !== reply.draft_subject || words(payload.text) !== `${words(reply.draft_body)}\n\n${AUTONOMOUS_SEND_LINE}`) {
      return { ok: false, reason: "answer_waits_for_her: the email is not the answer that was checked" };
    }
    if (files.some((f) => typeof f.filename !== "string" || !isOnePager(f.filename) || f.contentType !== "application/pdf")) {
      return { ok: false, reason: "answer_waits_for_her: it carries another file" };
    }
    return { ok: true, reason: "plain_answer" };
  }
  // The one file hands-off mode sends: the free samples' own 3-page PDF, by its recorded name, on a samples reply.
  const samplesPdfOnly = reply.kind === "SAMPLES" && files.length === 1 && typeof reply.samples_pdf_name === "string" && reply.samples_pdf_name.length > 0
    && files[0]!.filename === reply.samples_pdf_name && files[0]!.contentType === "application/pdf";
  if (files.length > 0 && !samplesPdfOnly) return { ok: false, reason: "answer_waits_for_her: it carries a file" };
  if (reply.kind === "SAMPLES" && !samplesPdfOnly) return { ok: false, reason: "answer_waits_for_her: the samples PDF is not the one attached" };
  const words = `${typeof payload.subject === "string" ? payload.subject : ""}\n${typeof payload.text === "string" ? withoutBrandFooter(payload.text) : ""}`;
  if (mentionsMoneyOrCommitment(words)) return { ok: false, reason: "answer_waits_for_her: it is about money or terms" };
  return { ok: true, reason: "plain_answer" };
}

/** Decide one approval card by the hands-off policy (never a person), rule quoted, and log it. */
export async function approveByHandsOff(env: Env, cardId: string, firmScope: string, actorId = "tlc_drip"): Promise<void> {
  await env.WP_OS_DB.batch([
    env.WP_OS_DB.prepare("INSERT INTO approval_decision (id, approval_card_id, decision, decided_by, note) VALUES (?1, ?2, 'approved', ?3, ?4)")
      .bind(`apd_${crypto.randomUUID()}`, cardId, TLC_HANDS_OFF_POLICY, TLC_HANDS_OFF_RULE),
    env.WP_OS_DB.prepare("UPDATE approval_card SET state = 'approved', decided_by = ?2, decided_at = ?3, decision_note = ?4 WHERE id = ?1 AND state IN ('drafted','pending_review')")
      .bind(cardId, TLC_HANDS_OFF_POLICY, new Date().toISOString(), TLC_HANDS_OFF_RULE),
  ]);
  await appendEvent(env, { eventType: "approval.decided_by_policy", actorType: "system", actorId, objectType: "approval_card", objectId: cardId, firmScope, payload: { policy: TLC_HANDS_OFF_POLICY, rule: TLC_HANDS_OFF_RULE } });
}
