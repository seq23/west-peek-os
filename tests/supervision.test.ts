// THE SUPERVISION LIST (23 Dec 2026). Each case is a way the list could lie: a run that did nothing reading fine,
// a paused job nagging, a quiet job showing fixed, one cause opening many repairs, a line vanishing because Walker
// is paused, Wren's own list missing with nobody told, a partner told the same thing every day, a weekend counting
// as a working day, and a card title or error text leaking into a line. Fixture words only.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { OWED_UNREAD, addWorkingDays, outcomeOf, parseWork, type LastRun } from "../src/shared/work/owed";
import { holderOf, listText, ownerOfJob, reconcile, safeJobName, unitsToTell, type Line, type Unit } from "../src/shared/work/supervision";
import { markEscalated, escalationsDue, prepareSupervision, supervisionHealth } from "../src/worker/services/supervision";
import { runJob } from "../src/worker/services/jobs";
import { setChiefSwitch } from "../src/worker/services/chiefReplies";
import { sweepIdentity } from "../src/worker/services/workSweep";
import { openChiefTurn, runPartnerSessionCard } from "../src/worker/services/partnerSession";
import { runHealthChecks } from "../src/worker/services/health";
import { reportRun } from "../src/worker/ai/subscriptionSeats";

const NOW = new Date("2026-12-23T15:00:00.000Z"); // Wednesday
const ran = (over: Partial<LastRun> = {}): LastRun => ({ at: NOW.getTime() - 60_000, ok: true, reason: "", owed: null, done: null, off: false, waitUntil: null, waitFor: null, ...over });
const judge = (run: LastRun | null, over: { off?: boolean; reports?: boolean } = {}) =>
  outcomeOf({ off: over.off ?? false, run, reports: over.reports ?? false, quiet: 2 * 24 * 3_600_000, since: 0, now: NOW.getTime() });

describe("owed against done", () => {
  it("never reads a clean exit, or a count that could not be read, as done", () => {
    expect(judge(ran()).state).toBe("unproven");
    expect(judge(ran(), { reports: true }).state).toBe("unread");
    expect(parseWork('{"owed":"many","done":1}')?.owed).toBe(OWED_UNREAD);
    expect(parseWork("not json")?.owed).toBe(OWED_UNREAD);
    expect(judge(ran({ owed: OWED_UNREAD, done: 0 })).state).toBe("unread");
    expect(judge(ran({ owed: 3, done: 1 })).code).toBe("WORK_LEFT");
    expect(judge(ran({ owed: 3, done: 3 })).state).toBe("done");
    expect(judge(ran({ owed: 0, done: 0 })).state).toBe("nothing_owed");
  });
  it("calls a paused job off, and a wait that has passed stopped", () => {
    expect(judge(ran({ ok: false }), { off: true }).state).toBe("off");
    expect(judge(ran({ owed: 1, done: 0, waitUntil: NOW.getTime() + 1000, waitFor: "a seat" })).state).toBe("waiting");
    expect(judge(ran({ owed: 1, done: 0, waitUntil: NOW.getTime() - 1000, waitFor: "a seat" })).code).toBe("WAIT_OVERDUE");
    expect(judge(ran({ at: 0, owed: 1, done: 1 })).code).toBe("NO_RUN");
  });
  it("does not count a weekend as a working day", () => {
    const friday = Date.parse("2026-12-18T15:00:00.000Z");
    expect(new Date(addWorkingDays(friday, 1)).toISOString()).toBe("2026-12-21T15:00:00.000Z");
  });
  it("gives a weekend find a whole working day, so it is not told on Monday morning", () => {
    for (const found of ["2026-12-19T16:00:00.000Z", "2026-12-20T16:00:00.000Z"]) {
      expect(new Date(addWorkingDays(Date.parse(found), 1)).toISOString().slice(0, 10)).toBe("2026-12-22");
    }
  });
  it("writes a time the way a partner reads it, in Central, and a named stop in words", () => {
    const waiting = judge(ran({ owed: 1, done: 0, waitUntil: Date.parse("2027-01-04T16:00:00.000Z"), waitFor: "a seat" }));
    expect(waiting.proof).toContain("restarts by Mon 4 Jan, 10:00 am Central on a seat.");
    const stopped = judge(ran({ ok: false, reason: "NAMED STOP [NO_SEAT] nobody free" }));
    expect(stopped.code).toBe("NO_SEAT");
    expect(stopped.proof).toBe("The last run stopped: no seat.");
  });
});

