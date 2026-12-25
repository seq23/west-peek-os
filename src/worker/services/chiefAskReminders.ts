/**
 * Follow-through on an ask a partner gave a chief by copying or tagging them (25 Dec 2026).
 *
 * Her words: "walker still needs to email s cooter on important things and remind him"; "his chief of staff neesd to
 * stay on top of him about completing it and offering to help get suff started".
 *
 * So an ASSIGNED ask (it came from a partner's mail, `asked_by` or `thread_key` set) is reminded on day 3, 7 and 14,
 * then weekly, to the chief's own partner only, even while that partner's general reminders are off. The off switch
 * still covers what nobody asked the chief for: an unassigned row is never mailed here, and the daily digest stops.
 *
 * Caps: one reminder per ask per Central day, none before 9 am, none at a weekend unless the ask is marked urgent, none
 * once the partner has replied.
 *
 * A REPLY NEED NOT BE ON THE ASK'S THREAD (a seeded ask has no thread at all). Before each reminder the chief's model
 * reads what the partner has written since the ask, by meaning (chiefAskReplies.ts). It never stops silently: a stop
 * leaves a line on the card saying why. And it never stops by default: replies that could not be checked keep the
 * reminder going, with one line on the card and one sentence in the mail. With no model and no first step written yet
 * there is nothing to send, so it is tried again later.
 */
import type { Env } from "../env";
import { centralDay } from "../../shared/centralDay";
import { seatId } from "../../shared/intake/emailTriggers";
import { partnerByEmail } from "../../shared/registry/partners";
import { appendEvent } from "../events";
import { HOME_FIRM_SCOPE } from "./authorize";
import { sinceTheAsk } from "./chiefAskReplies";
import { operatingStopped } from "./chiefControls";
import { chiefSwitches } from "./chiefReplies";
import { tellPartner } from "./chiefWork";
import { chiefFirstRead, type SeatRead } from "./partnerUnderstood";

const SEND_FROM_HOUR = 9;
const RETRY_AFTER_MS = 60 * 60 * 1000;

interface AskRow {
  id: string;
  chief: "wren" | "walker";
  partner: string;
  subject: string;
  summary: string | null;
  first_step: string | null;
  nudge_from: string | null;
  nudged_day: number;
  nudged_on: string | null;
  nudge_tried_at: string | null;
  urgent: number;
  created_at: string;
  work_card_id: string;
  card_title: string | null;
  card_state: string | null;
}

const CHIEF_NAME: Record<AskRow["chief"], string> = { wren: "Wren", walker: "Walker" };

function centralHour(at: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "2-digit", hourCycle: "h23" }).format(at));
}

function isWeekend(day: string): boolean {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return weekday === 0 || weekday === 6;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

/**
 * The reminder day this ask has reached, or null when none is due yet. Days are counted from the ask (3, 7, 14, then
 * every 7). An ask with `nudge_from` gets its first reminder then (day 0) and counts 3, 7, 14 from that day.
 */
export function reminderStep(ask: { created_at: string; nudge_from: string | null }, now: Date): number | null {
  if (ask.nudge_from && now.getTime() < Date.parse(ask.nudge_from)) return null;
  const days = daysBetween(centralDay(new Date(ask.nudge_from ?? ask.created_at)), centralDay(now));
  if (days >= 14) return 14 + Math.floor((days - 14) / 7) * 7;
  if (days >= 7) return 7;
  if (days >= 3) return 3;
  return ask.nudge_from && days >= 0 ? 0 : null;
}

function readAnswer(text: string, hasFirstStep: boolean): { stop: boolean; why: string; firstStep: string } | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const out = JSON.parse(text.slice(start, end + 1)) as { stop?: unknown; why?: unknown; first_step?: unknown };
    if (typeof out.stop !== "boolean") return null;
    const firstStep = typeof out.first_step === "string" ? out.first_step.trim() : "";
    if (!out.stop && !firstStep && !hasFirstStep) return null;
    return { stop: out.stop, why: typeof out.why === "string" ? out.why.slice(0, 300) : "", firstStep };
  } catch {
    return null;
  }
}

function reminderPrompt(ask: AskRow, since: string): string {
  return [
    `You are ${CHIEF_NAME[ask.chief]}, a chief of staff, about to remind your principal of an ask you own.`,
    `The ask: ${ask.subject}`,
    `What was written: ${ask.summary ?? ""}`,
    `Your card for it: ${ask.card_title ?? "(none)"} (state ${ask.card_state ?? "unknown"})`,
    ask.first_step ? `The first step you already prepared: ${ask.first_step}` : "You have not written the first step yet.",
    "Since the ask, from your principal: their own words, from the mail and requests they wrote since it.",
    since,
    "",
    "Read by meaning, not by words. Does any of that answer THIS ask? It counts on the same thread or on any other, under",
    "any subject. Set stop=true only if they have already asked you for help with this, have it in hand, told you to stop",
    "or drop it, or it is plainly done. A different matter does not count. When you are not sure, stop=false.",
    "first_step: the smallest real piece of the work, already done for them and ready to use (an outline, a draft, the",
    "first three actions), in plain words, under 900 characters. Never claim anything was sent, filed or changed.",
    ask.first_step ? 'You already wrote it, so first_step may be "".' : "",
    'Answer with JSON only: {"stop": boolean, "why": string, "first_step": string}',
  ].join("\n");
}

