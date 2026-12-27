import type { Env } from "../env";
import { appendEvent, claimEvent } from "../events";
import { askSimone } from "./simoneAsk";
import { toolUseLine } from "./agentActions";
import { sendDeveloperNotice } from "./execEmail";
import { isFaultOnOurSide } from "../../shared/work/blocks";
import { DEVELOPER_ALARM_TO, deterministicFault } from "../../shared/work/stuckAlarm";
import { instantOfWallClock, wallClockIn } from "../../shared/time/zonedClock";
import { centralDay } from "../../shared/centralDay";
import { builtAt } from "../../shared/work/porterNotices";

/**
 * THE LAST RUNG OF THE LADDER (26 Dec 2026: "when wren finds issues w/the repos and tech she should just fix them if she
 * cant ... maybe she can send a msg to simone to do it?"). A stuck card climbs Walker (his work), Wren, then Simone, and
 * only then is the one `stuck_after_ladder` alarm sent. `workSweep.ts` runs the first two rungs; this is Simone's, with
 * the Friday note.
 */

export const SIMONE_WINDOW_MS = 3 * 3600_000;

/** `wait`: her time is running. `over`: the alarm may go, and `line` says what her step came to. */
export type SimoneStep = { state: "wait" } | { state: "over"; line: string };

export interface LadderCard {
  id: string;
  kind: string | null;
  block_reason: string | null;
  work_attempts: number;
  firm_scope: string;
}

const clock = (iso: string) => `${centralDay(new Date(iso))} ${builtAt(iso) ?? ""}`.trim();

/** A fault in code or setup, the only kind Simone can take. Structure, never the card's words. */
function technicalFault(card: LadderCard, held: { detail: string; refusal: string | null }): { component: string; observed: string } | null {
  const fault = deterministicFault(held.detail);
  const codes = [...new Set(held.detail.match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g) ?? [])].slice(0, 8);
  const wrongPlace = /WRONG_TARGET_REPO|is not checked out/.test(`${held.refusal ?? ""} ${held.detail}`);
  if (!fault && !wrongPlace && !isFaultOnOurSide(card.block_reason)) return null;
  // No card title in these two lines. The card's own error text rides in the proof, under the sender's masking.
  const noAddresses = (text: string) => text.replace(/\S+@\S+/g, "[address]");
  if (fault) return { component: noAddresses(fault.name).slice(0, 120), observed: noAddresses(fault.signature).slice(0, 1000) };
  return {
    component: `card ${card.id} ${card.kind ?? "work"}`.slice(0, 120),
    observed: `Blocked: ${card.block_reason ?? "no reason recorded"}.${codes.length ? ` Codes reported: ${codes.join(", ")}.` : ""}`,
  };
}

/** The sender's refusals of what a text says: the report then goes without the error text, never not at all. */
const TEXT_REFUSED = /^SIMONE_ASK_(HAS_A_SECRET|HAS_A_SUM|NAMES_AN_LP|NOT_MASKED|TOO_LONG)$/;

async function repoOf(env: Env, cardId: string): Promise<string> {
  const { readWebPropertyChange } = await import("./webPropertyChange");
  const target = (await readWebPropertyChange(env, cardId).catch(() => null))?.target_repo;
  const name = target?.split("/").pop();
  return name && /^[A-Za-z0-9._-]{1,60}$/.test(name) ? name : "west-peek-os";
}