let seq = 0;
const id = () => `sup_${(seq += 1)}`;
const unit = (over: Partial<Unit> & { id: string }): Unit => ({ name: over.id, chief: "aie_wren", state: "stopped", code: "FAILED", proof: "The last run failed.", ...over });
const lineOf = (u: Unit): Line => reconcile([], [u], NOW, id).open[0]!;

describe("the list", () => {
  it("opens one line for one shared cause", () => {
    const { open } = reconcile([], [unit({ id: "a", code: "NO_SEAT" }), unit({ id: "b", code: "NO_SEAT" }), unit({ id: "c", state: "unread" }), unit({ id: "d", state: "unread" })], NOW, id);
    // An unread count is made by each job itself, so it is never one shared cause.
    expect(open.map((l) => l.units.map((u) => u.id))).toEqual([["a", "b"], ["c"], ["d"]]);
  });
  it("closes only on proof: a job that went quiet or vanished stays open, a switched-off one is not called fixed", () => {
    const line = lineOf(unit({ id: "network_sync" }));
    for (const units of [[], [unit({ id: "network_sync", state: "unproven", code: undefined, proof: "It does not say." })]]) {
      const next = reconcile([line], units, NOW, id);
      expect(next.closed).toEqual([]);
      expect(next.open[0]!.text).toContain("NOT PROVEN FIXED");
    }
    expect(reconcile([line], [unit({ id: "network_sync", state: "done", code: undefined })], NOW, id).closed[0]!.reason).toBe("proven");
    const off = reconcile([line], [unit({ id: "network_sync", state: "off", code: undefined })], NOW, id);
    expect(off.closed[0]!.reason).toBe("off");
    const text = listText({ chief: "aie_wren", ...off, units: [], walkerAwake: false, now: NOW });
    expect(text).not.toContain("Proven fixed");
    expect(text).toContain("dropped without being fixed");
    const cards = lineOf(unit({ id: "agent:aie_wren:aie_wren", code: "WORK_LEFT" }));
    for (const units of [[], [unit({ id: "agent:aie_wren:aie_wren", state: "nothing_owed", code: undefined })]]) {
      const next = reconcile([cards], units, NOW, id);
      const said = listText({ chief: "aie_wren", ...next, units: [], walkerAwake: false, now: NOW });
      expect(said).toContain("Card lines closed, which is not proof of a fix");
      expect(said).not.toContain("Proven fixed");
    }
  });
  it("gives Walker's line to Wren while he is paused, and after one working day when he is not", () => {
    expect(ownerOfJob("productions_monthly")).toBe("aie_walker");
    expect(ownerOfJob("a_job_added_tomorrow")).toBe("aie_wren");
    const line = lineOf(unit({ id: "productions_monthly", chief: "aie_walker" }));
    expect(holderOf(line, false, NOW)).toBe("aie_wren");
    expect(holderOf(line, true, NOW)).toBe("aie_walker");
    expect(holderOf(line, true, new Date(addWorkingDays(NOW.getTime(), 1)))).toBe("aie_wren");
  });
  it("tells a partner after one working day in Wren's hands, once", () => {
    const line = lineOf(unit({ id: "network_sync" }));
    expect(unitsToTell(line, false, NOW)).toEqual([]);
    const tomorrow = new Date(addWorkingDays(NOW.getTime(), 1));
    expect(unitsToTell(line, false, tomorrow).map((u) => u.id)).toEqual(["network_sync"]);
    expect(unitsToTell({ ...line, escalatedAt: tomorrow.toISOString() }, false, tomorrow)).toEqual([]);
    expect(unitsToTell({ ...line, owner: "aie_walker" }, true, tomorrow)).toEqual([]);
  });
  it("tells what joined a cause already told, on its own clock, even after the first is fixed", () => {
    const a = unit({ id: "a", code: "NO_SEAT" });
    const b = unit({ id: "b", code: "NO_SEAT" });
    const day = (n: number) => new Date(addWorkingDays(NOW.getTime(), n));
    const told = { ...lineOf(a), escalatedAt: day(1).toISOString() };
    const joined = reconcile([told], [a, b], day(2), id).open[0]!;
    const alone = reconcile([joined], [unit({ id: "a", state: "done", code: undefined }), b], day(3), id).open[0]!;
    expect(alone.units.map((u) => u.id)).toEqual(["b"]);
    expect(unitsToTell(alone, false, day(2))).toEqual([]);
    expect(unitsToTell(alone, false, day(3)).map((u) => u.id)).toEqual(["b"]);
    // The cause changing under a told line does not hide the newcomer either.
    const own = { ...lineOf(unit({ id: "a" })), escalatedAt: day(1).toISOString() };
    const moved = reconcile([own], [a, b], day(2), id).open[0]!;
    expect(moved.cause).toBe("aie_wren:NO_SEAT");
    expect(unitsToTell(moved, false, day(3)).map((u) => u.id)).toEqual(["b"]);
  });
  it("names only a seeded job by its own name", () => {
    const job = { key: "k", name: "Wren: fixture words", createdBy: "system", targetId: "aie_wren", targetName: "Wren" };
    expect(safeJobName(job)).toBe("Wren: fixture words");
    expect(safeJobName({ ...job, createdBy: "aie_wren" })).toBe("Wren's own recurring job (k)");
    expect(safeJobName({ ...job, createdBy: "aie_wren", targetId: "aie_porter", targetName: "Porter" })).toBe("a recurring job Wren set for Porter (k)");
    expect(safeJobName({ ...job, createdBy: "fu_scooter_taylor" })).toBe("a recurring job a partner added");
  });
});

