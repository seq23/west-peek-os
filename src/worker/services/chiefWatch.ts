/**
 * THE CHIEFS' DAILY WATCH, the reading half (24 Dec 2026). Wren's morning session gets: sponsor sending (with its own
 * alarm email when it has stopped), every paused job and switch with why, who and since when, whether Walker ran and
 * what Walker found, the week's unused tools and the monthly plan review. Each part that cannot be read says so.
 * Judging is shared/work/chiefWatch.ts. Nothing here sends to a brand, approves anything or turns a switch.
 */
import { TLC_DRIP_DAYS } from "../../shared/tlc/learningClub";
import {
  ALARM_SUBJECT_STEM, ANTICIPATE_LINE, PLAN_REVIEW_LINE, WALKER_CHECK_LINE, alarmDue, centralDay, dayName, judgeSponsor, pausedLines,
  sponsorAlarmEmail, walkerLine, type PausedJob, type SponsorFacts,
} from "../../shared/work/chiefWatch";
import { DEVELOPER_ALARM_TO } from "../../shared/work/stuckAlarm";
import { CHIEF_NAME, safeJobName, type Chief } from "../../shared/work/supervision";
import type { Env } from "../env";
import { appendEvent } from "../events";
import { toolUseLine } from "./agentActions";
import { listChiefAsks } from "./chiefAsks";
import { lastFriday4pm } from "./stuckLadder";

export interface ChiefWatch {
  text: string;
  /** Called once the session card exists: what was shown is recorded as shown. */
  filed: () => Promise<void>;
}

const ms = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

async function event(env: Env, firmScope: string, eventType: string, objectId: string, at: Date, payload: Record<string, unknown> = {}): Promise<void> {
  await appendEvent(env, {
    eventType, actorType: "system", actorId: "chief_watch", objectType: "chief_watch", objectId, firmScope,
    payload: { ...payload, at: at.toISOString() },
  });
}

/** The newest recorded time of an event, read from the payload so a replay's clock holds. */
async function lastEventAt(env: Env, firmScope: string, eventType: string, objectId: string): Promise<number | null> {
  const row = await env.WP_OS_DB.prepare(
    `SELECT MAX(json_extract(payload_json, '$.at')) AS at FROM event_record
      WHERE firm_scope = ?1 AND event_type = ?2 AND object_id = ?3`,
  ).bind(firmScope, eventType, objectId).first<{ at: string | null }>();
  return ms(row?.at);
}

export async function sponsorFacts(env: Env, firmScope: string, now: Date): Promise<SponsorFacts> {
  const { brandGateFor, tlcSettings } = await import("./learningClub");
  const { sendPauseLine } = await import("./tlcSendPause");
  const { brandRestartHold } = await import("../../shared/tlc/learningClub");
  const settings = await tlcSettings(env);
  const gate = await brandGateFor(env);
  const contentPause = await sendPauseLine(env, now);
  // Due and not sent, per evening. A full evening sends nothing on purpose, so it owes nothing.
  const due = (await env.WP_OS_DB.prepare(
    `SELECT e.id AS id, COUNT(*) AS n, MIN(d.next_send_at) AS oldest
       FROM tlc_deal d JOIN tlc_event e ON e.id = d.event_id
      WHERE d.firm_scope = ?1 AND d.stop_reason IS NULL AND d.hold_reason IS NULL AND d.stage IN ('PROSPECT','PITCHED')
        AND d.drip_step < ?2 AND d.next_send_at IS NOT NULL AND d.next_send_at <= ?3
        AND e.status IN ('TOPIC_READY','GO','ESCALATED')
        AND NOT EXISTS (SELECT 1 FROM tlc_drip_message m WHERE m.deal_id = d.id AND m.step = d.drip_step
                         AND m.state = 'HELD' AND m.held_reason LIKE 'KILLED:%')
      GROUP BY e.id`,
  ).bind(firmScope, TLC_DRIP_DAYS.length, now.toISOString())
    .all<{ id: string; n: number; oldest: string }>()).results ?? [];
  const { outreachStopped } = await import("./tlcVolume");
  let owed = 0;
  let oldestDueAt: number | null = null;
  for (const e of due) {
    if (await outreachStopped(env, e)) continue;
    owed += e.n;
    const at = ms(e.oldest);
    if (at !== null && (oldestDueAt === null || at < oldestDueAt)) oldestDueAt = at;
  }
  const waiting = await env.WP_OS_DB.prepare(
    `SELECT COUNT(*) AS n FROM tlc_drip_message m JOIN tlc_deal d ON d.id = m.deal_id
      WHERE d.firm_scope = ?1 AND m.state = 'AWAITING_APPROVAL' AND d.stop_reason IS NULL`,
  ).bind(firmScope).first<{ n: number }>();
  const last = await env.WP_OS_DB.prepare(
    `SELECT MAX(m.sent_at) AS at FROM tlc_drip_message m JOIN tlc_deal d ON d.id = m.deal_id
      WHERE d.firm_scope = ?1 AND m.state = 'SENT'`,
  ).bind(firmScope).first<{ at: string | null }>();
  const set = await env.WP_OS_DB.prepare("SELECT set_by, set_at FROM tlc_setting WHERE key = 'brand_send'")
    .first<{ set_by: string | null; set_at: string | null }>();
  const restart = brandRestartHold(settings, now);
  return {
    owed,
    oldestDueAt,
    waitingApproval: waiting?.n ?? 0,
    gate: { open: gate.open, reasons: gate.reasons },
    contentPause,
    switchOn: settings.brand_send === "on",
    switchBy: set?.set_by?.trim() || null,
    switchAt: ms(set?.set_at),
    spamPause: !!settings.brand_send_spam_pause,
    restartHold: restart,
    lastSentAt: ms(last?.at),
  };
}