export async function simoneStep(
  env: Env,
  card: LadderCard,
  held: { detail: string; refusal: string | null },
  a: { since: string; ceiling: number; now: Date; mayAsk: boolean },
): Promise<SimoneStep> {
  const now = a.now.getTime();
  const base = { actorType: "system" as const, actorId: "work_sweep", objectType: "work_card", objectId: card.id, firmScope: card.firm_scope };
  const over = (line: string): SimoneStep => ({ state: "over", line });
  const skip = async (why: string): Promise<SimoneStep> => {
    await claimEvent(env, `evt_simone_skip_${card.id}_${a.since}`, { ...base, eventType: "work_card.stuck_simone_skipped", payload: { at: a.now.toISOString(), why } }).catch(() => false);
    return over(`Simone was not asked: ${why}.`);
  };
  const last = async (type: string) => {
    const row = await env.WP_OS_DB.prepare(
      `SELECT payload_json FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = ?2
         AND json_extract(payload_json, '$.since') = ?3 ORDER BY json_extract(payload_json, '$.at') DESC LIMIT 1`,
    ).bind(card.id, type, a.since).first<{ payload_json: string }>();
    return row ? (JSON.parse(row.payload_json) as { at: string; deadline: string; ok?: boolean; code?: string; ask_id?: string }) : null;
  };

  const handed = await last("work_card.stuck_simone_handed");
  if (handed) {
    if (!handed.ok || !handed.ask_id) return over(`Simone's step could not run (${handed.code ?? "her door gave no ticket"}).`);
    const ask = await env.WP_OS_DB.prepare("SELECT state, why, updated_at FROM chief_simone_ask WHERE id = ?1")
      .bind(handed.ask_id).first<{ state: string; why: string | null; updated_at: string }>();
    if (!ask) return over("Simone's step could not run (the ask is not on record).");
    if (ask.state === "UNSENT") return over("Simone has not had it: her door is not answering.");
    if (ask.state === "REFUSED" || ask.state === "CANNOT") return over(`Simone could not take it${ask.why ? `: ${ask.why.slice(0, 300)}` : ""}.`);
    // An answer given before this block is about an earlier one.
    if (ask.state === "DONE" && ask.updated_at < a.since) return over("Simone answered this fault before and it has blocked again.");
    if (now < Date.parse(handed.deadline)) return { state: "wait" };
    return over(`Simone had it until ${clock(handed.deadline)} and the card is still blocked.`);
  }

  // Claimed and never written down means the step died half way: it keeps its deadline and then it is over.
  const claimed = await last("work_card.stuck_simone_step");
  if (claimed) return now < Date.parse(claimed.deadline) ? { state: "wait" } : over("Simone's step stopped half way and nothing came of it.");

  if (!a.mayAsk) return skip("the nine-hour limit was reached");
  const fault = technicalFault(card, held);
  if (!fault) return skip("it is not a technical fault she can take");
  const deadline = new Date(Math.min(now + SIMONE_WINDOW_MS, a.ceiling)).toISOString();
  const won = await claimEvent(env, `evt_claim_simone_${card.id}_${a.since}`, { ...base, eventType: "work_card.stuck_simone_step", payload: { at: a.now.toISOString(), since: a.since, deadline } });
  if (!won) return { state: "wait" };

  let said: { ok?: boolean; code?: string; ask?: { id?: string } };
  try {
    // What the failure itself said: without it she cannot find the cause (27 Dec 2026).
    const raw = (await env.WP_OS_DB.prepare("SELECT block_raw FROM work_card WHERE id = ?1").bind(card.id).first<string>("block_raw"))?.trim();
    const repo = await repoOf(env, card.id);
    const facts = `Work card ${card.id}, ${card.work_attempts} tries, block reason ${card.block_reason ?? "none"}.`;
    const ask = async (proof: string) => (await askSimone(env, "aie_wren", `ladder_${card.id}`, {
      kind: "repair",
      repo,
      component: fault.component,
      observed: fault.observed,
      expected: "The work runs to the end. Fix the fault in the code or setup, or answer CANNOT with why.",
      proof,
    }, a.now)).body as typeof said;
    said = await ask(raw ? `${facts} The card's own error text: ${raw}` : facts);
    if (raw && TEXT_REFUSED.test(said.code ?? "")) said = await ask(`${facts} The card's own error text was left out: ${said.code}.`);
  } catch {
    said = { ok: false, code: "SIMONE_ASK_FAILED" };
  }
  await appendEvent(env, { ...base, eventType: "work_card.stuck_simone_handed",
    payload: { at: a.now.toISOString(), since: a.since, deadline, ok: said.ok === true, ...(said.code ? { code: said.code } : {}), ...(said.ask?.id ? { ask_id: said.ask.id } : {}) } });
  // Read her answer to the ask at once: a refusal or a shut door does not wait out the window.
  return simoneStep(env, card, held, a);
}

/**
 * A chief's own turn that stops while it is a rung of another card's ladder is that step failing, not a second problem:
 * the card under it moves to the next rung and sends the one alarm. True only when every card the turn was about is
 * finished, or blocked with its own alarm held or sent.
 */