const PARTNER = "sequoia@westpeek.ventures";
const MAC = "mac-test-jobs";
const SECRET_TITLE = "Fixture Family Office commitment of 5m";
let t: TestDb;
let env: Env;

const all = async <T>(sql: string, ...binds: unknown[]) => ((await env.WP_OS_DB.prepare(sql).bind(...binds).all<T>()).results ?? []);
const exec = (sql: string, ...binds: unknown[]) => env.WP_OS_DB.prepare(sql).bind(...binds).run();
const jobId = async (key: string) => (await all<{ id: string }>("SELECT id FROM scheduled_job WHERE job_key = ?1", key))[0]!.id;
async function recordRun(key: string, status: string, work: object | null, at: Date, error: string | null = null) {
  await exec(
    "INSERT INTO job_run (id, job_id, idempotency_key, status, trigger_kind, requested_by, outcome_summary, error, work_json, started_at, finished_at) VALUES (?1, ?2, ?1, ?3, 'SCHEDULED', 'system', '', ?4, ?5, ?6, ?6)",
    `jr_${crypto.randomUUID()}`, await jobId(key), status, error, work ? JSON.stringify(work) : null, at.toISOString(),
  );
}
const lines = () => all<{ cause: string; text: string; routed_at: string | null; escalated_at: string | null; closed_at: string | null }>("SELECT * FROM supervision_line");

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  await exec("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_porter', 'aie_walker', 'aie_wren')");
  await exec("UPDATE chief_setting SET value = '0', updated_at = '2026-12-01T00:00:00.000Z' WHERE chief_id IN ('aie_walker', 'aie_wren') AND key = 'reminders_off'");
});
afterAll(async () => disposeTestDb(t));
beforeEach(async () => {
  await exec("DELETE FROM supervision_line");
  await exec("DELETE FROM supervision_day");
  await exec("DELETE FROM job_run_artifact");
  await exec("DELETE FROM job_run");
});

