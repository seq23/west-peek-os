import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { sweepChiefHealth } from "../src/worker/services/chiefHealth";
import { resurfaceStaleBlocks } from "../src/worker/services/blocks";
import { claimNextCard, ringChiefs } from "../src/worker/services/workSweep";

const HOUR = 3_600_000;
let t: TestDb;
let env: Env;
let now: Date;
let n = 0;
let day = 10;
const ago = (hours: number) => new Date(now.getTime() - hours * HOUR).toISOString();
const later = (hours: number) => new Date(now.getTime() + hours * HOUR);

/** The report a partner session stores: a failed one is still REPORTED, with `failed` inside. */
const REPORTS = {
  ok: { phase: "SESSION", status: "ok", asks: [{ words: "TEST ask", status: "DONE", why: "TEST" }] },
  failed: { phase: "SESSION", status: "failed", reason: "The session reached its turn limit.", asks: [] },
  waiting: { phase: "SESSION", status: "failed", reason: "No seat could take the turn.", model_unavailable: true, waits_seconds: 3600, asks: [] },
};
async function turn(chief: string, status: string, hoursAgo: number, report: keyof typeof REPORTS = "ok", taskClass: string | null = "partner-session") {
  await env.WP_OS_DB.prepare(
    `INSERT INTO subscription_seat_run (id, seat, ai_employee_id, task_class, firm_scope, status, output_text, created_at, reported_at, purpose, prompt)
     VALUES (?1, 'claude', ?2, ?3, 'west-peek', ?4, ?5, ?6, ?7, 'test turn', 'test turn')`,
  ).bind(`run_h${++n}`, chief, taskClass, status, status === "REPORTED" ? JSON.stringify(REPORTS[report]) : null, ago(hoursAgo), status === "QUEUED" ? null : ago(hoursAgo)).run();
}
async function wake(hoursAgo: number, filed = true) {
  const id = `jr_h${++n}`;
  await env.WP_OS_DB.prepare(
    `INSERT INTO job_run (id, job_id, idempotency_key, trigger_kind, status, started_at, requested_by)
     SELECT ?1, id, ?1, 'SCHEDULED', 'SUCCEEDED', ?2, 'test' FROM scheduled_job WHERE job_key = 'walker_daily_wake'`,
  ).bind(id, ago(hoursAgo)).run();
  if (filed) await env.WP_OS_DB.prepare("INSERT INTO job_run_artifact (id, run_id, kind, ref_type, ref_id) VALUES (?1, ?2, 'WORK_CARD', 'work_card', 'x')").bind(`a_${id}`, id).run();
}
const cards = async () =>
  (await env.WP_OS_DB.prepare("SELECT id, title, owner_id, state, block_reason, block_who, requested_by_email, block_raw FROM work_card WHERE kind = 'CHIEF_HEALTH' ORDER BY created_at")
    .all<{ id: string; title: string; owner_id: string; state: string; block_reason: string; block_who: string; requested_by_email: string | null; block_raw: string }>()).results ?? [];

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await disposeTestDb(t);
});
beforeEach(async () => {
  env = makeTestEnv(t.db);
  // Each test starts clean, ten days after the last, so no turn, wake, card or hourly claim carries over.
  for (const sql of ["DELETE FROM subscription_seat_run", "DELETE FROM job_run_artifact", "DELETE FROM job_run", "DELETE FROM work_card WHERE kind = 'CHIEF_HEALTH'"]) {
    await env.WP_OS_DB.prepare(sql).run();
  }
  now = new Date(Date.UTC(2027, 0, (day += 10), 20, 0, 0));
});

