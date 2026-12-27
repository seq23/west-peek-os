/**
 * One outside person gets the same words about the same card once, from any chief by any send path.
 * Claimed just before the send; a send that certainly did not leave releases it. A claim that cannot be read
 * or written sends nothing.
 */
import type { Env } from "../env";
import { isPartnerEmail } from "../../shared/registry/partners";
import { sha256Hex } from "../../shared/tlc/sponsorSheet";

/**
 * The words as the chief wrote them: the line that says who is writing is left out (Wren's and Walker's copy of the
 * same words is one email), and a different line break is not a different email.
 */
export const wordsKey = (words: string): Promise<string> =>
  sha256Hex(words.replace(/I am \w+, an AI member of the West Peek team\./g, "").replace(/\s+/g, " ").trim());

export type OutsideClaim = "CLAIMED" | "ALREADY_SENT" | "UNREADABLE";

export async function claimOutsideOnce(env: Env, args: {
  chiefId: string; cardId: string; rowId: string; recipients: string[]; wordsKey: string;
}): Promise<OutsideClaim> {
  const outside = [...new Set(args.recipients.map((r) => r.trim().toLowerCase()))].filter((r) => r && !isPartnerEmail(r));
  const taken: string[] = [];
  const giveBack = async () => {
    for (const mine of taken) await env.WP_OS_DB.prepare("DELETE FROM outside_email_once WHERE key = ?1").bind(mine).run();
  };
  try {
    for (const recipient of outside) {
      const key = await sha256Hex([args.cardId, recipient, args.wordsKey].join("\n"));
      const made = await env.WP_OS_DB.prepare(
        "INSERT OR IGNORE INTO outside_email_once (key, chief_id, work_card_id, row_id) VALUES (?1, ?2, ?3, ?4)")
        .bind(key, args.chiefId, args.cardId, args.rowId).run();
      if (made.meta.changes) { taken.push(key); continue; }
      const held = await env.WP_OS_DB.prepare("SELECT row_id FROM outside_email_once WHERE key = ?1").bind(key).first<{ row_id: string }>();
      if (held?.row_id === args.rowId) continue;
      // Another send holds these words for one of them: give back only what this call took.
      await giveBack();
      return "ALREADY_SENT";
    }
    return "CLAIMED";
  } catch {
    // Nothing is sent on this answer, so what this call took must not block the same words later.
    await giveBack().catch(() => undefined);
    return "UNREADABLE";
  }
}

/** Only for a send that certainly did not leave. A release that fails keeps the key: not sending twice wins. */
export async function releaseOutsideOnce(env: Env, rowId: string): Promise<void> {
  await env.WP_OS_DB.prepare("DELETE FROM outside_email_once WHERE row_id = ?1").bind(rowId).run().catch(() => undefined);
}
