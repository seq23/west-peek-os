import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { PARTNERS } from "../src/shared/registry/partners";
import { parkRun } from "../src/worker/ai/subscriptionSeats";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const owner = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;
const scooter = PARTNERS.find((partner) => partner.firstName === "Scooter")!;
const personal = "chief-fixture@example.test";
const other = "another-fixture@example.test";
const os = "https://fixture.example";
const accountUrl = (chief: string) => `/api/workforce/employees/${chief}/google-accounts`;
const settingsUrl = (chief: string) => `/api/workforce/employees/${chief}/chief-settings`;
const callback = "/api/chief-google/callback";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const access = "fixture.access.credential";
const refresh = "fixture.refresh.credential";
const device = "mac-fixture";
const scopes = ["openid", "email", ...["gmail.modify", "gmail.settings.basic", "calendar.readonly", "calendar.events", "calendar.acls.readonly", "drive"].map((key) => "https://www.googleapis.com/auth/" + key)].join(" ");
let db: TestDb;
let env: Env;
let rows: Map<string, string>;
let provider: ReturnType<typeof vi.fn<typeof fetch>>;
let providerAddress: string;
let onRefresh: (() => Promise<unknown>) | undefined;
let onRead: (() => Promise<Response>) | undefined;
let revokeStatus: number;

