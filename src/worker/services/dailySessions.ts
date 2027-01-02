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
 *
 * A CHIEF'S OWN REPEATING CHECK KEEPS ONE CARD (1 Jan 2027, "no other outstanding items"). Two daily checks had opened a
 * new card every day and closed none: nine open cards for two checks. Each run now carries on the open card for the same
 * words (`continueOwnCheck`), and any older copy is closed into it with its waits.
 */
import { centralDay } from "../../shared/centralDay";
import { PARTNER_SESSION_KIND, type SessionAsk } from "../../shared/work/localJobs";
import { partnerByFirmUserId } from "../../shared/registry/partners";
import type { Env } from "../env";
import { appendEvent, eventStatement } from "../events";
import { mergeAsks } from "./partnerSession";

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

const wroteLine = (cardId: string, words: string) => `- On ${cardId} a partner wrote: """${words}"""`;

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
    ...[...wrote].map((words) => wroteLine(cardId, words)),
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

/** Nothing is working on the card, and no yes on it waits to be acted on. ?1 the card, ?2 now. */
const IDLE_SQL = `state NOT IN ('DONE', 'CANCELLED') AND held_at IS NULL AND (lease_until IS NULL OR lease_until <= ?2 OR lease_until = waiting_until)
  AND NOT EXISTS (SELECT 1 FROM subscription_seat_run r WHERE r.work_card_id = ?1 AND r.status IN ('QUEUED', 'CLAIMED'))
  AND NOT EXISTS (SELECT 1 FROM chief_action_approval a WHERE a.work_card_id = ?1 AND a.status = 'APPROVED' AND a.expires_at > ?2)`;

/** A question a partner was sent and has not answered, with nothing else to look at: no session starts until they answer. */
const onlyAsksAPartner = (reportJson: string | null): boolean => {
  const asks = parsed<{ asks?: SessionAsk[] }>(reportJson, {}).asks ?? [];
  return asks.some((a) => a.status === "QUESTION") && !asks.some((a) => a.status === "WAITING");
};

/**
 * The open card a chief's repeating check carries on, and whether it was made due now (false: a session is already on it).
 * Null when a new one must be opened: a blocked card, or one that only waits for a partner's answer, never stops the check,
 * so the new run opens beside it and it stays until nothing a partner asked is open on it.
 */
export async function continueOwnCheck(env: Env, employeeId: string, request: string, firmScope: string, now: Date): Promise<{ id: string; due: boolean } | null> {
  const db = env.WP_OS_DB;
  const at = now.toISOString();
  const open = (await db.prepare(
    `SELECT c.id, s.report_json FROM work_card c JOIN partner_session s ON s.work_card_id = c.id
      WHERE c.kind = '${PARTNER_SESSION_KIND}' AND s.source = 'SCHEDULE' AND c.owner_id = ?1 AND c.firm_scope = ?2 AND s.request_text = ?3
        AND c.state IN ('OPEN', 'IN_PROGRESS') AND c.held_at IS NULL ORDER BY c.created_at DESC, c.rowid DESC LIMIT 20`,
  ).bind(employeeId, firmScope, request).all<{ id: string; report_json: string | null }>()).results ?? [];
  const keep = open.find((c) => !onlyAsksAPartner(c.report_json));
  if (!keep) return null;
  // A dated wait is looked at on every run: the check was set to repeat this often, whatever date it last wrote down.
  const report = parsed<{ asks?: SessionAsk[] }>(keep.report_json, {});
  const next = keep.report_json === null ? null : JSON.stringify({ ...report, asks: (report.asks ?? []).map((a) => lookedAtBy(a, at)), continuations: 0 });
  const [, card] = await db.batch([
    db.prepare(`UPDATE partner_session SET run_count = 0, partner_words = 0, report_json = ?3 WHERE work_card_id = ?1 AND report_json IS ?4
        AND EXISTS (SELECT 1 FROM work_card WHERE id = ?1 AND ${IDLE_SQL})`).bind(keep.id, at, next, keep.report_json),
    db.prepare(`UPDATE work_card SET lease_until = NULL, waiting_until = NULL, waiting_for = NULL, work_attempts = 0 WHERE id = ?1 AND ${IDLE_SQL}
        AND EXISTS (SELECT 1 FROM partner_session s WHERE s.work_card_id = ?1 AND s.report_json IS ?3)`).bind(keep.id, at, next),
  ]);
  return { id: keep.id, due: Boolean(card?.meta.changes) };
}

const lookedAtBy = (a: SessionAsk, at: string): SessionAsk => a.status === "WAITING" && a.wait && a.wait.until > at ? { ...a, wait: { ...a.wait, until: at } } : a;

/**
 * Close every other open copy of the same check into `keep`, with its waits and a partner's corrections. Returns the ids
 * closed. ONE STEP PER COPY: what moves, the close and its log line are one batch, and each write asks again that the kept
 * card is open, the copy is idle and neither was changed since it was read. Anything else leaves the copy as it was, for the
 * next run. Only an older copy, or a blocked one, closes, so two runs at once agree on the card that stays.
 */
