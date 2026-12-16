import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { describeRunLog, minutesText, readRunLog, runLogLines, RUN_LOG_MAX_LINES } from "../src/worker/services/runLog";
import { MINUTES_SAVED } from "../src/shared/registry/minutesSaved";
import { renderExecEmail } from "../src/shared/email/execEmail";
import { openAssignmentCard } from "../src/worker/services/dealIntake";
import { EMAILED_TASK_LIMITS } from "../src/shared/intake/partnerAuthority";
import { replyToRequester } from "../src/worker/services/requestReply";
import { sessionEmail } from "../src/worker/services/partnerSession";

const EST = { wren_daily_wake: { minutes: 15, why: "x" }, meeting_brief: { minutes: 20, why: "x" }, tlc_daily: { minutes: 20, why: "x" } };

describe("the run and cost log, as lines", () => {
  it("puts the total first, counts minutes once a day for a job that ran clean, and names jobs with no estimate", () => {
    const lines = describeRunLog({
      runs: [
        { job_key: "wren_daily_wake", status: "SUCCEEDED", owner: "Wren", produced: 1 },
        { job_key: "meeting_brief", status: "SUCCEEDED", owner: null, produced: 1 },
        { job_key: "meeting_brief", status: "SUCCEEDED", owner: null, produced: 0 },
        { job_key: "tlc_daily", status: "FAILED", owner: "Wynn" },
        { job_key: "calendar_sync", status: "SUCCEEDED", owner: null },
        { job_key: "calendar_sync", status: "RUNNING", owner: null },
      ],
      spend: [{ owner: "Wren", runs: 2, spend_usd: 0.4, seat_runs: 1 }, { owner: "Preston", runs: 1, spend_usd: 0.1, seat_runs: 0 }],
    }, EST);
    expect(lines).toEqual([
      "Last 24h: 5 job runs (1 failed), $0.50 AI spend, about 35 min of partner time saved (estimate; 1 job has no estimate yet).",
      "Firm jobs: 3 job runs, $0.00, about 20 min saved.",
      "Wren: 1 job run, 3 AI runs, $0.40, about 15 min saved.",
      "Wynn: 1 job run (1 failed), $0.00.",
      "Preston: 1 AI run, $0.10.",
    ]);
  });

  it("says a part was not read instead of a quiet zero, and keeps to six lines", () => {
    const one = describeRunLog({ runs: null, runsError: "D1 busy", spend: [] }, EST);
    expect(one).toEqual(["Last 24h: job runs not read (D1 busy), $0.00 AI spend, time saved not read."]);
    const many = describeRunLog({ runs: ["A", "B", "C", "D", "E", "F", "G"].map((o) => ({ job_key: `k${o}`, status: "SUCCEEDED", owner: o })), spend: null, spendError: "x" }, EST);
    expect(many.length).toBe(RUN_LOG_MAX_LINES);
    expect(many[0]).toContain("AI spend not read (x)");
    expect(many.at(-1)).toBe("And 3 more.");
  });

  it("gives no time saved to a run that succeeded but left no output", () => {
    const lines = describeRunLog({ runs: [{ job_key: "meeting_brief", status: "SUCCEEDED", owner: null, produced: 0 }], spend: [] }, EST);
    expect(lines[0]).toContain("about 0 min of partner time saved");
    expect(lines[1]).toBe("Firm jobs: 1 job run, $0.00.");
  });

  it("writes hours once past an hour", () => {
    expect([minutesText(45), minutesText(60), minutesText(135)]).toEqual(["45 min", "1 h", "2 h 15 min"]);
  });

  it("shows as its own section, in place of the chief line, in the rendered email", () => {
    const e = renderExecEmail({ employee: "Wren", what: "today's note", tldr: "Here is today.", tldrBullets: [], sections: [{ label: "What I found", bullets: ["One thing."] }], details: null, chiefSpendSummary: "Wren: 1 run ($0.10)", runLogLines: ["Last 24h: 3 job runs."] } as any);
    expect(e.text).toContain("Runs, cost and time saved (24h)");
    expect(e.text).not.toContain("Chief activity (24h)");
  });
});

