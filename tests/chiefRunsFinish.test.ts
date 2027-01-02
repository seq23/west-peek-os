// WREN AND WALKER RUNS KEEP THEIR FINISHED WORK (28 Nov 2026, her words: "we need to make sure noelles runs dont stop
// ---this is more important"; "does this happen to simone or walker /wren"; "ok go do it all"). Each ask is kept on
// the card as it finishes (save_ask), so a turn or token limit, a crashed seat or a bad result file loses nothing
// finished and only the open asks run again; a run that finishes nothing gets ONE retry, then one plain line on
// Sequoia's desk. Fixture words only; nothing from a brain, real mail or D1.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { reportRun } from "../src/worker/ai/subscriptionSeats";
import { partnerByName, PARTNERS } from "../src/shared/registry/partners";
import { askKey, MAX_CONTINUATIONS, MAX_SESSION_ASKS, MAX_SESSION_RUNS, OUR_WAIT_MAX, mergeAsks, redirectSession, runPartnerSessionCard } from "../src/worker/services/partnerSession";
import { centralDay, centralDayBounds } from "../src/shared/centralDay";
import { answerBlock, resurfaceStaleBlocks } from "../src/worker/services/blocks";
import { sweepOnce } from "../src/worker/services/workSweep";
import { chiefCloseCard } from "../src/worker/services/chiefCards";
import { doneEmailWithAsks } from "../src/worker/services/partnerUnderstood";
import { readPartnerSessionReport } from "../src/shared/work/localJobs";
import { run as runDuty } from "../scripts/duties/partner-session.mjs";
import { callChiefTool } from "../scripts/chiefs/workspace-client.mjs";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const owner = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;
const os = "https://fixture.example";
const device = "mac-fixture";
const FIVE = ["Tidy the inbox labels", "Move Tuesday's call to 3pm", "Draft the thank-you note", "Make the weekly Sheet", "File the receipts"];
let db: TestDb;
let env: Env;

