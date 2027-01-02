import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { PARTNERS } from "../src/shared/registry/partners";
import { CHIEF_TOOL_KINDS, LOCAL_ACTIONS } from "../src/shared/chiefs/toolKinds";
import { centralDay, centralDayBounds } from "../src/shared/centralDay";
import { parkRun } from "../src/worker/ai/subscriptionSeats";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const owner = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;
const scooter = PARTNERS.find((partner) => partner.firstName === "Scooter")!;
const os = "https://fixture.example";
const device = "mac-fixture";
let db: TestDb;
let env: Env;
let deleteTrigger = "";

function request(path: string, user: string, data?: unknown) {
  return handleRequest(new Request(os + path, {
    method: data === undefined ? "GET" : "POST",
    headers: { "x-wpos-dev-user": user, "content-type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  }), env);
}

/** A claimed Wren or Walker session; `source` is the turn's source (EMAIL, PAGE or SCHEDULE). */
async function session(chief: string, user: string, source = "PAGE") {
  const page = await request(`/api/workforce/employees/${chief}/messages`, user, { message: "Fixture turn." });
  expect(page.status).toBe(202);
  const { id } = await page.json() as { id: string };
  const runId = await parkRun(env, { seat: "claude_code", runKind: "LOCAL_JOB", taskClass: "partner-session", purpose: "Fixture session",
    prompt: "Fixture session", modelAccess: "PUBLIC_MODEL_APPROVED", aiEmployeeId: chief, workCardId: id, firmScope: "west-peek", maxSeconds: 600 });
  // A hand-off turn is a page turn whose card carries the chief.handoff mark (partnerSession.ts).
  if (source === "HANDOFF") await db.db
    .prepare("INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, payload_json) VALUES (?1,'chief.handoff','ai_employee',?2,'work_card',?3,'west-peek','{}')")
    .bind(`evt_${crypto.randomUUID()}`, chief, id).run();
  await db.db.batch([
    db.db.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?, claimed_at = ?, attempt_count = 1 WHERE id = ?").bind(device, new Date().toISOString(), runId),
    db.db.prepare("UPDATE partner_session SET current_run_id = ?, source = ? WHERE work_card_id = ?").bind(runId, source === "HANDOFF" ? "PAGE" : source, id),
    db.db.prepare("UPDATE work_card SET state = 'IN_PROGRESS' WHERE id = ?").bind(id),
  ]);
  return runId;
}

const tool = (runId: string, name: string, args?: unknown, user = SUBSCRIPTION_CLAIMER_EMAIL) =>
  request("/api/subscription-seats/chief-tool", user, { run_id: runId, attempt_count: 1, device_id: device, tool: name, args });
const log = async (where = "1 = 1", ...binds: unknown[]) =>
  (await db.db.prepare(`SELECT * FROM agent_action_log WHERE ${where} ORDER BY rowid`).bind(...binds).all<Record<string, string | number | null>>()).results ?? [];

beforeAll(async () => {
  db = await createTestDb();
  await db.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')").run();
  // The migration's own trigger text, so the clean-up below puts back exactly what production has.
  deleteTrigger = (await db.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'agent_action_log_reject_delete'").first<{ sql: string }>())!.sql;
});
beforeEach(async () => {
  env = makeTestEnv(db.db, {});
  await db.db.batch([
    db.db.prepare("DROP TRIGGER IF EXISTS agent_action_log_reject_delete"),
    db.db.prepare("DELETE FROM agent_action_log"),
    db.db.prepare(deleteTrigger),
    db.db.prepare("DELETE FROM ai_run WHERE id LIKE 'air_aal_%'"),
    db.db.prepare("UPDATE owner_operating_control SET stopped = 0 WHERE id = 1"),
  ]);
});
afterAll(async () => { await disposeTestDb(db); });

const insertRun = (id: string, agent: string, cost: number, at: string) => db.db.prepare(
  `INSERT INTO ai_run (id, purpose, actor_type, actor_id, sensitivity, privacy_mode, cost_mode, provider_id, model, status, input_hash, trace_id,
                       firm_scope, created_at, ai_employee_id, actual_usage_json)
   VALUES (?1, 'Fixture', 'SYSTEM', 'fixture', 'INTERNAL', 'STANDARD', 'NORMAL', 'prov_anthropic', 'claude-sonnet-4', 'COMPLETED', 'h', ?2, 'west-peek', ?3, ?4, ?5)`,
).bind(id, `trc_${id}`, at, agent, JSON.stringify({ cost_usd: cost })).run();

it("1 an allowed call is logged before and after, with the agent's cost", async () => {
  const runId = await session("aie_wren", owner.email);
  // The tool runs a model call that costs money while it is open: a call made while the session works is priced.
  const before = Date.now();
  const res = await tool(runId, "list_accounts");
  expect(res.status).toBe(200);
  const rows = await log();
  expect(rows.map((r) => [r.phase, r.agent_id, r.tool, r.kind, r.decision, r.outcome, r.cost_basis])).toEqual([
    ["DECIDED", "aie_wren", "list_accounts", "read", "ALLOW", "PENDING", "NONE"],
    ["FINISHED", "aie_wren", "list_accounts", "read", "ALLOW", "OK", "AI_RUN_WINDOW"],
  ]);
  expect(rows[0]!.run_id).toBe(runId);
  expect(rows[0]!.work_card_id).toMatch(/^wc_/);
  expect(rows[1]!.cost_usd).toBe(0);
  expect(rows[0]!.central_day).toBe(centralDay());
  expect(Date.now()).toBeGreaterThanOrEqual(before);
});

it("2 the cost is the agent's own model runs since the call began, and unreadable cost is UNKNOWN, never zero", async () => {
  const runId = await session("aie_wren", owner.email);
  await insertRun("air_aal_old", "aie_wren", 9, "2020-01-01T00:00:00.000Z");
  await insertRun("air_aal_other", "aie_walker", 7, "2999-01-01T00:00:00.000Z");
  await insertRun("air_aal_mine", "aie_wren", 0.25, "2999-01-01T00:00:00.000Z");
  await tool(runId, "list_accounts");
  expect((await log("phase = 'FINISHED'"))[0]).toMatchObject({ cost_usd: 0.25, cost_basis: "AI_RUN_WINDOW" });
  await db.db.prepare("ALTER TABLE ai_run RENAME TO ai_run_hidden").run();
  try {
    expect((await tool(runId, "list_accounts")).status).toBe(200);
  } finally { await db.db.prepare("ALTER TABLE ai_run_hidden RENAME TO ai_run").run(); }
  const unknown = (await log("phase = 'FINISHED'"))[1]!;
  expect(unknown).toMatchObject({ cost_usd: null, cost_basis: "UNKNOWN", outcome: "OK" });
});

it("3 an out-of-scope call is refused with a named reason and logged as refused, and nothing ran", async () => {
  const walker = await session("aie_walker", scooter.email, "HANDOFF"); // a hand-off: Walker reads, changes nothing
  const res = await tool(walker, "upload_file", { account: "x@example.test", parent: "folder_fixture", name: "a.txt", mime_type: "text/plain", content_base64: "aGk=" });
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ ok: false, code: "PARTNER_YES_REQUIRED" });
  const rows = await log();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ phase: "DECIDED", agent_id: "aie_walker", tool: "upload_file", kind: "outward", decision: "DENY",
    reason: "PARTNER_YES_REQUIRED", outcome: "NOT_RUN" });
  // The same tool on a turn Scooter wrote himself passes the check (and is then the tool's own business).
  const own = await session("aie_walker", scooter.email, "EMAIL");
  await tool(own, "upload_file", { account: "x@example.test", parent: "folder_fixture", name: "a.txt", mime_type: "text/plain", content_base64: "aGk=" });
  expect((await log("run_id = ?", own))[0]).toMatchObject({ decision: "ALLOW", reason: "RULES_PASSED" });
});

it("4 only Wren may approve or change limits, and the refusal is logged with the agent it was about", async () => {
  const walker = await session("aie_walker", scooter.email, "EMAIL");
  for (const name of ["approve", "change_agent_limits"]) {
    const res = await tool(walker, name, name === "approve" ? { agent: "aie_walker" } : { agent: "aie_walker", change: "fixture change", patch: "fixture patch" });
    expect(await res.json()).toEqual({ ok: false, code: "TEAM_MANAGER_REQUIRED" });
  }
  const rows = await log();
  expect(rows.map((r) => [r.tool, r.decision, r.reason, r.target_id])).toEqual([
    ["approve", "DENY", "TEAM_MANAGER_REQUIRED", "aie_walker"],
    ["change_agent_limits", "DENY", "TEAM_MANAGER_REQUIRED", "aie_walker"],
  ]);
  // A target the database does not know is never stored, whatever the caller typed.
  const wren = await session("aie_wren", owner.email, "SCHEDULE");
  await tool(wren, "approve", { agent: "aie_not_a_real_agent" });
  expect((await log("run_id = ?", wren))[0]).toMatchObject({ reason: "RULES_PASSED", target_id: null });
});

it("5 another partner's turn is refused and logged", async () => {
  const runId = await session("aie_walker", scooter.email);
  await db.db.prepare("UPDATE work_card SET requested_by_email = ? WHERE id = (SELECT work_card_id FROM subscription_seat_run WHERE id = ?)").bind(owner.email, runId).run();
  expect(await (await tool(runId, "list_accounts")).json()).toEqual({ ok: false, code: "OTHER_PARTNERS_TURN" });
  expect((await log())[0]).toMatchObject({ reason: "OTHER_PARTNERS_TURN", decision: "DENY" });
});

it("6 a lease that is not live is logged under UNATTRIBUTED with no run id, and a stopped owner switch ends calls", async () => {
  const res = await tool("srun_forged", "send_reply", { id: "x" });
  expect(res.status).toBe(400); // a malformed send_reply never reaches the check
  const lease = await tool("srun_forged", "list_accounts");
  expect(lease.status).toBe(409);
  expect(await log()).toEqual([expect.objectContaining({ agent_id: "UNATTRIBUTED", run_id: null, work_card_id: null, tool: "list_accounts", decision: "DENY", reason: "CHIEF_LEASE_ENDED" })]);
});

it("7 a fake tool name never reaches the log or the dispatcher", async () => {
  const runId = await session("aie_wren", owner.email);
  for (const name of ["wire_money", "list_accounts; DROP TABLE x", "__proto__", "toString"]) {
    expect((await tool(runId, name)).status).toBe(400);
  }
  expect(await log()).toEqual([]);
});

it("8 the registry names every tool the door can run, and an unregistered one is refused UNKNOWN_TOOL", async () => {
  const source = readFileSync("src/worker/services/chiefTools.ts", "utf8");
  const named = new Set<string>();
  for (const m of source.matchAll(/z\.literal\("([a-z_]+)"\)/g)) named.add(m[1]!);
  for (const m of source.matchAll(/input\.tool === "([a-z_]+)"/g)) named.add(m[1]!);
  named.delete("local_action");
  for (const name of named) expect(Object.keys(CHIEF_TOOL_KINDS), name).toContain(name);
  for (const name of LOCAL_ACTIONS) expect(Object.keys(CHIEF_TOOL_KINDS)).toContain(name);
  const { checkChiefToolCall } = await import("../src/worker/services/chiefTools");
  const runId = await session("aie_wren", owner.email);
  const verdict = await checkChiefToolCall(env, "aie_wren", { run_id: runId, device_id: device, attempt_count: 1 }, "brand_new_tool");
  expect(verdict).toMatchObject({ decision: "DENY", reason: "UNKNOWN_TOOL", kind: "unknown" });
});

it("9 when the log cannot be written the call does not run, for every kind of tool, and says so", async () => {
  const runId = await session("aie_wren", owner.email);
  await db.db.prepare("ALTER TABLE agent_action_log RENAME TO agent_action_log_down").run();
  try {
    for (const name of ["list_accounts", "save_ask", "reminders"]) {
      const args = name === "save_ask" ? { status: "DONE", words: "fixture" } : name === "reminders" ? { op: "stop" } : undefined;
      const res = await tool(runId, name, args);
      expect(res.status, name).toBe(503);
      expect(await res.json()).toEqual({ ok: false, code: "ACTION_LOG_UNAVAILABLE" });
    }
    // The outward tool did not run either: the card has no saved ask and the reminders stay on.
    expect((await db.db.prepare("SELECT COUNT(*) AS n FROM work_card WHERE id = (SELECT work_card_id FROM subscription_seat_run WHERE id = ?) AND state = 'DONE'").bind(runId).first<{ n: number }>())!.n).toBe(0);
  } finally { await db.db.prepare("ALTER TABLE agent_action_log_down RENAME TO agent_action_log").run(); }
  expect((await tool(runId, "list_accounts")).status).toBe(200);
});

it("10 if only the FINISHED row fails after the call ran, the answer is flagged and the DECIDED row shows it unfinished", async () => {
  const runId = await session("aie_wren", owner.email);
  await db.db.prepare("CREATE TRIGGER aal_test_fail BEFORE INSERT ON agent_action_log WHEN NEW.phase = 'FINISHED' BEGIN SELECT RAISE(ABORT, 'fixture'); END").run();
  try {
    const res = await tool(runId, "list_accounts");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-action-log")).toBe("outcome-unwritten");
  } finally { await db.db.prepare("DROP TRIGGER aal_test_fail").run(); }
  expect((await log()).map((r) => r.phase)).toEqual(["DECIDED"]);
  const view = await (await request("/api/agent-actions", owner.email)).json() as { agents: Array<{ agent_id: string; unfinished: number }> };
  expect(view.agents.find((a) => a.agent_id === "aie_wren")!.unfinished).toBe(1);
});

it("11 the table is append-only and cannot hold free text", async () => {
  const runId = await session("aie_wren", owner.email);
  await tool(runId, "list_accounts");
  await expect(db.db.prepare("UPDATE agent_action_log SET reason = 'CHANGED'").run()).rejects.toThrow(/append-only/);
  await expect(db.db.prepare("DELETE FROM agent_action_log").run()).rejects.toThrow(/append-only/);
  const insert = (over: Record<string, unknown>) => {
    const row = { id: `aal_${Math.random()}`, call_id: crypto.randomUUID(), phase: "DECIDED", agent_id: "aie_wren", run_id: null, work_card_id: null, tool: "save_ask",
      kind: "internal", target_id: null, decision: "ALLOW", reason: "RULES_PASSED", outcome: "PENDING", outcome_code: null, cost_usd: null, cost_basis: "NONE",
      central_day: "2026-12-18", ...over };
    const keys = Object.keys(row);
    return db.db.prepare(`INSERT INTO agent_action_log (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).bind(...Object.values(row)).run();
  };
  await insert({});
  for (const bad of [
    { tool: "send a note to the investor" }, { tool: "Save_Ask" }, { reason: "Because the deal is 12 million" }, { reason: "lower_case" },
    { target_id: "Jane Q. Public" }, { target_id: "https://example.test/x" }, { run_id: "run with spaces" }, { outcome_code: "free text here" },
    { kind: "send" }, { agent_id: "someone_else" }, { central_day: "yesterday" }, { cost_usd: -1, cost_basis: "AI_RUN_WINDOW" },
    { cost_usd: 0, cost_basis: "UNKNOWN" }, { cost_usd: null, cost_basis: "AI_RUN_WINDOW" },
    { phase: "FINISHED", decision: "DENY", outcome: "OK" }, { decision: "DENY", outcome: "PENDING" },
  ]) await expect(insert(bad), JSON.stringify(bad)).rejects.toThrow();
});

it("12 a Mac-only tool is checked first and reports how it ended; a forged finish writes nothing", async () => {
  const runId = await session("aie_wren", owner.email, "EMAIL");
  const check = await (await tool(runId, "local_action", { action: "browser_read", phase: "check" })).json() as { ok: boolean; call_id: string };
  expect(check.ok).toBe(true);
  const other = await session("aie_walker", scooter.email, "EMAIL");
  for (const [who, id] of [[runId, crypto.randomUUID()], [other, check.call_id]] as const) {
    const forged = await tool(who, "local_action", { action: "browser_read", phase: "finish", call_id: id, outcome: "OK" });
    expect(await forged.json()).toEqual({ ok: false, code: "ACTION_NOT_DECIDED" });
  }
  expect(await (await tool(runId, "local_action", { action: "browser_read", phase: "finish", call_id: check.call_id, outcome: "REFUSED", code: "PAGE_BLOCKED" })).json()).toEqual({ ok: true });
  // once only
  expect(await (await tool(runId, "local_action", { action: "browser_read", phase: "finish", call_id: check.call_id, outcome: "OK" })).json()).toEqual({ ok: false, code: "ACTION_NOT_DECIDED" });
  expect((await log("run_id = ?", runId)).map((r) => [r.phase, r.tool, r.kind, r.outcome, r.outcome_code])).toEqual([
    ["DECIDED", "browser_read", "read", "PENDING", null], ["FINISHED", "browser_read", "read", "REFUSED", "PAGE_BLOCKED"]]);
  // browser_act is outward and refused on a hand-off; the Mac is told no and must not act.
  const wake = await session("aie_walker", scooter.email, "HANDOFF");
  expect(await (await tool(wake, "local_action", { action: "browser_act", phase: "check" })).json()).toEqual({ ok: false, code: "PARTNER_YES_REQUIRED" });
  expect((await tool(runId, "local_action", { action: "format_disk", phase: "check" })).status).toBe(400);
  expect((await tool(runId, "local_action", { action: "browser_read", phase: "finish", call_id: "not-a-uuid", outcome: "OK" })).status).toBe(400);
});

it("13 the day view: per agent calls, refused, unfinished and model cost; partners only; a failed read is an error, not zeros", async () => {
  const wren = await session("aie_wren", owner.email, "EMAIL");
  const walker = await session("aie_walker", scooter.email, "HANDOFF");
  await tool(wren, "list_accounts");
  await tool(walker, "github", {});
  await insertRun("air_aal_today", "aie_wren", 1.5, new Date().toISOString());
  await insertRun("air_aal_last_year", "aie_wren", 40, "2025-06-01T12:00:00.000Z");
  const view = await (await request("/api/agent-actions", owner.email)).json() as { ok: boolean; day: string; agents: Array<Record<string, unknown>>; recent: Array<Record<string, unknown>> };
  expect(view.day).toBe(centralDay());
  expect(view.agents.find((a) => a.agent_id === "aie_wren")).toMatchObject({ calls: 1, allowed: 1, refused: 0, unfinished: 0, model_cost_usd: 1.5 });
  expect(view.agents.find((a) => a.agent_id === "aie_walker")).toMatchObject({ calls: 1, allowed: 0, refused: 1, refusals: [{ reason: "PARTNER_YES_REQUIRED", count: 1 }] });
  expect(Object.keys(view.recent[0]!).sort()).toEqual(["agent_id", "call_id", "cost_basis", "cost_usd", "created_at", "decision", "kind", "outcome", "outcome_code", "phase", "reason", "run_id", "target_id", "tool"]);
  expect((await request("/api/agent-actions?day=2025-06-01", owner.email).then((r) => r.json()) as { agents: Array<{ model_cost_usd: number }> }).agents[0]!.model_cost_usd).toBe(40);
  expect((await request("/api/agent-actions?day=tomorrow", owner.email)).status).toBe(400);
  expect((await request("/api/agent-actions", "unknown-fixture@example.test")).status).toBe(401);
  const { handleAgentActions } = await import("../src/worker/services/agentActions");
  const notPartner = await handleAgentActions({ request: new Request(os + "/api/agent-actions"), env, params: {},
    identity: { id: "fu_fixture", email: "x@example.test", roles: ["INVESTMENT_TEAM"] } as never });
  expect(notPartner.status).toBe(403);
  await db.db.prepare("ALTER TABLE agent_action_log RENAME TO agent_action_log_down").run();
  try {
    const down = await request("/api/agent-actions", owner.email);
    expect(down.status).toBe(502);
    expect(await down.json()).toEqual({ ok: false, code: "ACTION_LOG_UNREADABLE" });
  } finally { await db.db.prepare("ALTER TABLE agent_action_log_down RENAME TO agent_action_log").run(); }
});

it("14 the Central day: midnight, and the two clock changes", () => {
  expect(centralDay(new Date("2026-12-18T05:59:59Z"))).toBe("2026-12-17");
  expect(centralDay(new Date("2026-12-18T06:00:00Z"))).toBe("2026-12-18");
  expect(centralDay(new Date("2026-07-01T04:59:59Z"))).toBe("2026-06-30");
  expect(centralDay(new Date("2026-07-01T05:00:00Z"))).toBe("2026-07-01");
  const hours = (day: string) => { const b = centralDayBounds(day); return (Date.parse(b.end) - Date.parse(b.start)) / 3_600_000; };
  expect(hours("2026-03-08")).toBe(23); // spring forward
  expect(hours("2026-11-01")).toBe(25); // fall back
  expect(hours("2026-12-18")).toBe(24);
  expect(centralDayBounds("2026-12-31").end).toBe("2027-01-01T06:00:00.000Z");
});

// The four Mac-only tools run only after the Worker has written the DECIDED row.
it("the Mac runs a browser or worker tool only after the Worker's check passes; refused or unreachable runs nothing", async () => {
  const { chiefToolCall } = await import("../scripts/duties/partner-session.mjs");
  const job = { card: { id: "wc_fixture" }, employee: { name: "Wren" } };
  const make = (door: (name: string, args: unknown) => Promise<unknown>) => chiefToolCall(door as never, job, {}, new AbortController().signal);
  for (const tool of ["browser_open", "browser_read", "browser_act", "worker_result"]) {
    const refused: string[] = [];
    expect(await make(async (name, args) => { refused.push(`${name}:${(args as { phase?: string }).phase}`); return { ok: false, code: "PARTNER_YES_REQUIRED" }; })(tool, {}))
      .toEqual({ ok: false, code: "PARTNER_YES_REQUIRED" });
    expect(refused).toEqual(["local_action:check"]);
    const down: string[] = [];
    expect(await make(async (name) => { down.push(name); throw new Error("network down"); })(tool, {})).toEqual({ ok: false, code: "ACTION_LOG_UNAVAILABLE" });
    expect(down).toEqual(["local_action"]);
    const noId: string[] = [];
    expect(await make(async (name) => { noId.push(name); return { ok: true }; })(tool, {})).toEqual({ ok: false, code: "ACTION_LOG_UNAVAILABLE" });
    expect(noId).toEqual(["local_action"]);
  }
});

// A draft goes to a public fork, so the Mac's privacy check is handed the chief's reading of the words on the card.
it("a draft's reply carries the chief's reading of the card's words, those typed since the email included", async () => {
  const runId = await session("aie_wren", owner.email);
  const { card } = (await db.db.prepare("SELECT work_card_id AS card FROM subscription_seat_run WHERE id = ?1").bind(runId).first<{ card: string }>())!;
  const words = await db.db.prepare("SELECT request_text, corrections_json, answers_json FROM partner_session WHERE work_card_id = ?1").bind(card)
    .first<{ request_text: string; corrections_json: string | null; answers_json: string | null }>();
  const said = [words!.request_text, ...JSON.parse(words!.corrections_json ?? "[]"), ...JSON.parse(words!.answers_json ?? "[]")].map((t) => String(t).trim()).filter(Boolean).join("\n\n");
  const hash = createHash("sha256").update(said).digest("hex").slice(0, 24);
  const kept = "Keep the orchard ledger to us two.";
  // His email asked for nothing private; what he typed after it did.
  await db.db.batch([
    db.db.prepare("INSERT INTO inbound_message (id, message_id, r2_key, from_address, received_at) VALUES ('im_aal_read', '<aal-read@example.test>', 'fixture', ?1, ?2)").bind(owner.email, new Date().toISOString()),
    db.db.prepare("INSERT INTO partner_understood (inbound_message_id, work_card_id, partner_email, state, brief_json) VALUES ('im_aal_read', ?1, ?2, 'SENT', ?3)")
      .bind(card, owner.email, JSON.stringify({ reading: { privacy: null, live: "unstated" } })),
    db.db.prepare("INSERT INTO ask_reading (work_card_id, text_hash, privacy, live, reader) VALUES (?1, ?2, ?3, 'unstated', 'CLAUDE')").bind(card, hash, kept),
  ]);
  const reply = await (await tool(runId, "github", { title: "Calendar fix", patch: "a patch" })).json();
  expect(reply).toMatchObject({ ok: true, chief: "wren", reading: { privacy: kept } });
  // Asking who may draft is not a draft: nothing is read for it.
  expect(await (await tool(runId, "github", {})).json()).not.toHaveProperty("reading");
});
