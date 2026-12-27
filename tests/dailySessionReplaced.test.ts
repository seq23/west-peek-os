import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { closeReplacedRunBlocks, resurfaceStaleBlocks } from "../src/worker/services/blocks";
import { openChiefTurn } from "../src/worker/services/partnerSession";
import { runJob } from "../src/worker/services/jobs";
import { sweepIdentity } from "../src/worker/services/workSweep";

/**
 * An older chief daily session closes by itself once a newer day's session has finished, naming it, and never before an
 * open partner request on it is in the newer session's own words. Made-up data; no model, mail or Mac.
 */
let t: TestDb;
let env: Env;
const DAY1 = "2027-03-01T15:00:00.000Z";
const DAY2 = "2027-03-02T15:00:00.000Z";
const DAY3 = "2027-03-03T15:00:00.000Z";
const NOW = new Date("2027-03-03T18:00:00.000Z");
const ASK = "Send me the venue list first";

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_walker', 'aie_wren')").run();
});
afterAll(async () => disposeTestDb(t));

const run = (sql: string, ...binds: unknown[]) => env.WP_OS_DB.prepare(sql).bind(...binds).run();
const card = async (id: string) => (await env.WP_OS_DB.prepare("SELECT state, next_action, description, block_nags FROM work_card WHERE id = ?1").bind(id)
  .first<{ state: string; next_action: string | null; description: string | null; block_nags: number }>())!;
beforeEach(async () => { await run("UPDATE work_card SET state = 'CANCELLED'"); });

async function daily(created: string, state: string, chief = "aie_wren", title?: string, source: "PAGE" | "SCHEDULE" = "SCHEDULE"): Promise<string> {
  const id = await openChiefTurn(env, { ...sweepIdentity("west-peek"), ...(source === "PAGE" ? { id: "fu_sequoia_taylor" } : {}) }, chief, source, "Start your day.", "west-peek", title);
  if (state === "BLOCKED") {
    await run(
      `UPDATE work_card SET block_who = 'SEQUOIA', block_reason = 'stopped_part_way', block_trying = 'the daily session', block_stopped = 'it ran out of room',
              block_needed = 'nothing from you', block_actions_json = '[{"key":"RETRY","label":"Try again"}]', blocked_at = ?2, block_nag_at = ?2, block_nags = 0, block_raw = 'token limit' WHERE id = ?1`, id, created);
  }
  await run("UPDATE work_card SET state = ?2, created_at = ?3 WHERE id = ?1", id, state, created);
  return id;
}

