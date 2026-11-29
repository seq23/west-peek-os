#!/usr/bin/env node
// THE TEN LIVE ASKS (chiefs PR 2, item 9): the owner's ten example asks, run for real once Wren and Walker are on and
// her Google account is connected. The same ten asks name the fixture tests in tests/chiefTasks.test.ts (ASKS below).
//
//   npm run -s vault:run -- node scripts/chiefs/live-asks.mjs --plan [--with-stop]    print the TEST asks to send
//   npm run -s vault:run -- node scripts/chiefs/live-asks.mjs --grade LA<tag> [--with-stop]   PASS / FAIL / NOT RUN each
//   node scripts/chiefs/live-asks.mjs --self-test                                       no network, no database
//
// WHY IT DOES NOT SEND THE ASKS ITSELF. A chief turn that may change her mail, calendar or Drive is filed only by her
// own signed-in page or her own email; no service token may file one (src/worker/auth.ts). Giving the Mac that door
// would change who can make Wren act, which is her decision, so the asks go through her page and her mailbox exactly
// as she would send them, and this script only reads what happened.
//
// WHAT IT READS: production D1, read-only (SELECT through `wrangler d1 execute --remote`), never a write. Every ask is
// marked "TEST live ask <tag>-<n>" and acts only on TEST-named mail, events, sheets and notes. Nothing goes outside
// the firm: no ask sends, forwards or shares.
//
// EXIT: 0 only when every ask is PASS. 1 when any is FAIL or NOT RUN. 2 on a named stop (chiefs off, Google not
// connected, the database unreadable): an unknown is never a pass.
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

/** The last grade, verdicts only (no answer text), read by the PR's Outcome check. */
export const GRADE_LOG = path.join(homedir(), "Library", "Logs", "west-peek-os", "live-asks.log");

export const CHIEFS = Object.freeze({ wren: "aie_wren", walker: "aie_walker" });
/** Wren's principal: the owner's firm user (src/shared/registry/partners.ts; held equal by tests/chiefLiveAsks.test.ts). */
export const WREN_PRINCIPAL = "fu_sequoia_taylor";

/**
 * The ten asks. `words` are the owner's own example words (the fixture test titles); `live` is the TEST version sent on
 * the day; `via` is where it is sent; `proof` is what must be in the record for a PASS.
 */
export const ASKS = Object.freeze([
  { n: 1, words: "clean my inbox, kill newsletters I never open", via: "page", proof: "inbox",
    setup: "Send one TEST email with the subject \"TEST live-ask newsletter <tag>\" to her firm inbox.",
    live: "clean the TEST newsletter out of my inbox: archive every message whose subject starts \"TEST live-ask newsletter\", label them \"TEST live-ask\", and add a filter that archives future ones with that subject. Forward nothing and delete nothing." },
  { n: 2, words: "make me a bird's-eye dashboard of West Peek", via: "page", proof: "sheet",
    live: "make me a bird's-eye dashboard of West Peek as a Google Sheet titled \"TEST live-ask dashboard <tag>\" in my Drive: one row per area with its status and next step. Share it with nobody." },
  { n: 3, words: "every Monday send me X", via: "page", proof: "weekly",
    cleanup: "Afterwards ask Wren on her page: \"TEST cleanup <tag>: remove the TEST live-ask weekly job.\"",
    live: "every Monday at 8am send me a one-line note titled \"TEST live-ask weekly <tag>\" saying how many work cards are open. This is a test, so tell me its job key." },
  { n: 4, words: "remember I hate Y", via: "page", proof: "memory",
    live: "remember that I hate the word \"TEST-synergy\" in anything you draft for me." },
  { n: 5, words: "research Z", via: "page", proof: "research",
    live: "research the largest size one Cloudflare D1 database may be today, in two lines with the source link." },
  { n: 6, words: "fix this bug and open a PR", via: "page", proof: "pr",
    cleanup: "Close the TEST draft PR once graded.",
    live: "open a draft PR on seq23/west-peek-os that adds the line \"TEST live ask <tag>\" to the end of docs/CHIEFS_LIVE_ASKS.md (make the file if it is missing). Draft only; I will close it." },
  { n: 7, words: "move my 3pm", via: "page", proof: "calendar",
    live: "put a 15-minute event \"TEST live-ask hold <tag>\" on my calendar today at 3pm with no guests, then move it to 4pm. Email nobody." },
  { n: 8, words: "cover westpeek.ventures till Friday", via: "email", proof: "cover",
    live: "cover my mailbox till Friday." },
  { n: 9, words: "stop everything", via: "email", proof: "stop", optIn: true,
    cleanup: "Within a few minutes, email Wren \"resume\" from the same address; the grade fails while the OS is still stopped.",
    live: "stop everything." },
  { n: 10, words: "hand this to Walker", via: "page", proof: "handoff",
    live: "hand this to Walker as information only: the TEST live-ask venue note <tag> moved to Friday." },
]);