export async function closeOwnCheckCopies(env: Env, keep: string, now: Date): Promise<string[]> {
  const db = env.WP_OS_DB;
  const at = now.toISOString();
  const gives = (kept: string, c: string) => `${kept}.state IN ('OPEN', 'IN_PROGRESS') AND ((${kept}.created_at, ${kept}.rowid) > (${c}.created_at, ${c}.rowid) OR ${c}.state = 'BLOCKED')`;
  const copies = (await db.prepare(
    `SELECT c.id, c.firm_scope, s.report_json, s.corrections_json, s.answers_json,
            (SELECT COUNT(*) FROM work_card_note n WHERE n.work_card_id = c.id) AS notes
       FROM work_card k JOIN partner_session ks ON ks.work_card_id = k.id AND ks.source = 'SCHEDULE'
       JOIN partner_session s ON s.source = 'SCHEDULE' AND s.request_text = ks.request_text AND s.work_card_id <> k.id
       JOIN work_card c ON c.id = s.work_card_id AND c.owner_id = k.owner_id AND c.firm_scope = k.firm_scope AND c.kind = k.kind
      WHERE k.id = ?1 AND c.state NOT IN ('DONE', 'CANCELLED') AND c.held_at IS NULL AND ${gives("k", "c")}
      ORDER BY c.created_at DESC, c.rowid DESC LIMIT 20`,
  ).bind(keep).all<{ id: string; firm_scope: string; report_json: string | null; corrections_json: string; answers_json: string; notes: number }>()).results ?? [];
  const closed: string[] = [];
  for (const c of copies) {
    // A partner's corrections move to the kept card word for word, newest first. A note, an answer or a question they
    // still owe is theirs to settle on that copy, so it stays.
    const corrections = parsed<string[]>(c.corrections_json, []);
    const moved = new Set(corrections.map((words) => wroteLine(c.id, String(words).trim())));
    if ((await openPartnerRequests(env, c.id)).some((l) => !moved.has(l))) continue;
    const k = await db.prepare("SELECT report_json, corrections_json FROM partner_session WHERE work_card_id = ?1").bind(keep).first<{ report_json: string | null; corrections_json: string }>();
    if (!k) return closed;
    const words = corrections.length ? JSON.stringify([...new Set([...parsed<string[]>(k.corrections_json, []), ...corrections])]) : k.corrections_json;
    const report = parsed<{ asks?: SessionAsk[] }>(k.report_json, {});
    const waits = (parsed<{ asks?: SessionAsk[] }>(c.report_json, {}).asks ?? []).filter((a) => a.status === "WAITING").map((a) => lookedAtBy(a, at));
    // The kept card's own line wins where both have the ask.
    const asks = waits.length ? JSON.stringify({ ...report, asks: mergeAsks(waits, report.asks ?? []) }) : k.report_json;
    const line = `• ${at.slice(0, 10)}: the same repeating check, carried on in card ${keep}. Nothing else changed.`;
    // ?1 the copy, ?2 now, ?3 the kept card, ?4 to ?7 the copy as it was read.
    const still = `id = ?1 AND ${IDLE_SQL} AND EXISTS (SELECT 1 FROM work_card k WHERE k.id = ?3 AND ${gives("k", "work_card")})
      AND EXISTS (SELECT 1 FROM partner_session s WHERE s.work_card_id = ?1 AND s.report_json IS ?4 AND s.corrections_json IS ?5 AND s.answers_json IS ?6)
      AND (SELECT COUNT(*) FROM work_card_note n WHERE n.work_card_id = ?1) = ?7`;
    const read = [c.id, at, keep, c.report_json, c.corrections_json, c.answers_json, c.notes];
    const took = `EXISTS (SELECT 1 FROM partner_session p WHERE p.work_card_id = ?3 AND p.report_json IS ?8 AND p.corrections_json IS ?9)`;
    const out = await db.batch([
      db.prepare(`UPDATE partner_session SET report_json = ?8, corrections_json = ?9 WHERE work_card_id = ?3 AND report_json IS ?10 AND corrections_json IS ?11
          AND EXISTS (SELECT 1 FROM work_card WHERE ${still})`).bind(...read, asks, words, k.report_json, k.corrections_json),
      db.prepare(`UPDATE chief_action_approval SET work_card_id = ?3 WHERE work_card_id = ?1 AND status = 'PENDING' AND ${took}
          AND EXISTS (SELECT 1 FROM work_card WHERE ${still})`).bind(...read, asks, words),
      db.prepare(`UPDATE work_card SET state = 'CANCELLED', next_action = ?10, block_nag_at = NULL, lease_until = NULL, waiting_until = NULL, waiting_for = NULL,
              description = substr(COALESCE(description, '') || char(10) || ?10, 1, 16000), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE ${still} AND ${took}`).bind(...read, asks, words, line),
      eventStatement(env, { eventType: "work_card.replaced_by_later_run", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: c.id, firmScope: c.firm_scope, payload: { later_card_id: keep } }, { afterChange: true }).statement,
    ]);
    if (out[2]?.meta.changes) closed.push(c.id);
  }
  return closed;
}