let t: TestDb;
let env: Env;
const bodies: string[] = [];
const SEQUOIA = "sequoia@westpeek.ventures";
beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) { bodies.push(String(init?.body)); return new Response(JSON.stringify({ id: `re_${bodies.length}` }), { status: 200 }); }
    return new Response("{}", { status: 200 });
  });
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("the run and cost log, against the firm's own tables", () => {
  it("estimates only jobs that exist, each with a positive number and a reason", async () => {
    const keys = new Set(((await env.WP_OS_DB.prepare("SELECT job_key FROM scheduled_job").all<{ job_key: string }>()).results ?? []).map((r) => r.job_key));
    for (const [key, e] of Object.entries(MINUTES_SAVED)) {
      expect(keys.has(key), key).toBe(true);
      expect(e.minutes).toBeGreaterThan(0);
      expect(e.why.length).toBeGreaterThan(10);
    }
  });

  it("reads yesterday's runs by owner from job_run, with the employee's name", async () => {
    const now = new Date();
    const job = await env.WP_OS_DB.prepare("SELECT id FROM scheduled_job WHERE job_key = 'wren_daily_wake'").first<{ id: string }>();
    await env.WP_OS_DB.prepare("INSERT INTO job_run (id, job_id, idempotency_key, trigger_kind, status, started_at, requested_by) VALUES ('jr_rl_1', ?1, 'rl-test-1', 'SCHEDULED', 'SUCCEEDED', ?2, 'system')")
      .bind(job!.id, new Date(now.getTime() - 3600_000).toISOString()).run();
    const f = await readRunLog(env, now);
    expect(f.runsError).toBeUndefined();
    expect(f.spendError).toBeUndefined();
    expect(f.runs).toContainEqual({ job_key: "wren_daily_wake", status: "SUCCEEDED", owner: "Wren", produced: 0 });
    await env.WP_OS_DB.prepare("INSERT INTO job_run_artifact (id, run_id, kind) VALUES ('jra_rl_1', 'jr_rl_1', 'WORK_CARD')").run();
    expect((await readRunLog(env, now)).runs).toContainEqual({ job_key: "wren_daily_wake", status: "SUCCEEDED", owner: "Wren", produced: 1 });
    const lines = await runLogLines(env, now);
    expect(lines?.[0]).toMatch(/^Last 24h: \d+ job runs?/);
    expect(lines?.join("\n")).toContain("Wren:");
  });

  it("counts spend no employee owns under the firm's jobs, and leaves blocked runs out of spend", async () => {
    const now = new Date();
    const at = new Date(now.getTime() - 1800_000).toISOString();
    for (const [id, status, cost] of [["air_rl_ok", "COMPLETED", 0.25], ["air_rl_blocked", "BUDGET_BLOCKED", 9]] as const) {
      await env.WP_OS_DB.prepare(
        `INSERT INTO ai_run (id, purpose, actor_type, actor_id, sensitivity, privacy_mode, cost_mode, provider_id, model, status, input_hash, trace_id, firm_scope, cost_estimate_json, created_at)
         VALUES (?1, 'synthesize', 'SYSTEM', 'intelligence', 'PUBLIC', 'STANDARD', 'NORMAL', 'prov_free_search', 'free-search/grounded', ?2, 'h', ?1, 'west-peek', ?3, ?4)`,
      ).bind(id, status, JSON.stringify({ estimated_cost_usd: cost }), at).run();
    }
    const f = await readRunLog(env, now);
    const firm = f.spend?.find((r) => r.owner === "Firm jobs");
    expect(firm?.runs).toBe(1);
    expect(firm?.spend_usd).toBeCloseTo(0.25);
  });

  it("crosses the reply boundary into the email that is actually sent", async () => {
    const id = await openAssignmentCard(env, { subject: "daily session", partnerAddress: SEQUOIA, chiefOfStaff: "Wren", raw: "Wren, the daily session please.", limits: EMAILED_TASK_LIMITS, emlKey: null });
    const c = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, unknown>>())!;
    const base = { id, title: String(c.title), kind: null, requested_by_email: SEQUOIA, firm_scope: "west-peek", preview_first: 0 };
    bodies.length = 0;
    await replyToRequester(env, base, "DONE", "Wren", "Here is today.", { kind: "DONE", cause: "session-email:runlog" },
      sessionEmail("daily session", "Here is today.", "Wren: 1 run ($0.10)", null, ["Last 24h: 4 job runs, $0.12 AI spend, about 35 min of partner time saved (estimate)."]));
    expect(bodies.length).toBe(1);
    const sent = JSON.parse(bodies[0]!) as { text?: string; html?: string };
    const all = `${sent.text ?? ""}\n${sent.html ?? ""}`;
    expect(all).toContain("Runs, cost and time saved (24h)");
    expect(all).not.toContain("Chief activity (24h)");
  });
});
