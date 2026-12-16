import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import type { Actor } from "../src/worker/services/authorize";
import { runJob } from "../src/worker/services/jobs";
import { describeWeeklyLearn, latestWeeklyLearnLines, WEEKLY_LEARN_MAX_LINES } from "../src/worker/services/weeklyLearn";
import { sessionEmail } from "../src/worker/services/partnerSession";
import { renderExecEmail } from "../src/shared/email/execEmail";
import { JOB_FACTS } from "../src/shared/work/scheduledWork";

/** Wren's weekly learn (migration 0339, 16 Dec 2026): a deterministic, read-only Monday look-back. */
let t: TestDb;
let env: Env;
const MP_ACTOR: Actor = { type: "HUMAN", firmUserId: "fu_sequoia_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] };
const MON = new Date("2026-12-21T14:00:00.000Z");

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_wren'").run();
});
afterAll(async () => { await disposeTestDb(t); });

describe("0339 seeds Wren's weekly learn", () => {
  it("is WEEKLY on Monday 14:00 UTC, ACTIVE, on Wren, costs nothing, and says what it is", async () => {
    const row = await t.db.prepare(
      "SELECT schedule_kind, day_of_week, daily_at_utc, status, target_kind, target_id, data_class, budget_usd FROM scheduled_job WHERE job_key = 'wren_weekly_learn'",
    ).first<Record<string, unknown>>();
    expect(row).toEqual({ schedule_kind: "WEEKLY", day_of_week: 1, daily_at_utc: "14:00", status: "ACTIVE", target_kind: "EMPLOYEE", target_id: "aie_wren", data_class: "INTERNAL", budget_usd: 0 });
    expect(JOB_FACTS.wren_weekly_learn?.deliveredBy).toEqual(["Wren"]);
  });
});

describe("the lines", () => {
  it("sorts jobs into worked and not, counts feedback, asks about skills adopted a week ago", () => {
    const lines = describeWeeklyLearn({
      runs: [
        { job_key: "a", name: "Morning brief", status: "SUCCEEDED", error: null },
        { job_key: "a", name: "Morning brief", status: "SUCCEEDED", error: null },
        { job_key: "b", name: "Inbox read", status: "FAILED", error: "token expired" },
        { job_key: "b", name: "Inbox read", status: "SUCCEEDED", error: null },
      ],
      feedback: [{ verdict: "GOOD", n: 3 }, { verdict: "TOO_LONG", n: 1 }],
      adopted: [{ title: "LP update checklist" }],
    });
    expect(lines).toEqual([
      "What worked: Morning brief (2 runs).",
      "What did not: Inbox read, 1 failed (token expired).",
      "Your feedback: 3 of 4 deliverables marked good this week.",
      "Skills adopted a week ago, did they help? LP update checklist.",
    ]);
  });

  it("names a part it could not read, never a quiet zero, and never runs past six lines", () => {
    const lines = describeWeeklyLearn({ runs: null, runsError: "D1 timed out", feedback: [], adopted: [] });
    expect(lines[0]).toBe("What worked: not read (D1 timed out).");
    expect(lines).toContain("Your feedback: none given this week.");
    expect(lines.length).toBeLessThanOrEqual(WEEKLY_LEARN_MAX_LINES);
  });
});

describe("the job", () => {
  it("succeeds with its lines as the summary, makes no model run and no card, and the lines reach Monday's email", async () => {
    const before = await t.db.prepare("SELECT (SELECT COUNT(*) FROM ai_run) AS runs, (SELECT COUNT(*) FROM work_card) AS cards").first<{ runs: number; cards: number }>();
    const ran = await runJob(env, MP_ACTOR, "wren_weekly_learn", { trigger: "SCHEDULED", now: MON });
    expect(ran.run.status, String(ran.run.outcome_summary)).toBe("SUCCEEDED");
    expect(String(ran.run.outcome_summary)).toMatch(/^What worked: /);
    const after = await t.db.prepare("SELECT (SELECT COUNT(*) FROM ai_run) AS runs, (SELECT COUNT(*) FROM work_card) AS cards").first<{ runs: number; cards: number }>();
    expect(after).toEqual(before);

    const lines = await latestWeeklyLearnLines(env, new Date());
    expect(lines?.[0]).toMatch(/^What worked: /);
    const rendered = renderExecEmail({ ...sessionEmail("Wren daily session", "All quiet today.\n\n- Nothing new", null, lines), employee: "Wren" } as never);
    expect(rendered.text).toMatch(/Weekly learn/);
    expect(rendered.text).toMatch(/What worked: /);
  });
});