async function answeredSince(env: Env, firmScope: string, since: number): Promise<boolean> {
  const from = DEVELOPER_ALARM_TO.map((_, i) => `instr(lower(from_address), ?${i + 4}) > 0`).join(" OR ");
  const row = await env.WP_OS_DB.prepare(
    `SELECT 1 AS x FROM inbound_message WHERE firm_scope = ?1 AND received_at > ?2 AND lower(subject) LIKE ?3 AND (${from}) LIMIT 1`,
  ).bind(firmScope, new Date(since).toISOString(), `%${ALARM_SUBJECT_STEM}%stopped%`, ...DEVELOPER_ALARM_TO.map((a) => a.toLowerCase()))
    .first<{ x: number }>();
  return !!row;
}

/** The sponsor line, and the alarm email when one is due. */
async function watchSponsors(env: Env, firmScope: string, now: Date): Promise<string> {
  const facts = await sponsorFacts(env, firmScope, now);
  const verdict = judgeSponsor(facts, now.getTime());
  const started = await lastEventAt(env, firmScope, "chief_watch.sponsor_stopped", "sponsor");
  const cleared = await lastEventAt(env, firmScope, "chief_watch.sponsor_cleared", "sponsor");
  const open = started !== null && (cleared === null || cleared < started) ? started : null;
  if (!verdict.stopped) {
    if (open !== null) await event(env, firmScope, "chief_watch.sponsor_cleared", "sponsor", now);
    return verdict.line;
  }
  const since = open ?? now.getTime();
  if (open === null) await event(env, firmScope, "chief_watch.sponsor_stopped", "sponsor", now, { cause: verdict.cause });
  // The email below is not an owner: the stop is also Wren's card. One stands per cause while it is open.
  const { raiseAlert } = await import("./alertRing");
  await raiseAlert(env, { kind: "sponsor_stopped", key: verdict.cause, title: verdict.line, detail: verdict.line }, now)
    .catch((error: unknown) => console.error("chief_watch: the sponsor stop did not ring", error));
  const sentAt = await lastEventAt(env, firmScope, "chief_watch.alarm_sent", "sponsor");
  const last = sentAt !== null && sentAt >= since ? sentAt : null;
  const answered = last !== null && (await answeredSince(env, firmScope, last));
  if (!alarmDue(last, answered, now.getTime())) {
    return `${verdict.line} The alarm email went on ${dayName(last!)}${answered ? " and was answered: act on the answer" : ""}.`;
  }
  const mail = sponsorAlarmEmail(verdict, facts, since, now.getTime());
  const { sendDeveloperAlarm } = await import("./execEmail");
  const out = await sendDeveloperAlarm(env, { kind: "security", to: DEVELOPER_ALARM_TO, employee: CHIEF_NAME.aie_wren, rendered: mail, objectId: "chief_watch:sponsor", firmScope });
  if (!out.sent) {
    return `${verdict.line} THE ALARM EMAIL DID NOT SEND (${out.reason ?? "no reason given"}). Say this first in your note.`;
  }
  await event(env, firmScope, "chief_watch.alarm_sent", "sponsor", now, { subject: mail.subject });
  return out.held
    ? `${verdict.line} The alarm "${mail.subject}" is on the developer's Notifications page (not emailed). Say it in your note.`
    : `${verdict.line} A separate alarm email went to the developer just now: "${mail.subject}".`;
}

