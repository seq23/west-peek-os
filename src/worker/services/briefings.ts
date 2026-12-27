/**
 * ON-DEMAND BRIEFINGS (weekly and topic), the Worker's side. A partner asks Wren or Walker by email or on the page; the chief's
 * `briefing` tool inserts ONE row (briefing_request) and says "started". The research and the writing then run on the Mac, in the
 * chief's own claimer job, which stays open until the row is READY or FAILED (scripts/chiefs/briefing.mjs): the chief's TURN ends,
 * the JOB does not. Everything the partner is promised is a fact on this row:
 *   - delivered: `deliver` stores the text, emails ONE short note with ONE button to the page, and marks READY;
 *   - not delivered: `fail` (the Mac's own named reason) or the sweep (deadline passed, the Mac was off) marks FAILED and emails the
 *     partner what stopped, by name. A request never goes quiet.
 * Never scheduled: the only way in is a partner's turn (the same gate as daily_brief). The pure rules are shared with the Mac
 * (src/shared/briefings/briefingRules.mjs). Nothing here reads or sends LP, deal or brain text to the web step: the research task is
 * built by code from topic, window and source list only.
 */
import { centralDay } from "../../shared/centralDay";
import { PARTNER_EMAILS } from "../../shared/registry/partners";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import {
  BRIEFING_DEADLINE_MINUTES, BRIEFING_KINDS, INTERNAL_FOOTER, NOT_COVERED_LINE, ROUGH_MINUTES,
  buildEmail, buildResearchTask, faultsHeader, safeTopic, windowFor, wordFallback,
} from "../../shared/briefings/briefingRules.mjs";
import { briefingContextFrom } from "../../shared/briefings/briefingContext.mjs";
import { committedLpNamedIn } from "../../shared/ai/contentClass";
import { committedLps } from "../ai/committedLps";
import type { Env } from "../env";
import { json, type RouteContext } from "../router";
import { appendEvent } from "../events";
import { HOME_FIRM_SCOPE } from "./authorize";
import { notifyQuietly } from "./notifications";
import { recordSwallowed } from "./swallowed";

export const BRIEFINGS_PER_DAY = 2;
const PAGE = "https://os.joinwestpeek.com/#/briefing/";

type Kind = "weekly" | "topic";
interface Row {
  id: string; firm_scope: string; firm_user_id: string; chief_id: string; kind: Kind; topic: string | null;
  window_start: string; window_end: string; status: "RESEARCHING" | "WRITING" | "READY" | "FAILED"; deadline_at: string;
  headline: string | null; one_thing: string | null; body_md: string | null; faults_json: string; repairs: number;
  fail_reason: string | null; notified_at: string | null; created_at: string; finished_at: string | null; stage_note: string | null;
}

/** What the chief is told. `started` is the only word that means work is under way; nothing is "written" until the partner has the page. */
export type BriefingStart =
  | { ok: true; status: "started" | "already_running"; id: string; kind: Kind; minutes: number; line: string }
  | { ok: false; status: "refused" | "failed"; code: string; line: string };

const refused = (code: string, line: string): BriefingStart => ({ ok: false, status: "refused", code, line });
const OPEN = "('RESEARCHING','WRITING')";

/**
 * The chief's `briefing` tool. The chief's model reads the partner's words and picks the kind and the topic by meaning; this
 * function only holds the lines no reading can move: a barred topic is refused with the one plain line, a topic that names a
 * committed LP (or cannot be checked) is refused, one briefing at a time and two a day per partner, and the row is the promise.
 */
