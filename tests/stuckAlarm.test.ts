import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { stuckChiefFor, sweepIdentity, sweepOnce } from "../src/worker/services/workSweep";
import { PARTNERS } from "../src/shared/registry/partners";
import { DEVELOPER_ALARM_TO, STUCK_SUBJECT_PREFIX, fixedRefusal, stuckAlarmEmail } from "../src/shared/work/stuckAlarm";

/**
 * Owner, 14 Dec 2026: "if something is stuck we should get an email (well me the developer should get an emaiL)" …
 * "it should have a subj line that its glaring and obvious and there should be red" … "fix the root".
 * Root read, 14 Nov-14 Dec: cards ran 14 and 11 tries on refusals that said the same thing every time.
 */

describe("fixed refusals are named", () => {
  it("names the refusals that never change on a retry, and nothing else", () => {
    expect(fixedRefusal("WRONG_TARGET_REPO: the card names seq23/x")).not.toBeNull();
    expect(fixedRefusal("PLAN: repo foo is not checked out and the registry names no GitHub repo")).not.toBeNull();
    expect(fixedRefusal("LAND failed: ~/bin/land stopped on validate-entity-graph")).not.toBeNull();
    expect(fixedRefusal("NAMED STOP [PRE_LAND_CHECK] preview not reachable")).not.toBeNull();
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
    const handed = await env.WP_OS_DB.prepare(
      "SELECT json_extract(payload_json, '$.to') AS to_chief FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed'",
    ).bind(c.id).all<{ to_chief: string }>();
    expect(handed.results.map((r) => r.to_chief), "the chief of staff is handed the stuck card: the internal tail").toEqual(["aie_wren"]);
  });

  it("Scooter's own work goes to Walker, his chief of staff; the rest to Wren", () => {
    const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!.email;
    expect(stuckChiefFor({ kind: null, requested_by_email: scooter })).toBe("aie_walker");
    expect(stuckChiefFor({ kind: "WEB_PROPERTY_CHANGE", requested_by_email: null })).toBe("aie_wren");
  });
});