describe("Wren's morning turn", () => {
  it("carries the list on the real wake, records it once, and keeps card titles and error text out", async () => {
    await recordRun("network_sync", "FAILED", null, new Date(Date.now() - 60_000), SECRET_TITLE);
    await recordRun("productions_monthly", "FAILED", null, new Date(Date.now() - 60_000));
    await exec("INSERT INTO work_card (id, firm_scope, title, state, owner_type, owner_id, created_by, updated_at) VALUES ('wc_fixture_old', 'west-peek', ?1, 'OPEN', 'AI', 'aie_porter', 'fu_scooter_taylor', '2026-01-05T00:00:00.000Z')", SECRET_TITLE);
    const out = await runJob(env, { type: "HUMAN", firmUserId: "fu_scooter_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] }, "wren_daily_wake", { trigger: "MANUAL" });
    expect(out.run.status).toBe("SUCCEEDED");
    expect(out.run.work_json).toBe('{"owed":1,"done":1}');
    const asked = await all<{ request_text: string }>("SELECT p.request_text FROM partner_session p JOIN work_card w ON w.id = p.work_card_id WHERE w.owner_id = ?1", "aie_wren");
    expect(asked[0]!.request_text).toContain("NOT WORKING");
    const rows = await lines();
    expect(rows.map((r) => r.cause).sort()).toContain("aie_wren:network_sync");
    // Walker's daily check is on (0346), so a line in his area is his to route for one working day. The rest are Wren's now.
    const his = rows.find((r) => r.cause === "aie_walker:productions_monthly")!;
    expect(his.routed_at).toBeNull();
    expect(rows.filter((r) => r !== his).every((r) => r.routed_at)).toBe(true);
    expect(asked[0]!.request_text).toContain("Walker has it");
    expect(JSON.stringify([rows, asked])).not.toContain("Fixture Family Office");
    expect(await all("SELECT day FROM supervision_day")).toHaveLength(1);
    // The same causes the next morning are the same lines, never a second repair.
    const again = await prepareSupervision(env, "aie_wren", "west-peek", new Date(Date.now() + 3_600_000));
    expect(again.text).toContain("do not file a second one");
    expect(again.text).toContain("Network");
    expect(await lines()).toHaveLength(rows.length);
    await exec("DELETE FROM work_card WHERE id = 'wc_fixture_old'");
  });

  it("leaves Walker's area with him when Scooter's reminders are off: the daily check is not a reminder", async () => {
    await recordRun("productions_monthly", "FAILED", null, new Date(Date.now() - 60_000));
    await exec("UPDATE chief_setting SET value = '1' WHERE chief_id = 'aie_walker' AND key = 'reminders_off'");
    const turn = await prepareSupervision(env, "aie_wren", "west-peek", new Date());
    await exec("UPDATE chief_setting SET value = '0' WHERE chief_id = 'aie_walker' AND key = 'reminders_off'");
    expect(turn.text).toContain("Walker has it");
  });

  it("lets Walker's turn run with nothing of his own to mark", async () => {
    const walker = await runJob(env, { type: "HUMAN", firmUserId: "fu_scooter_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] }, "walker_daily_wake", { trigger: "MANUAL" });
    expect(walker.run.error).toBeNull();
    expect(walker.run.status).toBe("SUCCEEDED");
    expect(await all("SELECT day FROM supervision_day")).toHaveLength(0);
  });

  it("closes a line only when a later run proves the work", async () => {
    await recordRun("network_sync", "FAILED", null, new Date(NOW.getTime() - 3_600_000));
    await (await prepareSupervision(env, "aie_wren", "west-peek", NOW)).filed("wc_x");
    await recordRun("network_sync", "SUCCEEDED", { owed: 1, done: 1 }, new Date(NOW.getTime()));
    const next = await prepareSupervision(env, "aie_wren", "west-peek", new Date(NOW.getTime() + 1000));
    expect(next.text).toContain("Proven fixed");
    expect((await lines()).find((l) => l.cause === "aie_wren:network_sync")!.closed_at).not.toBeNull();
  });

  it("reads a note that did not go as not done, and a day with no note as no proof", async () => {
    const actor = { type: "HUMAN" as const, firmUserId: "fu_scooter_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] };
    await setChiefSwitch(env, "aie_wren", "watch", true, actor.firmUserId);
    try {
      // Email is off in this env, so the send fails and chiefReplies swallows it.
      const failed = await runJob(env, actor, "chief_sent_today", { trigger: "MANUAL" });
      expect(failed.run.work_json).toBe('{"owed":1,"done":0}');
      const first = await prepareSupervision(env, "aie_wren", "west-peek", new Date(Date.now() + 1000));
      await first.filed("wc_x");
      expect((await lines()).map((l) => l.cause)).toContain("aie_wren:chief_sent_today");
    } finally {
      await setChiefSwitch(env, "aie_wren", "watch", false, actor.firmUserId);
    }
    await new Promise((done) => setTimeout(done, 5));
    const quiet = await runJob(env, actor, "chief_sent_today", { trigger: "MANUAL" });
    expect(quiet.run.work_json).toBe('{"owed":0,"done":0}');
    const next = await prepareSupervision(env, "aie_wren", "west-peek", new Date(Date.now() + 2000));
    expect(next.text).toContain("not proof of a fix");
    expect(next.text).not.toContain("Proven fixed");
  });

  it("keeps the words a chief or partner named a job with out of the line, the turn and the email", async () => {
    const add = (key: string, rowId: string, name: string, by: string, target: string | null) => exec(
      `INSERT INTO scheduled_job (id, job_key, name, kind, schedule_kind, daily_at_utc, target_kind, target_id, capability_key, task_class,
         budget_usd, data_class, payload_json, status, created_by, firm_scope)
       VALUES (?1, ?2, ?3, 'EMPLOYEE_TASK', 'DAILY_AT', '15:00', ?5, ?6, 'work_card.create', 'INTELLIGENCE', 0, 'INTERNAL', '{}', 'ACTIVE', ?4, 'west-peek')`,
      rowId, key, name, by, target ? "EMPLOYEE" : "SYSTEM", target,
    );
    await add("porter_wren_fixture", "sjb_porter_wren_fixture", "Porter: Fixture Family Office commitment", "aie_wren", "aie_porter");
    await add("fixture_family_office_lp", "sjob_fixture_partner", "Fixture Family Office follow up", "fu_scooter_taylor", null);
    try {
      for (const key of ["porter_wren_fixture", "fixture_family_office_lp"]) await recordRun(key, "FAILED", null, new Date(Date.now() - 60_000));
      const turn = await prepareSupervision(env, "aie_wren", "west-peek", new Date());
      await turn.filed("wc_x");
      await exec("UPDATE supervision_line SET first_seen_at = ?1", new Date(Date.now() - 6 * 24 * 3_600_000).toISOString());
      const email = await escalationsDue(env, "west-peek", new Date());
      const said = JSON.stringify([await lines(), turn.text, email]);
      expect(said).toContain("a recurring job Wren set for Porter (porter_wren_fixture)");
      expect(said).toContain("a recurring job a partner added");
      expect(said).not.toMatch(/fixture.family.office/i);
    } finally {
      await exec("DELETE FROM job_run");
      await exec("DELETE FROM scheduled_job WHERE id IN ('sjb_porter_wren_fixture', 'sjob_fixture_partner')");
    }
  });

  it("tells a partner about a job that joined a cause they were already told", async () => {
    await exec("UPDATE scheduled_job SET status = 'ACTIVE' WHERE job_key IN ('network_sync', 'diagnostics_sweep')");
    const morning = async (at: Date) => (await prepareSupervision(env, "aie_wren", "west-peek", at)).filed("wc_x");
    await recordRun("network_sync", "FAILED", null, new Date(Date.now() - 60_000), "NAMED STOP [NO_SEAT] fixture");
    await morning(new Date());
    await exec("UPDATE supervision_line SET first_seen_at = ?1", new Date(Date.now() - 6 * 24 * 3_600_000).toISOString());
    await markEscalated(env, (await escalationsDue(env, "west-peek", new Date())).due, new Date());
    await recordRun("diagnostics_sweep", "FAILED", null, new Date(Date.now() - 30_000), "NAMED STOP [NO_SEAT] fixture");
    await morning(new Date(Date.now() + 1000));
    await recordRun("network_sync", "SUCCEEDED", { owed: 1, done: 1 }, new Date());
    await morning(new Date(Date.now() + 2000));
    expect((await escalationsDue(env, "west-peek", new Date())).lines).toEqual([]);
    const later = new Date(addWorkingDays(Date.now(), 1) + 60_000);
    const due = await escalationsDue(env, "west-peek", later);
    expect(due.lines).toHaveLength(1);
    expect(due.lines[0]).toContain("Also not cleared, under a cause you were told about: Diagnostics");
    await markEscalated(env, due.due, later);
    expect((await escalationsDue(env, "west-peek", later)).lines).toEqual([]);
  });

  it("raises no alarm for a day when the work or the wake was switched off", async () => {
    await exec("UPDATE schema_version SET applied_at = '2026-12-01T00:00:00.000Z' WHERE migration = '0343_supervision'");
    const wake = await jobId("wren_daily_wake");
    const state = async (at: string) => (await supervisionHealth(env, new Date(at))).state;
    const event = (type: string, object: string, at: string) => exec(
      "INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, created_at) VALUES (?1, ?2, 'firm_user', 'fu_fixture', 'fixture', ?3, 'west-peek', ?4)",
      `evt_${crypto.randomUUID()}`, type, object, at,
    );
    await event("scheduled_job.paused", "another_job", "2026-12-15T18:00:00.000Z");
    expect(await state("2026-12-16T15:00:00.000Z")).toBe("DOWN");
    await event("operations.resumed", "1", "2026-12-15T19:00:00.000Z");
    expect(await state("2026-12-16T15:00:00.000Z")).toBe("OK");
    expect(await state("2026-12-17T15:00:00.000Z")).toBe("DOWN");
    await event("scheduled_job.activated", wake, "2026-12-16T19:00:00.000Z");
    expect(await state("2026-12-17T15:00:00.000Z")).toBe("OK");
    expect(await state("2026-12-18T15:00:00.000Z")).toBe("DOWN");
    await exec("INSERT INTO chief_setting (chief_id, key, value, updated_by, updated_at) VALUES ('aie_wren', 'reminders_off', '0', 'fu_fixture', '2026-12-17T19:00:00.000Z')");
    expect(await state("2026-12-18T15:00:00.000Z")).toBe("OK");
    await exec("DELETE FROM chief_setting WHERE chief_id = 'aie_wren' AND key = 'reminders_off'");
    await exec("UPDATE owner_operating_control SET stopped = 1 WHERE id = 1");
    expect(await state("2026-12-18T15:00:00.000Z")).toBe("OK");
    await exec("UPDATE owner_operating_control SET stopped = 0 WHERE id = 1");
  });

  it("is missed out loud: no list for a due day is DOWN on the health board", async () => {
    await exec("UPDATE schema_version SET applied_at = '2026-12-01T00:00:00.000Z' WHERE migration = '0343_supervision'");
    expect((await supervisionHealth(env, NOW)).state).toBe("DOWN");
    expect((await runHealthChecks(env)).find((c) => c.key === "wren_supervision_list")?.state).toBe("DOWN");
    // Before noon Central the list owed is still yesterday's.
    await exec("INSERT INTO supervision_day (firm_scope, day, written_at, card_id) VALUES ('west-peek', '2026-12-22', ?1, NULL)", NOW.toISOString());
    expect((await supervisionHealth(env, new Date("2026-12-23T15:00:00.000Z"))).state).toBe("OK");
    expect((await supervisionHealth(env, new Date("2026-12-23T19:00:00.000Z"))).state).toBe("DOWN");
    const broken = { ...env, WP_OS_DB: { prepare: () => { throw new Error("D1 down"); } } } as unknown as Env;
    expect((await supervisionHealth(broken, NOW)).state).toBe("DEGRADED");
  });

  it("puts what was not cleared in Wren's own note once, only after it really sent", async () => {
    const live = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
    await recordRun("network_sync", "FAILED", null, new Date(Date.now() - 60_000));
    await (await prepareSupervision(env, "aie_wren", "west-peek", new Date())).filed("wc_x");
    await exec("UPDATE supervision_line SET first_seen_at = ?1", new Date(Date.now() - 6 * 24 * 3_600_000).toISOString());
    const sent: Array<{ to: string; text: string }> = [];
    let up = false;
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).includes("api.resend.com")) throw new Error(`unexpected fetch in test: ${String(url)}`);
      if (!up) return new Response("no", { status: 500 });
      const body = JSON.parse(String(init?.body)) as { to: string[]; text: string };
      sent.push({ to: body.to[0]!, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    });
    const morning = async () => {
      const cardId = await openChiefTurn(live, sweepIdentity("west-peek"), "aie_wren", "SCHEDULE", "Start your day.", "west-peek");
      const card = async () => (await all<never>("SELECT id, title, kind, owner_id, state, COALESCE(work_attempts,0) AS work_attempts, firm_scope, requested_by_email FROM work_card WHERE id = ?1", cardId))[0]!;
      await runPartnerSessionCard(live, await card());
      const run = (await all<{ id: string }>("SELECT id FROM subscription_seat_run WHERE work_card_id = ?1 ORDER BY created_at DESC, rowid DESC", cardId))[0]!;
      await exec("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3 WHERE id = ?1", run.id, MAC, new Date().toISOString());
      // Wren asks for no email: what the team could not clear still reaches the partner.
      await reportRun(live, { runId: run.id, deviceId: MAC, outputText: JSON.stringify({ phase: "SESSION", status: "ok", email_partner: false,
        asks: [{ words: "Start your day.", status: "DONE", why: "reviewed" }], reply: "Nothing needs you today." }) });
      await runPartnerSessionCard(live, await card());
    };
    try {
      await morning();
      expect((await escalationsDue(env, "west-peek", new Date())).due.length).toBeGreaterThan(0); // the send failed
      up = true;
      await exec("UPDATE work_card SET state = 'DONE' WHERE owner_id = 'aie_wren'");
      await morning();
      const told = sent.filter((m) => m.text.includes("Not cleared by the team"));
      expect(told).toHaveLength(1);
      expect(told[0]!.to).toBe(PARTNER);
      expect(told[0]!.text).toContain("NOT WORKING");
      expect((await lines()).every((l) => l.escalated_at)).toBe(true);
      expect((await escalationsDue(env, "west-peek", new Date())).due).toEqual([]);
      await markEscalated(env, [], new Date());
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
