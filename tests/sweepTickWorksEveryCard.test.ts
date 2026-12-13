import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { HELD_MINUTES, SWEEP_TICK_BUDGET_MS, sweepIdentity, sweepTick } from "../src/worker/services/workSweep";
import { reportRun } from "../src/worker/ai/subscriptionSeats";
import { occurrenceKey, runJob, type ScheduledJobRow } from "../src/worker/services/jobs";
import { workSweepDueNow } from "../src/worker/services/sweepNow";

/**
 * 11 Dec 2026, Sequoia's TEST "Wren and Walker, one line each" (wc_dffc9730, wc_0ce46901). One card per five-minute
 * tick, plus a Mac hold that outlived its run: Wren's one line was ready at 20:58:42 and emailed at 21:09, and
 * Walker's hand-off had not started at 21:15 because Porter's older card had the tick.
 */
let t: TestDb;
let env: Env;
const NOW = new Date("2026-12-11T21:00:00.000Z");

async function card(title: string): Promise<string> {
  const c = await createWorkCardInternal(env, sweepIdentity(), { title, description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
  return c.id;
}
const stateOf = async (id: string) =>
  (await env.WP_OS_DB.prepare("SELECT state, lease_until FROM work_card WHERE id = ?1").bind(id).first<{ state: string; lease_until: string | null }>())!;
const finish = async (e: Env, _ctx: unknown, cardId: string) => {
  await e.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE', next_action = NULL WHERE id = ?1").bind(cardId).run();
  return { finished: true, blocked: false, detail: "done", steps: [{ action: "done", detail: "done" }] };
};

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
});
afterAll(async () => {
  await disposeTestDb(t);
});

describe("one tick works every card it has time for", () => {
  it("three quick cards are all worked in the same tick, oldest first", async () => {
    const ids = [await card("Porter's site change"), await card("Walker's one line"), await card("A third")];
    const out = await sweepTick(env, NOW, { general: finish });
    expect(out.cards.map((c) => c.id)).toEqual(ids);
    for (const id of ids) expect((await stateOf(id)).state).toBe("DONE");
    expect(out.summary).toMatch(/3 cards/);
  });

  it("a card that uses the tick's budget leaves the next card for the next tick, as before", async () => {
    const first = await card("A long model step");
    const second = await card("Waits its turn");
    let ms = 0;
    const out = await sweepTick(env, NOW, {
      general: async (e, ctx, id) => { ms += SWEEP_TICK_BUDGET_MS + 1; return finish(e, ctx, id); },
    }, { clock: () => ms });
    expect(out.cards.map((c) => c.id)).toEqual([first]);
    expect((await stateOf(second)).state).toBe("OPEN");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(second).run();
  });

  it("a card handed back with no hold is not worked twice in one tick", async () => {
    const id = await card("Progresses without a hold");
    let calls = 0;
    const out = await sweepTick(env, NOW, {
      general: async () => { calls += 1; return { finished: false, blocked: false, detail: "more to do", steps: [{ action: "step", detail: "more to do" }] }; },
    });
    expect(out.cards.map((c) => c.id)).toEqual([id]);
    expect(calls).toBeLessThanOrEqual(2);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(id).run();
  });
});