describe("the hourly check on Wren and Walker", () => {
  it("pages for a turn nothing has picked up, and says nothing about a busy chief", async () => {
    await turn("aie_walker", "QUEUED", 7);
    await turn("aie_wren", "QUEUED", 1);
    await turn("aie_wren", "REPORTED", 0.5);
    expect((await sweepChiefHealth(env, now)).raised).toEqual(["Walker quiet"]);
    const [card, ...rest] = await cards();
    expect(rest).toEqual([]);
    expect(card).toMatchObject({ owner_id: "aie_walker", state: "BLOCKED", block_reason: "found_not_working", block_who: "ENGINEER", requested_by_email: null, title: "Walker has gone quiet" });
    expect(card!.block_raw).toContain("nothing has picked it up");
  });

  it("is one card for one fault, climbs the ladder once, and is never run as a task or reminded to a partner", async () => {
    await turn("aie_walker", "QUEUED", 7);
    await sweepChiefHealth(env, now);
    expect((await sweepChiefHealth(env, later(1))).raised).toEqual([]);
    expect((await sweepChiefHealth(env, later(13))).raised).toEqual([]);
    const [card] = await cards();
    await ringChiefs(env, later(1));
    const held = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_developer_held'").bind(card!.id).first<{ n: number }>();
    expect(held!.n).toBe(1);
    expect((await resurfaceStaleBlocks(env, later(72))).map((c) => c.id)).not.toContain(card!.id);
    // Sent back to the queue by "try again": still not work anybody runs.
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN', lease_until = NULL WHERE id = ?1").bind(card!.id).run();
    expect((await claimNextCard(env, later(72)))?.id).not.toBe(card!.id);
  });

  it("pages when a daily wake that filed a turn got no report, and clears itself once one does", async () => {
    await wake(7);
    await sweepChiefHealth(env, now);
    expect((await cards()).map((c) => c.state)).toEqual(["BLOCKED"]);
    await turn("aie_walker", "REPORTED", -0.5);
    expect((await sweepChiefHealth(env, later(1))).cleared).toEqual(["Walker quiet"]);
    expect((await cards()).map((c) => c.state)).toEqual(["DONE"]);
    // Quiet again the same morning: no second page until twelve hours after the last one.
    await turn("aie_walker", "QUEUED", 7);
    expect((await sweepChiefHealth(env, later(2))).raised).toEqual([]);
    expect((await sweepChiefHealth(env, later(14))).raised).toEqual(["Walker quiet"]);
  });

  it("does not page for a wake that was skipped, one still inside the window, or one already answered", async () => {
    await wake(9, false);
    expect((await sweepChiefHealth(env, now)).raised).toEqual([]);
    now = later(24);
    await wake(1);
    await turn("aie_walker", "REPORTED", 0.5);
    await turn("aie_walker", "REPORTED", 2);
    expect((await sweepChiefHealth(env, now)).raised).toEqual([]);
  });

  it("pages for three failed turns in a row, not for failures broken by a report", async () => {
    for (const h of [1, 2, 3]) await turn("aie_walker", "FAILED", h);
    await turn("aie_wren", "FAILED", 1);
    await turn("aie_wren", "REPORTED", 2);
    await turn("aie_wren", "FAILED", 3);
    await turn("aie_wren", "FAILED", 4);
    expect((await sweepChiefHealth(env, now)).raised).toEqual(["Walker stuck"]);
  });

  it("pages for three sessions that failed but were reported, which the run's status alone would call fine", async () => {
    for (const h of [1, 2, 3]) await turn("aie_walker", "REPORTED", h, "failed");
    for (const h of [1, 2, 3]) await turn("aie_wren", "REPORTED", h, "waiting");
    await sweepChiefHealth(env, now);
    expect((await cards()).map((c) => c.title)).toEqual([expect.stringContaining("Walker")]);
  });

  it("passes over a used-up seat between failures, which is neither a success nor an end to the run", async () => {
    for (const h of [1, 3, 4]) await turn("aie_walker", "REPORTED", h, "failed");
    await turn("aie_walker", "REPORTED", 2, "waiting");
    await sweepChiefHealth(env, now);
    expect((await cards()).map((c) => c.title)).toEqual([expect.stringContaining("Walker")]);
  });

  it("an answer read carrying the chief's id does not answer a wake or break up a run of failures", async () => {
    await wake(7);
    for (const h of [3, 2, 1]) await turn("aie_walker", "FAILED", h);
    await turn("aie_walker", "REPORTED", 0.5, "ok", null);
    await sweepChiefHealth(env, now);
    expect((await cards()).map((c) => c.title)).toEqual([expect.stringContaining("Walker"), expect.stringContaining("Walker")]);
  });

  it("pages for a chief taking far more turns than usual, not for a busy day", async () => {
    for (let i = 0; i < 151; i++) await turn("aie_walker", "REPORTED", 1);
    for (let i = 0; i < 100; i++) await turn("aie_wren", "REPORTED", 1);
    expect((await sweepChiefHealth(env, now)).raised).toEqual(["Walker costly"]);
  });

  it("says not checked when a fact cannot be read, raising and clearing nothing", async () => {
    await turn("aie_walker", "QUEUED", 7);
    await sweepChiefHealth(env, now);
    const blind = { ...env, WP_OS_DB: new Proxy(env.WP_OS_DB, { get: (db, key) => key === "prepare" ? (sql: string) => { if (sql.includes("subscription_seat_run")) throw new Error("unreadable"); return db.prepare(sql); } : Reflect.get(db, key) }) } as Env;
    const out = await sweepChiefHealth(blind, later(1));
    expect(out.notChecked).toContain("Walker quiet");
    expect([...out.raised, ...out.cleared]).toEqual([]);
    expect((await cards()).map((c) => c.state)).toEqual(["BLOCKED"]);
  });

  it("looks at nothing while the chief's wake is paused", async () => {
    await turn("aie_walker", "QUEUED", 7);
    await env.WP_OS_DB.prepare("UPDATE scheduled_job SET status = 'PAUSED' WHERE job_key = 'walker_daily_wake'").run();
    expect((await sweepChiefHealth(env, now)).raised).toEqual([]);
    await env.WP_OS_DB.prepare("UPDATE scheduled_job SET status = 'ACTIVE' WHERE job_key = 'walker_daily_wake'").run();
  });
});
