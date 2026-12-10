import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { claimRun, markSeatExhausted, parkRun, recordHeartbeat, reportRun, type DeviceRow } from "../src/worker/ai/subscriptionSeats";
import { seatThatCouldServe } from "../src/worker/services/blocks";
import { runHealthChecks, SEAT_WAIT_ALARM_HOURS } from "../src/worker/services/health";

/*
 * A CARD WHOSE SEAT WAS SPENT WAS NEVER WORKED AGAIN (wc_1d6a2b09, 8-10 Dec 2026). The laptop's claimer was marked spent
 * on seq.taylor's weekly limit; the seat moved to West Peek's plan (#685) and the jobs claimer answered on it, but the
 * laptop's mark stayed, so (one seat, one plan) the whole seat read as spent, no seat run was ever made for the LP card,
 * and the sweep re-queued it every 10 minutes for 36 hours with nobody told.
 */
let t: TestDb;
const env = (): Env => makeTestEnv(t.db, {});
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await disposeTestDb(t); });

const devices = async () =>
  (await t.db.prepare("SELECT seat, device_id, hostname, agent_version, last_seen_at, exhausted_until, exhausted_reason, capabilities_json FROM subscription_seat_device").all<DeviceRow>()).results ?? [];

describe("one seat, one plan, both ways", () => {
  it("a real answer on the jobs machine clears the laptop's spent mark, so the seat serves again", async () => {
    await recordHeartbeat(env(), { seat: "claude_code", deviceId: "mac-laptop", hostname: "laptop" });
    await recordHeartbeat(env(), { seat: "claude_code", deviceId: "mac-jobs", hostname: "laptop" });
    await markSeatExhausted(env(), { seat: "claude_code", deviceId: "mac-laptop", reason: "You've hit your weekly limit", retryAfterSeconds: 3 * 86_400 });
    expect(seatThatCouldServe(await devices(), false, new Date()), "spent before the answer").toBeNull();
    const id = await parkRun(env(), { seat: "claude_code", purpose: "p", prompt: "x", modelAccess: "PRIVATE_MODEL_ONLY" });
    await claimRun(env(), "mac-jobs", ["claude_code"]);
    await reportRun(env(), { runId: id, deviceId: "mac-jobs", outputText: "a real answer" });
    const laptop = (await devices()).find((d) => d.device_id === "mac-laptop")!;
    expect(laptop.exhausted_until, "the laptop's mark is gone").toBeNull();
    expect(seatThatCouldServe(await devices(), false, new Date())?.seat).toBe("claude_code");
  });
});

describe("the health sweep calls a card down when it waits on a seat with nothing running for it", () => {
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const waited = (card: string, hoursAgo: number) =>
    t.db.prepare(
      "INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, payload_json, created_at) VALUES (?1, 'work_card.waiting_for_seat', 'system', 'work_sweep', 'work_card', ?2, 'west-peek', '{}', ?3)",
    ).bind(`evt_${crypto.randomUUID()}`, card, at(hoursAgo)).run();
  const seed = (id: string, state = "IN_PROGRESS") =>
    t.db.prepare(
      `INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by, created_at)
       VALUES (?1, 'TEST LP card', 'x', 'AI', 'aie_preston', ?2, 'NORMAL', 'INTERNAL', 'west-peek', 'test', ?3)`,
    ).bind(id, state, at(40)).run();
  const check = async () => (await runHealthChecks(env())).find((c) => c.key === "cards_stalled_on_seat");

  it("OK with no waiting card; DOWN after hours of seat waits with no seat run; OK again once a seat run is made", async () => {
    expect((await check())?.state).toBe("OK");
    await seed("wc_stalled");
    await waited("wc_stalled", SEAT_WAIT_ALARM_HOURS + 2);
    await waited("wc_stalled", 0.1);
    const down = await check();
    expect(down?.state).toBe("DOWN");
    expect(down?.reading).toContain("wc_stalled");
    await parkRun(env(), { seat: "claude_code", purpose: "p", prompt: "x", modelAccess: "PRIVATE_MODEL_ONLY", workCardId: "wc_stalled" });
    expect((await check())?.state, "a seat run was made for it").toBe("OK");
  });

  it("a card asleep until a spent plan resets, more than the alarm hours away, is down from its first sighting; a short sleep is not", async () => {
    const sleep = (id: string, hoursAhead: number) =>
      t.db.prepare("UPDATE work_card SET waiting_until = ?2, waiting_for = ?3 WHERE id = ?1")
        .bind(id, new Date(Date.now() + hoursAhead * 3_600_000).toISOString(), "Waiting for the subscription seat: every seat is spent, so this waits for the reset.").run();
    await seed("wc_nap");
    await sleep("wc_nap", 0.2);
    expect((await check())?.state, "a 10-minute retry is not down").toBe("OK");
    await seed("wc_asleep");
    await sleep("wc_asleep", SEAT_WAIT_ALARM_HOURS + 20);
    const down = await check();
    expect(down?.state).toBe("DOWN");
    expect(down?.reading).toContain("wc_asleep");
    await t.db.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id IN ('wc_nap', 'wc_asleep')").run();
  });

  it("a short wait, or a card that is done, is not down", async () => {
    await seed("wc_short");
    await waited("wc_short", 1);
    await waited("wc_short", 0.1);
    await seed("wc_done", "DONE");
    await waited("wc_done", SEAT_WAIT_ALARM_HOURS + 2);
    await waited("wc_done", 0.1);
    expect((await check())?.state).toBe("OK");
  });
});
