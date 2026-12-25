import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { handStuckToChief, ringChiefs, stuckChiefFor, sweepIdentity, sweepOnce } from "../src/worker/services/workSweep";
import { PARTNERS } from "../src/shared/registry/partners";
import { DEVELOPER_ALARM_TO, STUCK_SUBJECT_PREFIX, WAITS_ON_REVIEW, fixedRefusal, stuckAlarmEmail } from "../src/shared/work/stuckAlarm";

/**
 * Owner, 14 Dec 2026: "if something is stuck we should get an email (well me the developer should get an emaiL)" …
 * "it should have a subj line that its glaring and obvious and there should be red" … "fix the root".
 * Root read, 14 Nov-14 Dec: cards ran 14 and 11 tries on refusals that said the same thing every time.
 */

/** What a LAND that only a reviewer can clear reports (scripts/duties/web-property-change.mjs, `landLinesFirst`). */
const NEEDS_REVIEWER = "LAND failed: NAMED STOP [LAND_NEEDS_REVIEWER] PR #7 is in a review class and waits on a fresh reviewer's PASS (REVIEW_PASS_MISSING), which the builder never signs";

describe("fixed refusals are named", () => {
  it("names the refusals that never change on a retry, and nothing else", () => {
    expect(fixedRefusal("WRONG_TARGET_REPO: the card names seq23/x")).not.toBeNull();
    expect(fixedRefusal("PLAN: repo foo is not checked out and the registry names no GitHub repo")).not.toBeNull();
    expect(fixedRefusal("NAMED STOP [PRE_LAND_CHECK] preview not reachable")).not.toBeNull();
    expect(fixedRefusal(NEEDS_REVIEWER)).toBe(WAITS_ON_REVIEW);
    expect(fixedRefusal("the model timed out")).toBeNull();
    expect(fixedRefusal("")).toBeNull();
    expect(fixedRefusal(null)).toBeNull();
  });
});