async function pausedJobs(env: Env, firmScope: string): Promise<PausedJob[]> {
  const rows = (await env.WP_OS_DB.prepare(
    `SELECT j.id, j.job_key, j.name, j.created_by, j.target_id, j.pause_reason, e.name AS target_name
       FROM scheduled_job j LEFT JOIN ai_employee e ON e.id = j.target_id
      WHERE j.firm_scope = ?1 AND j.status = 'PAUSED' ORDER BY j.job_key`,
  ).bind(firmScope).all<{ id: string; job_key: string; name: string; created_by: string; target_id: string | null; pause_reason: string | null; target_name: string | null }>()).results ?? [];
  const out: PausedJob[] = [];
  for (const j of rows) {
    const ev = await env.WP_OS_DB.prepare(
      `SELECT actor_id, created_at FROM event_record WHERE event_type = 'scheduled_job.paused' AND object_id = ?1
        ORDER BY created_at DESC LIMIT 1`,
    ).bind(j.id).first<{ actor_id: string | null; created_at: string | null }>();
    // No pause on record: the last time it ran is the nearest honest "since".
    const ran = ev ? null : await env.WP_OS_DB.prepare("SELECT MAX(finished_at) AS at FROM job_run WHERE job_id = ?1")
      .bind(j.id).first<{ at: string | null }>();
    out.push({
      name: safeJobName({ key: j.job_key, name: j.name, createdBy: j.created_by, targetId: j.target_id, targetName: j.target_name }),
      reason: j.pause_reason?.trim() || null,
      who: ev?.actor_id ?? null,
      since: ms(ev?.created_at) ?? ms(ran?.at),
    });
  }
  return out;
}

async function switchLines(env: Env): Promise<string[]> {
  const rows = (await env.WP_OS_DB.prepare(
    "SELECT chief_id, updated_by AS set_by, updated_at AS set_at FROM chief_setting WHERE key = 'reminders_off' AND value = '1' ORDER BY chief_id",
  ).all<{ chief_id: string; set_by: string | null; set_at: string | null }>()).results ?? [];
  return rows.map((r) => {
    const at = ms(r.set_at);
    return `- ${CHIEF_NAME[r.chief_id as Chief] ?? r.chief_id}'s reminders are OFF${at === null ? "" : ` since ${dayName(at)}`}${r.set_by ? `, set by ${r.set_by}` : ", no name recorded"}. Leave them off.`;
  });
}

/** Walker's newest daily session and what it wrote. */
async function walkerFacts(env: Env, firmScope: string) {
  const card = await env.WP_OS_DB.prepare(
    `SELECT c.created_at, c.state, s.report_json FROM work_card c LEFT JOIN partner_session s ON s.work_card_id = c.id
      WHERE c.firm_scope = ?1 AND c.owner_id = 'aie_walker' AND c.title = 'Walker daily session'
      ORDER BY c.created_at DESC LIMIT 1`,
  ).bind(firmScope).first<{ created_at: string; state: string; report_json: string | null }>();
  const job = await env.WP_OS_DB.prepare("SELECT status FROM scheduled_job WHERE firm_scope = ?1 AND job_key = 'walker_daily_wake'")
    .bind(firmScope).first<{ status: string }>();
  let findings: string | null = null;
  if (card?.report_json) {
    try {
      const report = JSON.parse(card.report_json) as { reply?: unknown };
      findings = typeof report.reply === "string" ? report.reply : null;
    } catch {
      findings = "its report could not be read: open the card";
    }
  }
  return { jobActive: job?.status === "ACTIVE", lastAt: ms(card?.created_at), lastState: card?.state ?? null, findings };
}