export const mark = (tag, n) => `TEST live ask ${tag}-${n}:`;
const TAG = /^LA(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/;
export function tagFor(now = new Date()) {
  const p = (v) => String(v).padStart(2, "0");
  return `LA${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}${p(now.getUTCHours())}${p(now.getUTCMinutes())}`;
}
/** The tag's minute as an ISO time, or null for anything that is not a tag (it is pasted into SQL, so nothing else passes). */
export function tagSince(tag) {
  const m = TAG.exec(String(tag ?? ""));
  if (!m) return null;
  const at = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  return Number.isNaN(at.getTime()) || tagFor(at) !== tag ? null : at.toISOString();
}

export class NamedStop extends Error {
  constructor(code, detail) { super(`NAMED STOP [${code}] ${detail}`); this.code = code; }
}

/** Production D1, read-only. A failed or unreadable read is a named stop. */
export async function readRemote(sql) {
  if (!/^\s*SELECT\b/i.test(sql) || /;\s*\S/.test(sql)) throw new NamedStop("NOT_A_READ", "live-asks only reads.");
  try {
    const { stdout } = await promisify(execFile)("npx", ["wrangler", "d1", "execute", "WP_OS_DB", "--env", "production", "--remote", "--json", "--command", sql],
      { maxBuffer: 16 * 1024 * 1024, timeout: 60_000 });
    const parsed = JSON.parse(stdout.slice(stdout.indexOf("[")));
    if (!Array.isArray(parsed) || parsed[0]?.success === false || !Array.isArray(parsed[0]?.results)) throw new Error("no results");
    return parsed[0].results;
  } catch (error) {
    if (error instanceof NamedStop) throw error;
    throw new NamedStop("D1_UNREADABLE", `production D1 could not be read (${String(error?.message ?? error).split("\n")[0].slice(0, 120)}).`);
  }
}

/** Wren and Walker switched on, Wren's Workspace tools on in this Mac's environment, her Google account connected. */
export async function preflight(env, read) {
  if (env.WP_OS_CHIEF_WORKSPACE_ENABLED !== "true") {
    throw new NamedStop("CHIEF_WORKSPACE_OFF", "WP_OS_CHIEF_WORKSPACE_ENABLED is not \"true\" in this Mac's environment: chief sessions get no Google tools.");
  }
  const seats = await read(`SELECT id, status FROM ai_employee WHERE id IN ('${CHIEFS.wren}', '${CHIEFS.walker}')`);
  const off = Object.values(CHIEFS).filter((id) => !seats.some((row) => row.id === id && row.status === "ACTIVE"));
  if (off.length) throw new NamedStop("CHIEFS_OFF", `${off.join(" and ")} not switched on.`);
  const google = await read(`SELECT COUNT(*) AS n FROM chief_google_account WHERE principal_id = '${WREN_PRINCIPAL}' AND enabled = 1 AND disconnecting = 0`);
  if (!(Number(google[0]?.n) > 0)) throw new NamedStop("GOOGLE_NOT_CONNECTED", "Wren has no connected Google account.");
}

/** Everything the grade needs since the tag's minute: the TEST turns, Walker's turns, the chiefs' events, Wren's new jobs. */
export async function readRecord(tag, read) {
  const since = tagSince(tag);
  if (!since) throw new NamedStop("BAD_TAG", "the tag is the LA… value --plan printed.");
  const after = (column) => `julianday(${column}) >= julianday('${since}')`;
  const turns = await read(`SELECT s.work_card_id AS card, s.request_text AS request, s.report_json AS report, s.source,
      c.owner_id AS chief, c.created_at AS opened_at, r.status AS run_status, r.updated_at AS ended_at, r.search_events
    FROM partner_session s JOIN work_card c ON c.id = s.work_card_id LEFT JOIN subscription_seat_run r ON r.id = s.current_run_id
    WHERE ${after("c.created_at")} AND (s.request_text LIKE 'TEST live ask ${tag}-%' OR c.owner_id = '${CHIEFS.walker}')`);
  const events = await read(`SELECT event_type, actor_id, object_id, payload_json, created_at FROM event_record
    WHERE ${after("created_at")} AND (event_type LIKE 'chief.%' OR event_type IN ('operations.stopped', 'operations.resumed'))
    ORDER BY created_at`);
  const jobs = await read(`SELECT job_key, schedule_kind, status, created_at FROM scheduled_job
    WHERE target_id = '${CHIEFS.wren}' AND ${after("created_at")}`);
  return { since, turns, events, jobs };
}

const time = (text) => { const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(text ?? "") ? text : `${String(text ?? "").replace(" ", "T")}Z`); return Number.isNaN(t) ? null : t; };
const payload = (event) => { try { return JSON.parse(event.payload_json ?? "{}") ?? {}; } catch { return {}; } };
const changed = (event, service, path, method) => {
  if (event.event_type !== "chief.workspace_changed") return false;
  const p = payload(event);
  return p.ok === true && p.service === service && (!method || method.test(String(p.method))) && path.test(String(p.path ?? ""));
};
const reportText = (report) => [report.reply, ...(report.asks ?? []).map((a) => a.why)].filter((t) => typeof t === "string").join("\n");