export async function startBriefing(env: Env, chief: string, args: { kind?: unknown; topic?: unknown }, now: Date = new Date()): Promise<BriefingStart> {
  const principal = chiefSessionFor(chief)?.principal;
  if (!principal) return { ok: false, status: "failed", code: "NO_PARTNER_FOR_THIS_CHIEF", line: "This chief has no partner to brief." };
  const kind = args.kind as Kind;
  if (!BRIEFING_KINDS.includes(kind)) return refused("KIND_REQUIRED", "Say whether it is the weekly briefing or a briefing on one topic.");
  let topic: string | null = null;
  if (kind === "topic") {
    topic = safeTopic(args.topic);
    if (!topic) return refused("TOPIC_REQUIRED", "Tell me the topic in a few plain words, with no names of people or deals, and I will brief you on it.");
  }
  // THE BAR, by code, for the case the chief's own reading missed it: astrology and spiritual subjects never get a row.
  const hit = wordFallback(String(topic ?? ""));
  if (hit.barred.length > 0) return refused("NOT_COVERED", NOT_COVERED_LINE);
  if (topic) {
    // A topic that names a committed LP, or a list that cannot be read, never reaches the web step: unsure is refused.
    const lps = await committedLps(env, HOME_FIRM_SCOPE);
    if (!lps.readable || committedLpNamedIn([topic], lps.names) !== null) {
      return refused("TOPIC_NAMES_A_PRIVATE_PARTY", "I cannot research a topic that names one of our own investors or deals. Ask it in general terms and I will brief you on that.");
    }
  }
  try {
    const open = await env.WP_OS_DB.prepare(`SELECT id, kind FROM briefing_request WHERE firm_user_id = ?1 AND status IN ${OPEN} AND deadline_at > ?2 ORDER BY created_at DESC LIMIT 1`)
      .bind(principal.firmUserId, now.toISOString()).first<{ id: string; kind: Kind }>();
    if (open) return { ok: true, status: "already_running", id: open.id, kind: open.kind, minutes: ROUGH_MINUTES[open.kind], line: "A briefing for you is already being written; you will be emailed when it is done." };
    const day = centralDay(now);
    const today = await env.WP_OS_DB.prepare("SELECT COUNT(*) n FROM briefing_request WHERE firm_user_id = ?1 AND central_day = ?2 AND status <> 'FAILED'")
      .bind(principal.firmUserId, day).first<{ n: number }>();
    if ((today?.n ?? 0) >= BRIEFINGS_PER_DAY) return refused("DAILY_LIMIT", `That is ${BRIEFINGS_PER_DAY} briefings today, which is the most I write in a day. Ask again tomorrow.`);
    const w = windowFor(kind, now, topic);
    const id = `brf_${crypto.randomUUID()}`;
    const deadline = new Date(now.getTime() + BRIEFING_DEADLINE_MINUTES * 60_000).toISOString();
    await env.WP_OS_DB.prepare(`INSERT INTO briefing_request (id, firm_scope, firm_user_id, chief_id, kind, topic, window_start, window_end, status, deadline_at, central_day, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'RESEARCHING', ?9, ?10, ?11)`)
      .bind(id, HOME_FIRM_SCOPE, principal.firmUserId, chief, kind, topic, w.start, w.end, deadline, day, now.toISOString()).run();
    await appendEvent(env, { eventType: "briefing.requested", actorType: "ai_employee", actorId: chief, objectType: "briefing_request", objectId: id, firmScope: HOME_FIRM_SCOPE, payload: { kind, topic_chars: topic?.length ?? 0 } });
    const minutes = ROUGH_MINUTES[kind];
    return { ok: true, status: "started", id, kind, minutes, line: `Started. It takes about ${minutes} minutes; you will be emailed a link when it is written, and told by name if it cannot be.` };
  } catch (err) {
    await recordSwallowed(env, "briefings.start", err);
    return { ok: false, status: "failed", code: "COULD_NOT_START", line: "I could not start it: the briefing store did not answer. Nothing was started. Ask again in a few minutes." };
  }
}

async function rowFor(env: Env, chief: string, id: unknown): Promise<Row | null> {
  if (typeof id !== "string" || !/^brf_[0-9a-f-]{36}$/.test(id)) return null;
  return env.WP_OS_DB.prepare("SELECT * FROM briefing_request WHERE id = ?1 AND chief_id = ?2").bind(id, chief).first<Row>();
}

export type StepResult = { ok: true; [k: string]: unknown } | { ok: false; code: string; [k: string]: unknown };