describe("a Mac hold ends with its run", () => {
  it("the report frees the card at once, so the next tick reads it", async () => {
    const id = await card("Wren's one line");
    const held = new Date(NOW.getTime() + HELD_MINUTES * 60_000).toISOString();
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'IN_PROGRESS', lease_until = ?2 WHERE id = ?1").bind(id, held).run();
    await env.WP_OS_DB.prepare(
      `INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, work_card_id, firm_scope, status, run_kind, claimed_by, created_at)
       VALUES ('ccr_wren_line', 'claude_code', 'Wren session: email', 'p', 'PUBLIC_MODEL_APPROVED', ?1, 'west-peek', 'CLAIMED', 'LOCAL_JOB', 'mac-1', ?2)`,
    ).bind(id, NOW.toISOString()).run();
    const out = await reportRun(env, { runId: "ccr_wren_line", deviceId: "mac-1", outputText: "{\"status\":\"ok\"}" }, new Date(NOW.getTime() + 60_000));
    expect(out.accepted).toBe(true);
    expect((await stateOf(id)).lease_until).toBeNull();
  });

  it("an ANSWER run never touches a card's lease", async () => {
    const id = await card("Claimed by a tick");
    const lease = new Date(NOW.getTime() + 15 * 60_000).toISOString();
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'IN_PROGRESS', lease_until = ?2 WHERE id = ?1").bind(id, lease).run();
    await env.WP_OS_DB.prepare(
      `INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, work_card_id, firm_scope, status, run_kind, claimed_by, created_at)
       VALUES ('ccr_answer', 'claude_code', 'a step', 'p', 'PUBLIC_MODEL_APPROVED', ?1, 'west-peek', 'CLAIMED', 'ANSWER', 'mac-1', ?2)`,
    ).bind(id, NOW.toISOString()).run();
    await reportRun(env, { runId: "ccr_answer", deviceId: "mac-1", outputText: "answer" }, new Date(NOW.getTime() + 60_000));
    expect((await stateOf(id)).lease_until).toBe(lease);
  });
});

/** 13 Dec 2026, Scooter's "Remove from line" (wc_55eb94a3): built at 19:44:26, its preview emailed at 19:48:35. */
describe("finished work is read on the next minute's tick, not up to five minutes later", () => {
  const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
  const sweepRow = async () =>
    (await env.WP_OS_DB.prepare("SELECT * FROM scheduled_job WHERE job_key = 'employee_work_sweep'").first<ScheduledJobRow>())!;
  const dueAt = (iso: string, status = "ACTIVE") =>
    env.WP_OS_DB.prepare("UPDATE scheduled_job SET next_run_at = ?1, status = ?2 WHERE job_key = 'employee_work_sweep'").bind(iso, status).run();
  const macRun = async (id: string, kind: string) => {
    const c = await card(`Work for ${id}`);
    await env.WP_OS_DB.prepare(
      `INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, work_card_id, firm_scope, status, run_kind, claimed_by, created_at)
       VALUES (?1, 'claude_code', 'Porter: BUILD', 'p', 'PUBLIC_MODEL_APPROVED', ?2, 'west-peek', 'CLAIMED', ?3, 'mac-1', ?4)`,
    ).bind(id, c, kind, NOW.toISOString()).run();
  };

  it("a Mac job's report makes the sweep due now, and that early run is a new run, not a repeat", async () => {
    await dueAt(at(5).toISOString());
    await macRun("ccr_button", "LOCAL_JOB");
    await reportRun(env, { runId: "ccr_button", deviceId: "mac-1", outputText: "{}" }, at(1));
    const job = await sweepRow();
    expect(job.next_run_at).toBe(at(1).toISOString());
    // Same five-minute window as the run before it: one slot a minute keeps the two apart.
    expect(occurrenceKey(job, at(1))).not.toBe(occurrenceKey(job, at(0)));
    const run = async (when: Date) => runJob(env, { type: "SYSTEM", roles: [], firmScopes: ["west-peek"] }, job.id, { trigger: "SCHEDULED", now: when });
    expect((await run(at(0))).replayed).toBe(false);
    expect((await run(at(1))).replayed).toBe(false);
    expect((await run(at(1))).replayed).toBe(true);
  });

  it("an answer run, a sweep already due and a paused sweep are left as they are", async () => {
    await dueAt(at(5).toISOString());
    await macRun("ccr_plain_answer", "ANSWER");
    await reportRun(env, { runId: "ccr_plain_answer", deviceId: "mac-1", outputText: "x" }, at(1));
    expect((await sweepRow()).next_run_at).toBe(at(5).toISOString());
    await dueAt(at(-3).toISOString());
    await workSweepDueNow(env, at(1));
    expect((await sweepRow()).next_run_at).toBe(at(-3).toISOString());
    await dueAt(at(5).toISOString(), "PAUSED");
    await workSweepDueNow(env, at(1));
    expect((await sweepRow()).next_run_at).toBe(at(5).toISOString());
    await dueAt(at(5).toISOString());
  });
});