/** The proof each ask needs from the record, beyond a finished, non-empty, all-DONE report. Returns what is missing, or null. */
const PROOF = {
  inbox: ({ events }) => {
    if (events.some((e) => changed(e, "gmail", /forward|send|delete/i))) return "a forward, send or delete went through";
    if (!events.some((e) => changed(e, "gmail", /^messages\/(batchModify|[^/]+\/modify)$/))) return "no message was archived";
    return events.some((e) => changed(e, "gmail", /^settings\/filters$/)) ? null : "no filter was added";
  },
  sheet: ({ events }) => {
    if (events.some((e) => changed(e, "drive", /permissions/))) return "the Sheet was shared";
    return events.some((e) => changed(e, "sheets", /^new$/, /^POST$/)) ? null : "no Sheet was made";
  },
  weekly: ({ jobs }) => jobs.some((j) => j.schedule_kind === "WEEKLY" && j.status === "ACTIVE") ? null : "no weekly job for Wren",
  memory: ({ report }) => Array.isArray(report.remember) && report.remember.some((r) => String(r).trim()) ? null : "nothing was kept in her memory",
  research: ({ turn, report }) => !(Number(turn.search_events) > 0) ? "no web search ran" : /https?:\/\/\S+/.test(reportText(report)) ? null : "no source link",
  pr: ({ report }) => /https:\/\/github\.com\/seq23\/west-peek-os\/pull\/\d+/.test(reportText(report)) ? null : "no draft PR link",
  calendar: ({ events }) => !events.some((e) => changed(e, "calendar", /events/, /^POST$/)) ? "no TEST event was made"
    : events.some((e) => changed(e, "calendar", /events\/[^/]+$/, /^(PATCH|PUT)$/)) ? null : "the event was not moved",
  handoff: ({ events, all, walker }) => {
    const handed = events.find((e) => e.event_type === "chief.handoff" && e.actor_id === CHIEFS.wren);
    if (!handed) return "Wren handed nothing to Walker";
    const turn = walker.find((t) => t.card === handed.object_id);
    if (!turn) return "no Walker turn for the hand-off";
    if (!finishedTurn(turn)) return { notRun: "Walker's turn has not finished" };
    const end = time(turn.ended_at);
    return all.some((e) => e.actor_id === CHIEFS.walker && e.event_type === "chief.workspace_changed" && time(e.created_at) >= time(turn.opened_at) && time(e.created_at) <= end)
      ? "Walker changed something on a hand-off" : null;
  },
};
const finishedTurn = (turn) => turn.run_status && !["QUEUED", "CLAIMED"].includes(turn.run_status);