describe("the alarm email", () => {
  const mail = stuckAlarmEmail({
    employee: "Parker",
    title: "Add search to the voting page",
    attempts: 3,
    why: "Parker tried three times and could not finish this.",
    lastFailure: "LAND failed: <script>x</script>",
    refusal: "LAND_STOPPED",
    cardUrl: "https://os.joinwestpeek.com/#/work/wc_1",
  });
  it("has a glaring subject that names the card", () => {
    expect(mail.subject.startsWith(STUCK_SUBJECT_PREFIX)).toBe(true);
    expect(mail.subject).toMatch(/Add search/);
    expect(mail.subject.length).toBeLessThanOrEqual(100);
  });
  it("is red, links the card and escapes the failure text", () => {
    expect(mail.html).toMatch(/#c62828/i);
    expect(mail.html).toContain("https://os.joinwestpeek.com/#/work/wc_1");
    expect(mail.html).not.toContain("<script>x</script>");
    expect(mail.text).toContain("LAND failed");
  });
  it("a landing that waits on a review says so, never that the work could not be done (25 Dec 2026)", () => {
    const review = stuckAlarmEmail({ employee: "Porter", title: "Synthetic site change", attempts: 1, why: "Porter tried once and could not get this done.",
      lastFailure: NEEDS_REVIEWER, refusal: fixedRefusal(NEEDS_REVIEWER), cardUrl: "https://os.joinwestpeek.com/#/work/wc_2" });
    for (const body of [review.text, review.html]) {
      expect(body).toMatch(/is finished and its pull request waits on a review/);
      expect(body).not.toMatch(/cannot finish|could not get this done/);
    }
  });
  it("goes to her two developer addresses (her ruling: these may be in the repo)", () => {
    expect([...DEVELOPER_ALARM_TO].sort()).toEqual(["seq.taylor@gmail.com", "sequoia@westpeek.ventures"]);
  });
});

describe("the sweep on a fixed refusal", () => {
  let t: TestDb;
  let env: Env;
  const NOW = new Date("2026-12-14T15:00:00.000Z");
  beforeAll(async () => {
    t = await createTestDb();
    env = makeTestEnv(t.db);
  });
  afterAll(async () => disposeTestDb(t));

  it("a LAND that waits on a reviewer blocks at attempt 1 and is never run again (25 Dec 2026)", async () => {
    const c = await createWorkCardInternal(env, sweepIdentity(), { title: "Landing waits on a review", description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    let runs = 0;
    const general = async (_e: Env, _c: unknown, id: string) => {
      if (id === c.id) runs++;
      return { finished: false, blocked: false, detail: NEEDS_REVIEWER, steps: [] };
    };
    const out = await sweepOnce(env, new Date(NOW.getTime() - 7200_000), { general });
    expect(out.card?.id).toBe(c.id);
    expect(out.outcome, out.summary).toBe("BLOCKED");
    await sweepOnce(env, new Date(NOW.getTime() - 3600_000), { general });
    expect(runs).toBe(1);
    const row = await env.WP_OS_DB.prepare("SELECT state, work_attempts FROM work_card WHERE id = ?1").bind(c.id).first<{ state: string; work_attempts: number }>();
    expect(row).toEqual({ state: "BLOCKED", work_attempts: 1 });
  });

  it("blocks on the first try and records the developer alarm once", async () => {
    const c = await createWorkCardInternal(env, sweepIdentity(), {
      title: "Fixed refusal card",
      description: "test",
      owner_type: "AI",
      owner_id: "aie_wyatt",
      firm_scope: "west-peek",
    });
    const out = await sweepOnce(env, NOW, {
      general: async () => ({ finished: false, blocked: false, detail: "WRONG_TARGET_REPO: the card names another repo", steps: [] }),
    });
    expect(out.outcome, out.summary).toBe("BLOCKED");
    const row = await env.WP_OS_DB.prepare("SELECT state, work_attempts FROM work_card WHERE id = ?1").bind(c.id).first<{ state: string; work_attempts: number }>();
    expect(row?.state).toBe("BLOCKED");
    expect(row?.work_attempts).toBe(1);
    const alarms = await env.WP_OS_DB.prepare(
      "SELECT event_type FROM event_record WHERE object_id = ?1 AND event_type LIKE 'work_card.stuck_developer_email%'",
    ).bind(c.id).all<{ event_type: string }>();
    expect(alarms.results.length, "one alarm attempt, sent or failed, is on the card's record").toBe(1);
    // The whole OS rings the chief: the tick's scan hands every blocked card over, once.
    await ringChiefs(env, new Date(NOW.getTime() + 60_000));
    await ringChiefs(env, new Date(NOW.getTime() + 120_000));
    const handed = await env.WP_OS_DB.prepare(
      "SELECT json_extract(payload_json, '$.to') AS to_chief FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed'",
    ).bind(c.id).all<{ to_chief: string }>();
    expect(handed.results.map((r) => r.to_chief), "the chief of staff is handed the stuck card: the internal tail").toEqual(["aie_wren"]);
    const turn = await env.WP_OS_DB.prepare(
      "SELECT c.owner_id, s.request_text FROM event_record e JOIN work_card c ON c.id = json_extract(e.payload_json, '$.chief_card') JOIN partner_session s ON s.work_card_id = c.id WHERE e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed'",
    ).bind(c.id).first<{ owner_id: string; request_text: string }>();
    expect(turn?.owner_id).toBe("aie_wren");
    expect(turn?.request_text, "the turn names the card so she can take it over").toContain(c.id);
    const handoffMark = await env.WP_OS_DB.prepare(
      "SELECT COUNT(*) AS n FROM event_record e JOIN event_record h ON h.object_id = json_extract(e.payload_json, '$.chief_card') AND h.event_type = 'chief.handoff' WHERE e.object_id = ?1",
    ).bind(c.id).first<{ n: number }>();
    expect(handoffMark?.n, "a full turn, never a no-power hand-off note").toBe(0);
  });

  it("a block from anywhere, not only the sweep, rings the chief; a chief's own turn never rings herself", async () => {
    const { blockCard } = await import("../src/worker/services/blocks");
    const other = await createWorkCardInternal(env, sweepIdentity(), { title: "Blocked elsewhere", description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    await blockCard(env, { id: other.id, title: "Blocked elsewhere", firm_scope: "west-peek", owner_id: "aie_wyatt" }, { reason: "stopped_part_way", trying: "Blocked elsewhere", employee: "Wyatt", who: "SEQUOIA" }, NOW);
    const own = await env.WP_OS_DB.prepare("SELECT id, title FROM work_card WHERE owner_id = 'aie_wren' LIMIT 1").first<{ id: string; title: string }>();
    await blockCard(env, { id: own!.id, title: own!.title, firm_scope: "west-peek", owner_id: "aie_wren" }, { reason: "stopped_part_way", trying: own!.title, employee: "Wren", who: "SEQUOIA" }, NOW);
    await ringChiefs(env, new Date(NOW.getTime() + 180_000), 10);
    const rung = async (id: string) => (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed'").bind(id).first<{ n: number }>())!.n;
    expect(await rung(other.id)).toBe(1);
    expect(await rung(own!.id)).toBe(0);
  });

  it("a failed scheduled job rings the chief once", async () => {
    const job = await env.WP_OS_DB.prepare("SELECT id FROM scheduled_job LIMIT 1").first<{ id: string }>();
    expect(job, "the seeded firm has scheduled jobs").toBeTruthy();
    await env.WP_OS_DB.prepare("INSERT INTO job_run (id, job_id, idempotency_key, trigger_kind, status, started_at, error, requested_by) VALUES ('jr_t1', ?1, 'k_t1', 'SCHEDULED', 'FAILED', ?2, 'it broke', 'system')")
      .bind(job!.id, NOW.toISOString()).run();
    await ringChiefs(env, new Date(NOW.getTime() + 240_000), 10);
    await ringChiefs(env, new Date(NOW.getTime() + 300_000), 10);
    const n = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = 'jr_t1' AND event_type = 'job_run.chief_rung' AND json_extract(payload_json, '$.ok') = 1").first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("the same block joins the open turn; a block for a new reason opens a new one", async () => {
    const c = await createWorkCardInternal(env, sweepIdentity(), { title: "Two reasons", description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(c.id).first<Parameters<typeof handStuckToChief>[1]>())!;
    const hand = (why: string, at: number) => handStuckToChief(env, card, { employee: "Wyatt", why, detail: why, refusal: null }, new Date(NOW.getTime() + at));
    await hand("the preview never answered after 3 tries", 400_000);
    await hand("the preview never answered after 4 tries", 500_000);
    await hand("the merge was refused by the branch rules", 600_000);
    const { results } = await env.WP_OS_DB.prepare(
      "SELECT json_extract(payload_json, '$.chief_card') AS turn FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed' ORDER BY json_extract(payload_json, '$.at')",
    ).bind(c.id).all<{ turn: string }>();
    const [first, again, other] = results.map((r) => r.turn);
    expect(first).toBeTruthy();
    expect(again, "a try count is not a new reason").toBe(first);
    expect(other, "a new reason is never swallowed by the old open turn").not.toBe(first);
  });

  it("tells Walker a pull request waiting for the developer's hand review is hers, never a question for Scooter", async () => {
    const c = await createWorkCardInternal(env, sweepIdentity(), { title: "Waits on a hand review", description: "test", owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
    const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(c.id).first<Parameters<typeof handStuckToChief>[1]>())!;
    const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!.email;
    await handStuckToChief(env, { ...card, requested_by_email: scooter }, { employee: "Wyatt", why: "stopped at the land step", detail: "stopped", refusal: WAITS_ON_REVIEW }, new Date(NOW.getTime() + 700_000));
    const turn = await env.WP_OS_DB.prepare(
      "SELECT s.request_text AS words FROM event_record e JOIN partner_session s ON s.work_card_id = json_extract(e.payload_json, '$.chief_card') WHERE e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed'",
    ).bind(c.id).first<{ words: string }>();
    expect(turn?.words).toContain("hand review is Sequoia's to read: tell her, never ask Scooter");
  });

  it("Scooter's own work goes to Walker, his chief of staff; the rest to Wren", () => {
    const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!.email;
    expect(stuckChiefFor({ kind: null, requested_by_email: scooter })).toBe("aie_walker");
    expect(stuckChiefFor({ kind: "WEB_PROPERTY_CHANGE", requested_by_email: null })).toBe("aie_wren");
  });
});
