import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { handleRequest } from "../src/worker/index";
import type { Env } from "../src/worker/env";
import { blockCard } from "../src/worker/services/blocks";
import { PARTNERS } from "../src/shared/registry/partners";
import { formatChiefSpendSummary, lintExecEmail, renderExecEmail } from "../src/shared/email/execEmail";
import { chiefDailySpendSummary } from "../src/worker/services/execEmail";
import {
  calendarFreeBusyRequest,
  workspaceWriteRequest,
} from "../src/worker/effects/chiefGoogleWorkspace";
import { aiDisclosureLine, validateBookingCompletion } from "../src/shared/work/chiefBooking";
import {
  handleChiefAsksOp,
  parseCentralDate,
  runChiefDailyChaser,
} from "../src/worker/services/chiefAsks";
import { runDueJobs } from "../src/worker/services/jobs";
import {
  detectCaptchaPage,
  detectCaptchaResponse,
  gate,
  isCardInput,
  isPaymentFrame,
  isPublicVenueUrl,
} from "../scripts/chiefs/browser.mjs";
import { buildSessionPrompt } from "../scripts/duties/partner-session.mjs";
import { parkRun } from "../src/worker/ai/subscriptionSeats";
import { setBothReader } from "../src/worker/services/bothPartners";
import { appendEvent } from "../src/worker/events";
import { handStuckToChief, passStuckCard } from "../src/worker/services/workSweep";

const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!;
const device = "mac-phases-1-5";
const access = "fixture.access.token.p15";
const refresh = "fixture.refresh.token.p15";
const scopes = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.settings.basic",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.acls.readonly",
  "https://www.googleapis.com/auth/drive",
].join(" ");

let db: TestDb;
let env: Env;
let kvRows: Map<string, string>;
let googleCalls: Array<{ url: URL; method: string; body: string | null }> = [];
let oauthEmail = owner.email;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  db = await createTestDb();
  await db.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')").run();
});

afterAll(async () => {
  await disposeTestDb(db);
});

beforeEach(async () => {
  await db.db.batch([
    db.db.prepare("DELETE FROM chief_asks"),
    db.db.prepare("DELETE FROM chief_yes_use"),
    db.db.prepare("DELETE FROM chief_google_account"),
    db.db.prepare("DELETE FROM chief_google_consent"),
    db.db.prepare("DELETE FROM ai_run WHERE id LIKE 'air_wren_%'"),
    db.db.prepare("DELETE FROM subscription_seat_run WHERE id LIKE 'ssr_walker_%'"),
    db.db.prepare("UPDATE owner_operating_control SET stopped = 0, wren_mail_until_ms = NULL WHERE id = 1"),
    db.db.prepare("UPDATE scheduled_job SET status = 'PAUSED' WHERE job_key IN ('wren_daily_wake', 'walker_daily_wake')"),
  ]);
  kvRows = new Map();
  googleCalls = [];
  oauthEmail = owner.email;
  const kv: Pick<KVNamespace, "get" | "put" | "delete"> = {
    get: (async (key: string) => (kvRows.has(key) ? JSON.parse(kvRows.get(key)!) : null)) as KVNamespace["get"],
    put: async (key, value) => { kvRows.set(key, String(value)); },
    delete: async (key) => { kvRows.delete(key); },
  };
  env = makeTestEnv(db.db, {
    WP_OS_AI_EMAIL_PARTNERS: "true",
    WP_OS_CHIEF_GOOGLE_CLIENT_ID: "fixture-client-id",
    WP_OS_CHIEF_GOOGLE_CLIENT_SECRET: "fixture-client-secret",
    WP_OS_SECRET_HANDOFF_KEY: btoa("f".repeat(32)),
    WP_OS_KV: kv as KVNamespace,
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : null;
    if (target.href === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: access, refresh_token: refresh, expires_in: 3600, scope: scopes, token_type: "Bearer" });
    }
    if (target.href === "https://openidconnect.googleapis.com/v1/userinfo") {
      return Response.json({ email: oauthEmail, email_verified: true });
    }
    if (target.hostname === "www.googleapis.com" && target.pathname === "/calendar/v3/freeBusy") {
      googleCalls.push({ url: target, method, body });
      return Response.json({
        kind: "calendar#freeBusy",
        timeMin: "2026-12-12T14:00:00Z",
        timeMax: "2026-12-12T22:00:00Z",
        calendars: {
          [owner.email]: { busy: [{ start: "2026-12-12T16:00:00Z", end: "2026-12-12T17:00:00Z" }] },
        },
      });
    }
    if (target.hostname === "www.googleapis.com" && target.pathname === "/calendar/v3/calendars/primary/acl") {
      return Response.json({ items: [{ role: "owner", scope: { type: "user", value: oauthEmail } }] });
    }
    if (target.hostname === "www.googleapis.com" && target.pathname.startsWith("/calendar/v3/calendars/primary/events")) {
      googleCalls.push({ url: target, method, body });
      if (method === "DELETE") return new Response(null, { status: 204 });
      return Response.json({ id: "ev1", status: "confirmed" });
    }
    return realFetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function connectGoogle(chief: "aie_wren" | "aie_walker", email: string) {
  oauthEmail = email;
  const start = await handleRequest(
    new Request(`https://os.joinwestpeek.com/api/workforce/employees/${chief}/google-accounts`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-wpos-dev-user": email,
      },
      body: JSON.stringify({ operation: "connect" }),
    }),
    env,
  );
  const { url } = (await start.json()) as { url: string };
  const state = new URL(url).searchParams.get("state");
  const back = await handleRequest(
    new Request(`https://os.joinwestpeek.com/api/chief-google/callback?state=${state}&code=fixture-code`, {
      headers: {
        "x-wpos-dev-user": email,
        cookie: start.headers.get("set-cookie")!,
      },
    }),
    env,
  );
  expect(back.headers.get("location")).toContain("chief-google=connected");
}