export async function turnIsOnlyAStep(env: Env, turnCardId: string): Promise<boolean> {
  const { results } = await env.WP_OS_DB.prepare(
    `SELECT w.state AS state, EXISTS (SELECT 1 FROM event_record h WHERE h.object_type = 'work_card' AND h.object_id = w.id
          AND h.event_type IN ('work_card.stuck_developer_held', 'work_card.stuck_developer_emailed') AND h.created_at >= COALESCE(w.blocked_at, '')) AS covered
       FROM event_record e JOIN work_card w ON w.id = e.object_id
      WHERE e.object_type = 'work_card' AND e.event_type = 'work_card.stuck_chief_handed' AND json_extract(e.payload_json, '$.chief_card') = ?1`,
  ).bind(turnCardId).all<{ state: string; covered: number }>();
  const about = results ?? [];
  return about.length > 0 && about.every((c) => c.state === "DONE" || c.state === "CANCELLED" || (c.state === "BLOCKED" && c.covered === 1));
}

const CENTRAL = "America/Chicago";

/** The latest Friday 16:00 Central at or before `at`, by the wall clock, so a clock change moves the instant. */
export function lastFriday4pm(at: Date): Date {
  const w = wallClockIn(CENTRAL, at);
  const back = (new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay() + 2) % 7;
  const friday = (daysBack: number) => new Date(instantOfWallClock(CENTRAL, w.year, w.month, w.day - daysBack, 16, 0));
  const out = friday(back);
  return out.getTime() <= at.getTime() ? out : friday(back + 7);
}

/** Later than this after Friday 16:00 the week's note is not sent. */
const FRIDAY_LATE_MS = 48 * 3600_000;
const FRIDAY_TRIES = 5;

/** One short note: the finished work kept off email this week, and the tools not really used. Nothing when no work finished. */
export async function sendFridayNote(env: Env, now: Date): Promise<boolean> {
  const end = lastFriday4pm(now);
  if (now.getTime() - end.getTime() >= FRIDAY_LATE_MS) return false;
  const start = lastFriday4pm(new Date(end.getTime() - 1));
  const week = centralDay(end);
  const seen = await env.WP_OS_DB.prepare(
    `SELECT COUNT(CASE WHEN event_type = 'friday_note.emailed' THEN 1 END) AS sent,
            COUNT(CASE WHEN event_type = 'friday_note.email_failed' THEN 1 END) AS failed,
            MAX(CASE WHEN event_type = 'friday_note.email_failed' THEN created_at END) AS failed_at
       FROM event_record WHERE object_type = 'friday_note' AND object_id = ?1`,
  ).bind(week).first<{ sent: number; failed: number; failed_at: string | null }>();
  if (!seen || seen.sent || seen.failed >= FRIDAY_TRIES || (seen.failed_at && Date.parse(seen.failed_at) > Date.now() - 3600_000)) return false;
  // Stored times are the database's own, to the millisecond and in UTC, so a text comparison is the time comparison.
  const count = await env.WP_OS_DB.prepare(
    `SELECT COUNT(*) AS n FROM (SELECT DISTINCT object_type, object_id FROM event_record
       WHERE event_type = 'owner_mail.held' AND json_extract(payload_json, '$.kind') = 'finished_work' AND created_at >= ?1 AND created_at < ?2)`,
  ).bind(start.toISOString(), end.toISOString()).first<{ n: number }>();
  const n = count?.n ?? 0;
  if (!n) return false;
  const won = await claimEvent(env, `evt_claim_friday_${week}_${seen.failed}`, {
    eventType: "friday_note.claimed", actorType: "system", actorId: "work_sweep", objectType: "friday_note", objectId: week, payload: { at: now.toISOString(), count: n },
  });
  if (!won) return false;
  const what = n === 1 ? "1 piece of work" : `${n} pieces of work`;
  const text = `${what} finished in the week to Friday ${week}, 16:00 Central. None of it needed you.\n\n${await toolUseLine(env, start, end)}\n\nIt is on the record at https://os.joinwestpeek.com/#/work`;
  const out = await sendDeveloperNotice(env, {
    kind: "friday_note",
    to: DEVELOPER_ALARM_TO,
    employee: "Wren",
    rendered: { subject: `This week: ${what} finished`, text, html: `<p>${text.replace(/\n\n/g, "</p><p>")}</p>` },
    objectId: week,
    firmScope: "west-peek",
    record: { objectType: "friday_note", sent: "friday_note.emailed", failed: "friday_note.email_failed" },
  });
  return out.sent;
}