/**
 * The Mac pipeline's calls (never the chief's model's: no MCP tool names them). Each is bound to the chief's own request row.
 *   params:   what to research, built by CODE from the row (kind, lens, topic, window): the only input of the web step;
 *   context:  West Peek's own facts for the writer and the grader, for a machine with no brains (the GitHub runner): the
 *             community brain read live from Boss OS, scrubbed by briefingContext.mjs; the fund brain is never served;
 *   progress: moves RESEARCHING to WRITING;
 *   deliver:  stores the finished text and emails the partner ONE button; a barred or offer hit is refused and never stored;
 *   fail:     the named reason, emailed to the partner.
 */
export async function briefingStep(env: Env, chief: string, args: Record<string, unknown>, now: Date = new Date()): Promise<StepResult> {
  const row = await rowFor(env, chief, args.id);
  if (!row) return { ok: false, code: "UNKNOWN_BRIEFING" };
  const op = args.op;
  if (row.status === "READY" || row.status === "FAILED") return { ok: false, code: "BRIEFING_CLOSED", status: row.status };
  if (row.deadline_at <= now.toISOString()) { await failBriefing(env, row, "it did not finish in time", now); return { ok: false, code: "BRIEFING_CLOSED", status: "FAILED" }; }
  const lens = chief === "aie_wren" ? "wren" : "walker";
  if (op === "params") {
    // The window is recomputed from the request's own day by the one shared function; nothing else goes into the task.
    const window = windowFor(row.kind, new Date(row.created_at), row.topic);
    const task = buildResearchTask({ kind: row.kind, lens, topic: row.topic ?? undefined, window });
    if (!task) return { ok: false, code: "TASK_NOT_BUILT" };
    // The partner's own last READY briefing of this kind (their data, for the writer and grader only; never in the research task).
    const last = await env.WP_OS_DB.prepare("SELECT headline, one_thing, body_md FROM briefing_request WHERE firm_user_id = ?1 AND kind = ?2 AND status = 'READY' AND id != ?3 ORDER BY finished_at DESC LIMIT 1")
      .bind(row.firm_user_id, row.kind, row.id).first<{ headline: string | null; one_thing: string | null; body_md: string | null }>().catch(() => null);
    const lastIssue = last?.body_md ? `${last.headline ?? ""}\n${last.one_thing ?? ""}\n${last.body_md}`.slice(0, 6000) : null;
    return { ok: true, kind: row.kind, lens, topic: row.topic, window, task, deadline_at: row.deadline_at, last_issue: lastIssue };
  }
  if (op === "context") {
    const brain = await env.WP_OS_BOSS_BRAINS?.brain("west-peek").catch(() => null);
    const context = brain?.body_md ? briefingContextFrom([["THE COMMUNITY", brain.body_md]]) : null;
    return context ? { ok: true, context } : { ok: false, code: "FACTS_UNREADABLE" };
  }
  if (op === "progress") {
    const note = typeof args.note === "string" ? args.note.slice(0, 280) : null;
    await env.WP_OS_DB.prepare("UPDATE briefing_request SET status = 'WRITING', stage_note = ?2 WHERE id = ?1 AND status IN ('RESEARCHING','WRITING')").bind(row.id, note).run();
    return { ok: true };
  }
  if (op === "fail") {
    await failBriefing(env, row, typeof args.reason === "string" ? args.reason : "it stopped without saying why", now);
    return { ok: true };
  }
  if (op === "deliver") return deliverBriefing(env, row, args, now);
  return { ok: false, code: "UNKNOWN_STEP" };
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

async function deliverBriefing(env: Env, row: Row, args: Record<string, unknown>, now: Date): Promise<StepResult> {
  const headline = text(args.headline, 300);
  const oneThing = text(args.one_thing, 400) || null;
  const body = text(args.body_md, 70_000);
  const faults = (Array.isArray(args.faults) ? args.faults : []).slice(0, 12)
    .map((f) => ({ q: Number((f as { q?: unknown })?.q) || 0, fault: text((f as { fault?: unknown })?.fault, 240) })).filter((f) => f.fault);
  const repairs = Math.min(3, Math.max(0, Number(args.repairs) || 0));
  if (!headline || body.length < 40) return { ok: false, code: "EMPTY_BRIEFING" };
  // THE HARD STOP, by code and not by model: astrology, spiritual or offer language is never stored, whatever the grader said.
  const found = wordFallback(`${headline}\n${oneThing ?? ""}\n${body}`);
  if (found.barred.length > 0 || found.offer.length > 0) return { ok: false, code: found.barred.length ? "BARRED_TOPIC" : "OFFER_LANGUAGE" };
  const top = faults.length ? `${faultsHeader(faults)}\n\n` : "";
  const full = `${top}${body}${body.includes(INTERNAL_FOOTER) ? "" : `\n\n_${INTERNAL_FOOTER}_`}`;
  const done = await env.WP_OS_DB.prepare(`UPDATE briefing_request SET status = 'READY', headline = ?2, one_thing = ?3, body_md = ?4, faults_json = ?5, repairs = ?6, finished_at = ?7
      WHERE id = ?1 AND status IN ('RESEARCHING','WRITING')`).bind(row.id, headline, oneThing, full, JSON.stringify(faults).slice(0, 5900), repairs, now.toISOString()).run();
  if (!done.meta.changes) return { ok: false, code: "BRIEFING_CLOSED" };
  const sent = await tellPartnerOf(env, { ...row, headline, one_thing: oneThing }, "ready");
  await env.WP_OS_DB.prepare("UPDATE briefing_request SET notified_at = ?2 WHERE id = ?1").bind(row.id, sent ? now.toISOString() : null).run();
  await notifyQuietly(env, { firmUserId: row.firm_user_id, kind: "INTELLIGENCE_BRIEF", severity: "INFO", dedupeKey: `briefing:${row.id}`, title: "Your briefing is written",
    body: headline.slice(0, 200), objectType: "briefing_request", objectId: row.id, firmScope: row.firm_scope }).catch(() => undefined);
  return { ok: true, emailed: sent, faults: faults.length };
}

/** The named stop. The partner is emailed what stopped; the row says the same on the page. Idempotent. */
export async function failBriefing(env: Env, row: Row, reason: string, now: Date): Promise<void> {
  const why = reason.replace(/\s+/g, " ").trim().slice(0, 300) || "it stopped without saying why";
  const done = await env.WP_OS_DB.prepare("UPDATE briefing_request SET status = 'FAILED', fail_reason = ?2, finished_at = ?3 WHERE id = ?1 AND status IN ('RESEARCHING','WRITING')")
    .bind(row.id, why, now.toISOString()).run();
  if (!done.meta.changes) return;
  const sent = await tellPartnerOf(env, { ...row, fail_reason: why }, "failed");
  await env.WP_OS_DB.prepare("UPDATE briefing_request SET notified_at = ?2 WHERE id = ?1").bind(row.id, sent ? now.toISOString() : null).run();
  await notifyQuietly(env, { firmUserId: row.firm_user_id, kind: "INTELLIGENCE_BRIEF", severity: "WARNING", dedupeKey: `briefing:${row.id}`, title: "Your briefing did not finish",
    body: why.slice(0, 200), objectType: "briefing_request", objectId: row.id, firmScope: row.firm_scope });
  await appendEvent(env, { eventType: "briefing.failed", actorType: "system", actorId: "briefing_sweep", objectType: "briefing_request", objectId: row.id, firmScope: row.firm_scope, payload: { kind: row.kind, reason: why } }).catch(() => undefined);
}

/** Which of these briefings failed AND had their failure email go out. One still open, or whose email did not go, is not told. */
export async function failuresEmailed(env: Env, chief: string | null, ids: readonly string[]): Promise<Set<string>> {
  if (!chief || !ids.length) return new Set();
  const rows = await env.WP_OS_DB.prepare(`SELECT id FROM briefing_request WHERE chief_id = ?1 AND status = 'FAILED' AND notified_at IS NOT NULL
      AND id IN (SELECT value FROM json_each(?2))`).bind(chief, JSON.stringify(ids)).all<{ id: string }>();
  return new Set((rows.results ?? []).map((r) => r.id));
}

async function tellPartnerOf(env: Env, row: Row, what: "ready" | "failed"): Promise<boolean> {
  const session = chiefSessionFor(row.chief_id);
  if (!session) return false;
  const to = session.principal.email;
  if (!PARTNER_EMAILS.includes(to)) return false;
  const name = session.employee.name;
  let mail: { subject: string; text: string; html: string } | null;
  if (what === "ready") {
    mail = buildEmail({ chief: name, kind: row.kind, headline: row.headline ?? "", oneThing: row.one_thing, url: `${PAGE}${row.id}`, partnerFirstName: session.principal.firstName });
  } else {
    const topic = row.kind === "topic" && row.topic ? ` on "${row.topic}"` : "";
    const line = `${session.principal.firstName}, your ${row.kind === "weekly" ? "weekly briefing" : "briefing"}${topic} did not finish: ${row.fail_reason ?? "it stopped"}.`;
    const body = `${line}\n\nNothing was sent to anyone. Ask me again and I will start over.`;
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    mail = { subject: `${name}: the briefing did not finish`, text: body, html: `<div style="font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;padding:16px;max-width:560px"><p>${esc(line)}</p><p>Nothing was sent to anyone. Ask me again and I will start over.</p></div>` };
  }
  if (!mail) return false;
  try {
    const { sendPartnerEmail } = await import("./execEmail");
    const out = await sendPartnerEmail(env, { kind: "request_result", to, email: { employee: name, what: "your briefing", tldr: mail.subject, sections: [], laidOut: mail },
      objectType: "briefing_request", objectId: row.id, firmScope: row.firm_scope, actorId: row.chief_id,
      events: { sent: "briefing.emailed_to_partner", notSent: "briefing.email_not_sent" } });
    return out.sent === true;
  } catch (err) {
    await recordSwallowed(env, "briefings.email", err, { id: row.id });
    return false;
  }
}

/**
 * The sweep (every tick, with the other housekeeping). A request still open past its deadline is closed as FAILED and the partner
 * told: the Mac was off, the seat ran out, the job died. A finished briefing whose email did not go is retried for a day.
 */
export async function sweepBriefings(env: Env, now: Date = new Date()): Promise<{ failed: number; resent: number }> {
  const late = (await env.WP_OS_DB.prepare(`SELECT * FROM briefing_request WHERE status IN ${OPEN} AND deadline_at <= ?1 LIMIT 20`).bind(now.toISOString()).all<Row>()).results ?? [];
  for (const row of late) await failBriefing(env, row, `it did not finish within ${BRIEFING_DEADLINE_MINUTES} minutes (the research step may be offline)`, now);
  const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const unsent = (await env.WP_OS_DB.prepare("SELECT * FROM briefing_request WHERE status = 'READY' AND notified_at IS NULL AND finished_at > ?1 LIMIT 20").bind(since).all<Row>()).results ?? [];
  let resent = 0;
  for (const row of unsent) {
    if (await tellPartnerOf(env, row, "ready")) { resent += 1; await env.WP_OS_DB.prepare("UPDATE briefing_request SET notified_at = ?2 WHERE id = ?1").bind(row.id, now.toISOString()).run(); }
  }
  return { failed: late.length, resent };
}

/** GET /api/briefing-requests/:id — the partner's own briefing, nobody else's. */
export async function handleGetBriefingRequest(ctx: RouteContext): Promise<Response> {
  const firmUserId = ctx.identity?.id ?? null;
  const id = ctx.params.id ?? "";
  if (!firmUserId || !/^brf_[0-9a-f-]{36}$/.test(id)) return json({ error: "not_found" }, { status: 404 });
  const row = await ctx.env.WP_OS_DB.prepare("SELECT * FROM briefing_request WHERE id = ?1 AND firm_user_id = ?2").bind(id, firmUserId).first<Row>();
  if (!row) return json({ error: "not_found" }, { status: 404 });
  const chief = chiefSessionFor(row.chief_id)?.employee.name ?? "Your chief of staff";
  return json({ id: row.id, kind: row.kind, topic: row.topic, status: row.status, chief, headline: row.headline, one_thing: row.one_thing,
    body_md: row.status === "READY" ? row.body_md : null, faults: JSON.parse(row.faults_json || "[]"), fail_reason: row.fail_reason,
    window: { start: row.window_start, end: row.window_end }, created_at: row.created_at, finished_at: row.finished_at, deadline_at: row.deadline_at });
}
