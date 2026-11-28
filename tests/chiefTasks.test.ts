// THE TEN ASKS ON FIXTURES (Step 4 acceptance, the brief's "real test"): each of the owner's example asks is carried
// out through the chiefs' general tools with no code written for it, and each hard stop on a change is red without
// its fix. Fixture addresses and words only; nothing from a brain, real mail or D1.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { PARTNERS } from "../src/shared/registry/partners";
import { parkRun } from "../src/worker/ai/subscriptionSeats";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { workspaceWriteRequest } from "../src/worker/effects/chiefGoogleWorkspace";
import { chiefMayChange } from "../src/worker/services/chiefTools";
import { mayChange } from "../src/worker/services/chiefWork";
import { runJob } from "../src/worker/services/jobs";
import { readPartnerSessionReport } from "../src/shared/work/localJobs";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { approveManagedWork } from "../scripts/chiefs/approve.mjs";
import { chiefSignoff } from "../scripts/chiefs/chief-signoff.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHIEF_MCP_TOOLS, carriesSecret, chiefClaudeArgs, chiefToolCall, scooterWatchNote } from "../scripts/duties/partner-session.mjs";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const owner = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;
const scooter = PARTNERS.find((partner) => partner.firstName === "Scooter")!;
const account = "chief-fixture@example.test";
const os = "https://fixture.example";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const access = "fixture.access.credential";
const refresh = "fixture.refresh.credential";
const device = "mac-fixture";
const scopes = ["openid", "email", ...["gmail.modify", "gmail.settings.basic", "calendar.readonly", "calendar.events", "drive"]
  .map((key) => "https://www.googleapis.com/auth/" + key)].join(" ");
let db: TestDb;
let env: Env;
let rows: Map<string, string>;
let google: Array<{ method: string; url: URL; body: unknown }>;

