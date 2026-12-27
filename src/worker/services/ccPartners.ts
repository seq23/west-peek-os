import type { Env } from "../env";
import { ccAck, ccAsksIn, ccList, resolveCc } from "../../shared/work/ccPartners";
import { partnerByEmail } from "../../shared/registry/partners";

/**
 * THE ONE WRITER OF `work_card.cc_emails` (0239). Called wherever the requesting partner's own words
 * enter a card — the opening request (`openAssignmentCard`), a reply on the card's thread
 * (`steerFromReply`) and a note typed on the card (`handleAddWorkCardNote`) — so the three can never
 * disagree about what "cc Scooter" means. See `shared/work/ccPartners.ts` for the rule.
 *
 * ONLY THE PARTNER WHO ASKED. `writerEmail` is the authenticated address (a DKIM/DMARC-checked
 * sender, or the signed-in partner's own address), compared with the card's `requested_by_email`.
 * Anyone else's "cc …" adds nothing and says so. A card nobody asked for by email has no requester
 * and no finished email to copy anyone on, so it records nothing.
 *
 * Never removes: a cc once asked for stays until the work is done.
 */
export async function recordCcFrom(
  env: Env,
  cardId: string,
  text: string | null | undefined,
  writerEmail: string | null | undefined,
): Promise<{ added: string[]; refused: string[]; ack: string | null }> {
  return recordCc(env, cardId, ccAsksIn(text), writerEmail);
}

/** The cc the partner asked for, as names or addresses (the first read's `cc`, or `ccAsksIn` of his words). */
export async function recordCc(
  env: Env,
  cardId: string,
  named: readonly string[],
  writerEmail: string | null | undefined,
): Promise<{ added: string[]; refused: string[]; ack: string | null }> {
  const tokens = [...new Set(named.map((t) => t.trim().toLowerCase()).filter(Boolean))];
  if (tokens.length === 0) return { added: [], refused: [], ack: null };
  const card = await env.WP_OS_DB.prepare("SELECT requested_by_email, cc_emails FROM work_card WHERE id = ?1")
    .bind(cardId)
    .first<{ requested_by_email: string | null; cc_emails: string | null }>();
  if (!card) return { added: [], refused: [], ack: null };
  const requester = partnerByEmail(card.requested_by_email);
  const writer = (writerEmail ?? "").trim().toLowerCase();
  const res = resolveCc(tokens, writer);
  const allowed = Boolean(requester) && requester!.email === writer;
  // Anyone but the requester is refused whatever they named — even themselves.
  const ack = allowed ? ccAck(res, true, requester?.firstName ?? null) : ccAck({ add: [], refused: tokens }, false, requester?.firstName ?? null);
  if (!allowed || res.add.length === 0) {
    if (ack) await trail(env, cardId, ack);
    return { added: [], refused: allowed ? res.refused : tokens, ack };
  }
  const next = [...new Set([...ccList(card.cc_emails), ...res.add.map((p) => p.email)])];
  await env.WP_OS_DB.prepare("UPDATE work_card SET cc_emails = ?2 WHERE id = ?1").bind(cardId, JSON.stringify(next)).run();
  if (ack) await trail(env, cardId, ack);
  return { added: res.add.map((p) => p.email), refused: res.refused, ack };
}

/**
 * THE OTHER PARTNER ON A "TELL BOTH" MESSAGE (24 Nov 2026). Her ask itself named both partners, so no requester check:
 * the door that parsed it already proved who wrote it. Partner addresses only; adds, never removes.
 */
export async function recordMessageCopy(env: Env, cardId: string, copyEmail: string | null | undefined): Promise<void> {
  const copy = partnerByEmail(copyEmail);
  if (!copy) return;
  const row = await env.WP_OS_DB.prepare("SELECT cc_emails FROM work_card WHERE id = ?1").bind(cardId).first<{ cc_emails: string | null }>();
  if (!row) return;
  const next = [...new Set([...ccList(row.cc_emails), copy.email])];
  await env.WP_OS_DB.prepare("UPDATE work_card SET cc_emails = ?2 WHERE id = ?1").bind(cardId, JSON.stringify(next)).run();
}

/**
 * A NEW BUILD THE DEVELOPER OPENS FROM A FINISHED ONE STARTS WITH NOBODY COPIED (27 Dec 2026). The hand-off copies the
 * finished card's cc; those partners asked to be copied on that job, not on words the developer wrote.
 */
export async function clearCopiedCc(env: Env, cardId: string): Promise<void> {
  await env.WP_OS_DB.prepare("UPDATE work_card SET cc_emails = '[]' WHERE id = ?1").bind(cardId).run();
}

/** The ack on the card's own trail, where every other finding lives. */
async function trail(env: Env, cardId: string, ack: string): Promise<void> {
  await env.WP_OS_DB.prepare(
    "UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000) WHERE id = ?1",
  )
    .bind(cardId, ack.slice(0, 600))
    .run();
}

/**
 * The cc a finished email (DONE, a site change's PREVIEW) carries: the partners the primary asked to
 * cc (0239), partners only, whatever the row says. NEVER the card's secondary (owner, 23 Sep 2026):
 * after the one hand-off email the secondary gets no emails. The caller drops the recipient.
 */
export async function ccOfCard(env: Env, cardId: string | null | undefined): Promise<string[]> {
  if (!cardId) return [];
  const row = await env.WP_OS_DB.prepare("SELECT cc_emails FROM work_card WHERE id = ?1").bind(cardId).first<{ cc_emails: string | null }>();
  return ccList(row?.cc_emails);
}
