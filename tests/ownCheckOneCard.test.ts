import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { scheduleWork } from "../src/worker/services/chiefWork";
import { runJob } from "../src/worker/services/jobs";
import { closeOwnCheckCopies, continueOwnCheck } from "../src/worker/services/dailySessions";
import { openChiefTurn, runPartnerSessionCard } from "../src/worker/services/partnerSession";
import { sweepIdentity } from "../src/worker/services/workSweep";

/** A chief's own repeating check keeps one open card (1 Jan 2027: two daily checks had nine open). Made-up data; no model, mail or Mac. */
let t: TestDb;
let env: Env;
let key: string;
const WORDS = "Watch for the venue's answer and tell me when it comes";
const REQ = `Your own recurring work, set up at your partner's direction:\n"""\n${WORDS}\n"""`;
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

/** A card of the same check, made straight, with no run around it. */
const open = async (created: string, chief = "aie_wren", scope = "west-peek", req = REQ) => {
  const id = await openChiefTurn(env, sweepIdentity(scope as never), chief, "SCHEDULE", req, scope, WORDS);
  await run("UPDATE work_card SET created_at = ?2, state = 'IN_PROGRESS' WHERE id = ?1", id, created);
  return id;
};
const col = (id: string, c: string) => env.WP_OS_DB.prepare(`SELECT ${c} AS v FROM partner_session WHERE work_card_id = ?1`).bind(id).first<string>("v");
const openCount = () => env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card c JOIN partner_session s ON s.work_card_id = c.id WHERE s.request_text = ?1 AND c.state NOT IN ('DONE','CANCELLED')").bind(REQ).first<number>("n");

