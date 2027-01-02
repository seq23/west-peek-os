/**
 * "PREVIEW EMAILED" IS A RECORD OF A SEND, NEVER AN INTENTION (26 Dec 2026).
 *
 * Scooter's card was stamped "preview emailed" after a rebuild whose email was skipped as "already sent": a part that
 * was already green kept its old green time, the notice key was that time, and the stamp was written without asking
 * whether anything left. So the key is the BUILD (its head commit), and the stamp is written only where a send for
 * this build is on record (`work_card_notice`).
 */
import { WEB_PROPERTY_CHANGE_KIND } from "../../shared/work/localJobs";
import type { Env } from "../env";

/** The start of the `detail` on a preview notice deliberately kept back: the partner already holds an email. */
export const QUIET_PREVIEW = "not mailed";
export const PREVIEW_FYI_PREFIX = "before-rebuild:";

/** The preview email's key: the build's head commit. The green time only for a row written before the commit was kept. */
export function previewCause(row: { head_sha?: string | null; check_green_at: string | null }): string {
  return row.head_sha ? `head:${row.head_sha}` : (row.check_green_at ?? "green");
}

/**
 * THE PARTNER WHO IS ON RECORD AS HOLDING THIS BUILD'S PREVIEW EMAIL, or null. Sent for this build (its key, or any
 * preview email since its checks went green), or kept back on purpose because they hold an earlier one (quiet, or held
 * from them). A send that failed, or one still waiting in the approval lane, is not on record.
 */
export async function previewSendOnRecord(env: Env, cardId: string, cause: string, greenAt: string | null): Promise<string | null> {
  const asked = await env.WP_OS_DB.prepare(
    `SELECT n.sent_to FROM work_card_notice n WHERE n.work_card_id = ?1 AND n.kind = 'PREVIEW' AND n.sent = 1
        AND n.cause NOT LIKE ?5
        AND (n.cause = ?2 OR n.sent_at >= ?4 OR EXISTS (SELECT 1 FROM work_card_notice k WHERE k.work_card_id = ?1 AND k.kind = 'PREVIEW'
             AND k.cause = ?2 AND k.sent = 0 AND (k.detail LIKE ?3 OR k.detail LIKE 'held from the partner:%')))
      ORDER BY n.sent_at DESC LIMIT 1`,
  ).bind(cardId, cause, `${QUIET_PREVIEW}:%`, greenAt, `${PREVIEW_FYI_PREFIX}%`).first<{ sent_to: string }>();
  return asked?.sent_to.trim().toLowerCase() || null;
}

/**
 * THE HEAD OF THE LAST PREVIEW HE HOLDS (2 Jan 2027, #1005 review). A CHANGES rebuild is measured from here, so a
 * stopped round's commits count for its retry and an earlier round's work never counts for new words. "Holds" as
 * above: an email sent, or one kept back because he already has an email. Several repos: `repo@sha,repo@sha`.
 */
export async function shownPreviewHead(env: Env, cardId: string): Promise<string | null> {
  const last = await env.WP_OS_DB.prepare(
    `SELECT n.cause FROM work_card_notice n WHERE n.work_card_id = ?1 AND n.kind = 'PREVIEW' AND instr(n.cause, 'head:') > 0
        AND (n.sent = 1 OR n.detail LIKE ?2 OR n.detail LIKE 'held from the partner:%')
      ORDER BY n.sent_at DESC LIMIT 1`,
  ).bind(cardId, `${QUIET_PREVIEW}:%`).first<{ cause: string }>();
  return last ? last.cause.slice(last.cause.indexOf("head:") + "head:".length) : null;
}

/**
 * STAMP THE CARD "PREVIEW EMAILED" AFTER A SEND, if one is on record for the build the card holds now. Moves the stamp
 * only forward to a build it does not yet cover: a resend or a reminder for the same build leaves it, so a partner's
 * answer to the first email still counts.
 */
export async function stampPreviewEmailed(env: Env, cardId: string): Promise<void> {
  const row = await env.WP_OS_DB.prepare(
    `SELECT c.head_sha, c.check_green_at, c.preview_emailed_at, c.land_approved_at, w.block_answered_at, w.block_answered_by
       FROM web_property_change c JOIN work_card w ON w.id = c.work_card_id WHERE c.work_card_id = ?1`,
  ).bind(cardId).first<{ head_sha: string | null; check_green_at: string | null; preview_emailed_at: string | null; land_approved_at: string | null; block_answered_at: string | null; block_answered_by: string | null }>();
  if (!row) return;
  if (row.preview_emailed_at && (!row.check_green_at || row.preview_emailed_at >= row.check_green_at)) return;
  // He already answered this build on the card, or approved it, before the email left: a later stamp would bury that
  // answer, and a yes older than the stamp can never land (0240).
  if (row.check_green_at && row.land_approved_at && row.land_approved_at >= row.check_green_at) return;
  if (row.check_green_at && row.block_answered_at && row.block_answered_at > row.check_green_at && row.block_answered_by !== "work_sweep") return;
  if (!(await previewSendOnRecord(env, cardId, previewCause(row), row.check_green_at))) return;
  const now = new Date().toISOString();
  await env.WP_OS_DB.prepare("UPDATE web_property_change SET preview_emailed_at = ?2, updated_at = ?2 WHERE work_card_id = ?1").bind(cardId, now).run();
}

/** How a notice waiting in the approval lane is written down, so the send that releases it can find its row again. */
const AWAITING = "awaiting approval ";

export function noticeDetail(out: { previewed?: boolean; approvalId?: string; reason: string }): string {
  return out.previewed && out.approvalId ? `${AWAITING}${out.approvalId}: ${out.reason}` : out.reason;
}

/** The approval lane sent the email: its notice is now a recorded send, and a preview's card is stamped. */
export async function previewReleased(env: Env, approvalId: string, cardId: string, cardKind: string | null): Promise<void> {
  // A prefix match by instr, not LIKE: D1 refuses a LIKE pattern over 50 bytes, and an approval id is longer than that.
  await env.WP_OS_DB.prepare("UPDATE work_card_notice SET sent = 1 WHERE work_card_id = ?1 AND sent = 0 AND instr(detail, ?2) = 1")
    .bind(cardId, `${AWAITING}${approvalId}:`).run();
  if (cardKind === WEB_PROPERTY_CHANGE_KIND) await stampPreviewEmailed(env, cardId);
}