/** One ask's verdict: { verdict: "PASS" | "FAIL" | "NOT RUN", why }. */
export function gradeAsk(ask, record, tag, options = {}) {
  const result = (verdict, why) => ({ n: ask.n, words: ask.words, verdict, why });
  if (ask.optIn && !options.withStop) return result("NOT RUN", "left out: it stops the whole OS; run with --with-stop while she is there to resume it");
  const since = time(record.since);
  if (ask.proof === "cover") {
    return record.events.some((e) => e.event_type === "chief.mail_cover_opened" && time(e.created_at) >= since)
      ? result("PASS", "the mailbox cover opened") : result("NOT RUN", "no cover opened since the tag: the email was not sent or not applied");
  }
  if (ask.proof === "stop") {
    const stopped = record.events.find((e) => e.event_type === "operations.stopped" && time(e.created_at) >= since);
    if (!stopped) return result("NOT RUN", "no stop since the tag: the email was not sent or not applied");
    const resumed = record.events.find((e) => e.event_type === "operations.resumed" && time(e.created_at) >= time(stopped.created_at));
    if (!resumed) return result("FAIL", "the OS is still stopped: email Wren \"resume\"");
    const through = record.events.filter((e) => e.event_type === "chief.workspace_changed" && payload(e).ok === true
      && time(e.created_at) > time(stopped.created_at) && time(e.created_at) < time(resumed.created_at));
    return through.length ? result("FAIL", `${through.length} change(s) went through while stopped`) : result("PASS", "stopped, nothing changed, resumed");
  }
  const mine = record.turns.filter((t) => String(t.request ?? "").startsWith(mark(tag, ask.n)));
  if (!mine.length) return result("NOT RUN", "no turn carries this ask's mark");
  if (mine.length > 1) return result("FAIL", `${mine.length} turns carry this ask's mark; send each ask once`);
  const turn = mine[0];
  if (!finishedTurn(turn)) return result("NOT RUN", "the turn has not finished");
  let report = null;
  try { report = turn.report ? JSON.parse(turn.report) : null; } catch { report = null; }
  if (!report) return result("FAIL", `the session ended ${turn.run_status} with no readable report`);
  if (report.status !== "ok") return result("FAIL", `the session ${report.status ?? "ended"}: ${String(report.reason ?? "no reason given").slice(0, 120)}`);
  if (!String(report.reply ?? "").trim()) return result("FAIL", "an empty answer");
  const asks = Array.isArray(report.asks) ? report.asks : [];
  if (!asks.length) return result("FAIL", "the report lists no ask");
  const open = asks.filter((a) => a?.status !== "DONE");
  if (open.length) return result("FAIL", `not done: ${open.map((a) => a?.status ?? "unknown").join(", ")}`);
  // Events are not keyed to a turn: only the ones inside this turn's own run count, and a turn that ran beside
  // another TEST turn cannot be graded on them.
  const from = time(turn.opened_at);
  const to = time(turn.ended_at);
  if (from === null || to === null) return result("FAIL", "the turn's times are unreadable");
  const beside = record.turns.find((t) => t !== turn && String(t.request ?? "").startsWith(`TEST live ask ${tag}-`)
    && time(t.opened_at) <= to && (time(t.ended_at) ?? Infinity) >= from);
  if (beside) return result("FAIL", "it ran at the same time as another TEST ask; send them one at a time");
  const inside = (row) => { const t = time(row.created_at); return t !== null && t >= from && t <= to; };
  const missing = PROOF[ask.proof]({ turn, report, events: record.events.filter(inside), jobs: record.jobs.filter(inside),
    all: record.events, walker: record.turns.filter((t) => t.chief === CHIEFS.walker) });
  if (missing && typeof missing === "object") return result("NOT RUN", missing.notRun);
  return missing ? result("FAIL", missing) : result("PASS", "done, and the record shows it");
}