/** The real morning job files the newer session. */
async function nextMorning(created: string): Promise<{ id: string; request: string }> {
  const out = await runJob(env, { type: "HUMAN", firmUserId: "fu_sequoia_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] }, "wren_daily_wake", { trigger: "MANUAL", now: new Date(created) });
  expect(out.run.status).toBe("SUCCEEDED");
  const row = (await env.WP_OS_DB.prepare("SELECT work_card_id AS id, request_text AS request FROM partner_session ORDER BY rowid DESC LIMIT 1").first<{ id: string; request: string }>())!;
  await run("UPDATE work_card SET created_at = ?2 WHERE id = ?1", row.id, created);
  return row;
}
const finish = (id: string) => run("UPDATE work_card SET state = 'DONE' WHERE id = ?1", id);

describe("an older daily session replaced by a newer day's", () => {
  it("closes a stopped one and one left open, names the newer run, and neither rings again", async () => {
    const stopped = await daily(DAY1, "BLOCKED");
    const open = await daily(DAY2, "IN_PROGRESS");
    const newer = await nextMorning(DAY3);
    expect(newer.request).toContain(stopped);
    expect(newer.request).toContain(open);
    expect(await closeReplacedRunBlocks(env, NOW), "the newer one has not finished").toEqual([]);

    await finish(newer.id);
    const rang = await resurfaceStaleBlocks(env, NOW);
    expect(rang.map((r) => r.id)).not.toContain(stopped);
    for (const id of [stopped, open]) {
      const c = await card(id);
      expect(c.state).toBe("CANCELLED");
      expect(c.next_action).toContain(`closed as replaced by a later run (card ${newer.id})`);
      expect(c.description).toContain(newer.id);
      expect(c.block_nags).toBe(0);
      const logged = await env.WP_OS_DB.prepare("SELECT payload_json FROM event_record WHERE event_type = 'work_card.replaced_by_later_run' AND object_id = ?1").bind(id).first<{ payload_json: string }>();
      expect(JSON.parse(logged!.payload_json)).toMatchObject({ later_card_id: newer.id });
    }
    expect((await card(newer.id)).state).toBe("DONE");
    expect(await closeReplacedRunBlocks(env, NOW), "once").toEqual([]);
  });

  it("leaves the original daily session responsible for a dated third-party check", async () => {
    const old = await daily(DAY1, "IN_PROGRESS");
    await run("UPDATE partner_session SET report_json = ?2 WHERE work_card_id = ?1", old,
      JSON.stringify({ asks: [{ words: "Check the sample", status: "WAITING", wait: { who: "event coordinator", until: DAY3 } }] }));
    const newer = await nextMorning(DAY3);
    expect(newer.request).not.toContain(old);
    await finish(newer.id);
    expect(await closeReplacedRunBlocks(env, NOW)).toEqual([]);
    expect((await card(old)).state).toBe("IN_PROGRESS");
  });

  it("an open partner request holds the old card until a newer session carries it, word for word", async () => {
    const old = await daily(DAY1, "BLOCKED");
    await daily(DAY2, "DONE");
    await run("UPDATE partner_session SET corrections_json = ?2, asked_json = ?3, report_json = ?4 WHERE work_card_id = ?1", old, JSON.stringify([ASK]),
      JSON.stringify(["Which city"]), JSON.stringify({ asks: [{ words: "Which city", status: "QUESTION", why: "", options: ["Austin", "Dallas"] }] }));
    await run("INSERT INTO work_card_note (id, work_card_id, author_id, body) VALUES ('wcn_replaced', ?1, 'fu_sequoia_taylor', 'And add the parking cost')", old);
    expect(await closeReplacedRunBlocks(env, NOW), "the finished session never carried it").toEqual([]);

    const newer = await nextMorning(DAY3);
    for (const words of [ASK, "Which city: Austin / Dallas", "And add the parking cost"]) expect(newer.request).toContain(words);
    await finish(newer.id);
    // Words that arrive after the newer session was filed are not in it, so the card waits again.
    await run("UPDATE partner_session SET answers_json = '[\"Austin please\"]' WHERE work_card_id = ?1", old);
    expect(await closeReplacedRunBlocks(env, NOW)).toEqual([]);
    await run("UPDATE partner_session SET answers_json = '[]' WHERE work_card_id = ?1", old);
    expect(await closeReplacedRunBlocks(env, NOW)).toEqual([old]);
    expect((await card(old)).next_action).toContain("3 open partner requests were carried into it");
  });

  it("an untapped approval follows to the newer session; an approved one not yet acted on holds the card", async () => {
    const old = await daily(DAY1, "BLOCKED");
    const newer = await daily(DAY2, "DONE");
    await run(`INSERT INTO chief_action_approval (id, chief_id, work_card_id, kind, action_hash, action_json, what, token_hash, expires_at, status)
      VALUES ('cap_replaced', 'aie_wren', ?1, 'post', 'h', '{}', 'a post', 'th_replaced', '2027-03-09T00:00:00.000Z', 'APPROVED')`, old);
    expect(await closeReplacedRunBlocks(env, NOW)).toEqual([]);
    await run("UPDATE chief_action_approval SET status = 'PENDING' WHERE id = 'cap_replaced'");
    expect(await closeReplacedRunBlocks(env, NOW)).toEqual([old]);
    expect(await env.WP_OS_DB.prepare("SELECT work_card_id FROM chief_action_approval WHERE id = 'cap_replaced'").first("work_card_id")).toBe(newer);
  });

  it("leaves alone a running session, a held card, the same day's, another chief's, and every other session", async () => {
    const running = await daily(DAY1, "IN_PROGRESS");
    await run(`INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, work_card_id, status)
      VALUES ('ssr_replaced', 'claude_code', 'x', 'x', 'PUBLIC_MODEL_APPROVED', ?1, 'QUEUED')`, running);
    const held = await daily(DAY1, "BLOCKED");
    await run("UPDATE work_card SET held_at = ?2, held_by = 'fu_sequoia_taylor', held_reason = 'waiting on a date' WHERE id = ?1", held, DAY1);
    const walker = await daily(DAY1, "BLOCKED", "aie_walker");
    const named = await daily(DAY1, "BLOCKED", "aie_wren", "Weekly venue review");
    const page = await daily(DAY1, "BLOCKED", "aie_wren", undefined, "PAGE");
    await daily(DAY2, "DONE");
    const sameDay = await daily("2027-03-02T14:00:00.000Z", "BLOCKED");
    expect(await closeReplacedRunBlocks(env, NOW)).toEqual([]);
    for (const id of [running, held, walker, named, page, sameDay]) expect((await card(id)).state, id).not.toBe("CANCELLED");
  });
});
