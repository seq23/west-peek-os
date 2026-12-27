/**
 * AN OLDER DAILY SESSION IS REPLACED BY A NEWER DAY'S (27 Dec 2026). A chief's daily session that stopped on a limit, or
 * was left open, stayed on the desk and rang again after later days had run: the replaced-run rule in blocks.ts reads
 * recurring card kinds, and a daily session is a PARTNER_SESSION, the same kind as a partner's own email.
 *
 *   · THE CARRY. The next daily session opens with every unfinished earlier one listed, and every open partner request on
 *     it word for word (`earlierDailySessions`).
 *   · THE CLOSE. Once a newer day's session is DONE, the older card is closed naming it, but only when each open partner
 *     request on it is in that newer session's own words. One that is not waits for the next day's session to carry it.
 *
 * Only a chief's own scheduled daily session is ever touched, never a partner's email, a page message or a job's note.
 */
import { centralDay } from "../../shared/centralDay";
import { PARTNER_SESSION_KIND } from "../../shared/work/localJobs";
import { partnerByFirmUserId } from "../../shared/registry/partners";
import type { Env } from "../env";
import { appendEvent } from "../events";

/** A chief's scheduled daily session, on `c` (work_card) joined to `s` (partner_session). */
const DAILY_SESSION_SQL = `c.kind = '${PARTNER_SESSION_KIND}' AND s.source = 'SCHEDULE' AND c.title LIKE '% daily session'`;
// The original card owns each dated recheck, even after the check time arrives.
const NO_DATED_WAIT_SQL = `NOT EXISTS (
  SELECT 1 FROM json_each(CASE WHEN json_valid(s.report_json) THEN s.report_json END, '$.asks') a
   WHERE a.type = 'object' AND json_extract(a.value, '$.status') = 'WAITING'
)`;
const EARLIER_SHOWN = 20;

const parsed = <T>(json: string | null, empty: T): T => {
  try {
    return (JSON.parse(json ?? "null") as T | null) ?? empty;
  } catch {
    return empty;
  }
};

/**
 * Every partner request still open on a daily session card, one line each: what a partner wrote (a correction, an answer,
 * a note nothing has answered) and each question they were sent and have not answered. The same card gives the same lines,
 * so the close can find them in the session that carried them. A read that fails throws: unread is never "none".
 */
async function openPartnerRequests(env: Env, cardId: string): Promise<string[]> {
  const row = await env.WP_OS_DB.prepare(
    `SELECT s.corrections_json, s.answers_json, s.asked_json, s.report_json, c.block_answer, c.block_answered_by
       FROM partner_session s JOIN work_card c ON c.id = s.work_card_id WHERE s.work_card_id = ?1`,
  ).bind(cardId).first<{ corrections_json: string; answers_json: string; asked_json: string; report_json: string | null; block_answer: string | null; block_answered_by: string | null }>();
  if (!row) return [];
  const notes = (await env.WP_OS_DB.prepare(
    "SELECT author_id, body FROM work_card_note WHERE work_card_id = ?1 AND acknowledged_at IS NULL ORDER BY created_at, rowid",
  ).bind(cardId).all<{ author_id: string; body: string }>()).results ?? [];
  const wrote = new Set([
    ...parsed<string[]>(row.corrections_json, []),
    ...parsed<string[]>(row.answers_json, []),
    ...(row.block_answer && partnerByFirmUserId(row.block_answered_by) ? [row.block_answer] : []),
    ...notes.filter((n) => partnerByFirmUserId(n.author_id)).map((n) => n.body),
  ].map((words) => String(words).trim()).filter(Boolean));
  const asked = parsed<string[]>(row.asked_json, []);
  const asks = parsed<{ asks?: Array<{ words: string; status: string; options?: string[] }> }>(row.report_json, {}).asks ?? [];
  return [
    ...[...wrote].map((words) => `- On ${cardId} a partner wrote: """${words}"""`),
    ...asks.filter((a) => a.status === "QUESTION" && asked.includes(a.words))
      .map((a) => `- On ${cardId} a partner was asked and has not answered: """${a.words}: ${(a.options ?? []).join(" / ")}"""`),
  ];
}