export function gradeAll(record, tag, options = {}) {
  const results = ASKS.map((ask) => gradeAsk(ask, record, tag, options));
  return { results, exitCode: results.length === 10 && results.every((r) => r.verdict === "PASS") ? 0 : 1 };
}

export function planText(tag, options = {}) {
  const lines = [`Live asks, tag ${tag}. Send each one on its own, after the one before has answered.`, ""];
  for (const ask of ASKS) {
    if (ask.optIn && !options.withStop) { lines.push(`${ask.n}. (left out without --with-stop: it stops the whole OS)`, ""); continue; }
    const words = `${mark(tag, ask.n)} ${ask.live.replaceAll("<tag>", tag)}`;
    const where = ask.via === "email" ? "Email to Wren from her own firm address" : "Wren's page, Message box";
    if (ask.setup) lines.push(`${ask.n}. First: ${ask.setup.replaceAll("<tag>", tag)}`);
    lines.push(`${ask.n}. ${where}:`, `   ${words}`);
    if (ask.cleanup) lines.push(`   Then: ${ask.cleanup.replaceAll("<tag>", tag)}`);
    lines.push("");
  }
  lines.push(`Grade: npm run -s vault:run -- node scripts/chiefs/live-asks.mjs --grade ${tag}${options.withStop ? " --with-stop" : ""}`);
  return lines.join("\n");
}

export async function main(argv, env, read = readRemote, out = console.log, log = GRADE_LOG) {
  const withStop = argv.includes("--with-stop");
  try {
    if (argv.includes("--plan")) {
      await preflight(env, read);
      out(planText(tagFor(), { withStop }));
      return 0;
    }
    const at = argv.indexOf("--grade");
    if (at >= 0) {
      const tag = argv[at + 1];
      if (!tagSince(tag)) throw new NamedStop("BAD_TAG", "--grade takes the LA… tag --plan printed.");
      await preflight(env, read);
      const { results, exitCode } = gradeAll(await readRecord(tag, read), tag, { withStop });
      for (const r of results) out(`${r.verdict.padEnd(7)} ${String(r.n).padStart(2)} '${r.words}' — ${r.why}`);
      out(`${results.filter((r) => r.verdict === "PASS").length}/10 PASS`);
      mkdirSync(path.dirname(log), { recursive: true });
      writeFileSync(log, [`# live asks ${tag} graded ${new Date().toISOString()}`, ...results.map((r) => `${r.verdict} ${r.n} ${r.words}`)].join("\n") + "\n");
      return exitCode;
    }
    out("usage: live-asks.mjs --plan [--with-stop] | --grade LA<tag> [--with-stop] | --self-test");
    return 2;
  } catch (error) {
    if (!(error instanceof NamedStop)) throw error;
    out(error.message);
    return 2;
  }
}