function request(path: string, user: string, data?: unknown, cookie?: string) {
  return handleRequest(new Request(os + path, {
    method: data === undefined ? "GET" : "POST",
    headers: { "x-wpos-dev-user": user, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
  }), env);
}

async function consent(chief = "aie_wren", user = owner.email) {
  const start = await request(accountUrl(chief), user, { operation: "connect" });
  expect(start.status).toBe(200);
  const { url } = await start.json() as { url: string };
  const auth = new URL(url);
  expect(auth.origin).toBe("https://accounts.google.com");
  expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
  const cookie = start.headers.get("set-cookie")!;
  expect(cookie).toContain("Secure; HttpOnly; SameSite=Lax");
  return { url: `${callback}?state=${auth.searchParams.get("state")}&code=fixture-code`, cookie };
}

async function connect(address: string, chief = "aie_wren", user = owner.email) {
  providerAddress = address;
  const flow = await consent(chief, user);
  expect((await request(flow.url, user, undefined, flow.cookie)).headers.get("location")).toContain("chief-google=connected");
}

async function claimedChief(chief: string, user: string) {
  const page = await request(`/api/workforce/employees/${chief}/messages`, user, { message: "Read my fixture calendar." });
  expect(page.status).toBe(202);
  const { id } = await page.json() as { id: string };
  const runId = await parkRun(env, { seat: "claude_code", runKind: "LOCAL_JOB", taskClass: "partner-session",
    purpose: "Fixture session", prompt: "Fixture session", modelAccess: "PUBLIC_MODEL_APPROVED", aiEmployeeId: chief,
    workCardId: id, firmScope: "west-peek", maxSeconds: 600 });
  await db.db.batch([
    db.db.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?, claimed_at = ?, attempt_count = 1 WHERE id = ?")
      .bind(device, new Date().toISOString(), runId),
    db.db.prepare("UPDATE partner_session SET current_run_id = ? WHERE work_card_id = ?").bind(runId, id),
    db.db.prepare("UPDATE work_card SET state = 'IN_PROGRESS' WHERE id = ?").bind(id),
  ]);
  return runId;
}

function tool(runId: string, toolName: string, args?: unknown, settings: Record<string, unknown> = {}, user = SUBSCRIPTION_CLAIMER_EMAIL) {
  return request("/api/subscription-seats/chief-tool", user, {
    run_id: runId, attempt_count: 1, device_id: device, tool: toolName, args, ...settings,
  });
}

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
  providerAddress = personal;
  onRefresh = onRead = undefined;
  revokeStatus = 200;
  provider = vi.fn(async (url, init) => {
    const href = String(url);
    if (href === tokenEndpoint) {
      const form = new URLSearchParams(String(init?.body));
      if (form.get("grant_type") === "authorization_code") {
        if (!form.get("code_verifier")) return Response.json({}, { status: 400 });
      } else {
        if (form.get("refresh_token") !== refresh) return Response.json({}, { status: 400 });
        await onRefresh?.();
      }
      return Response.json({ access_token: access, refresh_token: refresh, scope: scopes });
    }
    if (href === "https://openidconnect.googleapis.com/v1/userinfo") return Response.json({ email: providerAddress, email_verified: true });
    if (href === "https://oauth2.googleapis.com/revoke") return Response.json({ error: "fixture" }, { status: revokeStatus });
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${access}`);
    // As Cloudflare's own fetch does: any value but these two throws before Google is called.
    if (!["follow", "manual"].includes(String(init?.redirect))) throw new TypeError('Invalid redirect value, must be one of "follow" or "manual"');
    expect(init?.redirect).toBe("manual"); // a token never follows a redirect
    expect(init?.method).toBe("GET");
    if (onRead) return onRead();
    const target = new URL(href);
    if (!["gmail.googleapis.com", "www.googleapis.com", "docs.googleapis.com", "sheets.googleapis.com"].includes(target.hostname)) throw new Error("Unexpected test egress");
    return Response.json({ fixture: target.pathname });
  });
  vi.stubGlobal("fetch", provider);
});
afterAll(async () => { vi.unstubAllGlobals(); if (db) await disposeTestDb(db); });

it("allows multiple accounts with one confirmed Google grant each and keeps refresh credentials out of D1 and responses", async () => {
  const flow = await consent();
  expect((await request(flow.url, scooter.email, undefined, flow.cookie)).headers.get("location")).toContain("chief-google=failed");
  expect((await request(flow.url, owner.email)).headers.get("location")).toContain("chief-google=failed");
  expect((await request(flow.url, owner.email, undefined, `__Host-chief-google=${crypto.randomUUID()}`)).headers.get("location")).toContain("chief-google=failed");
  expect(provider).not.toHaveBeenCalled();
  expect((await request(flow.url, owner.email, undefined, flow.cookie)).headers.get("location")).toContain("chief-google=connected");
  expect((await request(flow.url, owner.email, undefined, flow.cookie)).headers.get("location")).toContain("chief-google=failed");
  expect(provider.mock.calls.filter(([url]) => String(url) === tokenEndpoint)).toHaveLength(1);
  await connect(other);
  expect(await (await request(accountUrl("aie_wren"), owner.email)).json()).toMatchObject({ accounts: [{ address: other }, { address: personal }] });
  expect((await request(accountUrl("aie_wren"), scooter.email)).status).toBe(404);
  const data = await db.db.prepare("SELECT * FROM chief_google_account").all();
  expect(JSON.stringify([data.results, ...rows.values()])).not.toContain(refresh);
});

it("lets Scooter connect Walker with no typed yes and keeps each chief's Google accounts private", async () => {
  expect((await request(accountUrl("aie_walker"), scooter.email, { operation: "connect" })).status).toBe(200);
  expect((await request(accountUrl("aie_walker"), owner.email, { operation: "connect" })).status).toBe(404);
  await connect(personal, "aie_walker", scooter.email);
  const walker = await claimedChief("aie_walker", scooter.email);
  const wren = await claimedChief("aie_wren", owner.email);
  expect(await (await tool(walker, "list_accounts")).json()).toEqual({
    ok: true,
    accounts: [personal],
    coverage: { [personal]: ["read", "draft", "calendar", "sort", "filters", "drive"] },
    switches: { auto_send: false, watch: false, reminders_off: true, fast_pickup_off: false, looks_off: false },
  });
  expect(await (await tool(wren, "list_accounts")).json()).toEqual({
    ok: true, accounts: [], coverage: {}, switches: { auto_send: false, watch: false, reminders_off: false, fast_pickup_off: false, looks_off: false },
  });
  expect(await (await tool(wren, "gmail", { account: personal, path: "messages" })).json()).toMatchObject({ code: "GOOGLE_ACCOUNT_OFF" });
});

it("gives Wren the firm team and source receipts without any connected Google accounts", async () => {
  const runId = await claimedChief("aie_wren", owner.email);
  await db.db.batch([
    db.db.prepare(`INSERT INTO employee_performance_snapshot
      (id, ai_employee_id, period_start, period_end, runs_total, runs_completed, outputs_accepted, computed_by)
      VALUES ('eps_chief_team_fixture', 'aie_porter', '2026-11-01', '2026-11-28', 4, 3, 2, 'fixture')`),
    db.db.prepare(`INSERT INTO scheduled_job
      (id, job_key, name, kind, schedule_kind, target_kind, data_class, status, created_by)
      VALUES ('sjb_unassigned_fixture', 'chief_team_fixture', 'Fixture task', 'EMPLOYEE_TASK', 'ON_REQUEST', 'SYSTEM', 'INTERNAL', 'ACTIVE', 'fixture')`),
    db.db.prepare(`INSERT INTO scheduled_job
      (id, job_key, name, kind, schedule_kind, target_kind, target_id, data_class, status, created_by)
      VALUES ('sjb_assigned_fixture', 'chief_assigned_fixture', 'Fixture task', 'EMPLOYEE_TASK', 'ON_REQUEST', 'EMPLOYEE', 'Porter', 'PUBLIC', 'ACTIVE', 'fixture')`),
    db.db.prepare(`INSERT INTO ai_run
      (id, purpose, actor_type, actor_id, ai_employee_id, sensitivity, privacy_mode, cost_mode, status, input_hash, trace_id, output_text)
      VALUES ('air_chief_public_fixture', 'Fixture work', 'AI', 'aie_porter', 'aie_porter', 'PUBLIC', 'LOCAL', 'NORMAL',
              'COMPLETED', 'fixture', 'trace_chief_public_fixture', 'Public fixture result')`),
    db.db.prepare(`INSERT INTO job_run (id, job_id, idempotency_key, trigger_kind, status, requested_by, outcome_summary, ai_run_id)
      VALUES ('jrun_chief_fixture', 'sjb_assigned_fixture', 'chief-fixture', 'SCHEDULED', 'SUCCEEDED', 'fixture', 'Public job receipt', 'air_chief_public_fixture'),
             ('jrun_unknown_fixture', 'sjb_assigned_fixture', 'unknown-fixture', 'SCHEDULED', 'SUCCEEDED', 'fixture', 'Unattributed job content', NULL)`),
  ]);
  const overview = await (await tool(runId, "read_team", {})).json() as { evidence: string };
  expect(JSON.parse(overview.evidence)).toMatchObject({
    employees: expect.arrayContaining([
      expect.objectContaining({ id: "aie_porter", snapshot_id: "eps_chief_team_fixture", runs_total: 4, outputs_accepted: 2 }),
      expect.objectContaining({ id: "aie_walker" }),
    ]),
    activeJobsWithoutEmployee: expect.arrayContaining([expect.objectContaining({ id: "sjb_unassigned_fixture" })]),
  });
  const detail = await (await tool(runId, "read_team", { employee: "aie_porter" })).json() as { evidence: string };
  expect(JSON.parse(detail.evidence)).toMatchObject({
    employee: { id: "aie_porter" },
    recentRuns: [{ id: "air_chief_public_fixture", output: "Public fixture result" }],
    recentJobs: expect.arrayContaining([
      expect.objectContaining({ id: "jrun_chief_fixture", job_key: "chief_assigned_fixture", output: "Public job receipt" }),
      expect.objectContaining({ id: "jrun_unknown_fixture", output: null }),
    ]),
  });
  expect(provider).not.toHaveBeenCalled();
});

it("shows the chief what the club selling produced, not how busy it was (13 Dec 2026)", async () => {
  const runId = await claimedChief("aie_wren", owner.email);
  const deal = (id: string, contact: string | null, stage: string, sent: string | null) => db.db.prepare(
    "INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, stage, first_sent_at, last_sent_at, firm_scope) VALUES (?1, 'tlc_2099-02', ?1, ?2, ?1 || '@example.com', 'https://example.com', ?3, ?4, ?4, 'west-peek')").bind(id, contact, stage, sent);
  const answer = (id: string, dealId: string, intent: string) => db.db.prepare(
    "INSERT INTO tlc_brand_reply (id, deal_id, brand_message_id, their_subject, their_text, received_at, draft_subject, draft_body, intent, state, firm_scope) VALUES (?1, ?2, ?1, 'Fixture', 'Fixture', '2026-11-02T00:00:00.000Z', '', '', ?3, 'CLOSED', 'west-peek')").bind(id, dealId, intent);
  await db.db.batch([
    db.db.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, go_no_go_date, firm_scope) VALUES ('tlc_2099-02', '2099-02', '2099-02-11', 'EVENING', 'Fixture club', 'fixture', 'TOPIC_READY', '2099-01-18', 'west-peek')"),
    deal("fix_quiet", "A Person", "PITCHED", "2026-11-01T00:00:00.000Z"), deal("fix_shared", null, "PITCHED", "2026-11-01T00:00:00.000Z"),
    deal("fix_signed", "B Person", "AGREED", "2026-11-01T00:00:00.000Z"), deal("fix_unsent", null, "PROSPECT", null),
    answer("rep_quiet", "fix_quiet", "QUESTION"), answer("rep_auto", "fix_shared", "AUTO_REPLY"), answer("rep_yes", "fix_signed", "YES"),
  ]);
  const overview = await (await tool(runId, "read_team", {})).json() as { evidence: string };
  expect(JSON.parse(overview.evidence).results.learningClub.clubs).toContainEqual(expect.objectContaining({
    month: "2099-02", brands_emailed: 3, emailed_with_no_named_person: 1, brands_that_answered: 2, sponsors_agreed: 1, answered_then_quiet_14_days: 1,
  }));
});

it("enforces the chief hierarchy and stale leases while omitting protected run text", async () => {
  const wren = await claimedChief("aie_wren", owner.email);
  const walker = await claimedChief("aie_walker", scooter.email);
  await db.db.batch([
    db.db.prepare("UPDATE ai_employee_profile SET manager_employee_id = NULL WHERE ai_employee_id = 'aie_wynn'"),
    db.db.prepare(`INSERT INTO ai_run
      (id, purpose, actor_type, actor_id, ai_employee_id, sensitivity, privacy_mode, cost_mode, status, input_hash, trace_id, output_quarantine, output_text)
      VALUES ('air_walker_fixture', 'Fixture work', 'AI', 'aie_walker', 'aie_walker', 'PUBLIC', 'LOCAL', 'NORMAL',
              'COMPLETED', 'fixture', 'trace_walker_fixture', 0, 'Scooter fixture confidential'),
             ('air_chief_private_fixture', 'Fixture work', 'AI', 'aie_porter', 'aie_porter', 'INTERNAL', 'LOCAL', 'NORMAL',
              'COMPLETED', 'fixture', 'trace_chief_private_fixture', 0, 'Internal fixture confidential'),
             ('air_chief_quarantine_fixture', 'Fixture work', 'AI', 'aie_porter', 'aie_porter', 'PUBLIC', 'LOCAL', 'NORMAL',
              'COMPLETED', 'fixture', 'trace_chief_quarantine_fixture', 1, 'Quarantined fixture confidential')`),
  ]);
  const walkerTeam = await (await tool(walker, "read_team", {})).json() as { evidence: string };
  const ids = JSON.parse(walkerTeam.evidence).employees.map((employee: { id: string }) => employee.id);
  expect(ids).toContain("aie_porter");
  expect(ids).toContain("aie_wynn");
  expect(ids).not.toContain("aie_wren");
  expect(ids).not.toContain("aie_walker");
  expect(await (await tool(walker, "read_team", { employee: "aie_wren" })).json()).toMatchObject({ code: "TEAM_EMPLOYEE_UNAVAILABLE" });
  const wynn = await (await tool(wren, "read_team", { employee: "aie_wynn" })).json() as { evidence: string };
  expect(JSON.parse(wynn.evidence).employee.id).toBe("aie_wynn");
  const walkerDetail = await (await tool(wren, "read_team", { employee: "aie_walker" })).json() as { evidence: string };
  const walkerRuns = JSON.parse(walkerDetail.evidence).recentRuns as { id: string; output: unknown }[];
  expect(walkerRuns).toContainEqual(expect.objectContaining({ id: "air_walker_fixture", output: null }));
  expect(walkerRuns.every((run) => run.output === null)).toBe(true);
  const porterDetail = await (await tool(wren, "read_team", { employee: "aie_porter" })).json() as { evidence: string };
  expect(JSON.parse(porterDetail.evidence).recentRuns).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "air_chief_private_fixture", output: null }),
    expect.objectContaining({ id: "air_chief_quarantine_fixture", output: null }),
  ]));
  expect(await (await tool(wren, "read_team", {}, { attempt_count: 2 })).json()).toMatchObject({ code: "CHIEF_LEASE_ENDED" });
  expect(provider).not.toHaveBeenCalled();
});

it("uses the fixed five Workspace endpoints on the active chief lease and rejects host, write and lease changes", async () => {
  const runId = await claimedChief("aie_wren", owner.email);
  const first = { account: personal, path: "messages" };
  expect((await tool(runId, "gmail", first)).status).toBe(403);
  expect(provider).not.toHaveBeenCalled();
  await connect(personal);
  for (const [name, path] of [["gmail", "messages"], ["calendar", "calendars/primary/events"], ["drive", "files"], ["docs", "fixture-doc"], ["sheets", "fixture-sheet/values/A1:C4"]] as const) {
    expect(await (await tool(runId, name, { account: personal, path })).json()).toMatchObject({ ok: true, source: name });
  }
  provider.mockClear();
  expect((await tool(runId, "gmail", { ...first, method: "DELETE" })).status).toBe(400);
  expect((await tool(runId, "docs", { account: personal, path: "https://outside.example/doc" })).status).toBe(400);
  expect((await tool(runId, "gmail", { ...first, query: { access_token: "attempt" } })).status).toBe(400);
  expect((await tool(runId, "gmail", first, { attempt_count: 2 })).status).toBe(409);
  expect((await tool(runId, "gmail", first, {}, owner.email)).status).toBe(403);
  expect(provider).not.toHaveBeenCalled();
});

it("each chief reads their own partner's firm mailbox and never the other's, or another on the domain", async () => {
  const gmail = { account: owner.email, path: "messages" };
  const runId = await claimedChief("aie_wren", owner.email);
  expect((await tool(runId, "gmail", gmail)).status, "no sign-in and no firm key here").toBe(403);
  await connect(owner.email);
  const otherFirm = "additional-fixture@" + owner.email.split("@")[1];
  await connect(otherFirm);
  expect(await (await tool(runId, "gmail", gmail)).json(), "always, with no cover to open").toMatchObject({ ok: true, source: "gmail" });
  expect((await tool(runId, "calendar", { account: owner.email, path: "calendars/primary/events" })).status).toBe(200);
  expect((await tool(runId, "drive", { account: owner.email, path: "files" })).status).toBe(200);
  provider.mockClear();
  const walker = await claimedChief("aie_walker", scooter.email);
  expect((await tool(walker, "gmail", gmail)).status).toBe(403);
  expect((await tool(runId, "gmail", { ...gmail, account: otherFirm })).status).toBe(403);
  expect(provider).not.toHaveBeenCalled();
  // Switched off by its partner while a read is under way: the read ends.
  onRefresh = () => db.db.prepare("UPDATE chief_google_account SET enabled = 0 WHERE address = ?").bind(owner.email).run();
  expect(await (await tool(runId, "gmail", gmail)).json()).toEqual({ ok: false, code: "CHIEF_ACCESS_ENDED" });
});

it("keeps Walker on the OAuth grant Scooter authorized for his own firm mailbox", async () => {
  await connect(scooter.email, "aie_walker", scooter.email);
  const runId = await claimedChief("aie_walker", scooter.email);
  expect(await (await tool(runId, "gmail", { account: scooter.email, path: "messages" })).json()).toMatchObject({ ok: true, source: "gmail" });
});

it("decodes Gmail text without releasing encoded MIME, attachments or credentials", async () => {
  await connect(personal);
  const runId = await claimedChief("aie_wren", owner.email);
  const raw = { account: personal, path: "messages/fixture", query: { format: "raw" } };
  const message = (body: string) => Buffer.from([
    "From: Newsletter <bulletin@example.test>", "Subject: Friday roundup", "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="fixture"', "", "--fixture",
    "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"),
    "--fixture", 'Content-Type: text/plain; name="test.txt"',
    'Content-Disposition: attachment; filename="test.txt"', "", "Attachment contents", "--fixture--", "",
  ].join("\r\n")).toString("base64url");
  onRead = async () => Response.json({ raw: message("Fixture newsletter"), id: "fixture", threadId: "fixture-thread" });
  const result = await (await tool(runId, "gmail", raw)).json() as { ok: boolean; evidence: string };
  expect(result.ok).toBe(true);
  expect(JSON.parse(result.evidence)).toMatchObject({
    subject: "Friday roundup", text: "Fixture newsletter", attachments: [{ filename: "test.txt", mediaType: "text/plain" }],
  });
  expect(result.evidence).not.toContain("Attachment contents");
  expect(result.evidence).not.toContain(message("Fixture newsletter"));
  expect((await tool(runId, "gmail", { ...raw, path: "drafts/fixture" })).status).toBe(400);
  expect((await tool(runId, "gmail", { ...raw, query: { format: ["full", "raw"] } })).status).toBe(400);
  onRead = async () => Response.json({ raw: message(refresh) });
  expect(await (await tool(runId, "gmail", raw)).json()).toEqual({ ok: false, code: "SECRET_OUTPUT" });
});

it("reads connected secondary calendars and Drive text while refusing indirect and non-text downloads", async () => {
  await connect(personal);
  const runId = await claimedChief("aie_wren", owner.email);
  const calendar = { account: personal, path: "calendars/fixture@group.calendar.google.com/events" };
  expect(await (await tool(runId, "calendar", calendar)).json()).toMatchObject({ ok: true });

  const file = { account: personal, path: "files/fixture" };
  const text = { ...file, query: { alt: "media" } };
  onRead = async () => new Response("Fixture contents", { headers: { "content-type": "text/plain; charset=utf-8" } });
  expect(await (await tool(runId, "drive", text)).json()).toEqual({ ok: true, source: "drive", evidence: "Fixture contents" });
  const exported = { ...file, path: file.path + "/export", query: { mimeType: "text/plain" } };
  expect(await (await tool(runId, "drive", exported)).json()).toMatchObject({ ok: true });
  expect(provider.mock.calls.map(([url]) => String(url))).toContain("https://www.googleapis.com/drive/v3/files/fixture/export?mimeType=text%2Fplain");
  expect((await tool(runId, "drive", { ...text, path: "files/fixture/permissions" })).status).toBe(400);
  expect((await tool(runId, "drive", { ...exported, query: { mimeType: "application/pdf" } })).status).toBe(400);
  onRead = async () => new Response("<script>fixture</script>", { headers: { "content-type": "text/html" } });
  expect(await (await tool(runId, "drive", text)).json()).toEqual({ ok: false, code: "GOOGLE_COULD_NOT_CHECK" });

  // Google's own status is kept, and a refused Docs read names the drive export that works.
  onRead = async () => new Response("{}", { status: 403, headers: { "content-type": "application/json" } });
  expect(await (await tool(runId, "docs", { account: personal, path: "fixture" })).json())
    .toMatchObject({ ok: false, code: "GOOGLE_ANSWERED_403", reason: expect.stringContaining("files/{documentId}/export") });
});

it("drops data if the account or lease changes during a read and withholds credentials echoed by the provider", async () => {
  await connect(personal);
  const runId = await claimedChief("aie_wren", owner.email);
  const args = { account: personal, path: "files" };
  onRefresh = () => request(accountUrl("aie_wren"), owner.email, { operation: "switch", address: personal, enabled: false });
  provider.mockClear();
  expect(await (await tool(runId, "drive", args)).json()).toMatchObject({ code: "CHIEF_ACCESS_ENDED" });
  expect(provider.mock.calls.map(([url]) => String(url))).toEqual([tokenEndpoint]);
  onRefresh = undefined;
  await request(accountUrl("aie_wren"), owner.email, { operation: "switch", address: personal, enabled: true });
  onRead = async () => Response.json({ text: refresh });
  expect(await (await tool(runId, "drive", args)).json()).toEqual({ ok: false, code: "SECRET_OUTPUT" });
  onRead = async () => new Response(JSON.stringify({ text: access }).replace("fixture", "\\u0066ixture"), {
    headers: { "content-type": "application/json" },
  });
  expect(await (await tool(runId, "drive", args)).json()).toEqual({ ok: false, code: "SECRET_OUTPUT" });
  onRead = async () => {
    await db.db.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED' WHERE id = ?").bind(runId).run();
    return Response.json({ text: "Private fixture data" });
  };
  expect(await (await tool(runId, "drive", args)).json()).toEqual({ ok: false, code: "CHIEF_ACCESS_ENDED" });
});

it("leaves a failed revocation off and offers retry until Google accepts it", async () => {
  await connect(personal);
  const confirm = { operation: "disconnect", address: personal };
  expect((await request(accountUrl("aie_wren"), owner.email, confirm)).status).toBe(400);
  revokeStatus = 503;
  expect((await request(accountUrl("aie_wren"), owner.email, { ...confirm, confirm: true })).status).toBe(502);
  expect(await (await request(accountUrl("aie_wren"), owner.email)).json()).toEqual({ accounts: [{
    address: personal, enabled: false, disconnecting: true, by_firm: false,
    covers: ["read", "draft", "calendar", "sort", "filters", "drive"],
  }] });
  expect((await request(accountUrl("aie_wren"), owner.email, { operation: "switch", address: personal, enabled: true })).status).toBe(409);
  revokeStatus = 200;
  expect((await request(accountUrl("aie_wren"), owner.email, { ...confirm, confirm: true })).status).toBe(200);
  expect(await (await request(accountUrl("aie_wren"), owner.email)).json()).toEqual({ accounts: [] });
  expect(rows.size).toBe(0);
});

it("lets only the matching partner read or change inbox settings and stop reminders without changing Google access", async () => {
  const wren = settingsUrl("aie_wren");
  const walker = settingsUrl("aie_walker");
  const defaults = { auto_send: false, watch: false, reminders_off: false, fast_pickup_off: false, looks_off: false };
  const change = { key: "reminders_off", enabled: true };
  const own = await request(wren, owner.email);
  expect(own.headers.get("cache-control")).toBe("no-store");
  expect(await own.json()).toEqual({ switches: defaults });
  expect(await (await request(walker, scooter.email)).json()).toEqual({ switches: { ...defaults, reminders_off: true } });
  expect((await request(walker, owner.email)).status).toBe(404);
  expect((await request(wren, scooter.email, change)).status).toBe(404);
  expect((await request(wren, owner.email, { key: "watch_last", enabled: true })).status).toBe(400);
  const crossOrigin = await handleRequest(new Request(os + wren, {
    method: "POST",
    headers: { "x-wpos-dev-user": owner.email, "content-type": "application/json", origin: "https://elsewhere.example" },
    body: JSON.stringify(change),
  }), env);
  expect(crossOrigin.status).toBe(403);
  await connect(personal);
  expect(await (await request(wren, owner.email, change)).json()).toEqual({ switches: { ...defaults, reminders_off: true } });
  expect(await (await request(accountUrl("aie_wren"), owner.email)).json()).toMatchObject({ accounts: [{ address: personal, enabled: true }] });
  expect(await (await request(wren, owner.email, { key: "auto_send", enabled: true })).json()).toEqual({
    switches: { ...defaults, auto_send: true, reminders_off: true },
  });
  expect(await (await request(walker, scooter.email, { key: "watch", enabled: true })).json()).toEqual({
    switches: { ...defaults, watch: true, reminders_off: true },
  });
  expect(await (await request(wren, owner.email)).json()).toEqual({
    switches: { ...defaults, auto_send: true, reminders_off: true },
  });
});

it("reports inbox settings as unavailable when the database read fails", async () => {
  const database = env.WP_OS_DB;
  env = { ...env, WP_OS_DB: new Proxy(database, {
    get(target, property) {
      if (property === "prepare") {
        return (sql: string) => target.prepare(sql.startsWith("SELECT key, value FROM chief_setting")
          ? sql.replace("FROM chief_setting", "FROM unavailable_settings_fixture")
          : sql);
      }
      return Reflect.get(target, property);
    },
  }) };

  const response = await request(settingsUrl("aie_wren"), owner.email);
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ detail: "Inbox settings are temporarily unavailable." });
});