const ASKS_SHOWN = 25;

/** What the partners have asked of this chief and is not done. A list in the session input: nothing is sent. */
async function openAsks(env: Env, chief: Chief): Promise<string> {
  const { ok, asks } = await listChiefAsks(env, chief, { kind: "ask", limit: 100 });
  if (!ok) throw new Error("not a chief");
  if (!asks.length) return "PARTNERS' OPEN ASKS: none on record.";
  const lines = asks.slice(0, ASKS_SHOWN).map(
    (a) => `- ${a.partner}, asked ${dayName(Date.parse(a.created_at))}, ${a.status}: ${a.subject.replace(/\s+/g, " ").slice(0, 160)}`,
  );
  const more = asks.length - lines.length;
  if (more > 0) lines.push(`- and ${asks.length === 100 ? "at least " : ""}${more} more: list them with chief_asks.`);
  return `PARTNERS' OPEN ASKS (move each on, or say what blocks it; this list is not a reminder to anyone):\n${lines.join("\n")}`;
}

export async function prepareChiefWatch(env: Env, chief: Chief, firmScope: string, now: Date): Promise<ChiefWatch> {
  const part = async (label: string, stop: string, read: () => Promise<string>): Promise<string> => {
    try {
      return await read();
    } catch (err) {
      console.error(`chief watch: ${label} not read`, err instanceof Error ? err.message : String(err));
      return `COULD NOT CHECK ${label} (NAMED STOP [${stop}]). Nothing is proven; find why first.`;
    }
  };
  const asks = await part("partners' open asks", "ASKS_UNREAD", () => openAsks(env, chief));
  if (chief === "aie_walker") return { text: `${WALKER_CHECK_LINE}\n\n${ANTICIPATE_LINE}\n\n${asks}`, filed: async () => {} };
  const sponsors = await part("sponsor sending", "SPONSOR_UNREAD", () => watchSponsors(env, firmScope, now));
  const paused = await part("paused jobs and switches", "PAUSED_UNREAD", async () => {
    const lines = [...pausedLines(await pausedJobs(env, firmScope)), ...(await switchLines(env))];
    return lines.length ? `PAUSED OR SWITCHED OFF:\n${lines.join("\n")}` : "Nothing is paused or switched off.";
  });
  const walker = await part("Walker's daily session", "WALKER_UNREAD", async () => walkerLine(await walkerFacts(env, firmScope), now.getTime()));
  const month = centralDay(now.getTime()).slice(0, 7);
  let review = false;
  try {
    const shown = await lastEventAt(env, firmScope, "chief_watch.plan_review_due", "plan_review");
    review = shown === null || centralDay(shown).slice(0, 7) !== month;
  } catch {
    review = true;
  }
  // ONCE A WEEK, TO WREN AND NEVER BY EMAIL (27 Dec 2026): the first wake after Friday 16:00 Central carries the
  // tools not really used in the week to then. A week that could not be checked is asked again at the next wake.
  const friday = lastFriday4pm(now);
  let toolsDue = true;
  try {
    const shown = await lastEventAt(env, firmScope, "chief_watch.tool_use_shown", "tool_use");
    toolsDue = shown === null || shown < friday.getTime();
  } catch {
    // Unread: say the line again rather than lose the week.
  }
  const tools = toolsDue ? await toolUseLine(env, lastFriday4pm(new Date(friday.getTime() - 1)), friday) : "";
  return {
    text: ["DAILY WATCH, read by code this morning. Act on each line.", sponsors, paused, walker, asks, ANTICIPATE_LINE, ...(tools ? [tools] : []), ...(review ? [PLAN_REVIEW_LINE] : [])].join("\n\n"),
    filed: async () => {
      if (tools && !tools.startsWith("Tool use was not checked")) await event(env, firmScope, "chief_watch.tool_use_shown", "tool_use", now);
      if (review) await event(env, firmScope, "chief_watch.plan_review_due", "plan_review", now);
    },
  };
}
