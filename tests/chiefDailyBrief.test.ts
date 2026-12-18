import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { handleRequest } from "../src/worker/index";
import type { Env } from "../src/worker/env";
import { PARTNERS } from "../src/shared/registry/partners";
import { CHIEF_MCP_TOOLS } from "../scripts/duties/partner-session.mjs";
import { parkRun } from "../src/worker/ai/subscriptionSeats";

// The chief's daily_brief tool: an ask in plain words reaches the same path as the Daily Brief button.
const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!;
const device = "mac-daily-brief";

let db: TestDb;
let env: Env;

beforeAll(async () => {
  db = await createTestDb();
  await db.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')").run();
});
afterAll(async () => { await disposeTestDb(db); });
beforeEach(async () => {
  await db.db.prepare("DELETE FROM intelligence_report_section").run();
  await db.db.prepare("DELETE FROM intelligence_report").run();
  env = makeTestEnv(db.db, {});
});

async function openSession(chief: "aie_wren" | "aie_walker", source: "EMAIL" | "PAGE" | "SCHEDULE") {
  const partner = chief === "aie_wren" ? owner : scooter;
  const cardId = `wc_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  await env.WP_OS_DB.prepare(
    `INSERT INTO work_card (id, firm_scope, title, kind, state, owner_id, created_by, requested_by_email, created_at, updated_at)
     VALUES (?1, 'west-peek', ?2, 'PARTNER_SESSION', 'IN_PROGRESS', ?3, ?4, ?4, ?5, ?5)`,
  ).bind(cardId, `${chief} brief test`, chief, partner.email, now).run();
  const runId = await parkRun(env, { seat: "claude_code", purpose: "partner-session test", prompt: "test", modelAccess: "PRIVATE_MODEL_ONLY",
    workCardId: cardId, aiEmployeeId: chief, taskClass: "partner-session", firmScope: "west-peek", runKind: "LOCAL_JOB", maxSeconds: 3600 });
  const claimedAt = new Date().toISOString();
  await env.WP_OS_DB.prepare(`UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3, attempt_count = 1 WHERE id = ?1`)
    .bind(runId, device, claimedAt).run();
  await env.WP_OS_DB.prepare(
    `INSERT INTO partner_session (work_card_id, firm_scope, requested_by, request_text, current_run_id, source, created_at, updated_at)
     VALUES (?1, 'west-peek', ?2, 'send me today''s brief', ?3, ?4, ?5, ?5)`,
  ).bind(cardId, partner.email, runId, source, now).run();
  if (source === "EMAIL") {
    await env.WP_OS_DB.prepare(
      `INSERT INTO inbound_message (id, firm_scope, from_address, to_address, subject, message_id, r2_key, work_card_id, received_at)
       VALUES (?1, 'west-peek', ?2, 'os@joinwestpeek.com', 'TEST brief please', ?3, ?4, ?5, ?6)`,
    ).bind(`inb_${crypto.randomUUID().slice(0, 10)}`, partner.email, `<msg-${crypto.randomUUID().slice(0, 8)}@westpeek.ventures>`,
      `inbound/fixture-${crypto.randomUUID().slice(0, 8)}.eml`, cardId, new Date(Date.parse(claimedAt) - 1000).toISOString()).run();
  }
  return { run_id: runId, device_id: device, attempt_count: 1 };
}

async function callTool(run: { run_id: string; device_id: string; attempt_count: number }, tool: string, args: Record<string, unknown>, e: Env = env) {
  const res = await handleRequest(new Request("https://os.joinwestpeek.com/api/subscription-seats/chief-tool", {
    method: "POST",
    headers: { "content-type": "application/json", "x-wpos-dev-user": SUBSCRIPTION_CLAIMER_EMAIL },
    body: JSON.stringify({ run_id: run.run_id, device_id: run.device_id, attempt_count: run.attempt_count, tool, args }),
  }), e);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const rows = async () => (await env.WP_OS_DB.prepare("SELECT firm_user_id, status, requested_by FROM intelligence_report").all<Record<string, string>>()).results ?? [];

describe("chief tool daily_brief", () => {
  it("an emailed ask opens ONE brief for the asking partner, like the button, and says it is started, not written", async () => {
    const run = await openSession("aie_wren", "EMAIL");
    const res = await callTool(run, "daily_brief", {});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, status: "started" });
    expect(res.body.status).not.toBe("written");
    const made = await rows();
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ firm_user_id: owner.firmUserId, requested_by: owner.firmUserId });
  });

  it("a second ask in a row does not start a second run: already_running", async () => {
    const run = await openSession("aie_wren", "PAGE");
    await callTool(run, "daily_brief", {});
    const again = await callTool(await openSession("aie_wren", "PAGE"), "daily_brief", {});
    expect(again.body).toMatchObject({ ok: true, status: "already_running" });
    expect(await rows()).toHaveLength(1);
  });

  it("a brief that already arrived today is reported written and not rebuilt unless asked", async () => {
    await callTool(await openSession("aie_wren", "EMAIL"), "daily_brief", {});
    await env.WP_OS_DB.prepare(
      "UPDATE intelligence_report SET status = 'READY', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), stage_lease_until = NULL",
    ).run();
    await env.WP_OS_DB.prepare(
      "INSERT INTO intelligence_report_section (id, report_id, section_key, position, heading, body_md) SELECT 'sec_test_1', id, 'market', 1, 'Market', 'TEST body' FROM intelligence_report",
    ).run();
    const asked = await callTool(await openSession("aie_wren", "EMAIL"), "daily_brief", {});
    expect(asked.body).toMatchObject({ ok: true, status: "written" });
    expect((await rows())[0]!.status).toBe("READY");
    const rebuilt = await callTool(await openSession("aie_wren", "EMAIL"), "daily_brief", { rebuild: true });
    expect(rebuilt.body).toMatchObject({ ok: true, status: "started" });
    expect((await rows())[0]!.status).not.toBe("READY");
  });

  it("writes only for the asking partner: Walker's ask makes Scooter's row, never Sequoia's, and a forged target is refused", async () => {
    const run = await openSession("aie_walker", "EMAIL");
    const forged = await callTool(run, "daily_brief", { for_firm_user_id: owner.firmUserId });
    expect(forged.status).toBe(400);
    expect(await rows()).toHaveLength(0);
    const ok = await callTool(run, "daily_brief", {});
    expect(ok.body.status).toBe("started");
    expect((await rows()).map((r) => r.firm_user_id)).toEqual([scooter.firmUserId]);
  });

  it("nothing schedules a brief: a scheduled wake is refused and creates nothing", async () => {
    const res = await callTool(await openSession("aie_wren", "SCHEDULE"), "daily_brief", {});
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ ok: false, code: "PARTNER_ASK_REQUIRED" });
    expect(await rows()).toHaveLength(0);
  });

  it("when the store fails the tool says failed and never claims a brief", async () => {
    const run = await openSession("aie_wren", "EMAIL");
    const broken = new Proxy(env.WP_OS_DB, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (/intelligence_report/.test(sql)) throw new Error("D1 unavailable");
            return target.prepare(sql);
          };
        }
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const res = await callTool(run, "daily_brief", {}, { ...env, WP_OS_DB: broken } as Env);
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ ok: false, status: "failed", reason: "could_not_start" });
    expect(JSON.stringify(res.body)).not.toMatch(/started|written/);
    expect(await rows()).toHaveLength(0);
  });

  it("the chief is allowed to call daily_brief and its prompt says when, and that nothing is scheduled", async () => {
    expect(CHIEF_MCP_TOOLS).toContain("daily_brief");
    const { readFileSync } = await import("node:fs");
    const prompt = readFileSync(new URL("../scripts/duties/partner-session-prompt.md", import.meta.url), "utf8");
    expect(prompt).toMatch(/call daily_brief once/);
    expect(prompt).toMatch(/Never say a brief was sent or written unless the status is written/);
  });
});
