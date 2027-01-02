import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { scheduleWork } from "../src/worker/services/chiefWork";
import { runJob } from "../src/worker/services/jobs";
import { runPartnerSessionCard } from "../src/worker/services/partnerSession";

/** A chief's own repeating check keeps one open card (1 Jan 2027: two daily checks had nine open). Made-up data; no model, mail or Mac. */
let t: TestDb;
let env: Env;
let key: string;
const WORDS = "Watch for the venue's answer and tell me when it comes";
const DAY = (n: number) => `2027-03-0${n}T15:00:00.000Z`;
const run = (sql: string, ...binds: unknown[]) => env.WP_OS_DB.prepare(sql).bind(...binds).run();
const wait = (until: string, words = "Venue answer") => JSON.stringify({ asks: [{ words, status: "WAITING", why: "no answer yet", wait: { who: "the venue", until } }] });

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  await run("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_walker', 'aie_wren')");
  const made = await scheduleWork(env, "aie_wren", { op: "add", words: WORDS, every: "day", at: "10:15" }, new Date(DAY(1)));
  expect(made.ok).toBe(true);
  key = String((made as { job_key?: unknown }).job_key);
});
afterAll(async () => disposeTestDb(t));
beforeEach(async () => { await run("UPDATE work_card SET state = 'CANCELLED', held_at = NULL, held_by = NULL, held_reason = NULL"); });