async function record(env: Env, ask: AskRow, eventType: string, payload: Record<string, unknown>): Promise<void> {
  await appendEvent(env, {
    eventType,
    actorType: "ai_employee",
    actorId: seatId(CHIEF_NAME[ask.chief]),
    objectType: "chief_asks",
    objectId: ask.id,
    firmScope: HOME_FIRM_SCOPE,
    payload,
  });
}

/**
 * One line on the chief's card per ask and `opening`, however many times it comes round. It goes on the card's own
 * text, not into `work_card_note`: a note is a person's steering (its author must be a firm user, migration 0134).
 */
async function cardLine(env: Env, ask: AskRow, opening: string, rest: string): Promise<void> {
  await env.WP_OS_DB.prepare(
    `UPDATE work_card SET description = substr(COALESCE(description, '') || char(10) || '• ' || ?2, 1, 16000), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?1 AND instr(COALESCE(description, ''), ?3) = 0`,
  )
    .bind(ask.work_card_id, `${opening} ${rest}`.slice(0, 1000), opening)
    .run();
}

async function remindOne(env: Env, ask: AskRow, step: number, now: Date, read: SeatRead): Promise<"sent" | "stopped" | "failed" | "busy"> {
  const today = centralDay(now);
  const nowIso = now.toISOString();
  // The claim: only one tick can take this ask today, and a failed try is retried an hour later, not every minute.
  const claim = await env.WP_OS_DB.prepare(
    `UPDATE chief_asks SET nudged_on = ?2, nudge_tried_at = ?3
      WHERE id = ?1 AND replied_at IS NULL AND (nudged_on IS NULL OR nudged_on <> ?2) AND (nudge_tried_at IS NULL OR nudge_tried_at <= ?4)`,
  )
    .bind(ask.id, today, nowIso, new Date(now.getTime() - RETRY_AFTER_MS).toISOString())
    .run();
  if (claim.meta.changes !== 1) return "busy";

  const unclaim = async (why: string) => {
    await env.WP_OS_DB.prepare("UPDATE chief_asks SET nudged_on = ?2 WHERE id = ?1").bind(ask.id, ask.nudged_on).run();
    await record(env, ask, "chief.ask_reminder_not_sent", { why });
    return "failed" as const;
  };

  try {
    const seat = seatId(CHIEF_NAME[ask.chief]);
    const since = await sinceTheAsk(env, ask);
    const out = await read(env, {
      prompt: reminderPrompt(ask, since.lines),
      firmScope: HOME_FIRM_SCOPE,
      employeeId: seat,
      from: ask.partner,
      purpose: "chief_ask_reminder",
      expectedOutputTokens: 500,
    });
    const answer = out.ok ? readAnswer(out.text, Boolean(ask.first_step)) : null;

    if (answer?.stop) {
      await env.WP_OS_DB.prepare("UPDATE chief_asks SET replied_at = ?2, updated_at = ?2 WHERE id = ?1").bind(ask.id, nowIso).run();
      await record(env, ask, "chief.ask_reminders_stopped", { why: answer.why });
      await cardLine(env, ask, `I stopped reminding about "${ask.subject.slice(0, 200)}"`, `on ${today}: ${answer.why || "what they wrote answers it."} If that is wrong, tell me and I will pick it up again.`);
      return "stopped";
    }

    // Replies that could not be read are never "they have not answered" and never "they have": say so, and carry on.
    const unchecked = [...since.unchecked, ...(answer ? [] : ["no model answered to read them"])];
    if (unchecked.length) {
      await cardLine(env, ask, `I could not check every reply to "${ask.subject.slice(0, 200)}"`, `(${unchecked.join("; ")}), so I have not stopped reminding.`);
    }
    const firstStep = ask.first_step ?? answer?.firstStep;
    if (!firstStep) return await unclaim(out.ok ? "UNREADABLE_ANSWER" : "NO_MODEL");
    const name = partnerByEmail(ask.partner)?.fullName.split(" ")[0] ?? "there";
    const told = await tellPartner(env, seat, ask.work_card_id, {
      to: [ask.partner.toLowerCase()],
      what: `Reminder: ${ask.subject}`.slice(0, 120),
      summary: `${name}, "${ask.subject.slice(0, 200)}" is still open. I have done the first step and can help you get it started.`,
      points: [
        `First step, done for you: ${firstStep}`.slice(0, 400),
        ...(unchecked.length ? ["I could not check all your replies. If this is already done, reply and I will stop."] : []),
      ],
      yourCall: [
        "Want me to take it further? Reply Help me start and say what you need.",
        "Reply Done or Drop it and I stop reminding you. Any reply stops these reminders.",
      ],
      details: firstStep.length > 370 ? firstStep.slice(0, 12000) : undefined,
    });
    if (!told.ok) return await unclaim(told.code);

    await env.WP_OS_DB.prepare("UPDATE chief_asks SET nudged_day = ?2, first_step = ?3, updated_at = ?4 WHERE id = ?1")
      .bind(ask.id, step, firstStep, nowIso)
      .run();
    await record(env, ask, "chief.ask_reminded", { day: step, previewed: told.previewed });
    return "sent";
  } catch (err) {
    return await unclaim(err instanceof Error ? err.message.slice(0, 200) : "ERROR");
  }
}

