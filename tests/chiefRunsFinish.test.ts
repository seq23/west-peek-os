// WREN AND WALKER RUNS KEEP THEIR FINISHED WORK (28 Nov 2026, her words: "we need to make sure noelles runs dont stop
// ---this is more important"; "does this happen to simone or walker /wren"; "ok go do it all"). Each ask is kept on
// the card as it finishes (save_ask), so a turn or token limit, a crashed seat or a bad result file loses nothing
// finished and only the open asks run again; a run that finishes nothing gets ONE retry, then one plain line on
// Sequoia's desk. Fixture words only; nothing from a brain, real mail or D1.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { reportRun } from "../src/worker/ai/subscriptionSeats";
import { PARTNERS } from "../src/shared/registry/partners";
import { askKey, mergeAsks, redirectSession, runPartnerSessionCard } from "../src/worker/services/partnerSession";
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
  return { ...row!, report: JSON.parse(row?.report_json ?? "{}") as { asks?: { words: string; status: string; why: string }[]; zero_runs?: number } };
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