/** What a new daily session is told about the chief's earlier ones that never finished. Empty when there are none. */
export async function earlierDailySessions(env: Env, employeeId: string, firmScope: string): Promise<string> {
  const left = (await env.WP_OS_DB.prepare(
    `SELECT c.id, c.state, c.block_raw FROM work_card c JOIN partner_session s ON s.work_card_id = c.id
      WHERE ${DAILY_SESSION_SQL} AND c.owner_id = ?1 AND c.firm_scope = ?2 AND c.state NOT IN ('DONE', 'CANCELLED') AND ${NO_DATED_WAIT_SQL}
      ORDER BY c.created_at DESC LIMIT ?3`,
  ).bind(employeeId, firmScope, EARLIER_SHOWN).all<{ id: string; state: string; block_raw: string | null }>()).results ?? [];
  if (!left.length) return "";
  const requests: string[] = [];
  for (const c of left) requests.push(...(await openPartnerRequests(env, c.id)));
  const why = (c: { state: string; block_raw: string | null }) => c.state === "BLOCKED" ? (c.block_raw ?? "no reason recorded").slice(0, 200) : "left open";
  return [
    `YOUR EARLIER DAILY SESSIONS THAT DID NOT FINISH: ${left.map((c) => `${c.id} (${why(c)})`).join("; ")}. Do what they left undone in this session. Each closes by itself, naming this session, once this one finishes. Nothing about them is a partner's to clear.`,
    ...(requests.length ? [`OPEN PARTNER REQUESTS CARRIED FROM THEM. They are this session's now: account for each one as its own ask. Ask a question again only if you still need the answer.\n${requests.join("\n")}`] : []),
  ].join("\n\n");
}

/** Close each older daily session a newer day's finished one replaced. Returns the ids closed. */
export async function closeReplacedDailySessions(env: Env, now: Date): Promise<string[]> {
  const db = env.WP_OS_DB;
  const rows = (await db.prepare(
    `SELECT c.id, c.firm_scope, c.created_at, l.id AS later_id, l.created_at AS later_at, ls.request_text AS later_request
       FROM work_card c JOIN partner_session s ON s.work_card_id = c.id
       JOIN work_card l ON l.id = (
         SELECT n.id FROM work_card n JOIN partner_session ns ON ns.work_card_id = n.id
          WHERE n.kind = c.kind AND n.title = c.title AND ns.source = 'SCHEDULE' AND n.owner_id = c.owner_id AND n.firm_scope = c.firm_scope
            AND n.state = 'DONE' AND n.created_at > c.created_at ORDER BY n.created_at DESC LIMIT 1)
       JOIN partner_session ls ON ls.work_card_id = l.id
      WHERE ${DAILY_SESSION_SQL} AND c.state NOT IN ('DONE', 'CANCELLED') AND c.held_at IS NULL AND ${NO_DATED_WAIT_SQL}
      ORDER BY c.created_at DESC LIMIT 20`,
  ).all<{ id: string; firm_scope: string; created_at: string; later_id: string; later_at: string; later_request: string }>()).results ?? [];
  const closed: string[] = [];
  for (const r of rows) {
    if (centralDay(new Date(r.later_at)) <= centralDay(new Date(r.created_at))) continue;
    const requests = await openPartnerRequests(env, r.id);
    if (requests.some((line) => !r.later_request.includes(line))) continue;
    const carried = requests.length ? `; ${requests.length} open partner request${requests.length === 1 ? " was" : "s were"} carried into it` : "";
    const line = `• ${now.toISOString().slice(0, 10)}: closed as replaced by a later run (card ${r.later_id})${carried}. Nothing else changed.`;
    // Never under a working session, nor over a partner's yes that has still to be acted on: asked in the write itself.
    const out = await db.prepare(
      `UPDATE work_card SET state = 'CANCELLED', next_action = ?2, block_nag_at = NULL, lease_until = NULL, waiting_until = NULL, waiting_for = NULL,
              description = substr(COALESCE(description, '') || char(10) || ?2, 1, 16000), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ?1 AND state NOT IN ('DONE', 'CANCELLED') AND held_at IS NULL AND (lease_until IS NULL OR lease_until <= ?3)
          AND EXISTS (SELECT 1 FROM partner_session s WHERE s.work_card_id = ?1 AND ${NO_DATED_WAIT_SQL})
          AND NOT EXISTS (SELECT 1 FROM subscription_seat_run r WHERE r.work_card_id = ?1 AND r.status IN ('QUEUED', 'CLAIMED'))
          AND NOT EXISTS (SELECT 1 FROM chief_action_approval a WHERE a.work_card_id = ?1 AND a.status = 'APPROVED' AND a.expires_at > ?3)`,
    ).bind(r.id, line, now.toISOString()).run();
    if (!out.meta.changes) continue;
    // An approval a partner has not tapped yet follows to the newer session, so their yes still starts the work.
    await db.prepare("UPDATE chief_action_approval SET work_card_id = ?2 WHERE work_card_id = ?1 AND status = 'PENDING'").bind(r.id, r.later_id).run();
    await appendEvent(env, { eventType: "work_card.replaced_by_later_run", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: r.id, firmScope: r.firm_scope, payload: { later_card_id: r.later_id, partner_requests_carried: requests.length } });
    closed.push(r.id);
  }
  return closed;
}