async function check(day: string): Promise<{ id: string; summary: string }> {
  const out = await runJob(env, { type: "HUMAN", firmUserId: "fu_sequoia_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] }, key, { trigger: "MANUAL", now: new Date(day) });
  expect(out.run.status).toBe("SUCCEEDED");
  const id = (await env.WP_OS_DB.prepare("SELECT ref_id FROM job_run_artifact WHERE run_id = ?1 AND ref_type = 'work_card'").bind(out.run.id).first<string>("ref_id"))!;
  return { id, summary: String(out.run.outcome_summary ?? "") };
}
/** Set a card's state; a block carries the words the database insists on. */
const put = (id: string, to: string) => run(`UPDATE work_card SET state = ?2, block_reason = 'a_question_for_you', block_trying = 'the check', block_stopped = 'It needs an answer.',
  block_needed = 'An answer.', block_who = 'SEQUOIA', block_actions_json = '["answer"]' WHERE id = ?1`, id, to);
/** A copy left by the old way: the same words, its own card. */
async function copy(created: string, state: string, report: string | null = null, corrections: string[] = []): Promise<string> {
  const held = (await env.WP_OS_DB.prepare("SELECT id, state FROM work_card WHERE state NOT IN ('DONE', 'CANCELLED')").all<{ id: string; state: string }>()).results ?? [];
  await run("UPDATE work_card SET state = 'CANCELLED'");
  const { id } = await check(created);
  for (const h of held) await put(h.id, h.state);
  await put(id, state);
  await run("UPDATE work_card SET created_at = ?2 WHERE id = ?1", id, created);
  await run("UPDATE partner_session SET report_json = ?2, corrections_json = ?3 WHERE work_card_id = ?1", id, report, JSON.stringify(corrections));
  return id;
}
const state = (id: string) => env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(id).first<string>("state");
const session = async (id: string) => (await env.WP_OS_DB.prepare("SELECT report_json, corrections_json FROM partner_session WHERE work_card_id = ?1").bind(id).first<{ report_json: string; corrections_json: string }>())!;

describe("a chief's own repeating check", () => {
  it("carries on its open card, looks again today whatever date it was waiting for, and opens a new one only when it finished", async () => {
    const first = await check(DAY(1));
    await run("UPDATE partner_session SET report_json = ?2, run_count = 6 WHERE work_card_id = ?1", first.id, wait(DAY(9)));
    await run("UPDATE work_card SET state = 'IN_PROGRESS', waiting_until = ?2, lease_until = ?2, waiting_for = 'the venue' WHERE id = ?1", first.id, DAY(9));
    const second = await check(DAY(2));
    expect(second.id).toBe(first.id);
    expect(second.summary).toContain("Carried on");
    expect(await env.WP_OS_DB.prepare("SELECT waiting_until, lease_until FROM work_card WHERE id = ?1").bind(first.id).first()).toEqual({ waiting_until: null, lease_until: null });

    const sweep = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(first.id).first()) as never;
    await runPartnerSessionCard(env, sweep, new Date(DAY(2)));
    const parked = await env.WP_OS_DB.prepare("SELECT job_json FROM subscription_seat_run WHERE work_card_id = ?1 AND status = 'QUEUED'").bind(first.id).first<string>("job_json");
    expect(JSON.parse(parked!).earlier_asks).toMatchObject([{ words: "Venue answer", status: "IN_PROGRESS" }]);
    // A run already at work is left alone.
    expect((await check(DAY(3))).id).toBe(first.id);
    await run("UPDATE subscription_seat_run SET status = 'REPORTED' WHERE work_card_id = ?1", first.id);

    await run("UPDATE work_card SET state = 'DONE' WHERE id = ?1", first.id);
    expect((await check(DAY(4))).id).not.toBe(first.id);
  });

  it("closes the older copies into the newest, with their waits and a partner's corrections, and says so", async () => {
    const blocked = await copy(DAY(1), "BLOCKED", null, ["No reminder before Thursday"]);
    const old = await copy(DAY(2), "IN_PROGRESS", wait(DAY(9), "Parking answer"));
    const newest = await copy(DAY(3), "IN_PROGRESS", wait(DAY(9)));
    const out = await check(DAY(4));
    expect(out.id).toBe(newest);
    expect(out.summary).toContain("Closed 2 older copies");
    expect([await state(blocked), await state(old), await state(newest)]).toEqual(["CANCELLED", "CANCELLED", "IN_PROGRESS"]);
    const kept = await session(newest);
    expect(JSON.parse(kept.corrections_json)).toEqual(["No reminder before Thursday"]);
    expect(JSON.parse(kept.report_json).asks.map((a: { words: string }) => a.words).sort()).toEqual(["Parking answer", "Venue answer"]);
    expect(await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'work_card.replaced_by_later_run' AND object_id IN (?1, ?2)").bind(blocked, old).first("n")).toBe(2);
  });

  it("opens a new card beside a blocked one and keeps a copy a partner still has to settle, a held one and a running one", async () => {
    const asked = await copy(DAY(1), "BLOCKED", JSON.stringify({ asks: [{ words: "Which city", status: "QUESTION", why: "", options: ["Austin", "Dallas"] }] }));
    await run("UPDATE partner_session SET asked_json = '[\"Which city\"]' WHERE work_card_id = ?1", asked);
    const held = await copy(DAY(1), "IN_PROGRESS");
    const running = await copy(DAY(1), "IN_PROGRESS");
    await run(`INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, work_card_id, status)
      VALUES ('ssr_own', 'claude_code', 'x', 'x', 'PUBLIC_MODEL_APPROVED', ?1, 'QUEUED')`, running);
    const newest = await copy(DAY(2), "IN_PROGRESS");
    await run("UPDATE work_card SET lease_until = NULL, held_at = ?2, held_by = 'fu_sequoia_taylor', held_reason = 'waiting on a date' WHERE id = ?1", held, DAY(1));
    expect((await check(DAY(3))).id).toBe(newest);
    expect([await state(asked), await state(held), await state(running)]).toEqual(["BLOCKED", "IN_PROGRESS", "IN_PROGRESS"]);
    await run("UPDATE work_card SET state = 'CANCELLED' WHERE id IN (?1, ?2)", newest, running);
    expect([asked, held]).not.toContain((await check(DAY(4))).id);
  });
});
