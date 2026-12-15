import type { Env } from "../env";
import { appendEvent } from "../events";
import { TLC_BRAND_SALES_JOB } from "../../shared/policy/outsideEmail";
import { BRAND_SEND_SETTING, SPAM_PAUSE_SETTING } from "../../shared/tlc/learningClub";
import { withoutBrandFooter } from "../../shared/tlc/brandFooter";
import { HANDS_OFF_SETTING, TLC_HANDS_OFF_POLICY, TLC_HANDS_OFF_RULE, mentionsMoneyOrCommitment, replyWaitsForHer } from "../../shared/tlc/handsOff";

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
 * May this request go on the hands-off policy's decision? Only when, read now:
 *   - hands-off mode is on, the brand-send switch is on and no spam pause stands;
 *   - it is an `email.send` on the TLC brand-sales lane;
 *   - it is a drip email (any step), or a drafted answer that `replyWaitsForHer` lets through and whose request
 *     carries no file and no words about money or terms.
 */
export async function handsOffCovers(env: Env, requestId: string): Promise<HandsOffCoverage> {
  if (!(await handsOffOn(env))) return { ok: false, reason: "hands_off_mode_off" };
  if ((await settingValue(env, BRAND_SEND_SETTING)) !== "on") return { ok: false, reason: "brand_send_off" };
  if (await settingValue(env, SPAM_PAUSE_SETTING)) return { ok: false, reason: "spam_pause" };
  const req = await env.WP_OS_DB.prepare("SELECT effect_type, outside_job, payload_json FROM external_effect_request WHERE id = ?1")
    .bind(requestId).first<{ effect_type: string; outside_job: string | null; payload_json: string }>();
  if (!req) return { ok: false, reason: "request_not_found" };
  if (req.effect_type !== "email.send" || req.outside_job !== TLC_BRAND_SALES_JOB) return { ok: false, reason: "not_a_tlc_brand_email" };
  const drip = await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_drip_message WHERE effect_request_id = ?1").bind(requestId).first();
  if (drip) return { ok: true, reason: "drip_email" };
  const reply = await env.WP_OS_DB.prepare(
    "SELECT kind, intent, draft_body, draft_subject, samples_id, agreed_slot, offered_slots_json, attachments_json, round FROM tlc_brand_reply WHERE effect_request_id = ?1",
  ).bind(requestId).first<Parameters<typeof replyWaitsForHer>[0]>();
  if (!reply) return { ok: false, reason: "not_a_drip_email_or_answer" };
  const waits = replyWaitsForHer(reply);
  if (waits) return { ok: false, reason: `answer_waits_for_her: ${waits}` };
  let payload: { subject?: unknown; text?: unknown; attachments?: unknown };
  try { payload = JSON.parse(req.payload_json) as typeof payload; } catch { return { ok: false, reason: "payload_unreadable" }; }
  if (Array.isArray(payload.attachments) && payload.attachments.length > 0) return { ok: false, reason: "answer_waits_for_her: it carries a file" };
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