describe("nothing a partner said is lost, and the check never stops looking (1 Jan 2027 review)", () => {
  it("two runs at once through runJob leave one open card", async () => {
    await Promise.all([check(DAY(1)), check(DAY(1))]);
    expect(await openCount()).toBe(1);
  });
  it("two runs that both opened a card leave one open card", async () => {
    const a = await open(DAY(1));
    const b = await open(DAY(1));
    await closeOwnCheckCopies(env, a, new Date(DAY(1)));
    await closeOwnCheckCopies(env, b, new Date(DAY(1)));
    expect(await openCount()).toBe(1);
  });
  it("a write that fails part way leaves the copy exactly as it was, for the next run", async () => {
    const old = await open(DAY(1));
    await run("UPDATE partner_session SET corrections_json = ?2 WHERE work_card_id = ?1", old, JSON.stringify(["No reminder before Thursday"]));
    const keep = await open(DAY(2));
    const db = env.WP_OS_DB;
    const broken = { ...env, WP_OS_DB: new Proxy(db, { get(o, p) {
      if (p === "prepare") return (sql: string) => o.prepare(sql.startsWith("INSERT INTO event_record") ? sql.replace("SELECT ?1, ?2", "SELECT NULL, ?1 || ?2").replace("event_type, actor_type", "event_type, no_such_column") : sql);
      const v = Reflect.get(o, p); return typeof v === "function" ? v.bind(o) : v;
    } }) } as Env;
    await expect(closeOwnCheckCopies(broken, keep, new Date(DAY(3)))).rejects.toThrow();
    expect([await state(old), await col(old, "corrections_json"), await col(keep, "corrections_json")]).toEqual(["IN_PROGRESS", '["No reminder before Thursday"]', "[]"]);
    expect(await closeOwnCheckCopies(env, keep, new Date(DAY(4)))).toEqual([old]);
    expect(await col(keep, "corrections_json")).toBe('["No reminder before Thursday"]');
  });
  it("the check still looks the next day while a question to the partner is unanswered", async () => {
    const id = await open(DAY(1));
    await run(`INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, work_card_id, status) VALUES ('ssr_r3', 'claude_code', 'x', 'x', 'PUBLIC_MODEL_APPROVED', ?1, 'REPORTED')`, id);
    await run("UPDATE partner_session SET current_run_id = 'ssr_r3', applied_run_id = 'ssr_r3', run_count = 1, asked_json = '[\"Which city\"]', report_json = ?2 WHERE work_card_id = ?1", id,
      JSON.stringify({ status: "ok", reply: "x", asks: [{ words: "Which city", status: "QUESTION", why: "", options: ["Austin", "Dallas"] }, { words: "Check", status: "DONE", why: "" }] }));
    for (const d of [2, 3, 4]) {
      await check(DAY(d));
      for (const c of (await env.WP_OS_DB.prepare("SELECT c.* FROM work_card c JOIN partner_session s ON s.work_card_id = c.id WHERE s.request_text = ?1 AND c.state NOT IN ('DONE','CANCELLED')").bind(REQ).all()).results) await runPartnerSessionCard(env, c as never, new Date(DAY(d)));
    }
    const n = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM subscription_seat_run r JOIN partner_session s ON s.work_card_id = r.work_card_id WHERE s.request_text = ?1 AND r.status = 'QUEUED'").bind(REQ).first<number>("n");
    expect(n).toBeGreaterThan(0);
  });
  it("waits move when the kept card has no report yet", async () => {
    const old = await open(DAY(1));
    await run("UPDATE partner_session SET report_json = ?2 WHERE work_card_id = ?1", old, wait(DAY(9), "Parking answer"));
    const keep = await open(DAY(2));
    await closeOwnCheckCopies(env, keep, new Date(DAY(3)));
    expect(await state(old)).toBe("CANCELLED");
    expect((await col(keep, "report_json")) ?? "").toContain("Parking answer");
    // And it looks today, not on the date the closed copy had written down.
    await runPartnerSessionCard(env, (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(keep).first()) as never, new Date(DAY(3)));
    expect(await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM subscription_seat_run WHERE work_card_id = ?1 AND status = 'QUEUED'").bind(keep).first("n")).toBe(1);
  });
  it("the newest correction stays above an older one from another copy", async () => {
    const a = await open(DAY(1));
    const b = await open(DAY(2));
    await run("UPDATE partner_session SET corrections_json = '[\"OLDER: remind him Thursday\"]' WHERE work_card_id = ?1", a);
    await run("UPDATE partner_session SET corrections_json = '[\"NEWER: never remind him\"]' WHERE work_card_id = ?1", b);
    const keep = await open(DAY(3));
    await closeOwnCheckCopies(env, keep, new Date(DAY(4)));
    expect(JSON.parse((await col(keep, "corrections_json"))!)).toEqual(["NEWER: never remind him", "OLDER: remind him Thursday"]);
  });
  it("another owner's card, another scope's, other words and a partner's own message are never carried on or closed, newer or older", async () => {
    const strangers = async (day: string) => {
      const scoped = await open(day);
      await run("UPDATE work_card SET firm_scope = 'other-firm' WHERE id = ?1", scoped);
      const message = await open(day);
      await run("UPDATE partner_session SET source = 'PAGE' WHERE work_card_id = ?1", message);
      return [await open(day, "aie_walker"), await open(day, "aie_wren", "west-peek", REQ.replace("venue", "caterer")), scoped, message];
    };
    const older = await strangers(DAY(1));
    const keep = await open(DAY(2));
    const newer = await strangers(DAY(3));
    await env.WP_OS_DB.prepare("UPDATE partner_session SET partner_words = 1 WHERE work_card_id = ?1").bind(keep).run();
    expect(await continueOwnCheck(env, "aie_wren", REQ, "west-peek", new Date(DAY(4)))).toEqual({ id: keep, due: true });
    // Its next repeat is the chief's own look again, not the partner's old words.
    expect(await env.WP_OS_DB.prepare("SELECT partner_words FROM partner_session WHERE work_card_id = ?1").bind(keep).first("partner_words")).toBe(0);
    for (const s of newer) await run("UPDATE work_card SET state = 'IN_PROGRESS' WHERE id = ?1", s);
    expect(await closeOwnCheckCopies(env, keep, new Date(DAY(4)))).toEqual([]);
    for (const s of [...older, ...newer]) expect(await state(s)).toBe("IN_PROGRESS");
    // Each newer one may close its own older copy, never this check's card.
    for (const s of newer) expect(await closeOwnCheckCopies(env, s, new Date(DAY(4)))).not.toContain(keep);
    expect(await state(keep)).not.toBe("CANCELLED");
  });
  it("a session already at work keeps its lease, and the run says so", async () => {
    const id = await open(DAY(1));
    await run(`INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, work_card_id, status) VALUES ('ssr_busy', 'claude_code', 'x', 'x', 'PUBLIC_MODEL_APPROVED', ?1, 'CLAIMED')`, id);
    await run("UPDATE work_card SET lease_until = ?2 WHERE id = ?1", id, DAY(5));
    await run("UPDATE partner_session SET report_json = ?2 WHERE work_card_id = ?1", id, wait(DAY(9)));
    const out = await check(DAY(2));
    expect(out).toEqual({ id, summary: "A session is already working on the chief's own recurring card, so it was left alone." });
    expect(await env.WP_OS_DB.prepare("SELECT lease_until FROM work_card WHERE id = ?1").bind(id).first("lease_until")).toBe(DAY(5));
    expect(await col(id, "report_json")).toBe(wait(DAY(9)));
  });
  it("the kept card's own line wins where both wait for the same thing", async () => {
    const old = await open(DAY(1));
    await run("UPDATE partner_session SET report_json = ?2 WHERE work_card_id = ?1", old, wait(DAY(9)).replace("no answer yet", "OLD WORDS"));
    const keep = await open(DAY(2));
    await run("UPDATE partner_session SET report_json = ?2 WHERE work_card_id = ?1", keep, wait(DAY(3)));
    await closeOwnCheckCopies(env, keep, new Date(DAY(3)));
    expect(await col(keep, "report_json")).not.toContain("OLD WORDS");
  });
  it("an approved yes keeps the copy; a pending one follows to the kept card", async () => {
    const yes = await open(DAY(1));
    const pend = await open(DAY(1));
    const keep = await open(DAY(2));
    const cap = (id: string, card: string, s: string) => run(`INSERT INTO chief_action_approval (id, chief_id, work_card_id, kind, action_hash, action_json, what, token_hash, expires_at, status) VALUES (?1, 'aie_wren', ?2, 'send', ?1, '{}', 'x', ?1, '2027-03-09T00:00:00.000Z', ?3)`, id, card, s);
    await cap("cap_yes", yes, "APPROVED");
    await cap("cap_pend", pend, "PENDING");
    await closeOwnCheckCopies(env, keep, new Date(DAY(3)));
    expect([await state(yes), await state(pend)]).toEqual(["IN_PROGRESS", "CANCELLED"]);
    expect(await env.WP_OS_DB.prepare("SELECT work_card_id FROM chief_action_approval WHERE id = 'cap_pend'").first("work_card_id")).toBe(keep);
  });
  it("a partner's answer or note keeps the copy, and the same words as note and correction move and close", async () => {
    const ans = await open(DAY(1));
    await run("UPDATE partner_session SET answers_json = '[\"Austin\"]' WHERE work_card_id = ?1", ans);
    const both = await open(DAY(1));
    await run("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES ('wcn_r8', ?1, 'fu_sequoia_taylor', 'No reminder', 'west-peek')", both);
    await run("UPDATE partner_session SET corrections_json = '[\"No reminder\"]' WHERE work_card_id = ?1", both);
    const keep = await open(DAY(2));
    await closeOwnCheckCopies(env, keep, new Date(DAY(3)));
    expect([await state(ans), await state(both)]).toEqual(["IN_PROGRESS", "CANCELLED"]);
    expect(await col(keep, "corrections_json")).toBe('["No reminder"]');
  });
  it("a kept card that has finished takes no copies", async () => {
    const old = await open(DAY(1));
    const keep = await open(DAY(2));
    await run("UPDATE work_card SET state = 'DONE' WHERE id = ?1", keep);
    await closeOwnCheckCopies(env, keep, new Date(DAY(3)));
    expect(await state(old)).toBe("IN_PROGRESS");
  });
  it("with no question open the check looks again", async () => {
    const id = await open(DAY(1));
    await run(`INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, work_card_id, status) VALUES ('ssr_r3c', 'claude_code', 'x', 'x', 'PUBLIC_MODEL_APPROVED', ?1, 'REPORTED')`, id);
    await run("UPDATE partner_session SET current_run_id = 'ssr_r3c', applied_run_id = 'ssr_r3c', run_count = 1, report_json = ?2 WHERE work_card_id = ?1", id, wait(DAY(9)));
    await check(DAY(2));
    for (const c of (await env.WP_OS_DB.prepare("SELECT c.* FROM work_card c JOIN partner_session s ON s.work_card_id = c.id WHERE s.request_text = ?1 AND c.state NOT IN ('DONE','CANCELLED')").bind(REQ).all()).results) await runPartnerSessionCard(env, c as never, new Date(DAY(2)));
    expect(await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM subscription_seat_run WHERE work_card_id = ?1 AND status = 'QUEUED'").bind(id).first<number>("n")).toBeGreaterThan(0);
  });
  it("only a card that is open, in this scope and not waiting on a partner is carried on", async () => {
    const carried = () => continueOwnCheck(env, "aie_wren", REQ, "west-peek", new Date(DAY(4)));
    const id = await open(DAY(1));
    expect(await carried()).toMatchObject({ id });
    await run("UPDATE work_card SET firm_scope = 'other-firm' WHERE id = ?1", id);
    expect(await carried(), "another scope's").toBeNull();
    await run("UPDATE work_card SET firm_scope = 'west-peek' WHERE id = ?1", id);
    await put(id, "BLOCKED");
    expect(await carried(), "a blocked one").toBeNull();
    await put(id, "IN_PROGRESS");
    await run("UPDATE partner_session SET report_json = ?2 WHERE work_card_id = ?1", id, JSON.stringify({ asks: [{ words: "Which city", status: "QUESTION", why: "", options: ["Austin", "Dallas"] }] }));
    expect(await carried(), "one that only asks a partner").toBeNull();
  });
  it("a newer copy is never closed into an older card, and a wait that moves is due now", async () => {
    const older = await open(DAY(1));
    const newer = await open(DAY(2));
    await run("UPDATE partner_session SET report_json = ?2 WHERE work_card_id = ?1", older, wait(DAY(9), "Parking answer"));
    expect(await closeOwnCheckCopies(env, older, new Date(DAY(3)))).toEqual([]);
    expect(await state(newer)).toBe("IN_PROGRESS");
    expect(await closeOwnCheckCopies(env, newer, new Date(DAY(3)))).toEqual([older]);
    expect(JSON.parse((await col(newer, "report_json"))!).asks).toMatchObject([{ words: "Parking answer", wait: { until: DAY(3) } }]);
  });
  it("two runs at once keep a partner's correction on an open card", async () => {
    const old = await open(DAY(1));
    await run("UPDATE work_card SET state = 'BLOCKED', block_reason = 'a_question_for_you', block_trying = 'the check', block_stopped = 'It needs an answer.', block_needed = 'An answer.', block_who = 'SEQUOIA', block_actions_json = '[\"answer\"]' WHERE id = ?1", old);
    await run("UPDATE partner_session SET corrections_json = '[\"No reminder before Thursday\"]' WHERE work_card_id = ?1", old);
    await Promise.all([check(DAY(2)), check(DAY(2))]);
    const rows = (await env.WP_OS_DB.prepare("SELECT c.state, s.corrections_json AS w FROM work_card c JOIN partner_session s ON s.work_card_id = c.id WHERE s.request_text = ?1 AND c.state NOT IN ('DONE','CANCELLED')").bind(REQ).all<{ state: string; w: string }>()).results;
    expect(rows.some((r) => r.w.includes("No reminder before Thursday"))).toBe(true);
  });
});