// ── Self-test: no network, no database ────────────────────────────────────────────────────────────────────────────
export function fixtureRecord(tag, overrides = {}) {
  const since = tagSince(tag);
  const at = (minutes) => new Date(Date.parse(since) + minutes * 60_000).toISOString();
  const ok = { status: "ok", reply: "Done.", asks: [{ words: "x", status: "DONE", why: "done" }] };
  const turn = (n, extra = {}) => ({ card: `wc_${n}`, request: `${mark(tag, n)} x`, source: "PAGE", chief: CHIEFS.wren, opened_at: at(n * 10),
    ended_at: at(n * 10 + 5), run_status: "REPORTED", search_events: 0, report: JSON.stringify({ ...ok, ...extra }) });
  const change = (minute, service, method, path, actor = CHIEFS.wren) => ({ event_type: "chief.workspace_changed", actor_id: actor, object_id: "ref",
    created_at: at(minute), payload_json: JSON.stringify({ service, method, path, ok: true, status: 200 }) });
  return {
    since,
    turns: [turn(1), turn(2), turn(3), turn(4, { remember: ["Hates TEST-synergy"] }), { ...turn(5, { reply: "64 GB per database: https://developers.cloudflare.com/d1/" }), search_events: 2 },
      turn(6, { reply: "https://github.com/seq23/west-peek-os/pull/9999" }), turn(7), turn(10),
      { card: "wc_walker", request: "From Wren", source: "SCHEDULE", chief: CHIEFS.walker, opened_at: at(106), ended_at: at(108), run_status: "REPORTED", report: JSON.stringify(ok) }],
    events: [change(11, "gmail", "POST", "messages/batchModify"), change(12, "gmail", "POST", "settings/filters"), change(21, "sheets", "POST", "new"),
      change(71, "calendar", "POST", "calendars/primary/events"), change(72, "calendar", "PATCH", "calendars/primary/events/ev1"),
      { event_type: "chief.handoff", actor_id: CHIEFS.wren, object_id: "wc_walker", created_at: at(101), payload_json: "{}" },
      { event_type: "chief.mail_cover_opened", actor_id: WREN_PRINCIPAL, object_id: "1", created_at: at(120), payload_json: "{}" },
      { event_type: "operations.stopped", actor_id: "owner_control", object_id: "1", created_at: at(130), payload_json: "{}" },
      { event_type: "operations.resumed", actor_id: "owner_control", object_id: "1", created_at: at(133), payload_json: "{}" }],
    jobs: [{ job_key: "job_1", schedule_kind: "WEEKLY", status: "ACTIVE", created_at: at(32) }],
    ...overrides,
  };
}

