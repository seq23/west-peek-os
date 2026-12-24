/**
 * RETIRING THE OLD FOLLOW-UPS (owner, 24 Dec 2026; FOLLOW_UPS_OFF in shared/tlc/learningClub.ts).
 */
import { FOLLOW_UPS_OFF } from "../../shared/tlc/learningClub";
import type { Env } from "../env";

/** Every follow-up card's title starts like this (services/learningClub.ts fileDraft); email 1 is "1 of". */
export const FOLLOW_UP_CARD_SQL = "(title LIKE 'Wynn: TLC email 2 of %' OR title LIKE 'Wynn: TLC email 3 of %' OR title LIKE 'Wynn: TLC email 4 of %')";

/**
 * NO FOLLOW-UP GOES, whoever approved it and by whatever route it is sent. Null when this request is not one.
 */
export async function oldFollowUpRefusal(env: Env, requestId: string): Promise<string | null> {
  const row = await env.WP_OS_DB.prepare("SELECT step FROM tlc_drip_message WHERE effect_request_id = ?1")
    .bind(requestId).first<{ step: number }>();
  const card = row ? null : await env.WP_OS_DB.prepare(
    `SELECT 1 AS x FROM approval_card WHERE object_type = 'external_effect_request' AND object_id = ?1 AND ${FOLLOW_UP_CARD_SQL}`,
  ).bind(requestId).first();
  return (row ? row.step > 0 : card !== null) ? FOLLOW_UPS_OFF : null;
}

/** OLD DRAFTS ARE TAKEN BACK before the drip composes: the card is rejected, the request denied, the row held. */
export async function retireOldFollowUps(env: Env, firmScope: string, now: Date): Promise<number> {
  const rows = (await env.WP_OS_DB.prepare(
    `SELECT m.id, m.effect_request_id, m.approval_card_id FROM tlc_drip_message m
       JOIN tlc_deal d ON d.id = m.deal_id
       JOIN external_effect_request r ON r.id = m.effect_request_id
      WHERE d.firm_scope = ?1 AND m.step > 0 AND m.state IN ('AWAITING_APPROVAL','HELD','FAILED') AND r.executed_at IS NULL
        AND r.state IN ('REQUESTED','APPROVED')`,
  ).bind(firmScope).all<{ id: string; effect_request_id: string; approval_card_id: string | null }>()).results ?? [];
  for (const r of rows) {
    await env.WP_OS_DB.batch([
      env.WP_OS_DB.prepare("UPDATE approval_card SET state = 'rejected' WHERE id = ?1 AND state <> 'executed'").bind(r.approval_card_id),
      env.WP_OS_DB.prepare("UPDATE external_effect_request SET state = 'DENIED' WHERE id = ?1 AND state IN ('REQUESTED','APPROVED') AND executed_at IS NULL").bind(r.effect_request_id),
      env.WP_OS_DB.prepare("UPDATE tlc_drip_message SET state = 'HELD', held_reason = ?2, send_claimed_at = NULL WHERE id = ?1 AND state <> 'SENT'")
        .bind(r.id, `RETIRED ${now.toISOString().slice(0, 10)}: ${FOLLOW_UPS_OFF}`),
    ]);
  }
  return rows.length;
}