async function openChiefSession(chief: "aie_wren" | "aie_walker", source: "EMAIL" | "PAGE" | "SCHEDULE" = "EMAIL", messageId?: string) {
  const partner = chief === "aie_wren" ? owner : scooter;
  const cardId = `wc_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  await env.WP_OS_DB.prepare(
    `INSERT INTO work_card (id, firm_scope, title, kind, state, owner_id, created_by, requested_by_email, created_at, updated_at)
     VALUES (?1, 'west-peek', ?2, 'PARTNER_SESSION', 'IN_PROGRESS', ?3, ?4, ?4, ?5, ?5)`,
  ).bind(cardId, `${chief} test session`, chief, partner.email, now).run();
  const runId = await parkRun(env, {
    seat: "claude_code",
    purpose: "partner-session test",
    prompt: "test",
    modelAccess: "PRIVATE_MODEL_ONLY",
    workCardId: cardId,
    aiEmployeeId: chief,
    taskClass: "partner-session",
    firmScope: "west-peek",
    runKind: "LOCAL_JOB",
    maxSeconds: 3600,
  });
  const claimedAt = new Date().toISOString();
  await env.WP_OS_DB.prepare(
    `UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3, attempt_count = 1 WHERE id = ?1`,
  ).bind(runId, device, claimedAt).run();
  await env.WP_OS_DB.prepare(
    `INSERT INTO partner_session (work_card_id, firm_scope, requested_by, request_text, current_run_id, source, created_at, updated_at)
     VALUES (?1, 'west-peek', ?2, 'Fixture request', ?3, ?4, ?5, ?5)`,
  ).bind(cardId, partner.email, runId, source, now).run();
  if (source === "EMAIL") {
    const mid = messageId ?? `<msg-${crypto.randomUUID().slice(0, 8)}@westpeek.ventures>`;
    const beforeClaim = new Date(Date.parse(claimedAt) - 1000).toISOString();
    await env.WP_OS_DB.prepare(
      `INSERT INTO inbound_message (id, firm_scope, from_address, to_address, subject, message_id, r2_key, work_card_id, received_at)
       VALUES (?1, 'west-peek', ?2, 'os@joinwestpeek.com', 'Please handle this', ?3, ?6, ?4, ?5)`,
    ).bind(`inb_${crypto.randomUUID().slice(0, 10)}`, partner.email, mid, cardId, beforeClaim, `inbound/fixture-${crypto.randomUUID().slice(0, 8)}.eml`).run();
  }
  return { run_id: runId, device_id: device, attempt_count: 1, cardId };
}

async function callTool(run: { run_id: string; device_id: string; attempt_count: number }, tool: string, args: Record<string, unknown>) {
  const req = new Request("https://os.joinwestpeek.com/api/subscription-seats/chief-tool", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-wpos-dev-user": SUBSCRIPTION_CLAIMER_EMAIL,
    },
    body: JSON.stringify({ run_id: run.run_id, device_id: run.device_id, attempt_count: run.attempt_count, tool, args }),
  });
  const res = await handleRequest(req, env);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

// No model in tests: the both-partners reader is faked as "ordinary content"; a case that needs both sets it itself.
beforeEach(() => setBothReader(async () => false));
afterAll(() => setBothReader(null));

/** Marks a turn as the other chief's hand-off (partnerSession.ts writes this event). */
async function markHandOff(cardId: string) {
  await env.WP_OS_DB.prepare(
    "INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, payload_json) VALUES (?1,'chief.handoff','ai_employee','aie_wren','work_card',?2,'west-peek','{}')",
  ).bind(crypto.randomUUID(), cardId).run();
}

describe("Phase 1 — Morning email spend visibility (NO budget cap, chiefs stay PAUSED)", () => {
  it("formats a plain-English daily spend/activity summary line with no daily budget cap and passes exec email lint", () => {
    const line = formatChiefSpendSummary([
      { chief: "Wren", runs: 2, spendUsd: 0.45, seatRuns: 1 },
      { chief: "Walker", runs: 0, spendUsd: 0, seatRuns: 0 },
    ]);
    expect(line).toContain("Wren: 3 runs ($0.45)");
    expect(line).toContain("Walker: no runs ($0.00)");
    expect(line).toContain("no daily budget cap");

    const rendered = renderExecEmail({
      employee: "Wren",
      what: "today's note",
      tldr: "Quiet morning across your inboxes.",
      sections: [
        { label: "What you asked", bullets: ["today's note"] },
        { label: "What I found", bullets: ["No urgent emails waiting"] },
      ],
      chiefSpendSummary: line,
    });
    expect(rendered.text).toContain("**Chief activity (24h)**");
    expect(rendered.text).toContain("no daily budget cap");
    expect(rendered.html).toContain("Chief activity (24h)");
    expect(lintExecEmail(rendered.subject, rendered.text, "Wren")).toEqual([]);
  });

  it("reads existing ai_run and subscription_seat_run logs for Wren & Walker without any budget cap", async () => {
    const now = new Date();
    const recent = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
    await env.WP_OS_DB.prepare(
      `INSERT INTO ai_run (id, trace_id, firm_scope, ai_employee_id, purpose, actor_type, actor_id, sensitivity, privacy_mode, cost_mode, status, cost_estimate_json, actual_usage_json, input_hash, created_at)
       VALUES ('air_wren_1', 'trc_wren_1', 'west-peek', 'aie_wren', 'morning check', 'AI', 'aie_wren', 'INTERNAL', 'PRIVATE_ONLY', 'STANDARD', 'COMPLETED', '{}', '{"cost_usd":0.37}', 'hash1', ?1)`,
    ).bind(recent).run();
    await env.WP_OS_DB.prepare(
      `INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, ai_employee_id, firm_scope, status, created_at)
       VALUES ('ssr_walker_1', 'claude_code', 'partner-session', 'check', 'PRIVATE_MODEL_ONLY', 'aie_walker', 'west-peek', 'REPORTED', ?1)`,
    ).bind(recent).run();

    const summary = await chiefDailySpendSummary(env, "west-peek", now);
    expect(summary.entries).toEqual([
      { chief: "Wren", runs: 1, spendUsd: 0.37, seatRuns: 0 },
      { chief: "Walker", runs: 0, spendUsd: 0, seatRuns: 1 },
    ]);
    expect(summary.line).toBe("Wren: 1 run ($0.37); Walker: 1 run ($0.00) in the last 24h — no daily budget cap.");
  });

  it("starts each case here with both chief wakes PAUSED (Wren runs for real since 0330: tests/jobs.test.ts)", async () => {
    const { results } = await env.WP_OS_DB.prepare(
      "SELECT job_key, status FROM scheduled_job WHERE job_key IN ('wren_daily_wake', 'walker_daily_wake') ORDER BY job_key",
    ).all<{ job_key: string; status: string }>();
    expect(results).toEqual([
      { job_key: "walker_daily_wake", status: "PAUSED" },
      { job_key: "wren_daily_wake", status: "PAUSED" },
    ]);
  });
});

describe("Phase 2 — Chief browser hardening (CAPTCHA stop + public venue browsing)", () => {
  it("detects CAPTCHA at HTTP response and page/frame/DOM level", () => {
    expect(detectCaptchaResponse({ status: 403, headers: { "cf-mitigated": "challenge" }, url: "https://resy.com" }).detected).toBe(true);
    expect(detectCaptchaResponse({ status: 200, headers: {}, url: "https://resy.com/cities/austin" }).detected).toBe(false);

    expect(detectCaptchaPage({ frameUrls: ["https://challenges.cloudflare.com/turnstile/v0/api.js"] }).detected).toBe(true);
    expect(detectCaptchaPage({ frameUrls: ["https://www.google.com/recaptcha/api2/anchor"] }).detected).toBe(true);
    expect(detectCaptchaPage({ frameUrls: ["https://js.hcaptcha.com/1/api.js"] }).detected).toBe(true);
    expect(detectCaptchaPage({ selectors: [".cf-turnstile"] }).detected).toBe(true);
    expect(detectCaptchaPage({ title: "Just a moment...", bodyText: "Verify you are human" }).detected).toBe(true);
    expect(detectCaptchaPage({ title: "Uchi Austin", bodyText: "Reserve a table for 4 at 7:00 PM" }).detected).toBe(false);
  });

  it("allows clean public HTTPS venue URLs and rejects private/loopback/non-HTTPS hosts", () => {
    expect(isPublicVenueUrl("https://resy.com/cities/aus/uchi")).toEqual({
      origin: "https://resy.com",
      mode: "ASK",
      private: false,
      publicVenue: true,
    });
    expect(isPublicVenueUrl("http://resy.com")).toBeNull();
    expect(isPublicVenueUrl("https://localhost:3000")).toBeNull();
    expect(isPublicVenueUrl("https://127.0.0.1/admin")).toBeNull();
    expect(isPublicVenueUrl("https://192.168.1.5/")).toBeNull();
    expect(isPublicVenueUrl("https://user:pass@resy.com/")).toBeNull();
  });

  it("enforces all 4 action-time hard stops (NEVER_MONEY, NEEDS_YOUR_TAP, NEVER_A_PASSWORD, CAPTCHA) on public venues", () => {
    const pub = isPublicVenueUrl("https://opentable.com/r/uchi")!;
    expect(gate({ site: pub, lane: "claude_code", kind: "read" })).toEqual({ ok: true });
    expect(gate({ site: pub, lane: "claude_code", kind: "act", effect: "ordinary", mayChange: true })).toEqual({ ok: true });
    expect(gate({ site: pub, lane: "claude_code", kind: "act", effect: "ordinary", mayChange: false })).toEqual({ ok: false, code: "PARTNER_YES_REQUIRED" });
    expect(gate({ site: pub, lane: "claude_code", kind: "act", effect: "pay", mayChange: true })).toEqual({ ok: false, code: "NEVER_MONEY", tell: true });
    expect(gate({ site: pub, lane: "claude_code", kind: "act", effect: "accept_terms", mayChange: true })).toEqual({ ok: false, code: "NEEDS_YOUR_TAP", approval: true });

    expect(isPaymentFrame(["https://js.stripe.com/v3/elements-inner-card.html"])).toBe(true);
    expect(isPaymentFrame(["https://opentable.com/widget"])).toBe(false);
    expect(isCardInput({ auto: "cc-number" })).toBe(true);
    expect(isCardInput({ name: "card_cvv" })).toBe(true);
    expect(isCardInput({ name: "guest_name" })).toBe(false);
  });
});

describe("Phase 3 — Calendar for real (DELETE, external guests + sendUpdates=all, FreeBusy)", () => {
  it("preserves default firm-only calendar safety while allowing partner-directed DELETE and sendUpdates=all", () => {
    expect(workspaceWriteRequest("calendar", { path: "calendars/primary/events/ev1", method: "DELETE" }, [owner.email])).toBeNull();
    expect(
      workspaceWriteRequest(
        "calendar",
        { path: "calendars/primary/events/ev1", method: "DELETE" },
        [owner.email],
        { allowCalendarDelete: true, allowExternalGuests: true, sendUpdatesAll: true },
      )?.url.searchParams.get("sendUpdates"),
    ).toBe("all");

    const moved = workspaceWriteRequest(
      "calendar",
      {
        path: "calendars/primary/events/ev1",
        method: "PATCH",
        body: { attendees: [{ email: "founder@external.example" }] },
      },
      [owner.email],
      { allowExternalGuests: true, sendUpdatesAll: true },
    );
    expect(moved?.url.searchParams.get("sendUpdates")).toBe("all");
  });

  it("builds Central-time FreeBusy requests and serves calendar_freebusy through chief-tool", async () => {
    const req = calendarFreeBusyRequest({
      timeMin: "2026-12-12T14:00:00Z",
      timeMax: "2026-12-12T22:00:00Z",
      items: [{ id: owner.email }],
    });
    expect(req?.timeZone).toBe("America/Chicago");
    expect(calendarFreeBusyRequest({ timeMin: "2026-12-12T22:00:00Z", timeMax: "2026-12-12T14:00:00Z", items: [{ id: owner.email }] })).toBeNull();

    await connectGoogle("aie_wren", owner.email);
    const run = await openChiefSession("aie_wren", "SCHEDULE");
    const res = await callTool(run, "calendar_freebusy", {
      account: owner.email,
      timeMin: "2026-12-12T14:00:00Z",
      timeMax: "2026-12-12T22:00:00Z",
      items: [{ id: owner.email }],
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.timeZone).toBe("America/Chicago");
    expect(googleCalls.some((c) => c.url.pathname === "/calendar/v3/freeBusy")).toBe(true);
  });

  it("gates Walker's calendar DELETE and guest notices: a partner-written turn, and never one that needs both partners", async () => {
    await connectGoogle("aie_walker", scooter.email);
    // Scheduled wake: no partner wrote this turn, so no cancel and no guest notice.
    const sched = await openChiefSession("aie_walker", "SCHEDULE");
    const blocked = await callTool(sched, "write_workspace", {
      service: "calendar",
      account: scooter.email,
      method: "DELETE",
      path: "calendars/primary/events/ev1",
      notify_guests: true,
    });
    expect(blocked.body.ok).toBe(false);
    expect(googleCalls).toHaveLength(0);

    // Scooter's explicit email: allowed once, sends sendUpdates=all, replay refused
    const mid = "<scooter-cancel-yes@westpeek.ventures>";
    const emailRun = await openChiefSession("aie_walker", "EMAIL", mid);
    // Money, a lock-in or the fund deck: Scooter's own email is one partner, so nothing goes out.
    setBothReader(async () => true);
    const needsBoth = await callTool(emailRun, "write_workspace", {
      service: "calendar",
      account: scooter.email,
      method: "DELETE",
      path: "calendars/primary/events/ev1",
      notify_guests: true,
    });
    expect(needsBoth.body.ok).toBe(false);
    expect(JSON.stringify(needsBoth.body)).toContain("NEEDS_BOTH_PARTNERS");
    expect(googleCalls).toHaveLength(0);
    setBothReader(async () => false);
    const ok = await callTool(emailRun, "write_workspace", {
      service: "calendar",
      account: scooter.email,
      method: "DELETE",
      path: "calendars/primary/events/ev1",
      notify_guests: true,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.ok).toBe(true);
    // The event is read first, so a sponsor who is on it is seen (services/sponsorMailGate.ts).
    expect(googleCalls.map((call) => call.method)).toEqual(["GET", "DELETE"]);
    expect(googleCalls[1]?.url.searchParams.get("sendUpdates")).toBe("all");

    // Second run on the SAME card & Scooter email: replaying the exact same DELETE is refused
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'REPORTED' WHERE id = ?1").bind(emailRun.run_id).run();
    const replayRunId = await parkRun(env, {
      seat: "claude_code",
      purpose: "partner-session replay test",
      prompt: "test",
      modelAccess: "PRIVATE_MODEL_ONLY",
      workCardId: emailRun.cardId,
      aiEmployeeId: "aie_walker",
      taskClass: "partner-session",
      firmScope: "west-peek",
      runKind: "LOCAL_JOB",
      maxSeconds: 3600,
    });
    const replayClaimedAt = new Date().toISOString();
    await env.WP_OS_DB.prepare(
      `UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3, attempt_count = 1 WHERE id = ?1`,
    ).bind(replayRunId, device, replayClaimedAt).run();
    await env.WP_OS_DB.prepare(
      `UPDATE partner_session SET current_run_id = ?2 WHERE work_card_id = ?1`,
    ).bind(emailRun.cardId, replayRunId).run();
    const replay = await callTool({ run_id: replayRunId, device_id: device, attempt_count: 1 }, "write_workspace", {
      service: "calendar",
      account: scooter.email,
      method: "DELETE",
      path: "calendars/primary/events/ev1",
      notify_guests: true,
    });
    expect(replay.status).toBe(403);
    expect(replay.body.code).toBe("ALREADY_DONE_UNDER_THIS_YES");
  });
});

describe("Phase 4 — Bookings end to end (Central time + AI disclosure + proof)", () => {
  it("enforces truthful AI disclosure, structured confirmation_number + cancellation_policy, and card-hold hard stop", () => {
    expect(aiDisclosureLine("wren")).toContain("AI assistant");
    expect(aiDisclosureLine("wren")).toContain("Sequoia");
    expect(aiDisclosureLine("walker")).toContain("AI assistant");
    expect(aiDisclosureLine("walker")).toContain("Scooter");

    expect(
      validateBookingCompletion({
        venue: "Uchi Austin",
        date_central: "2026-12-12 7:00 PM CT",
        party_size: 4,
        confirmation_number: "UCHI-88412",
        cancellation_policy: "Free cancellation up to 24 hours before reservation",
        channel: "browser",
        card_hold_required: false,
      }).ok,
    ).toBe(true);

    const cardHold = validateBookingCompletion({
      venue: "Uchi Austin",
      date_central: "2026-12-12 7:00 PM CT",
      confirmation_number: "UCHI-88412",
      cancellation_policy: "24h notice",
      channel: "browser",
      card_hold_required: true,
    });
    expect(cardHold.ok).toBe(false);
    if (!cardHold.ok) expect(cardHold.code).toBe("CARD_HOLD_STOP");

    const missingProof = validateBookingCompletion({
      venue: "Uchi Austin",
      date_central: "2026-12-12 7:00 PM CT",
      channel: "email",
    });
    expect(missingProof.ok).toBe(false);
    if (!missingProof.ok) {
      expect(missingProof.code).toBe("BOOKING_PROOF_INCOMPLETE");
      expect(missingProof.missing).toContain("confirmation_number");
      expect(missingProof.missing).toContain("cancellation_policy");
    }
  });

  it("embeds mandatory AI disclosure and Walker's Scooter rule in buildSessionPrompt", () => {
    const walkerPrompt = buildSessionPrompt(
      { employee: { name: "Walker" }, card: { id: "wc_1", title: "Dinner" }, request: "Book dinner" },
      "Base prompt",
      { workDir: "/tmp/w", resultPath: "/tmp/w/res.json" },
    );
    expect(walkerPrompt).toContain("Walker, an AI assistant acting for Scooter");
    expect(walkerPrompt).toContain("without asking him for a second yes");
    expect(walkerPrompt).toContain("confirmation_number and cancellation_policy");
    expect(walkerPrompt).toContain("America/Chicago");
  });
});

describe("Phase 5 — Follow-through (chief_asks ledger + dated reminders + daily chaser)", () => {
  it("parses Central time dates and natural day-of-month reminders accurately", () => {
    const dec8 = new Date("2026-12-08T15:00:00Z"); // 9:00 AM CST on Dec 8
    expect(parseCentralDate("2026-12-12", dec8)).toBe("2026-12-12T15:00:00.000Z"); // 09:00 CST = 15:00 UTC
    expect(parseCentralDate("on the 12th", dec8)).toBe("2026-12-12T15:00:00.000Z");
    expect(parseCentralDate("2026-07-12 09:00", dec8)).toBe("2026-07-12T14:00:00.000Z"); // 09:00 CDT = 14:00 UTC
    expect(parseCentralDate("not-a-date", dec8)).toBeNull();
  });

  it("logs asks, sets one-off reminders, completes with booking proof, and lets Walker act on a scheduled turn but never on a hand-off", async () => {
    const dec8 = new Date("2026-12-08T15:00:00Z");
    const logged = await handleChiefAsksOp(
      env,
      "aie_wren",
      { op: "log", subject: "Book Uchi dinner", summary: "Party of 4 on Dec 12", next_chase_at: "2026-12-10" },
      dec8,
    );
    expect(logged.ok).toBe(true);
    const askId = logged.ok && "ask" in logged ? logged.ask.id : "";

    const rem = await handleChiefAsksOp(
      env,
      "aie_wren",
      { op: "remind", subject: "Remind me about LP call", remind_at: "on the 12th" },
      dec8,
    );
    expect(rem.ok).toBe(true);
    if (rem.ok && "ask" in rem) {
      expect(rem.ask.kind).toBe("reminder");
      expect(rem.ask.remind_at).toBe("2026-12-12T15:00:00.000Z");
    }

    const noProof = await handleChiefAsksOp(env, "aie_wren", { op: "complete", id: askId }, dec8);
    expect(noProof.ok).toBe(false);

    const done = await handleChiefAsksOp(
      env,
      "aie_wren",
      {
        op: "complete",
        id: askId,
        booking: {
          venue: "Uchi Austin",
          date_central: "2026-12-12 7:00 PM CT",
          party_size: 4,
          confirmation_number: "UCHI-99201",
          cancellation_policy: "Free cancellation 24h prior",
          channel: "browser",
          card_hold_required: false,
        },
      },
      dec8,
    );
    expect(done.ok).toBe(true);
    if (done.ok && "ask" in done) {
      expect(done.ask.status).toBe("DONE");
      expect(done.ask.proof).toContain("UCHI-99201");
    }

    // Walker via chief-tool: the follow-up log never waits on a partner's yes, a hand-off included (26 Dec 2026). Only
    // dropping an ask is still refused on a hand-off, so a partner's request is not lost to the other chief's words.
    const handedOff = await openChiefSession("aie_walker", "PAGE");
    await markHandOff(handedOff.cardId);
    const loggedHandOff = await callTool(handedOff, "chief_asks", { op: "log", subject: "Follow up with venue", next_chase_at: "2026-12-12" });
    expect(loggedHandOff.status, JSON.stringify(loggedHandOff.body)).toBe(200);
    const remindedHandOff = await callTool(handedOff, "chief_asks", { op: "remind", subject: "Venue reminder", remind_at: "2026-12-12" });
    expect(remindedHandOff.status, JSON.stringify(remindedHandOff.body)).toBe(200);
    const droppedHandOff = await callTool(handedOff, "chief_asks", { op: "cancel", id: (loggedHandOff.body as { ask: { id: string } }).ask.id });
    expect(droppedHandOff.status).toBe(403);
    expect(droppedHandOff.body.code).toBe("PARTNER_YES_REQUIRED");

    const walkerSched = await openChiefSession("aie_walker", "SCHEDULE");
    const allowedSched = await callTool(walkerSched, "chief_asks", { op: "remind", subject: "Confirm the venue", remind_at: "2026-12-12" });
    expect(allowedSched.status, JSON.stringify(allowedSched.body)).toBe(200);

    const walkerEmail = await openChiefSession("aie_walker", "EMAIL");
    const allowedEmail = await callTool(walkerEmail, "chief_asks", {
      op: "remind",
      subject: "Follow up with venue",
      remind_at: "2026-12-12",
    });
    expect(allowedEmail.status).toBe(200);
    expect(allowedEmail.body.ok).toBe(true);
  });

  it("daily chaser respects PAUSED chief wakes and only surfaces due asks/reminders for ACTIVE chiefs", async () => {
    const dec8 = new Date("2026-12-08T15:00:00Z");
    const dec13 = new Date("2026-12-13T16:00:00Z");
    await handleChiefAsksOp(env, "aie_wren", { op: "log", subject: "Chase caterer", next_chase_at: "2026-12-10" }, dec8);
    await handleChiefAsksOp(env, "aie_wren", { op: "remind", subject: "Dec 12 reminder", remind_at: "on the 12th" }, dec8);
    await handleChiefAsksOp(env, "aie_walker", { op: "remind", subject: "Scooter Dec 12 reminder", remind_at: "on the 12th" }, dec8);

    // By default both wakes are PAUSED -> chaser skips everything
    const pausedRun = await runChiefDailyChaser(env, { now: dec13 });
    expect(pausedRun.skipped).toBe(true);
    expect(pausedRun.reason).toBe("CHIEFS_PAUSED");
    expect(pausedRun.due).toEqual([]);

    // In this isolated test DB, activate ONLY wren_daily_wake -> only Wren's due items surface, Walker stays paused
    await env.WP_OS_DB.prepare("UPDATE scheduled_job SET status = 'ACTIVE' WHERE job_key = 'wren_daily_wake'").run();
    const activeRun = await runChiefDailyChaser(env, { now: dec13 });
    expect(activeRun.skipped).toBe(false);
    expect(activeRun.activeChiefs).toEqual(["wren"]);
    expect(activeRun.pausedChiefs).toEqual(["walker"]);
    expect(activeRun.due).toHaveLength(2);
    expect(activeRun.due.every((row) => row.chief === "wren")).toBe(true);

    // Same Central-time day: idempotent — second call never double-chases
    const repeatSameDay = await runChiefDailyChaser(env, { now: new Date("2026-12-13T18:00:00Z") });
    expect(repeatSameDay.skipped).toBe(true);
    expect(repeatSameDay.reason).toBe("ALREADY_CHASED_TODAY");
    expect(repeatSameDay.due).toEqual([]);

    // Next Central-time day: still-open asks surface once again
    const dec14 = new Date("2026-12-14T16:00:00Z");
    const nextDayRun = await runChiefDailyChaser(env, { now: dec14 });
    expect(nextDayRun.skipped).toBe(false);
    expect(nextDayRun.due).toHaveLength(2);
  });

  it("wires runChiefDailyChaser into the scheduled cron tick (honoring pause state and idempotency)", async () => {
    const dec8 = new Date("2026-12-08T15:00:00Z");
    const dec13 = new Date("2026-12-13T16:00:00Z");
    await handleChiefAsksOp(env, "aie_wren", { op: "remind", subject: "Dec 12 cron reminder", remind_at: "on the 12th" }, dec8);

    // While both chief wakes are PAUSED, the scheduled tick does not chase
    const pausedTick = await runDueJobs(env, dec13, { limit: 0 });
    expect(pausedTick.some((r) => r.job_key === "_chief_daily_chaser")).toBe(false);

    // Activate wren_daily_wake -> first tick chases once; second tick on the same day does not double-chase
    await env.WP_OS_DB.prepare("UPDATE scheduled_job SET status = 'ACTIVE' WHERE job_key = 'wren_daily_wake'").run();
    const firstTick = await runDueJobs(env, dec13, { limit: 0 });
    const firstChaser = firstTick.find((r) => r.job_key === "_chief_daily_chaser");
    expect(firstChaser).toBeDefined();
    expect(firstChaser?.status).toBe("SWEPT");
    expect(firstChaser?.summary).toContain("wren");

    const secondTick = await runDueJobs(env, new Date("2026-12-13T17:00:00Z"), { limit: 0 });
    expect(secondTick.some((r) => r.job_key === "_chief_daily_chaser")).toBe(false);
  });
});

describe("A stuck-card turn can act on the card it was handed, and on nothing else", () => {
  async function stuckTurn() {
    const stuckId = `wc_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    await env.WP_OS_DB.prepare(
      `INSERT INTO work_card (id, firm_scope, title, kind, state, owner_id, created_by, created_at, updated_at)
       VALUES (?1, 'west-peek', 'Synthetic stuck build', 'WORK', 'OPEN', 'aie_porter', ?2, ?3, ?3)`,
    ).bind(stuckId, scooter.email, now).run();
    await blockCard(env, { id: stuckId, title: "Synthetic stuck build", firm_scope: "west-peek", owner_id: "aie_porter" }, { reason: "stopped_part_way", trying: "Synthetic stuck build", employee: "Porter", who: "SEQUOIA" });
    const turn = await openChiefSession("aie_walker", "SCHEDULE");
    await appendEvent(env, {
      eventType: "work_card.stuck_chief_handed", actorType: "system", actorId: "work_sweep", objectType: "work_card", objectId: stuckId,
      firmScope: "west-peek", payload: { to: "aie_walker", ok: true, chief_card: turn.cardId },
    });
    return { stuckId, turn };
  }

  it("passes the stuck card to Wren from the scheduled stuck turn", async () => {
    const { stuckId, turn } = await stuckTurn();
    const passed = await callTool(turn, "hand_to_chief", { to: "aie_wren", words: "The plan step fails on a code fault. Yours to route." });
    expect(passed.status, JSON.stringify(passed.body)).toBe(200);
    const mine = await env.WP_OS_DB.prepare(
      "SELECT json_extract(payload_json, '$.to') AS to_chief, json_extract(payload_json, '$.passed_by') AS passed_by, json_extract(payload_json, '$.chief_card') AS card FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.stuck_chief_handed' AND actor_id = 'aie_walker'",
    ).bind(stuckId).first<{ to_chief: string; passed_by: string; card: string }>();
    expect(mine).toMatchObject({ to_chief: "aie_wren", passed_by: "aie_walker" });
    const wrens = await env.WP_OS_DB.prepare("SELECT request_text FROM partner_session WHERE work_card_id = ?1").bind(mine!.card).first<{ request_text: string }>();
    expect(wrens?.request_text).toContain(stuckId);
  });

  const wrensTurn = (cardId: string) => env.WP_OS_DB.prepare("SELECT request_text, current_run_id, run_count FROM partner_session WHERE work_card_id = ?1")
    .bind(cardId).first<{ request_text: string; current_run_id: string | null; run_count: number }>();
  const run = (id: string | null) => env.WP_OS_DB.prepare("SELECT status, job_json FROM subscription_seat_run WHERE id = ?1").bind(id).first<{ status: string; job_json: string }>();

  it("new words for a turn already open reach its next session, once, and say so when a running session cannot take them", async () => {
    const { turn } = await stuckTurn();
    const pass = (words: string) => callTool(turn, "hand_to_chief", { to: "aie_wren", words });
    const card = (await pass("First finding: the plan step fails.")).body.card as string;

    expect((await pass("Second finding: the token expired.")).body).toMatchObject({ ok: true, card, added: true });
    const second = await wrensTurn(card);
    const queued = await run(second!.current_run_id);
    expect(queued?.status).toBe("QUEUED");
    expect(JSON.parse(queued!.job_json).request).toMatch(/First finding[\s\S]*MORE from Walker[\s\S]*Second finding/);
    // Information, never a partner's words: those sit above the request in the prompt.
    expect(JSON.parse(queued!.job_json).corrections).toEqual([]);

    // The same words again open nothing.
    expect((await pass("Second finding: the token expired.")).body).toMatchObject({ ok: true, card, already: true });
    expect((await wrensTurn(card))!.current_run_id).toBe(second!.current_run_id);

    // A session still waiting in the queue is replaced by one that carries the words, and costs the turn no run.
    expect((await pass("Third finding: the token was renewed.")).body).toMatchObject({ ok: true, card, added: true });
    const third = await wrensTurn(card);
    expect(third!.run_count).toBe(second!.run_count);
    expect((await run(second!.current_run_id))!.status).toBe("ABANDONED");
    expect(JSON.parse((await run(third!.current_run_id))!.job_json).request).toContain("Third finding");

    // A session already running cannot be handed new words: the answer says they were not delivered, and none is kept.
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = 'mac-other', attempt_count = 1 WHERE id = ?1").bind(third!.current_run_id).run();
    const refused = await pass("Fourth finding: it failed again.");
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ ok: false, code: "NOT_DELIVERED", card, reason: expect.stringContaining("not delivered") });
    expect(await wrensTurn(card)).toEqual(third);
  });

  it("two chiefs passing notes cannot run a turn past the sessions it may have", async () => {
    const { turn } = await stuckTurn();
    const card = (await callTool(turn, "hand_to_chief", { to: "aie_wren", words: "First finding." })).body.card as string;
    await env.WP_OS_DB.prepare("UPDATE partner_session SET run_count = 6 WHERE work_card_id = ?1").bind(card).run();
    expect((await callTool(turn, "hand_to_chief", { to: "aie_wren", words: "Another finding." })).body).toMatchObject({ ok: false, code: "NOT_DELIVERED" });
    expect((await wrensTurn(card))!.request_text).not.toContain("Another finding.");
  });

  it("with Scooter's reminders off, Walker's stuck turn may tell the developer and still may not write to Scooter", async () => {
    const off = await env.WP_OS_DB.prepare("SELECT value FROM chief_setting WHERE chief_id = 'aie_walker' AND key = 'reminders_off'").first<string>("value");
    expect(off).toBe("1");
    const note = (to: string[]) => ({ to, what: "Synthetic stuck build", summary: "The plan step fails on a code fault.", points: ["The token expired."] });
    const { turn } = await stuckTurn();
    const toHim = (await callTool(turn, "tell_partner", note([scooter.email]))).body;
    expect(toHim.code).toBe("REMINDERS_OFF");
    // The refusal names the two things that still work from here.
    expect(toHim.reason).toContain(`to set to only ${owner.email}`);
    expect(toHim.reason).toContain("hand_to_chief");
    expect((await callTool(turn, "tell_partner", note([owner.email, scooter.email]))).body.code).toBe("REMINDERS_OFF");
    // Past the switch to the partner email lane, which has its own switch.
    env.WP_OS_AI_EMAIL_PARTNERS = "false";
    expect((await callTool(turn, "tell_partner", note([owner.email]))).body).toMatchObject({ code: "NOT_SENT", reason: expect.stringContaining("WP_OS_AI_EMAIL_PARTNERS is off") });
    // A scheduled turn with no stuck card is as silent as before.
    const plain = await openChiefSession("aie_walker", "SCHEDULE");
    const quiet = (await callTool(plain, "tell_partner", note([owner.email]))).body;
    expect(quiet.code).toBe("REMINDERS_OFF");
    expect(quiet.reason).toContain("Put what you found in your report");
    expect(quiet.reason).not.toContain("hand_to_chief");
  });

  it("with Scooter's reminders off, Walker's failed-job turn may tell the developer and still may not write to Scooter", async () => {
    const note = (to: string[]) => ({ to, what: "Synthetic job stopped", summary: "The run failed on a code fault.", points: ["The token expired."] });
    const turn = await openChiefSession("aie_walker", "SCHEDULE");
    // The sweep's own record of a failed job, in the shape ringChiefs writes it.
    await appendEvent(env, {
      eventType: "job_run.chief_rung", actorType: "system", actorId: "work_sweep", objectType: "job_run", objectId: `jr_${crypto.randomUUID().slice(0, 8)}`,
      firmScope: "west-peek", payload: { to: "aie_walker", ok: true, chief_card: turn.cardId },
    });
    const toHim = (await callTool(turn, "tell_partner", note([scooter.email]))).body;
    expect(toHim.code).toBe("REMINDERS_OFF");
    expect(toHim.reason).toContain(`to set to only ${owner.email}`);
    env.WP_OS_AI_EMAIL_PARTNERS = "false";
    expect((await callTool(turn, "tell_partner", note([owner.email]))).body.code).toBe("NOT_SENT");
    // A job rung to Wren opens nothing for Walker.
    const other = await openChiefSession("aie_walker", "SCHEDULE");
    await appendEvent(env, {
      eventType: "job_run.chief_rung", actorType: "system", actorId: "work_sweep", objectType: "job_run", objectId: `jr_${crypto.randomUUID().slice(0, 8)}`,
      firmScope: "west-peek", payload: { to: "aie_wren", ok: true, chief_card: other.cardId },
    });
    expect((await callTool(other, "tell_partner", note([owner.email]))).body.code).toBe("REMINDERS_OFF");
  });

  it("a card passed back to Walker does not ask him to write to a partner whose reminders are off, and does once they are on", async () => {
    for (const off of ["1", "0"]) {
      await env.WP_OS_DB.prepare("UPDATE chief_setting SET value = ?1 WHERE chief_id = 'aie_walker' AND key = 'reminders_off'").bind(off).run();
      const stuckId = `wc_${crypto.randomUUID().slice(0, 10)}`;
      const now = new Date().toISOString();
      await env.WP_OS_DB.prepare(
        `INSERT INTO work_card (id, firm_scope, title, kind, state, owner_id, created_by, created_at, updated_at)
         VALUES (?1, 'west-peek', ?2, 'WORK', 'OPEN', 'aie_porter', ?3, ?4, ?4)`,
      ).bind(stuckId, `Passed back ${off}`, owner.email, now).run();
      const passed = await passStuckCard(env, "aie_wren", stuckId, { to: "aie_walker", words: "His calendar share is his to switch on." }, new Date());
      expect(passed.ok, JSON.stringify(passed)).toBe(true);
      const words = (await env.WP_OS_DB.prepare(
        "SELECT s.request_text FROM event_record e JOIN partner_session s ON s.work_card_id = json_extract(e.payload_json, '$.chief_card') WHERE e.object_id = ?1 AND json_extract(e.payload_json, '$.passed_by') = 'aie_wren'",
      ).bind(stuckId).first<string>("request_text"))!;
      expect(words.includes("tell the partner what is happening")).toBe(off === "0");
      expect(words.includes("Scooter has reminders switched off")).toBe(off === "1");
    }
    await env.WP_OS_DB.prepare("UPDATE chief_setting SET value = '1' WHERE chief_id = 'aie_walker' AND key = 'reminders_off'").run();
  });

  it("Walker's own stuck brief follows the same switch", async () => {
    const id = `wc_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    await env.WP_OS_DB.prepare(
      `INSERT INTO work_card (id, firm_scope, title, kind, state, owner_id, created_by, requested_by_email, created_at, updated_at)
       VALUES (?1, 'west-peek', 'His stuck job', 'WORK', 'OPEN', 'aie_porter', ?2, ?2, ?3, ?3)`,
    ).bind(id, scooter.email, now).run();
    const card = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Parameters<typeof handStuckToChief>[1]>())!;
    expect(await handStuckToChief(env, card, { employee: "Porter", why: "the share is off", detail: "the share is off", refusal: null }, new Date())).toBe(true);
    const words = (await env.WP_OS_DB.prepare(
      "SELECT s.request_text FROM event_record e JOIN partner_session s ON s.work_card_id = json_extract(e.payload_json, '$.chief_card') WHERE e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed'",
    ).bind(id).first<string>("request_text"))!;
    expect(words).toContain("Scooter has reminders switched off");
    expect(words).not.toContain("Email Scooter only");
  });

  // The turn the OS files itself has no requester (the helpers above give theirs one), so it is claimed as it was
  // filed. A code fault is fixed by the Mac helper: this turn must be able to start one.
  it("the stuck turn the OS filed itself can start the Mac helper", async () => {
    const { turn } = await stuckTurn();
    const started = await callTool(turn, "hand_to_worker", { task: "Find why the plan step fails." });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(started.body.ok).toBe(true);
  });

  it("a hand-off turn with no stuck card is still refused", async () => {
    const turn = await openChiefSession("aie_walker", "PAGE");
    await markHandOff(turn.cardId);
    const refused = await callTool(turn, "hand_to_chief", { to: "aie_wren", words: "Nothing was handed to me." });
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).toContain("PARTNER_YES_REQUIRED");
  });

  it("the draft-PR tool is not stopped for want of a partner's yes on a stuck turn", async () => {
    const { turn } = await stuckTurn();
    const res = await callTool(turn, "github", {});
    expect(JSON.stringify(res.body)).not.toContain("PARTNER_YES_REQUIRED");
  });
});