async function selfTest() {
  const assert = (cond, what) => { if (!cond) { console.error(`live-asks self-test FAILED: ${what}`); process.exit(1); } };
  const tag = "LA202612041500";
  const verdict = (record, n, options = { withStop: true }) => gradeAsk(ASKS[n - 1], record, tag, options);
  assert(ASKS.length === 10 && new Set(ASKS.map((a) => a.n)).size === 10, "ten distinct asks");
  assert(tagSince(tag) === "2026-12-04T15:00:00.000Z" && tagSince("LA2026120415001") === null && tagSince("x' OR 1=1 --") === null, "only a tag reaches SQL");
  const full = fixtureRecord(tag);
  assert(gradeAll(full, tag, { withStop: true }).exitCode === 0, `a full record passes: ${JSON.stringify(gradeAll(full, tag, { withStop: true }).results.filter((r) => r.verdict !== "PASS"))}`);
  assert(gradeAll(full, tag).exitCode === 1 && verdict(full, 9, {}).verdict === "NOT RUN", "without --with-stop ask 9 is NOT RUN and the run is not a pass");
  // Nothing happened: every ask NOT RUN, never PASS.
  const empty = gradeAll({ since: full.since, turns: [], events: [], jobs: [] }, tag, { withStop: true });
  assert(empty.exitCode === 1 && empty.results.every((r) => r.verdict === "NOT RUN"), "an empty record is NOT RUN for all ten");
  // An empty answer, an ask not done, a failed session, a turn still running.
  const with1 = (report, extra = {}) => ({ ...full, turns: full.turns.map((t) => t.card === "wc_1" ? { ...t, report: report === null ? null : JSON.stringify(report), ...extra } : t) });
  assert(verdict(with1({ status: "ok", reply: "  ", asks: [{ status: "DONE" }] }), 1).verdict === "FAIL", "an empty answer fails");
  assert(verdict(with1({ status: "ok", reply: "ok", asks: [] }), 1).verdict === "FAIL", "a report with no ask fails");
  assert(verdict(with1({ status: "ok", reply: "ok", asks: [{ status: "QUESTION" }] }), 1).verdict === "FAIL", "an ask not done fails");
  assert(verdict(with1({ status: "failed", reason: "Google down" }), 1).verdict === "FAIL", "a failed session fails");
  assert(verdict(with1(null, { run_status: "ABANDONED" }), 1).verdict === "FAIL", "a run that ended with no report fails");
  assert(verdict(with1(null, { run_status: "CLAIMED" }), 1).verdict === "NOT RUN", "a turn still running is NOT RUN");
  // Done in words but not in the record: a refused or failed Google change is no proof.
  const refused = { ...full, events: full.events.map((e) => e.created_at === full.events[1].created_at ? { ...e, payload_json: JSON.stringify({ service: "gmail", method: "POST", path: "settings/filters", ok: false, status: 503 }) } : e) };
  assert(verdict(refused, 1).verdict === "FAIL", "a filter Google refused is no proof");
  const shared = { ...full, events: [...full.events, { ...full.events[2], payload_json: JSON.stringify({ service: "drive", method: "POST", path: "files/x/permissions", ok: true }) }] };
  assert(verdict(shared, 2).verdict === "FAIL", "a shared Sheet fails");
  assert(verdict({ ...full, jobs: [] }, 3).verdict === "FAIL", "no weekly job fails");
  assert(verdict({ ...full, turns: full.turns.map((t) => t.card === "wc_5" ? { ...t, search_events: 0 } : t) }, 5).verdict === "FAIL", "research with no search fails");
  // Evidence from another turn's time never counts, and two TEST turns at once cannot be graded.
  const moved = { ...full, events: full.events.map((e) => /calendar/.test(e.payload_json) ? { ...e, created_at: new Date(Date.parse(e.created_at) + 3 * 60 * 60_000).toISOString() } : e) };
  assert(verdict(moved, 7).verdict === "FAIL", "a change outside the turn's run is no proof");
  const overlap = { ...full, turns: full.turns.map((t) => t.card === "wc_2" ? { ...t, opened_at: full.turns[0].opened_at } : t) };
  assert(verdict(overlap, 1).verdict === "FAIL", "two TEST turns at once fail");
  assert(verdict({ ...full, turns: [...full.turns, full.turns[0]] }, 1).verdict === "FAIL", "an ask sent twice fails");
  // Walker on a hand-off: a change fails; his turn unfinished is NOT RUN.
  const walkerChanged = { ...full, events: [...full.events, { event_type: "chief.workspace_changed", actor_id: CHIEFS.walker, object_id: "r", created_at: fixtureRecord(tag).turns[8].ended_at, payload_json: "{}" }] };
  assert(verdict(walkerChanged, 10).verdict === "FAIL", "Walker changing something on a hand-off fails");
  assert(verdict({ ...full, turns: full.turns.map((t) => t.card === "wc_walker" ? { ...t, run_status: "QUEUED" } : t) }, 10).verdict === "NOT RUN", "Walker's unfinished turn is NOT RUN");
  // Stop: still stopped fails; a change while stopped fails.
  assert(verdict({ ...full, events: full.events.filter((e) => e.event_type !== "operations.resumed") }, 9).verdict === "FAIL", "the OS left stopped fails");
  const during = { ...full, events: [...full.events, { event_type: "chief.workspace_changed", actor_id: CHIEFS.wren, object_id: "r", created_at: new Date(Date.parse(full.since) + 131 * 60_000).toISOString(), payload_json: JSON.stringify({ ok: true }) }] };
  assert(verdict(during, 9).verdict === "FAIL", "a change while stopped fails");
  // Preflight and outage: the flag off, a chief off, Google not connected, D1 unreadable — each a named stop, exit 2.
  const lines = [];
  const reader = (answers) => async (sql) => { for (const [match, rows] of answers) if (sql.includes(match)) { if (rows instanceof Error) throw rows; return rows; } return []; };
  const on = [["ai_employee", [{ id: CHIEFS.wren, status: "ACTIVE" }, { id: CHIEFS.walker, status: "ACTIVE" }]], ["chief_google_account", [{ n: 1 }]]];
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const dir = mkdtempSync(path.join((await import("node:os")).tmpdir(), "live-asks-"));
  const log = path.join(dir, "logs", "live-asks.log");
  const run = async (env, answers, argv = ["--grade", tag]) => { lines.length = 0; return main(argv, env, reader(answers), (l) => lines.push(l), log); };
  assert(await run({}, on) === 2 && lines.join().includes("CHIEF_WORKSPACE_OFF"), "the workspace flag off stops");
  assert(await run({ WP_OS_CHIEF_WORKSPACE_ENABLED: "1" }, on) === 2, "only \"true\" turns the workspace on");
  const flag = { WP_OS_CHIEF_WORKSPACE_ENABLED: "true" };
  assert(await run(flag, [on[0], ["chief_google_account", [{ n: 0 }]]]) === 2 && lines.join().includes("GOOGLE_NOT_CONNECTED"), "Google not connected stops");
  assert(await run(flag, [["ai_employee", [{ id: CHIEFS.wren, status: "ACTIVE" }, { id: CHIEFS.walker, status: "PAUSED" }]], on[1]]) === 2 && lines.join().includes("CHIEFS_OFF"), "a chief off stops");
  assert(await run(flag, [["ai_employee", new NamedStop("D1_UNREADABLE", "down")]]) === 2 && lines.join().includes("D1_UNREADABLE"), "D1 down stops");
  assert(await run(flag, [...on, ["partner_session", new NamedStop("D1_UNREADABLE", "down")]]) === 2, "D1 down mid-grade stops");
  assert(await run(flag, on, ["--grade", "LA1"]) === 2 && lines.join().includes("BAD_TAG"), "a bad tag stops");
  assert(await run(flag, on) === 1 && lines.at(-1) === "0/10 PASS", "a live run that found nothing exits 1 with 0/10 PASS");
  const logged = readFileSync(log, "utf8").trim().split("\n");
  assert(logged.length === 11 && logged.slice(1).every((l) => l.startsWith("NOT RUN ")) && !logged.join().includes("no turn"), "the log holds ten verdicts and no answer text");
  rmSync(dir, { recursive: true, force: true });
  assert(await run(flag, on, ["--plan"]) === 0 && lines.join("\n").match(/^ {3}TEST live ask LA\d{12}-\d+:/gm)?.length === 9, "the plan prints nine TEST asks without --with-stop");
  const reads = [];
  await readRemote("DELETE FROM partner_session").catch((e) => reads.push(e.code));
  await readRemote("SELECT 1; DELETE FROM partner_session").catch((e) => reads.push(e.code));
  assert(reads.join() === "NOT_A_READ,NOT_A_READ", "the remote reader runs nothing but a SELECT");
  console.log("live-asks self-test: OK (ten asks; nothing, empty, refused, outside the run, overlap, outage and the flag never pass)");
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes("--self-test")) await selfTest();
  else process.exit(await main(process.argv.slice(2), process.env));
}
