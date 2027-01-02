import { continueOwnCheck } from "../src/worker/services/dailySessions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { JOB_SILENCE_MS, claimRun, parkRun, progressRun, reapSeatRuns, reportRun } from "../src/worker/ai/subscriptionSeats";
import { sweepAgentWake } from "../src/worker/services/agentWake";
import { macIsAway, ringForSession } from "../src/worker/services/runnerKick";
import { GITHUB_DEVICE } from "../src/shared/work/agentWake";
import { setChiefSwitch } from "../src/worker/services/chiefReplies";
import { sweepChiefHealth } from "../src/worker/services/chiefHealth";
import { handStuckToChief } from "../src/worker/services/workSweep";
import { openPartnerSession, redirectSession, runPartnerSessionCard, saveSessionAsk, steerChiefAfterApproval } from "../src/worker/services/partnerSession";
import { chiefSessionFor } from "../src/shared/work/chiefOfStaff";
import { appendEvent } from "../src/worker/events";
import { judgeAsleep } from "../src/shared/work/chiefHealth";
import { WAKE } from "../src/shared/work/agentWake";
import { PARTNERS } from "../src/shared/registry/partners";

vi.mock("../src/worker/ai/runAi", async (real) => ({
  ...(await real<typeof import("../src/worker/ai/runAi")>()),
  runAi: async () => ({ run: { id: "run_none", status: "FAILED", output_text: null, failure_reason: "no model in this test" } }),
}));

/*
 * WHEN AN AGENT IS WOKEN (1 Jan 2027): an urgent ask goes to GitHub after two minutes, a free check each minute wakes
 * once per waiting item, and a chief who has finished nothing for four hours gets one short look.
 */
let t: TestDb;
let env: Env;
let github: ReturnType<typeof vi.fn>;
let seq = 0;
const partner = PARTNERS[0]!;
const MAC = "mac-fixture-jobs";
const T0 = Date.parse("2027-01-05T03:00:00.000Z"); // a night hour: West Peek OS has no quiet hours
const at = (seconds: number) => new Date(T0 + seconds * 1000);
const iso = (seconds: number) => at(seconds).toISOString();
const run = (sql: string, ...binds: unknown[]) => t.db.prepare(sql).bind(...binds).run();
const first = <T>(sql: string, ...binds: unknown[]) => t.db.prepare(sql).bind(...binds).first<T>();
const count = async (sql: string, ...binds: unknown[]) => Number((await first<{ n: number }>(sql, ...binds))!.n);

