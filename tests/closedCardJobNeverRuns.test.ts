import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { claimRun, parkRun, progressRun, readRun } from "../src/worker/ai/subscriptionSeats";

/**
 * A CLOSED CARD'S JOB IS NEVER RUN (13 Dec 2026, wc_911878f4): a BUILD queued before its card closed DONE was claimed
 * twelve hours later and started rebuilding a site that had landed three days before, ahead of the partner's new ask.
 */
let t: TestDb;
let env: Env;
beforeAll(async () => { t = await createTestDb(); env = makeTestEnv(t.db, {} as Partial<Env>); });
afterAll(async () => { await disposeTestDb(t); });

async function card(id: string, state: string): Promise<void> {
  await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by) VALUES (?1, 'Change a site', 'x', 'AI', 'aie_porter', ?2, 'NORMAL', 'INTERNAL', 'west-peek', 'test')")
    .bind(id, state).run();
}
const job = (cardId: string, at: string) => parkRun(env, { seat: "claude_code", purpose: `BUILD ${cardId}`, prompt: "x", modelAccess: "PUBLIC_MODEL_APPROVED", runKind: "LOCAL_JOB", workCardId: cardId, jobJson: JSON.stringify({ phase: "BUILD" }) })
  .then(async (id) => { await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET created_at = ?2 WHERE id = ?1").bind(id, at).run(); return id; });

describe("a job whose card is closed", () => {
  it("is never handed out: the claim closes it with the card's state as the reason and gives the open card's job instead", async () => {
    await card("wc_done", "OPEN");
    await card("wc_new", "OPEN");
    const stale = await job("wc_done", "2026-12-13T03:51:00Z");
    const fresh = await job("wc_new", "2026-12-13T16:14:00Z");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = 'wc_done'").run();
    const got = await claimRun(env, "mac.local-jobs", ["claude_code"], new Date("2026-12-13T16:15:00Z"), ["LOCAL_JOB"]);
    expect(got?.id).toBe(fresh);
    const closed = (await readRun(env, stale))!;
    expect(closed.status).toBe("ABANDONED");
    expect(closed.claimed_by, "never claimed").toBeNull();
    expect(closed.resolution).toMatch(/DONE/);
  });

  it("already running when the card closes: the next ping is refused, so the claimer stops", async () => {
    await card("wc_running", "OPEN");
    const id = await job("wc_running", "2026-12-13T16:20:00Z");
    expect((await claimRun(env, "mac.local-jobs", ["claude_code"], new Date("2026-12-13T16:21:00Z"), ["LOCAL_JOB"]))?.id).toBe(id);
    expect((await progressRun(env, { runId: id, deviceId: "mac.local-jobs" }, new Date("2026-12-13T16:22:00Z"))).accepted).toBe(true);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = 'wc_running'").run();
    const ping = await progressRun(env, { runId: id, deviceId: "mac.local-jobs" }, new Date("2026-12-13T16:23:00Z"));
    expect(ping.accepted).toBe(false);
    expect((await readRun(env, id))!.status).toBe("ABANDONED");
  });

  it("an open card's job is untouched by either wall", async () => {
    await card("wc_open", "IN_PROGRESS");
    const id = await job("wc_open", "2026-12-13T16:30:00Z");
    expect((await claimRun(env, "mac.local-jobs", ["claude_code"], new Date("2026-12-13T16:31:00Z"), ["LOCAL_JOB"]))?.id).toBe(id);
    expect((await progressRun(env, { runId: id, deviceId: "mac.local-jobs" }, new Date("2026-12-13T16:32:00Z"))).accepted).toBe(true);
    expect((await readRun(env, id))!.status).toBe("CLAIMED");
  });
});