/** One list a day per chief of what is still open and when the next reminder is. Unprompted, so the off switch stops it. */
async function sendDigests(env: Env, asks: AskRow[], now: Date): Promise<number> {
  const today = centralDay(now);
  if (isWeekend(today)) return 0;
  let sent = 0;
  for (const chief of ["wren", "walker"] as const) {
    const mine = asks.filter((a) => a.chief === chief);
    const first = mine[0];
    if (!first) continue;
    const seat = seatId(CHIEF_NAME[chief]);
    if ((await chiefSwitches(env, seat)).reminders_off) continue;
    const claim = await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO chief_ask_digest (chief, day) VALUES (?1, ?2)").bind(chief, today).run();
    if (claim.meta.changes !== 1) continue;
    const theirs = mine.filter((a) => a.partner === first.partner);
    const lines = theirs.map((a) => `${a.subject.slice(0, 150)} (open since ${centralDay(new Date(a.created_at))})`);
    const told = await tellPartner(env, seat, first.work_card_id, {
      to: [first.partner.toLowerCase()],
      what: `Your open asks: ${theirs.length}`,
      summary: `${theirs.length} still open with me.`,
      points: lines.slice(0, 6).map((l) => l.slice(0, 400)),
      yourCall: ["Reply to any of them and I will take it from there."],
      details: lines.length > 6 ? lines.join("\n").slice(0, 12000) : undefined,
    });
    if (told.ok) sent += 1;
  }
  return sent;
}

export async function runChiefAskReminders(env: Env, opts: { now?: Date; read?: SeatRead } = {}) {
  const now = opts.now ?? new Date();
  const counts = { sent: 0, stopped: 0, failed: 0, digests: 0 };
  if (await operatingStopped(env)) return counts;
  if (centralHour(now) < SEND_FROM_HOUR) return counts;

  const { results } = await env.WP_OS_DB.prepare(
    `SELECT a.id, a.chief, a.partner, a.subject, a.summary, a.first_step, a.nudge_from, a.nudged_day, a.nudged_on, a.nudge_tried_at,
            a.urgent, a.created_at, a.work_card_id, c.title AS card_title, c.state AS card_state
       FROM chief_asks a JOIN work_card c ON c.id = a.work_card_id
      WHERE a.status IN ('OPEN', 'WAITING') AND a.replied_at IS NULL AND (a.asked_by IS NOT NULL OR a.thread_key IS NOT NULL)
        AND c.state <> 'CANCELLED'
        -- A partner who marked the card Done has finished the ask. The chief's own turn closes cards too, with no event,
        -- and that is not the partner's answer: only their last change of state counts.
        AND NOT (c.state = 'DONE' AND COALESCE((SELECT json_extract(e.payload_json, '$.to_state') FROM event_record e
             WHERE e.object_type = 'work_card' AND e.object_id = c.id AND e.event_type = 'work_card.state_changed' AND e.actor_type = 'firm_user'
             ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1), '') = 'DONE')
      ORDER BY a.created_at ASC LIMIT 100`,
  ).all<AskRow>();
  const asks = results ?? [];

  const today = centralDay(now);
  const stopped = new Set<string>();
  for (const ask of asks) {
    if (isWeekend(today) && ask.urgent !== 1) continue;
    const step = reminderStep(ask, now);
    if (step === null || ask.nudged_day >= step) continue;
    const out = await remindOne(env, ask, step, now, opts.read ?? chiefFirstRead);
    if (out !== "busy") counts[out] += 1;
    if (out === "stopped") stopped.add(ask.id);
  }
  counts.digests = await sendDigests(env, asks.filter((a) => !stopped.has(a.id)), now);
  return counts;
}