beforeEach(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_WAKE_DISPATCH_TOKEN: "wake" } as Partial<Env>);
  await run("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')");
  await run("UPDATE scheduled_job SET status = 'ACTIVE', next_run_at = ?1 WHERE job_key = 'employee_work_sweep'", iso(3600));
  github = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", github);
});
afterEach(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

async function card(over: { asked?: string | null; state?: string; owner?: string; blockedAt?: string | null; kind?: string } = {}): Promise<string> {
  const id = `wc_wake_${++seq}`;
  await run(
    `INSERT INTO work_card (id, firm_scope, title, state, owner_type, owner_id, kind, created_by, requested_by_email, blocked_at, created_at, updated_at, block_trying, block_stopped, block_needed, block_who, block_actions_json)
     VALUES (?1, 'west-peek', 'Fixture', ?2, 'AI', ?3, ?4, 'test', ?5, ?6, ?7, ?7, 'a', 'b', 'c', 'ENGINEER', '[{}]')`,
    id, over.state ?? "IN_PROGRESS", over.owner ?? "aie_wren", over.kind ?? "PARTNER_SESSION", over.asked === undefined ? partner.email : over.asked, over.blockedAt ?? null, iso(0),
  );
  return id;
}
/** One queued session run created at T0, as if parking itself had rung nothing. */
async function queued(cardId: string): Promise<string> {
  const id = await parkRun(makeTestEnv(t.db), {
    seat: "claude_code", purpose: "p", prompt: "x", modelAccess: "PUBLIC_MODEL_APPROVED", workCardId: cardId, runKind: "LOCAL_JOB", maxSeconds: 3600,
    jobJson: JSON.stringify({ card_kind: "PARTNER_SESSION", phase: "SESSION" }),
  });
  await run("UPDATE subscription_seat_run SET created_at = ?2, github_rung_at = NULL, github_ring_error = NULL, ai_employee_id = 'aie_wren' WHERE id = ?1", id, iso(0));
  return id;
}
const macSeenAt = (seconds: number) =>
  run("INSERT OR REPLACE INTO subscription_seat_device (seat, device_id, last_seen_at) VALUES ('claude_code', ?1, ?2)", MAC, iso(seconds));
const ring = (id: string, seconds: number) => ringForSession(env, id, at(seconds), github as unknown as typeof fetch);
const claim = (lane: "mac" | "github", seconds: number) =>
  claimRun(env, lane === "mac" ? MAC : GITHUB_DEVICE, ["claude_code"], at(seconds), ["LOCAL_JOB"], false, lane);

describe("the two-minute handoff", () => {
  it("rings GitHub for an urgent ask at two minutes, not before, with the Mac up", async () => {
    const id = await queued(await card());
    await macSeenAt(110);
    expect(await ring(id, 119)).toBe("not now");
    expect(await ring(id, 121)).toBe("rung");
    expect(github).toHaveBeenCalledTimes(1);
  });

  it("gives routine work ten minutes", async () => {
    const id = await queued(await card({ asked: null }));
    await macSeenAt(590);
    expect(await ring(id, 121)).toBe("not now");
    expect(await ring(id, 599)).toBe("not now");
    expect(await ring(id, 601)).toBe("rung");
  });

  it("calls the Mac away after two silent minutes and rings at once", async () => {
    await macSeenAt(0);
    expect(await macIsAway(env, at(119))).toBe(false);
    expect(await macIsAway(env, at(121))).toBe(true);
    const id = await queued(await card({ asked: null }));
    expect(await ring(id, 121)).toBe("rung");
  });

  it("goes back to ten and three minutes with the handoff switch off", async () => {
    await setChiefSwitch(env, "aie_wren", "fast_pickup_off", true, "test");
    const id = await queued(await card());
    await macSeenAt(0);
    expect(await ring(id, 150)).toBe("not now");
    await macSeenAt(590);
    expect(await ring(id, 599)).toBe("not now");
    expect(await ring(id, 601)).toBe("rung");
  });

  it("lets exactly one of the Mac and GitHub claim an urgent run, and GitHub only after two minutes", async () => {
    await queued(await card());
    await macSeenAt(100);
    expect(await claim("github", 119)).toBeNull();
    await macSeenAt(120);
    const both = await Promise.all([claim("mac", 121), claim("github", 121)]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await count("SELECT COUNT(*) AS n FROM subscription_seat_run WHERE status = 'CLAIMED'")).toBe(1);
  });

  it("lets a GitHub runner claim an urgent run at two minutes with the Mac still up", async () => {
    await queued(await card());
    await macSeenAt(110);
    expect(await claim("github", 121)).not.toBeNull();
  });

  it("counts a 200 from GitHub as a start too", async () => {
    const id = await queued(await card());
    github.mockImplementation(async () => new Response("{}", { status: 200 }));
    expect(await ring(id, 121)).toBe("rung");
  });

  it("sends a start GitHub accepted and never ran once more each ten minutes", async () => {
    const id = await queued(await card());
    expect(await ring(id, 121)).toBe("rung");
    expect(await ring(id, 700)).toBe("not now");
    expect(await ring(id, 722)).toBe("rung");
    expect(await ring(id, 782)).toBe("not now");
    expect(github).toHaveBeenCalledTimes(2);
    expect(await ring(id, 1322)).toBe("rung");
    expect(github).toHaveBeenCalledTimes(3);
  });

  it("stops sending after three repeat starts, however long nothing comes", async () => {
    const id = await queued(await card());
    for (const s of [121, 722, 1322, 1922]) expect(await ring(id, s)).toBe("rung");
    for (const s of [2522, 3722, 86400]) expect(await ring(id, s)).toBe("not now");
    expect(github).toHaveBeenCalledTimes(4);
  });

  it("refuses a late GitHub failure for a run the Mac has since taken, so it is not run twice", async () => {
    const id = await queued(await card());
    await macSeenAt(110);
    expect(await claim("github", 121)).not.toBeNull();
    await reapSeatRuns(env, at(121 + JOB_SILENCE_MS / 1000 + 60));
    expect(await claim("mac", 800)).not.toBeNull();
    expect((await progressRun(env, { runId: id, deviceId: GITHUB_DEVICE }, at(860))).accepted).toBe(false);
    expect((await reportRun(env, { runId: id, deviceId: GITHUB_DEVICE, error: "the runner failed" }, at(920))).accepted).toBe(false);
    expect(await first("SELECT status, claimed_by FROM subscription_seat_run WHERE id = ?1", id)).toEqual({ status: "CLAIMED", claimed_by: MAC });
  });

  it("does not send again once a GitHub runner has been heard", async () => {
    const id = await queued(await card());
    await ring(id, 121);
    await run("INSERT INTO subscription_seat_device (seat, device_id, last_seen_at) VALUES ('claude_code', 'gh-runner-jobs', ?1)", iso(200));
    expect(await ring(id, 800)).toBe("not now");
    expect(github).toHaveBeenCalledTimes(1);
  });
});

const wakes = () => count("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'agent.wake'");
const looksFiled = () => count("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'agent.look' AND object_id = 'aie_wren'");
const stamp = () => first<{ value: string }>("SELECT value FROM agent_wake_setting WHERE chief_id = '*' AND key = 'check_ok_at'");
/** Only Wren's looks are counted here; Walker's is switched off so each case reads one chief. */
const onlyWren = () => setChiefSwitch(env, "aie_walker", "looks_off", true, "test");

describe("the free minute check", () => {
  beforeEach(async () => {
    await onlyWren();
    await setChiefSwitch(env, "aie_wren", "looks_off", true, "test");
  });

  it("wakes the sweep once for a stuck card, and again only when it is stuck anew", async () => {
    const id = await card({ state: "BLOCKED", owner: "aie_porter", kind: "TASK", blockedAt: iso(-30) });
    expect((await sweepAgentWake(env, at(0))).woken).toBe(1);
    const pulled = await first<{ next_run_at: string }>("SELECT next_run_at FROM scheduled_job WHERE job_key = 'employee_work_sweep'");
    expect(pulled!.next_run_at < iso(0)).toBe(true);
    for (const s of [60, 120, 3600]) expect((await sweepAgentWake(env, at(s))).woken).toBe(0);
    await run("UPDATE work_card SET blocked_at = ?2 WHERE id = ?1", id, iso(3700));
    expect((await sweepAgentWake(env, at(3760))).woken).toBe(1);
    expect(await wakes()).toBe(2);
  });

  it("records whether an event or the check woke it", async () => {
    await card({ state: "BLOCKED", owner: "aie_porter", kind: "TASK", blockedAt: iso(-30) });
    await card({ state: "BLOCKED", owner: "aie_porter", kind: "TASK", blockedAt: iso(-900) });
    await sweepAgentWake(env, at(0));
    const rows = await t.db.prepare("SELECT json_extract(payload_json, '$.reason') AS reason FROM event_record WHERE event_type = 'agent.wake' ORDER BY 1").all<{ reason: string }>();
    expect(rows.results!.map((r) => r.reason)).toEqual(["check", "event"]);
  });

  it("reads at most twenty of one kind in a tick", async () => {
    for (let i = 0; i < 25; i++) await card({ state: "BLOCKED", owner: "aie_porter", kind: "TASK", blockedAt: iso(-i) });
    expect((await sweepAgentWake(env, at(0))).woken).toBe(20);
    expect((await sweepAgentWake(env, at(60))).woken).toBe(5);
  });

  const sweepJob = async () => (await first<{ id: string }>("SELECT id FROM scheduled_job WHERE job_key = 'employee_work_sweep'"))!.id;
  const sweepRuns = async (n: number, seconds: number, status = "SUCCEEDED") => {
    const job = await sweepJob();
    for (let i = 0; i < n; i++)
      await run(
        "INSERT INTO job_run (id, job_id, firm_scope, idempotency_key, status, trigger_kind, requested_by, started_at) VALUES (?1, ?2, 'west-peek', ?1, ?3, 'SCHEDULED', 'test', ?4)",
        `jr_wake_${++seq}`, job, status, iso(seconds),
      );
  };
  const sweepDue = async () => (await first<{ next_run_at: string }>("SELECT next_run_at FROM scheduled_job WHERE job_key = 'employee_work_sweep'"))!.next_run_at;

  it("wakes once for an ask that keeps stopping, not every minute", async () => {
    const id = await card();
    let woken = 0;
    for (let i = 0; i < 30; i++) {
      await run("UPDATE work_card SET work_attempts = ?2, updated_at = ?3 WHERE id = ?1", id, i % 3, iso(60 * i));
      woken += (await sweepAgentWake(env, at(60 * i))).woken;
    }
    expect(woken).toBe(1);
  });

  it("never wakes the sweep for a card whose attempts are spent", async () => {
    const id = await card();
    await run("UPDATE work_card SET work_attempts = 3 WHERE id = ?1", id);
    expect((await sweepAgentWake(env, at(0))).woken).toBe(0);
  });

  it("never wakes the sweep for its own failed run, so a failing sweep keeps its five minutes", async () => {
    await sweepRuns(1, -30, "FAILED");
    expect((await sweepAgentWake(env, at(0))).woken).toBe(0);
    expect(await sweepDue()).toBe(iso(3600));
  });

  it("stops pulling the sweep forward once it has run thirty times in the hour", async () => {
    await sweepRuns(WAKE.sweepRunsPerHour - 1, -600);
    await card({ state: "BLOCKED", owner: "aie_porter", kind: "TASK", blockedAt: iso(-30) });
    await sweepAgentWake(env, at(0));
    expect(await sweepDue()).toBe(iso(-300));
    await run("UPDATE scheduled_job SET next_run_at = ?1 WHERE job_key = 'employee_work_sweep'", iso(3600));
    await sweepRuns(1, -30);
    await card({ state: "BLOCKED", owner: "aie_porter", kind: "TASK", blockedAt: iso(30) });
    await sweepAgentWake(env, at(60));
    expect(await sweepDue()).toBe(iso(3600));
  });

  it("moves no other job's clock, so the minute check never runs the hourly lanes", async () => {
    await run("UPDATE scheduled_job SET status = 'ACTIVE', next_run_at = ?1 WHERE schedule_kind <> 'ON_REQUEST'", iso(3600));
    const others = async () => (await t.db.prepare("SELECT job_key, next_run_at FROM scheduled_job WHERE job_key <> 'employee_work_sweep' ORDER BY 1").all()).results;
    const before = await others();
    expect(before.length).toBeGreaterThan(5);
    await card({ state: "BLOCKED", owner: "aie_porter", kind: "TASK", blockedAt: iso(-30) });
    expect((await sweepAgentWake(env, at(0))).woken).toBe(1);
    expect(await others()).toEqual(before);
  });

  it("reads open work only, not thousands of closed rows, on an idle minute", async () => {
    await setChiefSwitch(env, "aie_wren", "looks_off", false, "test");
    const old = "2026-11-01T00:00:00.000Z";
    const many = (sql: string) => run(`WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 2000) ${sql}`);
    await many(`INSERT INTO work_card (id, firm_scope, title, state, owner_type, owner_id, created_by, created_at, updated_at)
      SELECT 'old_' || i, 'west-peek', 'x', 'DONE', 'AI', 'aie_wren', 'test', '${old}', '${old}' FROM s`);
    await many(`INSERT INTO job_run (id, job_id, firm_scope, idempotency_key, status, trigger_kind, requested_by, started_at)
      SELECT 'jr_old_' || i, '${await sweepJob()}', 'west-peek', 'old' || i, 'FAILED', 'SCHEDULED', 'test', '${old}' FROM s`);
    await many(`INSERT INTO event_record (id, firm_scope, event_type, actor_type, actor_id, object_type, object_id, payload_json, created_at)
      SELECT 'ev_old_' || i, 'west-peek', 'agent.look', 'system', 'x', 'ai_employee', 'aie_wren', '{"at":"${old}"}', '${old}' FROM s`);
    await many(`INSERT INTO subscription_seat_run (id, seat, status, purpose, prompt, model_access, run_kind, max_seconds, ai_employee_id, reported_at, created_at)
      SELECT 'sr_old_' || i, 'claude_code', 'REPORTED', 'p', 'x', 'PUBLIC_MODEL_APPROVED', 'LOCAL_JOB', 100, 'aie_wren', '${old}', '${old}' FROM s`);
    await sweepAgentWake(env, at(0));
    let rows = 0;
    const counted = (statement: any): any => ({
      bind: (...values: unknown[]) => counted(statement.bind(...values)),
      run: async () => { const out = await statement.run(); rows += out.meta.rows_read; return out; },
      all: async () => { const out = await statement.all(); rows += out.meta.rows_read; return out; },
      first: async (column?: string) => {
        const out = await statement.all();
        rows += out.meta.rows_read;
        const row = out.results[0] ?? null;
        return column && row ? row[column] : row;
      },
    });
    const db = new Proxy(t.db as any, { get: (d, k) => (k === "prepare" ? (sql: string) => counted(d.prepare(sql)) : typeof d[k] === "function" ? d[k].bind(d) : d[k]) });
    expect((await sweepAgentWake(makeTestEnv(db), at(60))).failed).toEqual([]);
    expect(rows).toBeGreaterThan(0);
    expect(rows).toBeLessThan(400);
  }, 120_000);

  it("says what it could not read, never nothing waiting, and leaves its stamp old", async () => {
    await sweepAgentWake(env, at(0));
    expect((await stamp())!.value).toBe(iso(0));
    await run("ALTER TABLE job_run RENAME TO job_run_away");
    const out = await sweepAgentWake(env, at(60));
    expect(out.failed).toContain("waiting items");
    expect((await stamp())!.value).toBe(iso(0));
  });
});

describe("the four-hour look", () => {
  beforeEach(onlyWren);
  const finishedTurn = async (seconds: number, status = "ok") => {
    const id = await queued(await card({ state: "DONE" }));
    await run("UPDATE subscription_seat_run SET status = 'REPORTED', reported_at = ?2, output_text = ?3 WHERE id = ?1", id, iso(seconds), JSON.stringify({ phase: "SESSION", status }));
  };
  /** Close the open look without a finished turn, as a run that never got a seat does. */
  const closeLooks = () => run("UPDATE work_card SET state = 'CANCELLED' WHERE title = 'Wren look'");

  it("is filed four hours after the last finished turn, not before", async () => {
    await finishedTurn(0);
    expect((await sweepAgentWake(env, at(WAKE.lookAfterSeconds - 60))).looks).toEqual([]);
    expect((await sweepAgentWake(env, at(WAKE.lookAfterSeconds + 60))).looks).toEqual(["Wren"]);
  });

  it("does not count a report that says it failed as a finished turn", async () => {
    await finishedTurn(0, "failed");
    expect((await sweepAgentWake(env, at(60))).looks).toEqual(["Wren"]);
  });

  it("never has two waiting, and files one after a long outage", async () => {
    expect((await sweepAgentWake(env, at(0))).looks).toEqual(["Wren"]);
    expect((await sweepAgentWake(env, at(7200))).looks).toEqual([]);
    await closeLooks();
    expect((await sweepAgentWake(env, at(48 * 3600))).looks).toEqual(["Wren"]);
    expect((await sweepAgentWake(env, at(48 * 3600 + 60))).looks).toEqual([]);
    expect(await looksFiled()).toBe(2);
  });

  it("waits an hour after a look that did not finish, and stops at six a day", async () => {
    await sweepAgentWake(env, at(3000)); // late in the clock hour, so the next tick below is a new one
    await closeLooks();
    expect((await sweepAgentWake(env, at(3700))).looks).toEqual([]);
    for (let i = 1; i < 6; i++) {
      expect((await sweepAgentWake(env, at(3000 + i * 3700))).looks).toEqual(["Wren"]);
      await closeLooks();
    }
    expect((await sweepAgentWake(env, at(3000 + 6 * 3700))).looks).toEqual([]);
    expect(await looksFiled()).toBe(6);
  });

  it("is not filed for a chief whose partner stopped its reminders", async () => {
    await setChiefSwitch(env, "aie_wren", "reminders_off", true, "test");
    expect((await sweepAgentWake(env, at(0))).looks).toEqual([]);
    await setChiefSwitch(env, "aie_wren", "reminders_off", false, "test");
    expect((await sweepAgentWake(env, at(60))).looks).toEqual(["Wren"]);
  });

  it("is not filed with looks switched off or the seat not active", async () => {
    await setChiefSwitch(env, "aie_wren", "looks_off", true, "test");
    expect((await sweepAgentWake(env, at(0))).looks).toEqual([]);
    await setChiefSwitch(env, "aie_wren", "looks_off", false, "test");
    await run("UPDATE ai_employee SET status = 'INACTIVE' WHERE id = 'aie_wren'");
    expect((await sweepAgentWake(env, at(60))).looks).toEqual([]);
  });

  const lookCard = async () => (await first<{ id: string; title: string; kind: string; owner_id: string; state: string; work_attempts: number; firm_scope: string; requested_by_email: string | null; next_action: string | null }>(
    "SELECT id, title, kind, owner_id, state, COALESCE(work_attempts,0) AS work_attempts, firm_scope, requested_by_email, next_action FROM work_card WHERE title = 'Wren look' ORDER BY created_at DESC LIMIT 1"))!;
  /** The real path: file the look, let the sweep's runner park it, claim it, report it, and pick the report up. */
  async function lookRun(report: Record<string, unknown>) {
    await sweepAgentWake(env, new Date());
    const filed = await lookCard();
    await runPartnerSessionCard(env, filed as never);
    const parked = (await first<{ id: string }>("SELECT id FROM subscription_seat_run WHERE work_card_id = ?1", filed.id))!;
    await run("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3 WHERE id = ?1", parked.id, MAC, new Date().toISOString());
    expect((await reportRun(env, { runId: parked.id, deviceId: MAC, outputText: JSON.stringify(report) })).accepted).toBe(true);
    const out = await runPartnerSessionCard(env, (await lookCard()) as never);
    return { out, card: await lookCard(), runs: await count("SELECT COUNT(*) AS n FROM subscription_seat_run WHERE work_card_id = ?1", filed.id) };
  }
  const told = () => count("SELECT COUNT(*) AS n FROM notification WHERE object_type = 'work_card'");

  it("ends done with its one line when there is nothing to do: no retry, no block, nobody told", async () => {
    const before = await told();
    const { out, card: done, runs } = await lookRun({ phase: "SESSION", status: "ok", asks: [{ words: "Look", status: "DONE", why: "nothing waits" }], reply: "Nothing needs me.\nMore." });
    expect(out).toMatchObject({ finished: true, blocked: false });
    expect(done).toMatchObject({ state: "DONE", next_action: "Nothing needs me.", requested_by_email: null });
    expect(runs).toBe(1);
    expect(await told()).toBe(before);
  });

  it("closes a failed look without a retry or a block", async () => {
    const before = await told();
    const { out, card: closed, runs } = await lookRun({ phase: "SESSION", status: "failed", reason: "no seat" });
    expect(out).toMatchObject({ finished: true, blocked: false });
    expect(closed.state).toBe("CANCELLED");
    expect(closed.next_action).toContain("did not finish: no seat");
    expect(runs).toBe(1);
    expect(await told()).toBe(before);
  });

  it("is closed, not blocked, when it cannot run at all", async () => {
    await sweepAgentWake(env, new Date());
    const filed = await lookCard();
    await runPartnerSessionCard(env, filed as never);
    await run("DELETE FROM subscription_seat_run WHERE work_card_id = ?1", filed.id);
    await run("UPDATE partner_session SET requested_by = 'nobody@example.com', current_run_id = NULL WHERE work_card_id = ?1", filed.id);
    const before = await told();
    const out = await runPartnerSessionCard(env, (await lookCard()) as never);
    expect(out).toMatchObject({ finished: true, blocked: false });
    expect((await lookCard()).state).toBe("CANCELLED");
    expect(await told()).toBe(before);
  });

  it("is claimed after other work that was queued later", async () => {
    await sweepAgentWake(env, new Date());
    await runPartnerSessionCard(env, (await lookCard()) as never);
    const ask = await queued(await card({ asked: null }));
    await run("UPDATE subscription_seat_run SET created_at = ?2 WHERE id = ?1", ask, new Date(Date.now() + 60_000).toISOString());
    const got = await claimRun(env, MAC, ["claude_code"], new Date(Date.now() + 120_000), ["LOCAL_JOB"], false, "mac");
    expect(got!.id).toBe(ask);
  });
});

describe("the asleep alarm", () => {
  it("is quiet at fifteen silent minutes and raised after", () => {
    const f = { checkOkAt: iso(0), finishedAt: iso(0), lookAt: null };
    expect(judgeAsleep(f, at(WAKE.checkSilentAlarmSeconds)).faulty).toBe(false);
    expect(judgeAsleep(f, at(WAKE.checkSilentAlarmSeconds + 1)).faulty).toBe(true);
  });

  it("is raised when looks are filed and no turn has finished for eight hours", () => {
    const f = { checkOkAt: null, finishedAt: iso(0), lookAt: iso(3600) };
    expect(judgeAsleep(f, at(WAKE.noLookAlarmSeconds - 60)).faulty).toBe(false);
    expect(judgeAsleep(f, at(WAKE.noLookAlarmSeconds + 60)).faulty).toBe(true);
  });

  it("files one card per chief through the hourly check with the daily wake paused", async () => {
    const cards = () => count("SELECT COUNT(*) AS n FROM work_card WHERE kind = 'CHIEF_HEALTH' AND owner_id = 'aie_wren'");
    await run("UPDATE scheduled_job SET status = 'PAUSED' WHERE job_key LIKE '%wake%'");
    await sweepAgentWake(env, at(0));
    await sweepChiefHealth(env, at(3600));
    await sweepChiefHealth(env, at(7200));
    expect(await cards()).toBe(1);
  });
});

describe("while West Peek's Claude is out", () => {
  beforeEach(onlyWren);
  const UNTIL = "2027-01-08T06:00:00.000Z"; // Friday 8 January, midnight Central
  const principal = chiefSessionFor("aie_wren")!.principal.email;
  /** As a seat claimer marks it. Call after macSeenAt, which replaces the device row. */
  const claudeOut = (until: string = UNTIL) =>
    run("INSERT INTO subscription_seat_device (seat, device_id, last_seen_at, exhausted_until) VALUES ('claude_code', ?1, ?2, ?3) ON CONFLICT(seat, device_id) DO UPDATE SET exhausted_until = ?3", MAC, iso(0), until);
  const spentUntil = async () => (await first<{ until: string | null }>("SELECT exhausted_until AS until FROM subscription_seat_device WHERE device_id = ?1", MAC))!.until;
  const cardRow = async (id: string) =>
    (await first<never>("SELECT id, title, kind, owner_id, state, COALESCE(work_attempts,0) AS work_attempts, firm_scope, requested_by_email, next_action FROM work_card WHERE id = ?1", id))!;
  const cardNow = async (id: string) => (await first<{ state: string; next_action: string | null }>("SELECT state, next_action FROM work_card WHERE id = ?1", id))!;
  const runOf = async (cardId: string) =>
    (await first<{ id: string; status: string; job_json: string }>("SELECT id, status, job_json FROM subscription_seat_run WHERE work_card_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1", cardId))!;
  /** A card whose session is filed from a schedule: nobody asked for it. */
  async function dailyCheck(): Promise<string> {
    const id = await card({ asked: null });
    await openPartnerSession(env, { cardId: id, request: "The daily check", requestedBy: principal, firmScope: "west-peek", source: "SCHEDULE" });
    return id;
  }

  /** What the Mac takes for this card's run while Claude is out: the run itself, or null when it is held back. */
  async function macTakes(cardId: string): Promise<boolean> {
    const r = await runOf(cardId);
    await run("UPDATE subscription_seat_run SET created_at = ?2 WHERE id = ?1", r.id, iso(0));
    await claudeOut();
    return (await claim("mac", 700))?.id === r.id;
  }

  it("runs a scheduled session a partner replied to, and the next unasked one still waits", async () => {
    const id = await dailyCheck();
    await runPartnerSessionCard(env, await cardRow(id), at(0));
    await run("UPDATE partner_session SET asked_json = '[\"May I send it?\"]' WHERE work_card_id = ?1", id);
    expect((await redirectSession(env, id, "Yes, send it now", principal))?.runId).toBeTruthy();
    expect(await macTakes(id)).toBe(true);
    const next = await dailyCheck();
    await runPartnerSessionCard(env, await cardRow(next), at(0));
    expect(await macTakes(next)).toBe(false);
  });

  it("runs a scheduled session a partner corrected", async () => {
    const id = await dailyCheck();
    await runPartnerSessionCard(env, await cardRow(id), at(0));
    expect((await redirectSession(env, id, "Leave the bank out of it", principal))?.runId).toBeTruthy();
    expect(await macTakes(id)).toBe(true);
  });

  it("runs a scheduled session a partner approved a step of", async () => {
    const id = await dailyCheck();
    await runPartnerSessionCard(env, await cardRow(id), at(0));
    expect(await steerChiefAfterApproval(env, id, "apr_1")).toBeTruthy();
    expect(await macTakes(id)).toBe(true);
  });

  it("an Approve tapped while a session is running makes the next one the partner's, and never stops the one running", async () => {
    const id = await dailyCheck();
    await runPartnerSessionCard(env, await cardRow(id), at(0));
    await run("UPDATE subscription_seat_run SET status = 'CLAIMED' WHERE work_card_id = ?1", id);
    expect(await steerChiefAfterApproval(env, id, "apr_1")).toBeNull();
    expect(await first("SELECT s.partner_words, r.status FROM partner_session s JOIN subscription_seat_run r ON r.id = s.current_run_id WHERE s.work_card_id = ?1", id)).toEqual({ partner_words: 2, status: "CLAIMED" });
  });

  describe("a partner's words stay urgent until a session has worked them", () => {
    const words = async (id: string) => (await first<{ w: number }>("SELECT partner_words AS w FROM partner_session WHERE work_card_id = ?1", id))!.w;
    const ends = async (id: string, report: Record<string, unknown>) => {
      const r = await runOf(id);
      await run("UPDATE subscription_seat_run SET status = 'REPORTED', output_text = ?2, reported_at = ?3 WHERE id = ?1", r.id, JSON.stringify({ phase: "SESSION", reply: "r", remember: [], ...report }), iso(900));
      await runPartnerSessionCard(env, await cardRow(id), at(900));
    };
    const ok = (status: string) => ({ status: "ok", asks: [{ words: "a", status, why: "x", ...(status === "WAITING" ? { wait: { kind: "TIME", until: iso(90_000), why: "x" } } : {}) }] });
    const spent = { status: "failed", reason: "every seat is out of usage", waits_seconds: 3600, asks: [] };
    const corrected = async () => {
      const id = await dailyCheck();
      await runPartnerSessionCard(env, await cardRow(id), at(0));
      await redirectSession(env, id, "Leave the bank out of it", principal);
      return id;
    };
    const repeat = () => continueOwnCheck(env, "aie_wren", "The daily check", "west-peek", at(1000));

    it("a run that found no usage, then the check's repeat: still his, and a backup seat takes it", async () => {
      const id = await corrected();
      await ends(id, spent);
      expect((await repeat())?.id).toBe(id);
      expect(await words(id)).toBe(1);
      await run("UPDATE work_card SET lease_until = NULL, waiting_until = NULL WHERE id = ?1", id);
      await runPartnerSessionCard(env, await cardRow(id), at(1000));
      expect(await macTakes(id)).toBe(true);
    });

    it("a run that ended well makes the next repeat routine; one with work still open does not", async () => {
      const done = await corrected();
      await ends(done, ok("WAITING"));
      expect(await words(done)).toBe(0);
      const nothing = await corrected();
      await ends(nothing, ok("NOT_DONE"));
      expect(await words(nothing), "nothing was finished, so they are not worked").toBe(1);
      const open = await corrected();
      await ends(open, ok("IN_PROGRESS"));
      expect(await words(open)).toBe(1);
    });

    it("an Approve tapped while a run was going outlives that run's good end", async () => {
      const id = await dailyCheck();
      await runPartnerSessionCard(env, await cardRow(id), at(0));
      await run("UPDATE subscription_seat_run SET status = 'CLAIMED' WHERE work_card_id = ?1", id);
      await steerChiefAfterApproval(env, id, "apr_1");
      await ends(id, ok("WAITING"));
      expect(await words(id)).toBe(1);
    });
  });

  it("runs the rescue of a partner's own blocked ask, while the rescue of routine work waits", async () => {
    const rescueOf = async (asked: string | null, title: string) => {
      const blocked = await card({ state: "BLOCKED", blockedAt: iso(0), owner: "aie_porter", kind: "TASK", asked });
      await run("UPDATE work_card SET title = ?2 WHERE id = ?1", blocked, title);
      await handStuckToChief(env, (await first<never>("SELECT * FROM work_card WHERE id = ?1", blocked))!, { employee: "Porter", why: "w", detail: "d", refusal: null }, at(0));
      const turn = (await first<{ id: string; requested_by_email: string | null }>("SELECT id, requested_by_email FROM work_card WHERE title = ?1", `Stuck: ${title}`))!;
      expect(turn.requested_by_email, "who gets its emails is not changed").toBeNull();
      await runPartnerSessionCard(env, await cardRow(turn.id), at(0));
      return macTakes(turn.id);
    };
    expect(await rescueOf(partner.email, "The partner's ask")).toBe(true);
    expect(await rescueOf(null, "A routine card")).toBe(false);
  });

  it("notices Claude is back only when a session says Claude answered it", async () => {
    const report = (answered_by: string) => JSON.stringify({ phase: "SESSION", status: "ok", asks: [{ words: "a", status: "DONE", why: "x" }], reply: "r", answered_by });
    for (const [by, until] of [["codex", UNTIL], ["claude_code", null]] as const) {
      const id = await card();
      await openPartnerSession(env, { cardId: id, request: "An ask", requestedBy: principal, firmScope: "west-peek", source: "EMAIL" });
      await runPartnerSessionCard(env, await cardRow(id), at(0));
      expect(await macTakes(id)).toBe(true);
      expect((await reportRun(env, { runId: (await runOf(id)).id, deviceId: MAC, outputText: report(by) }, at(800))).accepted).toBe(true);
      expect(await spentUntil(), by).toBe(until);
    }
  });

  it("gives no chief session to GitHub, rung or claimed, and leaves a partner's ask to the Mac", async () => {
    const id = await queued(await card());
    await claudeOut();
    expect(await ring(id, 200)).toBe("not now");
    expect(github).not.toHaveBeenCalled();
    expect(await claim("github", 200)).toBeNull();
    expect((await claim("mac", 200))?.id).toBe(id);
  });

  it("holds routine work on every lane until Claude is back", async () => {
    const id = await queued(await card({ asked: null }));
    await claudeOut(iso(3600));
    expect(await claim("mac", 700)).toBeNull();
    expect(await claim("github", 700)).toBeNull();
    expect((await claim("mac", 3601))?.id).toBe(id);
  });

  it("sends a card holding an alert to the Mac at once", async () => {
    const alerted = await card({ asked: null });
    const id = await queued(alerted);
    await appendEvent(env, { eventType: "alert.raised", actorType: "system", actorId: "fixture", objectType: "work_card", objectId: alerted, firmScope: "west-peek", payload: {} });
    await claudeOut();
    expect((await claim("mac", 200))?.id).toBe(id);
  });

  it("sends a card with a deadline to the Mac at once", async () => {
    const due = await card({ asked: null });
    const id = await queued(due);
    await run("UPDATE work_card SET due_at = ?2 WHERE id = ?1", due, iso(7200));
    await claudeOut();
    expect((await claim("mac", 200))?.id).toBe(id);
  });

  it("says on a routine card when Claude is back, and takes the line off once it is", async () => {
    const id = await dailyCheck();
    await claudeOut();
    const back = /^Waiting until West Peek’s Claude is back, Fri, Jan 8.*12:00\sAM Central\.$/;
    expect((await runPartnerSessionCard(env, await cardRow(id), at(0))).detail).toMatch(back);
    expect((await cardNow(id)).next_action).toMatch(back);
    const again = await runPartnerSessionCard(env, await cardRow(id), at(600));
    expect(again).toMatchObject({ held: true, blocked: false });
    expect(again.detail).toMatch(back);
    await run("UPDATE subscription_seat_device SET exhausted_until = NULL");
    await runPartnerSessionCard(env, await cardRow(id), at(1200));
    expect((await cardNow(id)).next_action).toBe("The session is queued for the Mac.");
  });

  it("names the sleeping Mac on an important ask, which waits and is never marked failed", async () => {
    const id = await card({ asked: principal });
    await claudeOut();
    const out = await runPartnerSessionCard(env, await cardRow(id), at(600));
    expect(out).toMatchObject({ held: true, blocked: false, finished: false });
    const asleep = /^West Peek’s Claude is out until Fri, Jan 8.*and the Mac is asleep\. This waits for the Mac, which takes it with Codex or Antigravity\.$/;
    expect(out.detail).toMatch(asleep);
    await reapSeatRuns(env, at(2 * 86400));
    await runPartnerSessionCard(env, await cardRow(id), at(2 * 86400));
    expect((await runOf(id)).status).toBe("QUEUED");
    const seen = await cardNow(id);
    expect(seen.state).not.toMatch(/BLOCKED|CANCELLED/);
    expect(seen.next_action).toMatch(asleep);
    await macSeenAt(2 * 86400);
    await claudeOut();
    expect((await runPartnerSessionCard(env, await cardRow(id), at(2 * 86400 + 30))).detail).toMatch(/and this is queued for the Mac, which takes it with Codex or Antigravity\.$/);
  });

  it("does not close a waiting session as unclaimed, in the outage or the minute it ends", async () => {
    const waiting = await card({ asked: null });
    const id = await queued(waiting);
    const until = 2 * 86400;
    await claudeOut(iso(until));
    await reapSeatRuns(env, at(30 * 3600));
    expect((await runOf(waiting)).status).toBe("QUEUED");
    await reapSeatRuns(env, at(until + 60));
    expect((await runOf(waiting)).status).toBe("QUEUED");
    expect((await claim("mac", until + 120))?.id).toBe(id);
  });

  it("hands a session GitHub found no model for back to the Mac in a minute, not at the reset", async () => {
    const id = await card({ asked: principal });
    await runPartnerSessionCard(env, await cardRow(id), at(0));
    const parked = await runOf(id);
    expect((await claim("github", 200))?.id).toBe(parked.id);
    const report = { phase: "SESSION", status: "failed", reason: "no model", model_unavailable: true, waits_seconds: 1800 };
    expect((await reportRun(env, { runId: parked.id, deviceId: GITHUB_DEVICE, outputText: JSON.stringify(report) }, at(260))).accepted).toBe(true);
    // The sweep holds the card until `waitUntil`: a minute, not the half hour the reset is away.
    expect((await runPartnerSessionCard(env, await cardRow(id), at(300))).waitUntil).toBe(iso(360));
    await runPartnerSessionCard(env, await cardRow(id), at(400));
    const next = await runOf(id);
    expect(next.id).not.toBe(parked.id);
    expect(next.status).toBe("QUEUED");
    expect(JSON.parse(next.job_json).github_barred_until).toBe(iso(300 + 1800));
    expect(await ring(next.id, 900)).toBe("not now");
    expect(await claim("github", 900)).toBeNull();
    expect((await claim("mac", 900))?.id).toBe(next.id);
  });

  it("keeps GitHub off what is left when its run saved progress and then found no model", async () => {
    const id = await card({ asked: principal });
    await runPartnerSessionCard(env, await cardRow(id), at(0));
    const parked = await runOf(id);
    expect((await claim("github", 200))?.id).toBe(parked.id);
    expect((await saveSessionAsk(env, parked.id, { words: "Send the note", status: "IN_PROGRESS", why: "half written" })).ok).toBe(true);
    const report = { phase: "SESSION", status: "failed", reason: "no model", model_unavailable: true, waits_seconds: 1800 };
    expect((await reportRun(env, { runId: parked.id, deviceId: GITHUB_DEVICE, outputText: JSON.stringify(report) }, at(260))).accepted).toBe(true);
    await runPartnerSessionCard(env, await cardRow(id), at(300));
    const next = await runOf(id);
    expect(next.id).not.toBe(parked.id);
    expect(JSON.parse(next.job_json).github_barred_until).toBe(iso(300 + 1800));
    expect(await claim("github", 900)).toBeNull();
  });

  it("keeps the spent mark when a session another engine answered reports", async () => {
    const id = await queued(await card());
    await macSeenAt(0);
    await claudeOut();
    expect((await claim("mac", 10))?.id).toBe(id);
    expect((await reportRun(env, { runId: id, deviceId: MAC, outputText: JSON.stringify({ phase: "SESSION", status: "ok" }) }, at(60))).accepted).toBe(true);
    expect(await spentUntil()).toBe(UNTIL);
  });

  it("raises no quiet alarm for routine work that is waiting, and one for an ask nobody takes", async () => {
    const cards = () => count("SELECT COUNT(*) AS n FROM work_card WHERE kind = 'CHIEF_HEALTH' AND owner_id = 'aie_wren'");
    const id = await queued(await card({ asked: null }));
    await claudeOut();
    await sweepChiefHealth(env, at(86400));
    expect(await cards()).toBe(0);
    await run("UPDATE work_card SET requested_by_email = ?2 WHERE id = (SELECT work_card_id FROM subscription_seat_run WHERE id = ?1)", id, principal);
    await sweepChiefHealth(env, at(86400 + 3600));
    expect(await cards()).toBe(1);
  });

  it("files no look, and raises no asleep alarm for the ones it did not file", async () => {
    await claudeOut();
    expect((await sweepAgentWake(env, at(WAKE.lookAfterSeconds + 60))).looks).toEqual([]);
    await appendEvent(env, { eventType: "agent.look", actorType: "system", actorId: "fixture", objectType: "ai_employee", objectId: "aie_wren", firmScope: "west-peek", payload: { at: iso(0) } });
    const done = await queued(await card({ state: "DONE" }));
    await run("UPDATE subscription_seat_run SET status = 'REPORTED', reported_at = ?2, output_text = ?3 WHERE id = ?1", done, iso(-WAKE.noLookAlarmSeconds - 60), JSON.stringify({ phase: "SESSION", status: "ok" }));
    await sweepAgentWake(env, at(WAKE.lookAfterSeconds + 60));
    await sweepChiefHealth(env, at(WAKE.lookAfterSeconds + 120));
    expect(await count("SELECT COUNT(*) AS n FROM work_card WHERE kind = 'CHIEF_HEALTH' AND owner_id = 'aie_wren'")).toBe(0);
  });
});