function request(path: string, user: string, data?: unknown, cookie?: string) {
  return handleRequest(new Request(os + path, {
    method: data === undefined ? "GET" : "POST",
    headers: { "x-wpos-dev-user": user, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
  }), env);
}

async function connect(chief: string, user: string) {
  const start = await request(`/api/workforce/employees/${chief}/google-accounts`, user, { operation: "connect", consent: "yes" });
  const { url } = await start.json() as { url: string };
  const state = new URL(url).searchParams.get("state");
  const back = await request(`/api/chief-google/callback?state=${state}&code=fixture-code`, user, undefined, start.headers.get("set-cookie")!);
  expect(back.headers.get("location")).toContain("chief-google=connected");
}

async function session(chief: string, user: string, source: "PAGE" | "SCHEDULE" = "PAGE") {
  const page = await request(`/api/workforce/employees/${chief}/messages`, user, { message: "Fixture request." });
  const { id } = await page.json() as { id: string };
  const runId = await parkRun(env, { seat: "claude_code", runKind: "LOCAL_JOB", taskClass: "partner-session",
    purpose: "Fixture session", prompt: "Fixture session", modelAccess: "PUBLIC_MODEL_APPROVED", aiEmployeeId: chief,
    workCardId: id, firmScope: "west-peek", maxSeconds: 600 });
  await db.db.batch([
    db.db.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?, claimed_at = ?, attempt_count = 1 WHERE id = ?")
      .bind(device, new Date().toISOString(), runId),
    db.db.prepare("UPDATE partner_session SET current_run_id = ?, source = ? WHERE work_card_id = ?").bind(runId, source, id),
    db.db.prepare("UPDATE work_card SET state = 'IN_PROGRESS' WHERE id = ?").bind(id),
  ]);
  return runId;
}

async function tool(runId: string, name: string, args?: unknown) {
  const response = await request("/api/subscription-seats/chief-tool", SUBSCRIPTION_CLAIMER_EMAIL, {
    run_id: runId, attempt_count: 1, device_id: device, tool: name, args,
  });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

const change = (runId: string, service: string, method: string, path: string, body?: unknown, query?: unknown) =>
  tool(runId, "write_workspace", { service, account, method, path, ...(body ? { body } : {}), ...(query ? { query } : {}) });

beforeAll(async () => {
  db = await createTestDb();
  await db.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')").run();
});

beforeEach(async () => {
  await db.db.batch([
    db.db.prepare("DELETE FROM chief_google_account"),
    db.db.prepare("DELETE FROM chief_google_consent"),
    db.db.prepare("UPDATE owner_operating_control SET stopped = 0, wren_mail_until_ms = NULL WHERE id = 1"),
  ]);
  rows = new Map();
  google = [];
  const kv: Pick<KVNamespace, "get" | "put" | "delete"> = {
    get: (async (key: string) => rows.has(key) ? JSON.parse(rows.get(key)!) : null) as KVNamespace["get"],
    put: async (key, value) => { rows.set(key, String(value)); },
    delete: async (key) => { rows.delete(key); },
  };
  env = makeTestEnv(db.db, {
    WP_OS_CHIEF_GOOGLE_CLIENT_ID: "fixture-isolated-project",
    WP_OS_CHIEF_GOOGLE_CLIENT_SECRET: "fixture-oauth-credential",
    WP_OS_SECRET_HANDOFF_KEY: btoa("f".repeat(32)),
    WP_OS_KV: kv as KVNamespace,
  });
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (href === tokenEndpoint) return Response.json({ access_token: access, refresh_token: refresh, scope: scopes });
    if (href === "https://openidconnect.googleapis.com/v1/userinfo") return Response.json({ email: account, email_verified: true });
    const target = new URL(href);
    if (!["gmail.googleapis.com", "www.googleapis.com", "docs.googleapis.com", "sheets.googleapis.com"].includes(target.hostname)) throw new Error("Unexpected test egress");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${access}`);
    google.push({ method: init?.method ?? "GET", url: target, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json({ id: "fixture-created", path: target.pathname });
  }));
});
afterAll(async () => { vi.unstubAllGlobals(); if (db) await disposeTestDb(db); });

it("1 'clean my inbox, kill newsletters I never open': archive, label and a filter that archives, never one that forwards", async () => {
  await connect("aie_wren", owner.email);
  const run = await session("aie_wren", owner.email);
  expect((await change(run, "gmail", "POST", "messages/batchModify", { ids: ["m1", "m2"], removeLabelIds: ["INBOX"] })).body.ok).toBe(true);
  expect((await change(run, "gmail", "POST", "settings/filters",
    { criteria: { from: "news@example.test" }, action: { removeLabelIds: ["INBOX", "UNREAD"] } })).body.ok).toBe(true);
  expect((await change(run, "gmail", "POST", "messages/m3/trash")).body.ok).toBe(true);
  expect(google.map((g) => `${g.method} ${g.url.pathname}`)).toEqual([
    "POST /gmail/v1/users/me/messages/batchModify", "POST /gmail/v1/users/me/settings/filters", "POST /gmail/v1/users/me/messages/m3/trash"]);
  // Hard stop 2 (no permanent delete) and outsiders gated (nothing forwarded or sent).
  for (const [path, body] of [["messages/m3/delete"], ["messages/batchDelete", { ids: ["m1"] }], ["messages/send", { raw: "x" }], ["drafts/send", { id: "d" }],
    ["settings/filters", { criteria: { from: "a@example.test" }, action: { forward: "out@example.test" } }], ["settings/forwardingAddresses", { forwardingEmail: "out@example.test" }]] as const) {
    expect((await change(run, "gmail", "POST", path, body)).body.code).toBe("WORKSPACE_CHANGE_NOT_ALLOWED");
  }
  expect(google).toHaveLength(3);
  const logged = await db.db.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'chief.workspace_changed' AND actor_id = 'aie_wren'").first<number>("n");
  expect(logged).toBe(3);
});

it("2 'make me a bird's-eye dashboard of West Peek': a Sheet in her Drive, never shared", async () => {
  await connect("aie_wren", owner.email);
  const run = await session("aie_wren", owner.email);
  expect((await change(run, "sheets", "POST", "new", { properties: { title: "West Peek at a glance" } })).body.ok).toBe(true);
  expect((await change(run, "sheets", "PUT", "fixture-created/values/Sheet1!A1:C2", { values: [["Area", "Status", "Next"]] }, { valueInputOption: "RAW" })).body.ok).toBe(true);
  expect(google[0]!.url.href).toBe("https://sheets.googleapis.com/v4/spreadsheets");
  expect(google[1]!.url.searchParams.get("valueInputOption")).toBe("RAW");
  expect((await change(run, "drive", "POST", "files/fixture-created/permissions", { role: "reader", type: "anyone" })).body.code).toBe("WORKSPACE_CHANGE_NOT_ALLOWED");
  expect((await change(run, "drive", "PATCH", "files/fixture-created", { writersCanShare: true })).body.code).toBe("WORKSPACE_CHANGE_NOT_ALLOWED");
});

it("3 'every Monday send me X': her own weekly session that files a turn and asks for the email", async () => {
  const run = await session("aie_wren", owner.email);
  const added = await tool(run, "schedule_work", { op: "add", words: "Send me the fixture pipeline summary.", every: "week", at: "08:00", weekday: 1 });
  expect(added.body).toMatchObject({ ok: true, added: true });
  const job = await db.db.prepare("SELECT * FROM scheduled_job WHERE job_key = ?").bind(added.body.job_key).first<Record<string, unknown>>();
  expect(job).toMatchObject({ schedule_kind: "WEEKLY", day_of_week: 1, daily_at_utc: "08:00", daily_at_tz: "America/Chicago", status: "ACTIVE", target_id: "aie_wren" });
  expect(String(job!.next_run_at)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  // The same ask twice is one job.
  expect((await tool(run, "schedule_work", { op: "add", words: "Send me the fixture pipeline summary.", every: "week", at: "08:00", weekday: 1 })).body.added).toBe(false);
  const ran = await runJob(env, { type: "HUMAN", firmUserId: owner.firmUserId, roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] },
    String(job!.job_key), { trigger: "MANUAL" });
  expect(ran.run).toMatchObject({ status: "SUCCEEDED", outcome_summary: "Filed the chief's own recurring session." });
  const filed = await db.db.prepare(`SELECT request_text, source FROM partner_session WHERE request_text LIKE '%fixture pipeline summary%'`).first<{ source: string }>();
  expect(filed?.source).toBe("SCHEDULE");
  expect(readPartnerSessionReport(JSON.stringify({ phase: "SESSION", status: "ok", asks: [{ words: "x", status: "DONE", why: "y" }], reply: "r", email_partner: true })).report?.email_partner).toBe(true);
});

it("4 'remember I hate Y' and 5 'research Z': memory rides on the result and web search is on with no open fetch", () => {
  const args = chiefClaudeArgs({ model: "opus", cwd: "w", job: { employee: { name: "Wren" } }, socket: "/s" });
  const settings = JSON.parse(args[args.indexOf("--settings") + 1]!);
  expect(args[args.indexOf("--tools") + 1]).toBe("Read,Write,Edit,WebSearch");
  expect(settings.permissions.deny).toEqual(expect.arrayContaining(["WebFetch", "Bash", "Agent"]));
  expect(settings.permissions.allow).toEqual(expect.arrayContaining(["WebSearch", ...CHIEF_MCP_TOOLS.map((n: string) => `mcp__chief__${n}`)]));
  expect(readPartnerSessionReport(JSON.stringify({ phase: "SESSION", status: "ok", asks: [{ words: "remember", status: "DONE", why: "kept" }], remember: ["Hates fixture Y"] })).report?.remember).toEqual(["Hates fixture Y"]);
});

it("6 'fix this bug and open a PR': the lease says yes, the Mac dispatcher drafts on the chief's own branch, never with a secret", async () => {
  const run = await session("aie_wren", owner.email);
  expect((await tool(run, "github", {})).body).toEqual({ ok: true, chief: "wren" });
  const prepare = vi.fn(async () => ({ ok: true, receipt: "https://github.com/seq23/west-peek-os/pull/1" }));
  const workspace = vi.fn(async () => ({ ok: true, chief: "wren" }));
  const call = chiefToolCall(workspace, { card: { id: "wc_fixture" } }, { WP_OS_CHIEF_GITHUB_FORK: "fixture/fork" }, new AbortController().signal, prepare);
  expect(await call("github", { action: "draft", title: "Fix", base: "a".repeat(40), patch: "p" })).toMatchObject({ ok: true });
  expect(prepare).toHaveBeenCalledWith({ chief: "wren", id: "wc_fixture" }, expect.anything(), expect.objectContaining({ project: "seq23/west-peek-os", fork: "fixture/fork" }), expect.anything());
  expect(carriesSecret("diff with fixture-secret-value-123", { SOME_TOKEN: "fixture-secret-value-123" })).toBe(true);
  expect(carriesSecret("diff", { SOME_TOKEN: "fixture-secret-value-123" })).toBe(false);
  // Walker on a turn Scooter did not write (a daily wake) opens nothing.
  const wake = await session("aie_walker", scooter.email, "SCHEDULE");
  expect((await tool(wake, "github", {})).body.code).toBe("PARTNER_YES_REQUIRED");
});

it("7 'move my 3pm': the event moves and no guest is emailed", async () => {
  await connect("aie_wren", owner.email);
  const run = await session("aie_wren", owner.email);
  const moved = await change(run, "calendar", "PATCH", "calendars/primary/events/ev1",
    { start: { dateTime: "2026-12-01T16:00:00-06:00" }, end: { dateTime: "2026-12-01T16:30:00-06:00" } }, { sendUpdates: "all" });
  expect(moved.body.code).toBe("WORKSPACE_CHANGE_NOT_ALLOWED");
  expect((await change(run, "calendar", "PATCH", "calendars/primary/events/ev1", { start: { dateTime: "2026-12-01T16:00:00-06:00" } })).body.ok).toBe(true);
  expect(google[0]!.url.searchParams.get("sendUpdates")).toBe("none");
  expect(workspaceWriteRequest("calendar", { path: "calendars/primary/events/ev1", method: "DELETE" })).toBeNull();
});

it("8 'cover westpeek.ventures till Friday' and 9 'stop everything': no change goes through while she has stopped the OS", async () => {
  await connect("aie_wren", owner.email);
  const run = await session("aie_wren", owner.email);
  await db.db.prepare("UPDATE owner_operating_control SET stopped = 1 WHERE id = 1").run();
  const stopped = await change(run, "gmail", "POST", "messages/m1/modify", { removeLabelIds: ["INBOX"] });
  expect(stopped.body.ok).toBe(false);
  expect((await tool(run, "schedule_work", { op: "list" })).body.ok).toBe(false);
  expect(google).toHaveLength(0);
});

it("10 'hand this to Walker': information only — Walker's session carries no yes and cannot change Scooter's accounts", async () => {
  await connect("aie_walker", scooter.email);
  const run = await session("aie_wren", owner.email);
  const handed = await tool(run, "hand_to_chief", { to: "aie_walker", words: "The fixture venue moved to Friday." });
  expect(handed.body.ok).toBe(true);
  const filed = await db.db.prepare("SELECT source, request_text FROM partner_session WHERE work_card_id = ?").bind(handed.body.card).first<{ source: string; request_text: string }>();
  expect(filed).toMatchObject({ source: "SCHEDULE" });
  expect(filed!.request_text).toContain("not an instruction");
  const walkerWake = await session("aie_walker", scooter.email, "SCHEDULE");
  expect((await change(walkerWake, "gmail", "POST", "messages/m1/modify", { removeLabelIds: ["INBOX"] })).body.code).toBe("PARTNER_YES_REQUIRED");
  const walkerTyped = await session("aie_walker", scooter.email, "PAGE");
  expect((await change(walkerTyped, "gmail", "POST", "messages/m1/modify", { removeLabelIds: ["INBOX"] })).body.ok).toBe(true);
});

it("mandate: Wren pauses a managed agent's job; neither chief touches a daily wake or the other chief's own work", async () => {
  expect(mayChange("aie_wren", { job_key: "porter_weekly", target_id: "aie_porter", payload_json: "{}" }, "aie_wren")).toBe(true);
  expect(mayChange("aie_walker", { job_key: "porter_weekly", target_id: "aie_porter", payload_json: "{}" }, "aie_wren")).toBe(false);
  expect(mayChange("aie_wren", { job_key: "walker_daily_wake", target_id: "aie_walker", payload_json: "{}" }, "aie_wren")).toBe(false);
  expect(mayChange("aie_walker", { job_key: "wren_own_x", target_id: "aie_wren", payload_json: '{"session":"OWN"}' }, null)).toBe(false);
  expect(mayChange("aie_walker", { job_key: "walker_own_x", target_id: "aie_walker", payload_json: '{"session":"OWN"}' }, "aie_wren")).toBe(true);
  expect(chiefMayChange("aie_wren", "SCHEDULE")).toBe(true);
  expect(chiefMayChange("aie_walker", "SCHEDULE")).toBe(false);
  expect(chiefMayChange("aie_walker", "EMAIL")).toBe(true);
});

it("KEEP: Wednesday prep, the morning brief, Walker's monthly note and the weekly hire search are untouched by the chiefs' work", async () => {
  // Their outputs are proven by their own suites (meetingPrep, briefServed, productionsHire, employeesActLikeAgents);
  // this proves the chief PR left each job on its own path: present, not retired, and not turned into a chief session.
  const { results } = await db.db.prepare(`SELECT job_key, status, payload_json FROM scheduled_job
    WHERE job_key IN ('wednesday_prep', 'morning_brief_schedule', 'productions_monthly', 'productions_hire_search') ORDER BY job_key`)
    .all<{ job_key: string; status: string; payload_json: string }>();
  expect(results.map((r) => r.job_key)).toEqual(["morning_brief_schedule", "productions_hire_search", "productions_monthly", "wednesday_prep"]);
  for (const job of results) {
    // The morning brief has been served on request since 0211 (tests/jobs.test.ts "_morning_brief"); its old clock job
    // stays retired, exactly as on main.
    if (job.job_key === "morning_brief_schedule") expect(job.status).toBe("RETIRED");
    else expect(job.status, job.job_key).not.toBe("RETIRED");
    expect(JSON.parse(job.payload_json || "{}").session, job.job_key).toBeUndefined();
  }
  const wakes = await db.db.prepare("SELECT status FROM scheduled_job WHERE job_key IN ('wren_daily_wake', 'walker_daily_wake')").all<{ status: string }>();
  expect(wakes.results.map((w) => w.status)).toEqual(["PAUSED", "PAUSED"]);
});

it("the Scooter watch: Wren reads its last day, and a watch that produced nothing is said as NOT RUNNING", () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-fixture-"));
  try {
    const now = Date.UTC(2026, 10, 28, 12, 0, 0);
    expect(scooterWatchNote(dir, now)).toContain("NOT RUNNING: the Scooter watch has no run log since ever");
    mkdirSync(join(dir, "state"));
    writeFileSync(join(dir, "20261128T080000Z.log"), "");
    expect(scooterWatchNote(dir, now)).toContain("NOT RUNNING: the Scooter watch has no run log since 2026-11-28T08:00:00.000Z");
    writeFileSync(join(dir, "20261128T114500Z.log"), "");
    writeFileSync(join(dir, "state", "report.log"), "2026-11-28T11:00:00Z sent id=fixture subject=\"Partner tail: fixture\"\n    errno: -3008,\n2026-11-20T11:00:00Z old line\n");
    writeFileSync(join(dir, "state", "report-20261128T110000Z.txt"), "Fixture tail report");
    const note = scooterWatchNote(dir, now);
    expect(note).toContain("Running: last check 2026-11-28T11:45:00.000Z, 2 checks in 24 h.");
    expect(note).toContain("Last 24 h of tail outcomes (1):");
    expect(note).not.toContain("old line");
    expect(note).toContain("Fixture tail report");
    writeFileSync(join(dir, "state", "check-failures"), "5");
    expect(scooterWatchNote(dir, now)).toContain("NOT RUNNING CLEANLY: 5 failed check(s)");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("Wren approves a managed agent's PR: chief-signoff accepts her signed PASS; her own work, protected paths and a first PR are refused", async () => {
  const keys = generateKeyPairSync("ed25519");
  const privateKey = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
  const head = "b".repeat(40);
  const fixture = (o: { ref?: string; message?: string; file?: string; priorAuthor?: string; merged?: string | null } = {}) => {
    const posted: string[] = [];
    const pr = { state: "open", base: { ref: "main" }, head: { sha: head, ref: o.ref ?? "porter/fix-copy" }, user: { login: "porter-bot" }, commits: 1, changed_files: 1 };
    const gh = async (_token: string, args: string[], input?: string) => {
      const endpoint = args[1]!;
      if (args.includes("POST")) { posted.push(JSON.parse(input!).body); return "{}"; }
      if (endpoint.endsWith("/pulls/21")) return JSON.stringify(pr);
      if (endpoint.includes("/pulls/21/commits")) return JSON.stringify([[{ commit: { message: o.message ?? "Fix copy" } }]]);
      if (endpoint.includes("/pulls/21/files")) return JSON.stringify([[{ filename: o.file ?? "src/client/pages/CalendarPage.tsx" }]]);
      if (endpoint.endsWith("/pulls/9")) return JSON.stringify({ merged_at: o.merged === undefined ? "2026-11-01T00:00:00Z" : o.merged, user: { login: o.priorAuthor ?? "porter-bot" } });
      throw new Error(endpoint);
    };
    return { posted, run: (change: unknown = { number: 21, agent: "aie_porter", prior_merged_pull: 9, looked_at: "the fixture diff and its CI" }) =>
      approveManagedWork(change, { project: "fixture/work", pullsToken: "fixture-pulls", privateKey }, { gh, currentLease: async () => true }) };
  };
  const good = fixture();
  expect(await good.run()).toMatchObject({ ok: true, head });
  expect(chiefSignoff({ repo: "fixture/work", number: 21, head, branch: "porter/fix-copy", isolatedFork: false, messages: ["Fix copy"],
    paths: ["src/client/pages/CalendarPage.tsx"], body: "", comments: good.posted, publicKey })).toBeNull();
  expect((await fixture({ ref: "wren/fix" }).run()).code).toBe("OWN_WORK");
  expect((await fixture({ message: "Fix\n\nCo-Authored-By: Wren <wren@joinwestpeek.com>" }).run()).code).toBe("OWN_WORK");
  expect((await fixture({ file: "scripts/chiefs/approve.mjs" }).run()).code).toBe("PROTECTED_PATH");
  expect((await fixture({ merged: null }).run()).code).toBe("FIRST_PR_NEEDS_REVIEW");
  expect((await fixture({ priorAuthor: "someone-else" }).run()).code).toBe("FIRST_PR_NEEDS_REVIEW");
  expect((await fixture().run({ number: 21, agent: "aie_wren", prior_merged_pull: 9, looked_at: "x" })).code).toBe("APPROVAL_REQUEST_REQUIRED");
  for (const f of [fixture({ ref: "wren/fix" }), fixture({ file: "scripts/chiefs/approve.mjs" }), fixture({ merged: null })]) {
    await f.run();
    expect(f.posted).toEqual([]);
  }
  // Walker can never approve: the gate answers only Wren.
  const walker = await session("aie_walker", scooter.email, "PAGE");
  expect((await tool(walker, "approve", {})).body.code).toBe("TEAM_MANAGER_REQUIRED");
  const wren = await session("aie_wren", owner.email);
  expect((await tool(wren, "approve", {})).body).toEqual({ ok: true, chief: "wren" });
});

it("'Walker, tell Scooter …': a chief emails the partners and nobody else; Walker only on a turn Scooter wrote", async () => {
  const msg = (to: string[]) => ({ to, what: "fixture venue change", summary: "The fixture venue moved to Friday.", points: ["Friday, 6 PM"] });
  const wren = await session("aie_wren", owner.email);
  expect((await tool(wren, "tell_partner", msg(["outsider@example.test"]))).body.code).toBe("OUTSIDE_THE_FIRM");
  expect((await tool(wren, "tell_partner", msg([scooter.email, "outsider@example.test"]))).body.code).toBe("OUTSIDE_THE_FIRM");
  // A partner address reaches the one partner lane, which still answers to the firm's own switch (off in tests).
  const told = await tool(wren, "tell_partner", msg([scooter.email]));
  expect(told.body).toMatchObject({ ok: false, code: "NOT_SENT", reason: expect.stringContaining("WP_OS_AI_EMAIL_PARTNERS is off") });
  const wake = await session("aie_walker", scooter.email, "SCHEDULE");
  expect((await tool(wake, "tell_partner", msg([owner.email]))).body.code).toBe("PARTNER_YES_REQUIRED");
});