function request(path: string, user: string, data?: unknown, useEnv: Env = env) {
  return handleRequest(new Request(os + path, {
    method: data === undefined ? "GET" : "POST",
    headers: { "x-wpos-dev-user": user, "content-type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  }), useEnv);
}

async function sweepCard(id: string) {
  return (await env.WP_OS_DB.prepare("SELECT id, title, kind, owner_id, state, COALESCE(work_attempts,0) AS work_attempts, firm_scope, requested_by_email FROM work_card WHERE id = ?1")
    .bind(id).first<{ id: string; title: string; kind: string; owner_id: string; state: string; work_attempts: number; firm_scope: string; requested_by_email: string | null }>())!;
}
const sweep = async (id: string) => runPartnerSessionCard(env, await sweepCard(id) as never);
async function runsOf(id: string) {
  return (await env.WP_OS_DB.prepare("SELECT id, status, job_json FROM subscription_seat_run WHERE work_card_id = ?1 ORDER BY created_at, rowid").bind(id)
    .all<{ id: string; status: string; job_json: string }>()).results ?? [];
}
async function sessionRow(id: string) {
  const row = await env.WP_OS_DB.prepare("SELECT report_json, run_count, current_run_id FROM partner_session WHERE work_card_id = ?1").bind(id)
    .first<{ report_json: string | null; run_count: number; current_run_id: string }>();
  return { ...row!, report: JSON.parse(row?.report_json ?? "{}") as { asks?: { words: string; status: string; why: string }[]; zero_runs?: number; reply?: string } };
}
async function deskNotices(id: string) {
  return (await env.WP_OS_DB.prepare("SELECT firm_user_id, title, severity FROM notification WHERE object_id = ?1 AND kind = 'EMPLOYEE_EXCEPTION'").bind(id)
    .all<{ firm_user_id: string; title: string; severity: string }>()).results ?? [];
}

/** A page message to Wren, parked by the sweep, and the Mac claiming that run. */
async function wrenTurn(words = FIVE.join("; ")) {
  const page = await request("/api/workforce/employees/aie_wren/messages", owner.email, { message: words });
  const { id } = await page.json() as { id: string };
  await sweep(id);
  return { id, runId: await claimLatest(id) };
}
async function claimLatest(id: string) {
  const latest = (await runsOf(id)).at(-1)!;
  expect(latest.status).toBe("QUEUED");
  await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3, attempt_count = 1 WHERE id = ?1")
    .bind(latest.id, device, new Date().toISOString()).run();
  return latest.id;
}
async function saveAsk(runId: string, args: Record<string, unknown>, useEnv: Env = env) {
  const response = await request("/api/subscription-seats/chief-tool", SUBSCRIPTION_CLAIMER_EMAIL, { run_id: runId, attempt_count: 1, device_id: device, tool: "save_ask", args }, useEnv);
  return { status: response.status, body: await response.json() as { ok: boolean; code?: string } };
}
const macReports = (runId: string, report: unknown) => reportRun(env, { runId, deviceId: device, outputText: JSON.stringify(report) });
const limitHit = { phase: "SESSION", status: "failed", reason: "The session reached its turn limit." };
/** This run is the last a session may have. */
const lastRun = (id: string) => env.WP_OS_DB.prepare("UPDATE partner_session SET run_count = ?2 WHERE work_card_id = ?1").bind(id, MAX_SESSION_RUNS).run();
/** The env with one SQL write failing as D1 fails: the statement prepares, and its run() rejects. */
const failing = (pattern: RegExp) => ({ ...env, WP_OS_DB: new Proxy(env.WP_OS_DB, { get(target, key) {
  const value = Reflect.get(target, key);
  if (key !== "prepare") return typeof value === "function" ? value.bind(target) : value;
  return (sql: string) => pattern.test(sql) ? { bind: () => ({ run: () => Promise.reject(new Error("D1 unavailable")) }) } : target.prepare(sql);
} }) } as Env);
const statuses = async (id: string) => (await sessionRow(id)).report.asks!.map((a) => `${a.status}:${a.words}`);
const earlierAsks = async (id: string) => (JSON.parse((await runsOf(id)).at(-1)!.job_json) as { earlier_asks: { words: string; status: string }[] }).earlier_asks;

beforeAll(async () => {
  db = await createTestDb();
  await db.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')").run();
});
beforeEach(() => { env = makeTestEnv(db.db); });
afterAll(async () => disposeTestDb(db));

it("a limit hit after 3 of 5 asks keeps the 3 and runs only the 2 again; the retry saves nothing twice and finishes all 5", async () => {
  const { id, runId } = await wrenTurn();
  for (const words of FIVE) expect((await saveAsk(runId, { words, status: "IN_PROGRESS" })).body.ok).toBe(true);
  for (const words of FIVE.slice(0, 3)) expect((await saveAsk(runId, { words, status: "DONE", why: `did: ${words}` })).body.ok).toBe(true);
  expect((await macReports(runId, limitHit)).accepted).toBe(true);

  const out = await sweep(id);
  expect(out).toMatchObject({ finished: false, blocked: false, progressed: true, held: true });
  // Kept work is progress, not a run that finished nothing: no retry is spent on it.
  expect(out.detail).toBe("Queued to continue the open requests.");
  expect((await sessionRow(id)).report.zero_runs).toBeUndefined();
  const kept = (await sessionRow(id)).report.asks!;
  expect(kept.map((a) => a.status)).toEqual(["DONE", "DONE", "DONE", "IN_PROGRESS", "IN_PROGRESS"]);
  // The next run is told exactly what is done and what is still open.
  expect((await earlierAsks(id)).map((a) => `${a.status}:${a.words}`)).toEqual([...FIVE.slice(0, 3).map((w) => `DONE:${w}`), ...FIVE.slice(3).map((w) => `IN_PROGRESS:${w}`)]);

  // The retry: the same words saved again (another case, a full stop) replace their line, never a second copy.
  const second = await claimLatest(id);
  expect((await saveAsk(second, { words: "make the weekly sheet.", status: "DONE", why: "made it" })).body.ok).toBe(true);
  expect((await saveAsk(second, { words: FIVE[4]!, status: "DONE", why: "filed" })).body.ok).toBe(true);
  // Its result file names only the two it worked on: the three already done are kept, not dropped.
  expect((await macReports(second, { phase: "SESSION", status: "ok", reply: "All five are done.",
    asks: FIVE.slice(3).map((words) => ({ words, status: "DONE", why: "done" })) })).accepted).toBe(true);
  const done = await sweep(id);
  expect(done.finished).toBe(true);
  const final = (await sessionRow(id)).report.asks!;
  expect(final).toHaveLength(5);
  expect(final.every((a) => a.status === "DONE")).toBe(true);
  expect((await sweepCard(id)).state).toBe("DONE");
  expect(await deskNotices(id)).toEqual([]);
});

it("a limit hit on the FIRST ask (all five listed, none done) is progress: every ask runs again, no zero count", async () => {
  const { id, runId } = await wrenTurn();
  for (const words of FIVE) await saveAsk(runId, { words, status: "IN_PROGRESS" });
  await macReports(runId, limitHit);
  expect(await sweep(id)).toMatchObject({ progressed: true, held: true });
  expect((await earlierAsks(id)).map((a) => a.status)).toEqual(Array(5).fill("IN_PROGRESS"));
  expect((await sessionRow(id)).report.zero_runs).toBeUndefined();
});

it("a limit hit on the LAST ask keeps four and retries one; a crash with every ask saved DONE and no result file still finishes", async () => {
  const { id, runId } = await wrenTurn();
  for (const words of FIVE) await saveAsk(runId, { words, status: "IN_PROGRESS" });
  for (const words of FIVE.slice(0, 4)) await saveAsk(runId, { words, status: "DONE", why: "done" });
  await macReports(runId, { phase: "SESSION", status: "failed", reason: "The session reached its token limit." });
  await sweep(id);
  expect((await earlierAsks(id)).filter((a) => a.status === "IN_PROGRESS").map((a) => a.words)).toEqual([FIVE[4]]);

  const crashed = await wrenTurn("Two things: label the receipts; book the room");
  await saveAsk(crashed.runId, { words: "label the receipts", status: "DONE", why: "labelled 12" });
  await saveAsk(crashed.runId, { words: "book the room", status: "DONE", why: "booked" });
  // The seat died before its result file: the Mac reports an error, not a report.
  await reportRun(env, { runId: crashed.runId, deviceId: device, error: "the session wrote no result file" });
  const out = await sweep(crashed.id);
  expect(out.finished).toBe(true);
  expect((await sweepCard(crashed.id)).state).toBe("DONE");
});

it("a run that finishes nothing is retried ONCE; the second zero puts one plain line on Sequoia's desk naming the cause and stops", async () => {
  const { id, runId } = await wrenTurn();
  await reportRun(env, { runId, deviceId: device, error: "the session wrote no result file" });
  const first = await sweep(id);
  expect(first).toMatchObject({ progressed: true, held: true, blocked: false });
  expect(first.detail).toMatch(/Retrying once/);
  expect(await runsOf(id)).toHaveLength(2);
  expect((await sessionRow(id)).report.zero_runs).toBe(1);
  expect(await deskNotices(id)).toEqual([]);

  const second = await claimLatest(id);
  await macReports(second, limitHit);
  const out = await sweep(id);
  expect(out).toMatchObject({ finished: false, blocked: true, progressed: false });
  // No third run: a retry is bounded, never a loop.
  expect(await runsOf(id)).toHaveLength(2);
  const notes = await deskNotices(id);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatchObject({ firm_user_id: owner.firmUserId, severity: "WARNING" });
  expect(notes[0]!.title).toMatch(/^Wren stopped on ".*" with nothing finished, after one retry: The session reached its turn limit\.$/);
  // The same report read again adds nothing: the run is already applied, and the notice is keyed to it.
  await sweep(id);
  expect(await deskNotices(id)).toHaveLength(1);
});

it("her new words start a fresh count: after one zero retry, a correction resets it, so the next zero is retried again", async () => {
  const { id, runId } = await wrenTurn("Tidy the inbox labels");
  await reportRun(env, { runId, deviceId: device, error: "the session wrote no result file" });
  await sweep(id);
  expect((await sessionRow(id)).report.zero_runs).toBe(1);
  expect((await redirectSession(env, id, "Also archive the newsletters", owner.email))?.runId).toBeTruthy();
  expect((await sessionRow(id)).report.zero_runs).toBeUndefined();
});

it("all asks failing (an ok report, every ask NOT_DONE) is a zero run too: one retry, then the desk line with the asks' reasons", async () => {
  const { id, runId } = await wrenTurn("Renew the parking pass");
  const allFailed = { phase: "SESSION", status: "ok", asks: [{ words: "Renew the parking pass", status: "NOT_DONE", why: "the parking site is not on my list" }] };
  await macReports(runId, allFailed);
  expect((await sweep(id)).detail).toMatch(/Retrying once/);
  await macReports(await claimLatest(id), allFailed);
  expect(await sweep(id)).toMatchObject({ blocked: true });
  expect((await deskNotices(id))[0]!.title).toMatch(/the parking site is not on my list/);
  expect((await sessionRow(id)).report.asks!.map((a) => a.status)).toEqual(["NOT_DONE"]);
});

it("a dated deferral in the reply opens its ONE card when the session finished no ask and the card ends BLOCKED", async () => {
  const { id, runId } = await wrenTurn("Write the brief on widgets");
  const reply = "I could not finish this today.\nDeferred to 2027-01-05: brief on widgets";
  const nothingDone = { phase: "SESSION", status: "ok", reply, asks: [{ words: "Write the brief on widgets", status: "NOT_DONE", why: "the widget figures are not out yet" }] };
  const deferred = async () => (await env.WP_OS_DB.prepare("SELECT id, title, state, owner_id, requested_by_email, lease_until FROM work_card WHERE assigned_from_card_id = ?1").bind(id)
    .all<{ id: string; title: string; state: string; owner_id: string; requested_by_email: string | null; lease_until: string }>()).results ?? [];
  /** The real sweep, with only this card free to claim. */
  const tick = async () => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = CASE WHEN id = ?1 THEN NULL ELSE '2099-01-01T00:00:00.000Z' END WHERE assigned_from_card_id IS NULL").bind(id).run();
    const swept = await sweepOnce(env, new Date(), {}, { housekeeping: false });
    expect(swept.card?.id).toBe(id);
    return swept.outcome;
  };
  await macReports(runId, nothingDone);
  expect(await tick()).toBe("PROGRESSED");
  expect(await deferred(), "the one retry may still do the work").toEqual([]);
  await macReports(await claimLatest(id), nothingDone);
  expect(await tick()).toBe("BLOCKED");
  const made = await deferred();
  expect(made).toHaveLength(1);
  // Hers, for the same chief, asleep until its date. A page message names no requester on its card, so the session's is used.
  expect(made[0]).toMatchObject({ owner_id: "aie_wren", requested_by_email: owner.email, lease_until: "2027-01-05T14:00:00.000Z" });
  expect(made[0]!.title).toContain("brief on widgets (deferred to 2027-01-05)");

  // On its date it is work for the chief's session, not a card that stops for want of a requester.
  expect(await sweep(made[0]!.id)).toMatchObject({ blocked: false, held: true, detail: "The session is queued for the Mac." });

  // Blocked a second time with the same line: never a second card.
  await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN', waiting_until = NULL WHERE id = ?1").bind(id).run();
  await env.WP_OS_DB.prepare("UPDATE partner_session SET applied_run_id = NULL WHERE work_card_id = ?1").bind(id).run();
  expect(await tick()).toBe("BLOCKED");
  expect(await deferred()).toHaveLength(1);
});

/** What the action log holds after a tool refused this run (agentActions.ts writes the same two rows). */
async function toolRefused(runId: string, tool: string, code: string, at = new Date().toISOString()) {
  const call = crypto.randomUUID();
  for (const [phase, outcome, outcomeCode] of [["DECIDED", "PENDING", null], ["FINISHED", "REFUSED", code]] as const) {
    await env.WP_OS_DB.prepare(`INSERT INTO agent_action_log (id, call_id, phase, agent_id, run_id, tool, kind, decision, reason, outcome, outcome_code, central_day, created_at)
      VALUES (?1, ?2, ?3, 'aie_wren', ?4, ?5, 'internal', 'ALLOW', 'ALLOWED', ?6, ?7, ?8, ?9)`)
      .bind(`aal_${crypto.randomUUID()}`, call, phase, runId, tool, outcome, outcomeCode, centralDay(new Date(at)), at).run();
  }
}
const notDone = (...asks: [string, string][]) => ({ phase: "SESSION", status: "ok", asks: asks.map(([words, why]) => ({ words, status: "NOT_DONE", why })) });
const BRIEFING_LINE = "That is 2 briefings today, which is the most I write in a day. Ask again tomorrow.";

/** Two real briefings on today's record, so the real tool refuses and the real action log says why. */
async function briefingLimitHit(runId: string) {
  for (const n of [1, 2]) await env.WP_OS_DB.prepare(`INSERT INTO briefing_request (id, firm_scope, firm_user_id, chief_id, kind, window_start, window_end, status, headline, body_md, deadline_at, central_day, created_at)
      VALUES (?1, 'west-peek', ?2, 'aie_wren', 'weekly', '2026-01-01', '2026-01-08', 'READY', 'h', 'b', ?3, ?4, ?3)`)
    .bind(`brf_limit_${runId}_${n}`, owner.firmUserId, new Date().toISOString(), centralDay()).run();
  const tool = await request("/api/subscription-seats/chief-tool", SUBSCRIPTION_CLAIMER_EMAIL,
    { run_id: runId, attempt_count: 1, device_id: device, tool: "briefing", args: { kind: "weekly" } });
  expect(await tool.json()).toMatchObject({ ok: false, code: "DAILY_LIMIT" });
}
const cardRow = (id: string) => env.WP_OS_DB.prepare("SELECT state, block_reason, block_nag_at, waiting_until FROM work_card WHERE id = ?1").bind(id)
  .first<{ state: string; block_reason: string | null; block_nag_at: string | null; waiting_until: string | null }>();
const PARTNER_DESKS = [...new Set(PARTNERS.map((p) => p.firmUserId))].sort();

it("a daily limit blocks on the FIRST try: both partners are told at once, the card is not nagged, and nothing runs again, even after midnight", async () => {
  const { id, runId } = await wrenTurn("Brief me on emerging managers");
  await briefingLimitHit(runId);
  await macReports(runId, notDone(["Brief me on emerging managers", BRIEFING_LINE]));
  const before = await sessionRow(id);

  const out = await sweep(id);
  expect(out).toMatchObject({ finished: false, blocked: true, progressed: false });
  expect(out.detail).not.toMatch(/Retrying once/);
  expect(await cardRow(id)).toMatchObject({ state: "BLOCKED", block_reason: "daily_limit_reached", waiting_until: null });
  // Told that day: an in-app notice on BOTH partners' desks that names the limit and says to ask tomorrow, with nothing to decide.
  const notes = await deskNotices(id);
  expect(notes.map((n) => n.firm_user_id).sort()).toEqual(PARTNER_DESKS);
  for (const n of notes) expect(n.title).toMatch(/daily limit on briefings is used up\. Ask again tomorrow\./);
  // Nothing rings again: the 0255 trigger gives every BLOCKED card a nag clock, so the resurface sweep must skip this reason.
  await env.WP_OS_DB.prepare("UPDATE work_card SET block_nag_at = NULL WHERE id <> ?1").bind(id).run();
  expect((await resurfaceStaleBlocks(env, new Date(Date.now() + 10 * 86_400_000))).map((r) => r.id)).not.toContain(id);
  expect(await deskNotices(id)).toHaveLength(PARTNER_DESKS.length);
  // Not a zero run, no spent allowance, and no second run (a retry would re-run the briefing the limit refused).
  const after = await sessionRow(id);
  expect(after.run_count).toBe(before.run_count);
  expect(after.report.zero_runs).toBeUndefined();
  expect(await runsOf(id)).toHaveLength(1);
  // Past Central midnight: still no run is queued, so no briefing arrives that he was not told about.
  const { end } = centralDayBounds(centralDay());
  await runPartnerSessionCard(env, await sweepCard(id) as never, new Date(Date.parse(end) + 1000));
  expect((await runsOf(id)).map((r) => r.status)).toEqual(["REPORTED"]);
  expect((await sessionRow(id)).run_count).toBe(before.run_count);
});

it("the outside-email limit blocks the same way and names outside email", async () => {
  const { id, runId } = await wrenTurn("Write to the venue");
  await toolRefused(runId, "correspondence", "CORRESPONDENCE_DAILY_LIMIT");
  await macReports(runId, notDone(["Write to the venue", "the daily limit for outside email is used up"]));
  expect(await sweep(id)).toMatchObject({ blocked: true, finished: false });
  expect(await cardRow(id)).toMatchObject({ state: "BLOCKED", block_reason: "daily_limit_reached" });
  expect((await deskNotices(id))[0]!.title).toMatch(/daily limit on outside email is used up\. Ask again tomorrow\./);
  expect(await runsOf(id)).toHaveLength(1);
});

it("the email to the partner who asked names the limit, says to ask again tomorrow, and asks nothing of him", async () => {
  const live = makeTestEnv(db.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  const sent: Array<{ to: string; subject: string; text: string }> = [];
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
  try {
    const { id, runId } = await wrenTurn("Brief me on emerging managers");
    // The ask came by email, so the sweep's own announcement is the notice (stopOnDailyLimit adds none).
    await env.WP_OS_DB.prepare("UPDATE partner_session SET source = 'EMAIL' WHERE work_card_id = ?1").bind(id).run();
    await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = ?2 WHERE id = ?1").bind(id, owner.email).run();
    await briefingLimitHit(runId);
    await macReports(runId, notDone(["Brief me on emerging managers", BRIEFING_LINE]));
    const out = await runPartnerSessionCard(live, await sweepCard(id) as never);
    expect(out).toMatchObject({ blocked: true, finished: false });
    expect(await deskNotices(id)).toEqual([]);
    const card = await cardRow(id);
    expect(card).toMatchObject({ state: "BLOCKED", block_reason: "daily_limit_reached" });
    const { announceOutcome } = await import("../src/worker/services/workSweep");
    await announceOutcome(live, await sweepCard(id) as never, "BLOCKED", out.detail);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(owner.email);
    expect(sent[0]!.subject).toMatch(/waiting for tomorrow/i);
    expect(sent[0]!.subject).not.toMatch(/a question|stuck|ACTION REQUIRED/i);
    expect(sent[0]!.text).toMatch(/limit on briefings is used up/i);
    expect(sent[0]!.text).toMatch(/ask (me )?again tomorrow/i);
    expect(sent[0]!.text).toMatch(/nothing (for you )?to decide/i);
    expect(sent[0]!.text).not.toMatch(/ACTION REQUIRED|NOT LIVE UNTIL YOU REPLY|Reply to this email with your answer|Say whether to try again|drop it/i);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("only a proven limit stops the card: another ask that failed for its own reason, the chief's word with no refusal on record, or a log that cannot be read is retried as before", async () => {
  const mixed = await wrenTurn("Brief me; renew the parking pass");
  await toolRefused(mixed.runId, "briefing", "DAILY_LIMIT");
  await macReports(mixed.runId, notDone(["Brief me", BRIEFING_LINE], ["Renew the parking pass", "the site did not load"]));
  expect((await sweep(mixed.id)).detail).toMatch(/Retrying once/);
  const unproven = await wrenTurn("Renew the parking pass");
  await macReports(unproven.runId, notDone(["Renew the parking pass", "I think there is a daily limit"]));
  expect((await sweep(unproven.id)).detail).toMatch(/Retrying once/);
  expect((await cardRow(unproven.id))?.block_reason).not.toBe("daily_limit_reached");
  // One ask that failed for its own reason, with a limit refusal from something tried on the side.
  const side = await wrenTurn("Renew the parking permit");
  await toolRefused(side.runId, "briefing", "DAILY_LIMIT");
  await macReports(side.runId, notDone(["Renew the parking permit", "the site did not load"]));
  expect((await sweep(side.id)).detail).toMatch(/Retrying once/);
  expect((await cardRow(side.id))?.block_reason).not.toBe("daily_limit_reached");
  const outage = await wrenTurn("Brief me on funds");
  await toolRefused(outage.runId, "briefing", "DAILY_LIMIT");
  await macReports(outage.runId, notDone(["Brief me on funds", BRIEFING_LINE]));
  const unreadable = { ...env, WP_OS_DB: new Proxy(env.WP_OS_DB, { get(target, key) {
    const value = Reflect.get(target, key);
    if (key !== "prepare") return typeof value === "function" ? value.bind(target) : value;
    return (sql: string) => { if (/FROM agent_action_log/.test(sql)) throw new Error("D1 unavailable"); return target.prepare(sql); };
  } }) } as Env;
  expect((await runPartnerSessionCard(unreadable, await sweepCard(outage.id) as never)).detail).toMatch(/Retrying once/);
  expect((await cardRow(outage.id))?.block_reason).not.toBe("daily_limit_reached");
});

it("two asks that both met the limit stop on the first try; a card with an earlier finished ask is still not done: it stops on the limit and holds nothing", async () => {
  const both = await wrenTurn("Brief me twice");
  await toolRefused(both.runId, "briefing", "DAILY_LIMIT");
  await macReports(both.runId, notDone(["Brief me on funds", BRIEFING_LINE], ["Brief me on brands", BRIEFING_LINE]));
  expect(await sweep(both.id)).toMatchObject({ blocked: true, finished: false });
  expect((await cardRow(both.id))?.block_reason).toBe("daily_limit_reached");

  const part = await wrenTurn("Tidy the labels; brief me");
  expect((await saveAsk(part.runId, { words: "Tidy the labels", status: "DONE", why: "done" })).body.ok).toBe(true);
  await toolRefused(part.runId, "briefing", "DAILY_LIMIT");
  await macReports(part.runId, notDone(["Brief me", BRIEFING_LINE]));
  const out = await sweep(part.id);
  expect(out).toMatchObject({ finished: false, blocked: true });
  expect((await sweepCard(part.id)).state).toBe("BLOCKED");
  expect((await cardRow(part.id))?.block_reason).toBe("daily_limit_reached");
  expect(await runsOf(part.id)).toHaveLength(1);
});

it("outage: a save the store cannot write is 'not saved', never kept; with nothing saved the run is a zero run, never done", async () => {
  const { id, runId } = await wrenTurn("Tidy the inbox labels");
  const down = { ...env, WP_OS_DB: new Proxy(env.WP_OS_DB, { get(target, key) {
    const value = Reflect.get(target, key);
    if (key !== "prepare") return typeof value === "function" ? value.bind(target) : value;
    return (sql: string) => { if (/SET report_json/.test(sql)) throw new Error("D1 unavailable"); return target.prepare(sql); };
  } }) } as Env;
  const refused = await saveAsk(runId, { words: "Tidy the inbox labels", status: "DONE", why: "done" }, down);
  expect(refused.body).toEqual({ ok: false, code: "NOT_SAVED" });
  expect((await sessionRow(id)).report.asks ?? []).toEqual([]);
  await macReports(runId, limitHit);
  const out = await sweep(id);
  expect(out.finished).toBe(false);
  expect(out.detail).toMatch(/Retrying once/);
});

it("abuse: a stale or forged run, an unknown status or a one-option question is refused and saves nothing", async () => {
  const { id, runId } = await wrenTurn("Tidy the inbox labels");
  expect((await saveAsk(runId, { words: "Tidy", status: "QUESTION", why: "which?", options: ["one"] })).body).toEqual({ ok: false, code: "QUESTION_NEEDS_TWO_OPTIONS" });
  expect((await saveAsk(runId, { words: "Tidy", status: "SHIPPED" })).status).toBe(400);
  expect((await saveAsk("ssr_forged", { words: "Tidy", status: "DONE" })).body.code).toBe("CHIEF_LEASE_ENDED");
  await macReports(runId, limitHit);
  // The run ended: its lease is gone, so a late save is refused.
  expect((await saveAsk(runId, { words: "Tidy", status: "DONE" })).body.code).toBe("CHIEF_LEASE_ENDED");
  expect((await sessionRow(id)).report.asks ?? []).toEqual([]);
});

it("an ask's identity is his words, case, spacing and closing stop aside; a newer line replaces it where it stands", () => {
  expect(askKey("  Make the  weekly Sheet. ")).toBe(askKey("make the weekly sheet"));
  expect(askKey("Make the weekly Sheet")).not.toBe(askKey("Make the monthly Sheet"));
  const merged = mergeAsks([{ words: "A", status: "DONE", why: "", options: [] }, { words: "B", status: "IN_PROGRESS", why: "", options: [] }],
    [{ words: "b.", status: "DONE", why: "x", options: [] }, { words: "C", status: "NOT_DONE", why: "y", options: [] }]);
  expect(merged.map((a) => `${a.words}:${a.status}`)).toEqual(["A:DONE", "b.:DONE", "C:NOT_DONE"]);
});

it("on the Mac: a seat that stops after saving asks ends the run for the Worker to continue; the fallback seat never starts it over", async () => {
  const jobDir = await mkdtemp(join(tmpdir(), "chief-part-way-"));
  const job = { phase: "SESSION", employee: { name: "Walker" }, card: { id: "wc_fixture" }, attachments: [] };
  const calls: string[] = [];
  const workspace = async (tool: string) => {
    calls.push(tool);
    return tool === "browser_sites" ? { ok: true, sites: [], may_change: true } : { ok: true, asks: 1 };
  };
  let codexStarted = false;
  try {
    const result = await runDuty(job, { jobDir, workspace }, {
      codexUsable: () => ({ ok: true }),
      runClaude: async ({ socket }: { socket?: string }) => {
        if (!socket) throw new Error("The fixture did not start the broker");
        expect((await callChiefTool(socket, "save_ask", { words: "Tidy the inbox labels", status: "DONE", why: "done" })).ok).toBe(true);
        return { code: 1, out: "", err: "crashed" };
      },
      runCodex: async ({ resultPath }: { resultPath: string }) => {
        codexStarted = true;
        await writeFile(resultPath, JSON.stringify({ status: "ok", asks: [{ words: "Tidy the inbox labels", status: "DONE", why: "redone" }] }));
        return { code: 0, out: "", err: "" };
      },
    });
    expect(result).toMatchObject({ status: "failed", reason: expect.stringContaining("stopped part way") });
    expect(codexStarted).toBe(false);
    expect(calls).toContain("save_ask");
  } finally {
    await rm(jobDir, { recursive: true, force: true });
  }
});

it("on the Mac: Wren's session carries NOT TAILING and her tell_partner goes to the developer once; Walker's turn carries neither", async () => {
  const jobDir = await mkdtemp(join(tmpdir(), "chief-tail-"));
  const watchDir = join(jobDir, "scooter-watch");
  await mkdir(join(watchDir, "state"), { recursive: true });
  await writeFile(join(watchDir, "state", "report.log"), "2026-12-25T07:00:01Z NAMED STOP [TAIL_NO_PAID_LANE] events re-queued; out: claude CLAUDE_LIMIT\n");
  const developer = partnerByName("Sequoia")!.email;
  const run = async (name: string, dir: string) => {
    const answers: Record<string, unknown>[] = [];
    let prompt = "";
    await mkdir(join(jobDir, dir), { recursive: true });
    await runDuty({ phase: "SESSION", employee: { name }, card: { id: "wc_fixture" }, attachments: [] }, {
      jobDir: join(jobDir, dir),
      workspace: async (tool: string) => tool === "browser_sites" ? { ok: true, sites: [], may_change: true } : { ok: true, to: [developer] },
    }, {
      scooterWatchDir: watchDir,
      codexUsable: () => ({ ok: false, why: "fixture" }),
      runClaude: async (o: { socket?: string; prompt: string }) => {
        prompt = o.prompt;
        const message = { to: [developer], what: "The tail is not tailing: TAIL_NO_PAID_LANE", summary: "Lanes are out.", points: [] };
        // A failed session is started again; only its first try calls the tool here.
        for (let i = answers.length; i < 2; i++) answers.push(await callChiefTool(o.socket!, "tell_partner", message));
        return { code: 1, out: "", err: "fixture" };
      },
    });
    return { prompt, answers };
  };
  try {
    const walker = await run("Walker", "walker");
    expect(walker.prompt).not.toContain("NOT TAILING");
    expect(walker.answers.map((a) => a.ok)).toEqual([true, true]);
    const wren = await run("Wren", "wren");
    expect(wren.prompt).toContain("never report the tail as fine then");
    expect(wren.prompt).toContain("NOT TAILING: TAIL_NO_PAID_LANE since 2026-12-25T07:00:01Z. Lanes out: claude CLAUDE_LIMIT.");
    expect(wren.answers.map((a) => a.code ?? "sent")).toEqual(["sent", "ALREADY_TOLD"]);
  } finally {
    await rm(jobDir, { recursive: true, force: true });
  }
});

// ---- Review follow-ups of #636 (28 Nov 2026, "ok go do it all"): the card's own bookkeeping says only what is true.

const STOPPED = "Stopped before this was finished: it ran as many times as a session may.";

it("the last run a session may have: unfinished asks go into a new continuation, the finished ones are not redone, the card stays open", async () => {
  const { id, runId } = await wrenTurn();
  for (const words of FIVE) await saveAsk(runId, { words, status: "IN_PROGRESS" });
  for (const words of FIVE.slice(0, 3)) await saveAsk(runId, { words, status: "DONE", why: `did: ${words}` });
  await lastRun(id);
  await macReports(runId, limitHit);
  expect(await sweep(id)).toMatchObject({ finished: false, blocked: false, held: true });
  expect((await sweepCard(id)).state).not.toBe("DONE");
  const asks = (await sessionRow(id)).report.asks!;
  expect(asks.map((a) => a.status)).toEqual(["DONE", "DONE", "DONE", "IN_PROGRESS", "IN_PROGRESS"]);
  expect(asks.slice(0, 3).map((a) => a.why)).toEqual(FIVE.slice(0, 3).map((w) => `did: ${w}`));
  expect(asks.slice(3).every((a) => a.why === STOPPED)).toBe(true);
  expect(await runsOf(id)).toHaveLength(2);
  expect((await earlierAsks(id)).filter((a) => a.status !== "DONE").map((a) => a.words)).toEqual(FIVE.slice(3));
});

it("the last run with ONE ask still in progress in an ok result file: a continuation carries that one, and the card finishes only when it is done", async () => {
  const { id, runId } = await wrenTurn("Tidy the inbox labels; File the receipts");
  await lastRun(id);
  await macReports(runId, { phase: "SESSION", status: "ok", reply: "Labels are tidy; the receipts are next.",
    asks: [{ words: "Tidy the inbox labels", status: "DONE", why: "tidied" }, { words: "File the receipts", status: "IN_PROGRESS", why: "half filed" }] });
  expect(await sweep(id)).toMatchObject({ finished: false, blocked: false, held: true });
  expect(await statuses(id)).toEqual(["DONE:Tidy the inbox labels", "IN_PROGRESS:File the receipts"]);
  const next = await claimLatest(id);
  await macReports(next, { phase: "SESSION", status: "ok", reply: "Filed.", asks: [{ words: "File the receipts", status: "DONE", why: "filed" }] });
  expect((await sweep(id)).finished).toBe(true);
  expect((await sweepCard(id)).state).toBe("DONE");
  expect(await statuses(id)).toEqual(["DONE:Tidy the inbox labels", "DONE:File the receipts"]);
});

it("the last run with NO ask in progress finishes as it always did; with EVERY ask in progress the card stops, never done", async () => {
  const { id, runId } = await wrenTurn("Tidy the inbox labels");
  await lastRun(id);
  await macReports(runId, { phase: "SESSION", status: "ok", reply: "Done.", asks: [{ words: "Tidy the inbox labels", status: "DONE", why: "tidied" }] });
  expect((await sweep(id)).finished).toBe(true);
  expect((await sessionRow(id)).report.reply).toBe("Done.");

  const all = await wrenTurn();
  for (const words of FIVE) await saveAsk(all.runId, { words, status: "IN_PROGRESS" });
  await lastRun(all.id);
  await macReports(all.runId, limitHit);
  const out = await sweep(all.id);
  expect(out).toMatchObject({ finished: false, blocked: true });
  expect((await sweepCard(all.id)).state).not.toBe("DONE");
  expect((await sessionRow(all.id)).report.asks!.every((a) => a.status === "NOT_DONE" && a.why === STOPPED)).toBe(true);
});

it("cut off by the run cap with nothing done, the card says the run limit and what is left; a NOT_DONE report before the cap does not", async () => {
  const cut = await wrenTurn("Water the fixture ferns; Count the fixture chairs");
  await lastRun(cut.id);
  await macReports(cut.runId, { phase: "SESSION", status: "ok", reply: "Still going.",
    asks: [{ words: "Water the fixture ferns", status: "NOT_DONE", why: "no watering can" }, { words: "Count the fixture chairs", status: "IN_PROGRESS", why: "half counted" }] });
  const out = await sweep(cut.id);
  expect(out).toMatchObject({ finished: false, blocked: true });
  expect(out.detail).toContain("stopped at the run limit");
  expect(out.detail).toContain("Left undone: Water the fixture ferns; Count the fixture chairs");
  const card = await env.WP_OS_DB.prepare("SELECT state, block_reason, next_action FROM work_card WHERE id = ?1")
    .bind(cut.id).first();
  expect(card).toMatchObject({
    state: "BLOCKED", block_reason: "stopped_part_way", next_action: expect.stringContaining("stopped at the run limit"),
  });

  // The control: a NOT_DONE report before the cap is not called a run-limit stop.
  const early = await wrenTurn("Count the fixture chairs");
  await macReports(early.runId, { phase: "SESSION", status: "ok", reply: "Nothing yet.",
    asks: [{ words: "Count the fixture chairs", status: "NOT_DONE", why: "the room is locked" }] });
  expect((await sweep(early.id)).detail).not.toContain("run limit");
});

it("outage at the last run: the store cannot write the stopped asks, so the card is NOT done; the next sweep carries the open ask into a new run", async () => {
  const { id, runId } = await wrenTurn("Tidy the inbox labels; File the receipts");
  await saveAsk(runId, { words: "Tidy the inbox labels", status: "DONE", why: "tidied" });
  await saveAsk(runId, { words: "File the receipts", status: "IN_PROGRESS" });
  await lastRun(id);
  await macReports(runId, limitHit);
  const down = failing(/^UPDATE partner_session SET report_json = \?2/);
  await expect(runPartnerSessionCard(down, await sweepCard(id) as never)).rejects.toThrow(/D1 unavailable/);
  expect((await sweepCard(id)).state).not.toBe("DONE");
  expect(await sweep(id)).toMatchObject({ finished: false, held: true });
  expect((await sweepCard(id)).state).not.toBe("DONE");
  expect(await statuses(id)).toEqual(["DONE:Tidy the inbox labels", "IN_PROGRESS:File the receipts"]);
});

it(`the ask bound: exactly ${MAX_SESSION_ASKS} are kept, the next new one is refused as TOO_MANY_ASKS, a kept one may still be saved again`, async () => {
  const many = Array.from({ length: MAX_SESSION_ASKS + 1 }, (_, i) => `Label thread ${i + 1}`);
  const { id, runId } = await wrenTurn(many.join("; "));
  for (const words of many.slice(0, MAX_SESSION_ASKS)) expect((await saveAsk(runId, { words, status: "IN_PROGRESS" })).body.ok).toBe(true);
  const refused = await saveAsk(runId, { words: many.at(-1)!, status: "IN_PROGRESS" });
  expect(refused).toEqual({ status: 409, body: { ok: false, code: "TOO_MANY_ASKS" } });
  expect((await sessionRow(id)).report.asks).toHaveLength(MAX_SESSION_ASKS);
  // At the bound, finishing an ask already kept is a re-save, never refused.
  expect((await saveAsk(runId, { words: many[0]!, status: "DONE", why: "labelled" })).body).toEqual({ ok: true, asks: MAX_SESSION_ASKS });
  // A record already past the bound (earlier runs' done asks merged with a full result file) still takes a re-save.
  const before = (await sessionRow(id)).report_json!;
  const over = JSON.parse(before) as { asks: unknown[] };
  await env.WP_OS_DB.prepare("UPDATE partner_session SET report_json = ?2 WHERE work_card_id = ?1")
    .bind(id, JSON.stringify({ ...over, asks: [...over.asks, { words: "Kept from an earlier run", status: "DONE", why: "done", options: [] }] })).run();
  expect((await saveAsk(runId, { words: many[1]!, status: "DONE", why: "labelled" })).body).toEqual({ ok: true, asks: MAX_SESSION_ASKS + 1 });
  expect((await saveAsk(runId, { words: "A brand new ask", status: "DONE" })).body.code).toBe("TOO_MANY_ASKS");
  await env.WP_OS_DB.prepare("UPDATE partner_session SET report_json = ?2 WHERE work_card_id = ?1").bind(id, before).run();
  // The result file lists all 41: the 41st is counted and he is told, never silently dropped.
  await macReports(runId, { phase: "SESSION", status: "ok", reply: "Labelled forty threads.", asks: many.map((words) => ({ words, status: "DONE", why: "labelled" })) });
  expect((await sweep(id)).finished).toBe(true);
  const row = await sessionRow(id);
  expect(row.report.asks).toHaveLength(MAX_SESSION_ASKS);
  expect(row.report.reply).toBe(`Labelled forty threads.\n\n1 more ask was not started: one session takes at most ${MAX_SESSION_ASKS}. Send it again and it runs next.`);
});

it("the result-file reader: 40 asks have nothing left over; 41 and 45 count the ones past the bound", () => {
  const file = (n: number) => JSON.stringify({ phase: "SESSION", status: "ok", asks: Array.from({ length: n }, (_, i) => ({ words: `ask ${i}`, status: "DONE" })) });
  expect(readPartnerSessionReport(file(MAX_SESSION_ASKS)).report!.asks_left_over).toBeUndefined();
  expect(readPartnerSessionReport(file(MAX_SESSION_ASKS + 1)).report).toMatchObject({ asks_left_over: 1 });
  expect(readPartnerSessionReport(file(MAX_SESSION_ASKS + 5)).report!.asks).toHaveLength(MAX_SESSION_ASKS);
  expect(readPartnerSessionReport(file(1)).report!.asks_left_over).toBeUndefined();
  // The stored copy (40 asks and the count) reads back with the same count.
  expect(readPartnerSessionReport(JSON.stringify(readPartnerSessionReport(file(MAX_SESSION_ASKS + 5)).report)).report!.asks_left_over).toBe(5);
});

it("a question he has answered is never shown as waiting: his reply sends it back to the session, and a part-way run keeps working on it", async () => {
  const which = "Book the room";
  const { id, runId } = await wrenTurn(`Tidy the inbox labels; ${which}`);
  await macReports(runId, { phase: "SESSION", status: "ok", asks: [
    { words: "Tidy the inbox labels", status: "DONE", why: "tidied" },
    { words: which, status: "QUESTION", why: "which room?", options: ["the big room", "the small room"] }] });
  const asked = await sweep(id);
  expect(asked.held).toBe(true);
  expect((await env.WP_OS_DB.prepare("SELECT asked_json FROM partner_session WHERE work_card_id = ?1").bind(id).first<{ asked_json: string }>())!.asked_json).toContain(which);

  expect((await redirectSession(env, id, "the big room", owner.email))?.runId).toBeTruthy();
  expect(await statuses(id)).toEqual(["DONE:Tidy the inbox labels", `IN_PROGRESS:${which}`]);
  expect((await sessionRow(id)).report.asks![0]!.why).toBe("tidied");
  // The next run is told the question is open work now, not his to answer.
  expect((await earlierAsks(id)).map((a) => `${a.status}:${a.words}`)).toEqual(["DONE:Tidy the inbox labels", `IN_PROGRESS:${which}`]);

  // That run stops part way having saved nothing on the room: the answered question is still open work, not "waiting".
  const next = await claimLatest(id);
  await saveAsk(next, { words: "Tidy the inbox labels", status: "DONE", why: "tidied again" });
  await macReports(next, limitHit);
  const out = await sweep(id);
  expect(out.detail).toBe("Queued to continue the open requests.");
  expect((await sessionRow(id)).report.asks!.some((a) => a.status === "QUESTION")).toBe(false);
  expect((await sessionRow(id)).report.reply).not.toMatch(/Question|waiting on your answer/);
});

it("a question not yet sent to him stays a question through a correction; only questions he was sent go back to the session", async () => {
  const { id, runId } = await wrenTurn("Tidy the inbox labels");
  await saveAsk(runId, { words: "Tidy the inbox labels", status: "QUESTION", why: "which labels?", options: ["all", "unread"] });
  expect((await redirectSession(env, id, "Also archive the newsletters", owner.email))?.runId).toBeTruthy();
  expect(await statuses(id)).toEqual(["QUESTION:Tidy the inbox labels"]);
});

it("the desk line after a second empty run counts what earlier runs finished, and the card stays open with them", async () => {
  const { id, runId } = await wrenTurn();
  for (const words of FIVE) await saveAsk(runId, { words, status: "IN_PROGRESS" });
  for (const words of FIVE.slice(0, 2)) await saveAsk(runId, { words, status: "DONE", why: "done" });
  await macReports(runId, limitHit);
  await sweep(id);
  for (let i = 0; i < 2; i++) {
    await reportRun(env, { runId: await claimLatest(id), deviceId: device, error: "the session wrote no result file" });
    await sweep(id);
  }
  const notes = await deskNotices(id);
  expect(notes).toHaveLength(1);
  expect(notes[0]!.title).toMatch(/^Wren stopped on ".*" after one retry \(earlier runs finished 2 of 5 asks\): .+\.$/);
  expect(notes[0]!.title).not.toMatch(/nothing finished/);
  expect(await cardRow(id)).toMatchObject({ state: "BLOCKED", block_reason: "stopped_part_way" });
  expect(await statuses(id)).toEqual([...FIVE.slice(0, 2).map((w) => `DONE:${w}`), ...FIVE.slice(2).map((w) => `NOT_DONE:${w}`)]);
});


it.each(["Sequoia", "Scooter"])("%s's chief keeps a reset wait open at the execution limit and refunds only that run", async (name) => {
  const partner = PARTNERS.find((entry) => entry.firstName === name)!;
  const chief = name === "Sequoia" ? "aie_wren" : "aie_walker";
  const response = await request(`/api/workforce/employees/${chief}/messages`, partner.email, { message: FIVE.join("; ") });
  const { id } = await response.json() as { id: string };
  await sweep(id);
  const runId = await claimLatest(id);
  await env.WP_OS_DB.prepare("UPDATE partner_session SET run_count = ?2 WHERE work_card_id = ?1")
    .bind(id, MAX_SESSION_RUNS).run();
  await macReports(runId, { phase: "SESSION", status: "failed", reason: "Subscription resets later", waits_seconds: 3600 });
  const outcome = await sweep(id);
  expect(outcome).toMatchObject({ finished: false, blocked: false, held: true, detail: "Waiting for a subscription to reset." });
  expect(outcome.waitUntil).toBeTruthy();
  expect((await sessionRow(id)).run_count).toBe(MAX_SESSION_RUNS - 1);
  expect((await sessionRow(id)).report.zero_runs).toBeUndefined();
  expect(await deskNotices(id)).toHaveLength(0);
  await sweep(id);
  expect((await runsOf(id)).at(-1)!.status).toBe("QUEUED");
  expect((await sessionRow(id)).run_count).toBe(MAX_SESSION_RUNS);
  expect((await sweepCard(id)).state).not.toBe("DONE");
});

it("a card that used every run really runs again when it is sent back, and keeps its limit until then", async () => {
  const { id, runId } = await wrenTurn();
  await lastRun(id);
  await macReports(runId, limitHit);
  expect((await sweep(id)).blocked).toBe(true);
  expect((await sweepCard(id)).state).toBe("BLOCKED");
  const before = (await runsOf(id)).length;

  expect((await answerBlock(env, id, "fu_sequoia_taylor", { action: "RETRY" } as never)).ok).toBe(true);
  const again = await sweep(id);
  expect(again).toMatchObject({ blocked: false, held: true });
  expect(await runsOf(id)).toHaveLength(before + 1);
  expect((await runsOf(id)).at(-1)!.status).toBe("QUEUED");
  expect((await sessionRow(id)).run_count).toBe(1);
  expect((await sessionRow(id)).report.zero_runs).toBeUndefined();

  // One send-back is one fresh start: the new run's own limit still stops the card.
  const second = await claimLatest(id);
  await lastRun(id);
  await macReports(second, limitHit);
  expect((await sweep(id)).blocked).toBe(true);
  expect(await runsOf(id)).toHaveLength(before + 1);
});

it("a card nobody stopped or sent back keeps its count of runs", async () => {
  const { id, runId } = await wrenTurn();
  await lastRun(id);
  await env.WP_OS_DB.batch([
    env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED' WHERE id = ?1").bind(runId),
    env.WP_OS_DB.prepare("UPDATE work_card SET blocked_at = '2026-01-01T00:00:00.000Z' WHERE id = ?1").bind(id),
  ]);
  expect((await sweep(id)).blocked).toBe(true);
  expect(await runsOf(id)).toHaveLength(1);
});

// ---- 27 Dec 2026: a card is never done with an ask open (wc_a7cbd4f3, rebuilt here with made-up asks).

const EIGHT = ["Label the mail", "File the receipts", "Draft the recap", "Check the calendar", "Reply to the applications", "Update the roster", "Book the room", "Send me the numbers"];
const FIFTH = EIGHT[4]!;
const result = (asks: [string, string, string][]) => ({ phase: "SESSION", status: "ok", reply: "Here is where it stands.", asks: asks.map(([words, status, why]) => ({ words, status, why })) });
const sevenDone = () => result(EIGHT.map((w) => w === FIFTH ? [w, "NOT_DONE", "could not reach the list"] : [w, "DONE", `did: ${w}`]));
const fifthStill = () => result([[FIFTH, "NOT_DONE", "could not reach the list"]]);
/** Seven done and one not, then every continuation fails the same way, until the card stops. */
async function toTheCap() {
  const { id, runId } = await wrenTurn(EIGHT.join("; "));
  await macReports(runId, sevenDone());
  let out = await sweep(id);
  for (let turn = 0; turn < 12 && !out.blocked && !out.finished; turn += 1) {
    await macReports(await claimLatest(id), fifthStill());
    out = await sweep(id);
  }
  return { id, out };
}

it("seven asks done and one not done never closes the card: the next run's only open work is that one", async () => {
  const { id, runId } = await wrenTurn(EIGHT.join("; "));
  await macReports(runId, sevenDone());
  expect(await sweep(id)).toMatchObject({ finished: false, blocked: false, held: true });
  expect((await sweepCard(id)).state).not.toBe("DONE");
  expect((await earlierAsks(id)).filter((a) => a.status !== "DONE").map((a) => `${a.status}:${a.words}`)).toEqual([`IN_PROGRESS:${FIFTH}`]);
  expect(await runsOf(id)).toHaveLength(2);
  // The continuation that leaves the ask out of its result does not finish the card either.
  await macReports(await claimLatest(id), result([["Label the mail", "DONE", "did"]]));
  await sweep(id);
  expect((await sweepCard(id)).state).not.toBe("DONE");
  expect((await sessionRow(id)).report.asks!.find((a) => a.words === FIFTH)!.status).toBe("IN_PROGRESS");
});

it("continuations are capped: after them the card goes to the ladder naming the unfinished ask, and nothing more is queued", async () => {
  const { id, out } = await toTheCap();
  expect(out).toMatchObject({ finished: false, blocked: true });
  expect((await sweepCard(id)).state).toBe("BLOCKED");
  expect((await cardRow(id))?.block_reason).toBe("stopped_part_way");
  expect(await runsOf(id)).toHaveLength(1 + MAX_CONTINUATIONS);
  expect(await statuses(id)).toEqual(EIGHT.map((w) => `${w === FIFTH ? "NOT_DONE" : "DONE"}:${w}`));
  expect(out.detail).toMatch(/Reply to the applications|stopped|part way/i);
});

it("a stopped card that is sent back really runs again, with the unfinished ask as open work", async () => {
  const { id } = await toTheCap();
  const before = (await runsOf(id)).length;
  expect((await answerBlock(env, id, "fu_sequoia_taylor", { action: "RETRY" } as never)).ok).toBe(true);
  expect(await sweep(id)).toMatchObject({ blocked: false, held: true });
  expect(await runsOf(id)).toHaveLength(before + 1);
  expect((await earlierAsks(id)).filter((a) => a.status !== "DONE").map((a) => `${a.status}:${a.words}`)).toEqual([`IN_PROGRESS:${FIFTH}`]);
  await macReports(await claimLatest(id), result([[FIFTH, "DONE", "replied"]]));
  expect((await sweep(id)).finished).toBe(true);
  expect((await sweepCard(id)).state).toBe("DONE");
});

it("a question that never left is work again after a send-back", async () => {
  const { id } = await toTheCap();
  const before = (await runsOf(id)).length;
  await env.WP_OS_DB.prepare("UPDATE partner_session SET report_json = json_set(report_json, '$.asks[4].status', 'QUESTION') WHERE work_card_id = ?1").bind(id).run();
  expect((await answerBlock(env, id, "fu_sequoia_taylor", { action: "RETRY" } as never)).ok).toBe(true);
  expect(await sweep(id)).toMatchObject({ blocked: false, held: true });
  expect(await runsOf(id)).toHaveLength(before + 1);
  expect((await sessionRow(id)).report.asks!.find((a) => a.words === FIFTH)!.status).toBe("IN_PROGRESS");
});

it("a session waiting on seats wakes by itself once the wait is over: the sweep parks the next run, no button", async () => {
  const { id, runId } = await wrenTurn("Tidy the inbox labels");
  await macReports(runId, { phase: "SESSION", status: "failed", reason: "No seat in the plan's order could take the turn.", waits_seconds: 28000 });
  await sweepOnce(env, new Date());
  expect((await sweepCard(id)).state).toBe("IN_PROGRESS");
  expect(await runsOf(id)).toHaveLength(1);
  await sweepOnce(env, new Date(Date.now() + 60_000));
  expect(await runsOf(id)).toHaveLength(1);
  await sweepOnce(env, new Date(Date.now() + 28_100_000));
  expect(await runsOf(id)).toHaveLength(2);
  expect((await runsOf(id)).at(-1)!.status).toBe("QUEUED");
});

it("the chief cannot close a session card as done while an ask is open", async () => {
  const { id } = await toTheCap();
  const wren = { id: "aie_wren", name: "Wren", firmScope: (await env.WP_OS_DB.prepare("SELECT firm_scope FROM work_card WHERE id = ?1").bind(id).first<{ firm_scope: string }>())!.firm_scope, onlyFor: null, stuckCards: [] };
  const closed = await chiefCloseCard(env, wren, { card_id: id, reason: "looks finished", proof: "checked it" });
  expect(closed).toMatchObject({ status: 409 });
  expect(JSON.stringify(closed.body)).toMatch(/ASKS_NOT_FINISHED/);
  expect((await sweepCard(id)).state).toBe("BLOCKED");
});

it.each([
  { kind: "missing row", report: undefined },
  { kind: "null report", report: null },
  { kind: "missing asks", report: "{}" },
  { kind: "null asks", report: '{"asks":null}' },
  { kind: "malformed asks", report: '{"asks":{}}' },
])("the chief cannot close a session card with $kind", async ({ report }) => {
  const { id } = await toTheCap();
  if (report === undefined) {
    await env.WP_OS_DB.prepare("DELETE FROM partner_session WHERE work_card_id = ?1").bind(id).run();
  } else {
    await env.WP_OS_DB.prepare("UPDATE partner_session SET report_json = ?2 WHERE work_card_id = ?1").bind(id, report).run();
  }
  const card = await env.WP_OS_DB.prepare("SELECT firm_scope FROM work_card WHERE id = ?1").bind(id).first<{ firm_scope: string }>();
  const wren = { id: "aie_wren", name: "Wren", firmScope: card!.firm_scope, onlyFor: null, stuckCards: [] };
  const closed = await chiefCloseCard(env, wren, { card_id: id, reason: "looks finished", proof: "checked it" });
  expect(closed).toMatchObject({ status: 409 });
  expect(JSON.stringify(closed.body)).toMatch(/ASKS_NOT_READ/);
  expect((await sweepCard(id)).state).toBe("BLOCKED");
});

it("the done email says done only when every ask is done; otherwise how many are left", () => {
  const section = { label: "Each thing you asked", bullets: ["x"] };
  const some = doneEmailWithAsks("the weekend list", "found", { section, counts: { DONE: 7, IN_PROGRESS: 0, NOT_DONE: 1 } }, "wc_x");
  expect(some.what).toBe("1 of 8 not done — the weekend list");
  expect(some.tldr).toMatch(/^Not finished: 7 done, 1 not done/);
  const all = doneEmailWithAsks("the weekend list", "found", { section, counts: { DONE: 8, IN_PROGRESS: 0, NOT_DONE: 0 } }, "wc_x");
  expect(all.what).toBe("done — the weekend list");
  expect(all.tldr).toMatch(/^Finished: 8 done/);
});

// Her words, 1 Jan 2027: a job waiting on usage or our own repair holds and resumes by itself; it never becomes a STUCK email.
const runCount = async (id: string) => (await sessionRow(id)).run_count;
const ourWait = (words: string, at: Date, on?: "our_work" | "usage") => ({ words, status: "WAITING", why: "The repair is still landing.",
  wait: { who: "the repair", until: new Date(at.getTime() + 5 * 60_000).toISOString(), ...(on ? { on } : {}) } });
const turn = async (id: string, at: Date) => runPartnerSessionCard(env, await sweepCard(id) as never, at);

it("a wait on our own repair outlasts the run limit: each check is an hour off, spends no run and never blocks", async () => {
  const first = await wrenTurn("Close the card once the repair is in");
  const { id } = first;
  const start = Date.now();
  let runId = first.runId;
  for (let i = 0; i < MAX_SESSION_RUNS + 2; i++) {
    const at = new Date(start + i * 2 * 3600_000);
    if (i) { await turn(id, at); runId = await claimLatest(id); }
    await macReports(runId, { phase: "SESSION", status: "ok", asks: [ourWait("Close the card once the repair is in", at, "our_work")] });
    expect(await turn(id, at)).toMatchObject({ held: true, blocked: false, waitUntil: new Date(at.getTime() + 3600_000).toISOString() });
    expect(await runCount(id)).toBe(0);
  }
  expect((await sweepCard(id) as { state: string }).state).toBe("IN_PROGRESS");
  expect(await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type LIKE '%stuck%'").bind(id).first()).toEqual({ n: 0 });
});

it("the run is given back only so many times, and a wait on a person is not one of ours", async () => {
  const capped = await wrenTurn("Check the capped repair");
  await env.WP_OS_DB.prepare("UPDATE partner_session SET report_json = json_set(COALESCE(report_json,'{}'), '$.our_waits', ?2) WHERE work_card_id = ?1").bind(capped.id, OUR_WAIT_MAX).run();
  const now = new Date();
  await macReports(capped.runId, { phase: "SESSION", status: "ok", asks: [ourWait("Check the capped repair", now, "our_work")] });
  await turn(capped.id, now);
  expect(await runCount(capped.id)).toBe(1);

  const mixed = await wrenTurn("Wait on the repair; Wait on the vendor");
  await macReports(mixed.runId, { phase: "SESSION", status: "ok", asks: [ourWait("Wait on the repair", now, "our_work"), ourWait("Wait on the vendor", now)] });
  expect(await turn(mixed.id, now)).toMatchObject({ held: true, waitUntil: new Date(now.getTime() + 5 * 60_000).toISOString() });
  expect(await runCount(mixed.id)).toBe(1);
});

it("usage running out under a run that had saved progress costs no run", async () => {
  const { id, runId } = await wrenTurn("Write the long note");
  expect((await saveAsk(runId, { words: "Write the long note", status: "IN_PROGRESS" })).body.ok).toBe(true);
  expect(await runCount(id)).toBe(1);
  await macReports(runId, { phase: "SESSION", status: "failed", reason: "Usage ran out.", model_unavailable: true, waits_seconds: 1800 });
  await sweep(id);
  // Parked again at once: that new park is the one run counted, the cut one was given back.
  expect(await runCount(id)).toBe(1);
  expect((await sessionRow(id)).report).toMatchObject({ our_waits: 1 });
});

it("save_ask keeps what a wait is for and which card it watches", async () => {
  const { id, runId } = await wrenTurn("Follow the repair card");
  const saved = await saveAsk(runId, { words: "Follow the repair card", status: "WAITING", why: "landing",
    wait: { who: "the repair", until: new Date(Date.now() + 3600_000).toISOString(), card_id: "wc_repair", on: "our_work" } });
  expect(saved.body.ok).toBe(true);
  expect(((await sessionRow(id)).report.asks![0] as { wait?: unknown }).wait).toMatchObject({ card_id: "wc_repair", on: "our_work" });
});

const setRuns = (id: string, n: number) => env.WP_OS_DB.prepare("UPDATE partner_session SET run_count = ?2 WHERE work_card_id = ?1").bind(id, n).run();
const usageCut = { phase: "SESSION", status: "failed", reason: "Usage ran out.", model_unavailable: true, waits_seconds: 1800 };

it("usage running out on the last run a session may have holds the job and resumes it, never blocks it", async () => {
  const { id, runId } = await wrenTurn("Write the long note");
  await setRuns(id, MAX_SESSION_RUNS);
  expect((await saveAsk(runId, { words: "Write the long note", status: "IN_PROGRESS" })).body.ok).toBe(true);
  await macReports(runId, usageCut);
  expect(await sweep(id)).toMatchObject({ held: true, blocked: false });
  expect((await sessionRow(id)).report.asks![0]).toMatchObject({ status: "IN_PROGRESS" });
  expect((await sessionRow(id)).current_run_id).not.toBe(runId);
  expect(await runCount(id)).toBe(MAX_SESSION_RUNS);
  expect((await sweepCard(id)).state).toBe("IN_PROGRESS");
});

it("one hold gives back one run: usage cut on a run whose saved ask is waiting", async () => {
  const { id, runId } = await wrenTurn("Ask the vendor");
  await setRuns(id, 4);
  expect((await saveAsk(runId, { words: "Ask the vendor", status: "WAITING", why: "no answer yet",
    wait: { who: "the vendor", until: new Date(Date.now() + 2 * 3600_000).toISOString() } })).body.ok).toBe(true);
  await macReports(runId, usageCut);
  expect(await sweep(id)).toMatchObject({ held: true, blocked: false });
  expect(await runCount(id)).toBe(3);
});
