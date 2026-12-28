/**
 * MAIL TO A SPONSOR LEAVES BY ONE ROAD: every other sending path, used by a chief, refuses a sponsor's address or
 * thread (services/sponsorMailGate.ts). Made-up brands; every transport is a stub and nothing leaves this file.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/worker/services/chiefAccounts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/worker/services/chiefAccounts")>(),
  chiefAccountGate: async () => ({ principalId: "fixture", ref: "fixture" }),
  chiefGoogleAccess: async () => ({ access: "fixture-access", refresh: "fixture-refresh" }),
}));
const CLEAN = vi.hoisted(() => ({ quality_ok: true, buyer_ok: true, legal_ok: true, kind: "meeting_scheduling",
  money_or_lock_in: false, fund_deck: false, lp_or_brokerage: false, why: "plain scheduling" }));
vi.mock("../src/worker/services/partnerUnderstood", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/worker/services/partnerUnderstood")>(),
  FIRST_READERS: [{ name: "FIXTURE", read: async () => ({ ok: true, text: JSON.stringify(CLEAN) }) }],
}));

import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { chiefReply, chiefRsvp } from "../src/worker/services/chiefReplies";
import { chiefCorrespondence } from "../src/worker/services/chiefCorrespondence";
import { setBothReader } from "../src/worker/services/bothPartners";
import { decidePreview, filePreview } from "../src/worker/services/previewApproval";
import { EffectError, executeChiefWorkspaceWrite, executeExternalEffect } from "../src/worker/effects/executor";
import { workspaceWriteRequest } from "../src/worker/effects/chiefGoogleWorkspace";
import { sponsorMailRefusal, SPONSOR_LANE_ONLY, WHY_SPONSOR_ONLY, WHY_SPONSOR_UNREADABLE } from "../src/worker/services/sponsorMailGate";
import { TLC_BRAND_SALES_JOB } from "../src/shared/policy/outsideEmail";
import { PARTNERS } from "../src/shared/registry/partners";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const wren = "aie_wren";
const owner = PARTNERS.find((person) => person.firstName === "Sequoia")!;
const SPONSOR = "contact@brand.example";
const THREAD = "fixture-thread";
const PREVIOUS = "<previous@brand.example>";

let db: TestDb;
let env: Env;
let patches: number;
let sends: number;
let calendarWrites: number;
let notices: { text: string; to: string[] | string }[];
/** Who the stubbed mailbox says wrote the message a chief is answering. */
let from: string;
/** Who the stubbed calendar says made the event a chief looks up. */
let organizer: { email: string; self?: boolean };
let n = 0;

beforeAll(async () => {
  db = await createTestDb();
  const setup = makeTestEnv(db.db);
  await setup.WP_OS_DB.prepare("UPDATE ai_employee SET status='ACTIVE' WHERE id = 'aie_wren'").run();
  await setup.WP_OS_DB.prepare("UPDATE outside_email_mode SET mode='ONLY_ALLOWED' WHERE id=1").run();
  await setup.WP_OS_DB.prepare("UPDATE outside_email_allow SET allowed = 1 WHERE item_id = 'info_inbox'").run();
  await setup.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, switch_deadline, go_no_go_date) VALUES ('tlc_2027-01', '2027-01', '2027-01-21', 'EVENING', 'A made-up evening', 'a made-up angle', 'TOPIC_READY', '[]', ?1, '2026-12-01', '2026-12-15')").bind("202701".padEnd(32, "c")).run();
});
afterAll(async () => { setBothReader(null); vi.unstubAllGlobals(); await disposeTestDb(db); });
beforeEach(async () => {
  setBothReader(async () => false);
  for (const table of ["chief_reply", "chief_gate", "chief_action_approval", "chief_correspondence", "outside_email_once",
    "tlc_deal", "external_effect_request"]) {
    await db.db.prepare(`DELETE FROM ${table}`).run().catch(() => undefined);
  }
  env = makeTestEnv(db.db, { WP_OS_SECRET_HANDOFF_KEY: btoa("x".repeat(32)), WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_fixture", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  patches = 0;
  sends = 0;
  calendarWrites = 0;
  notices = [];
  from = SPONSOR;
  organizer = { email: owner.email, self: true };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host === "api.resend.com") {
      notices.push(JSON.parse(String(init?.body)));
      return Response.json({ id: `notice-${++n}` });
    }
    if (url.pathname.endsWith("/messages/send")) { sends++; return Response.json({ id: "gmail-sent", threadId: THREAD }); }
    if (url.pathname.includes("/messages/")) return Response.json({ threadId: THREAD, payload: { headers: [
      { name: "From", value: from }, { name: "Subject", value: "Will Thursday work?" }, { name: "Message-ID", value: PREVIOUS },
    ] } });
    if (url.host === "www.googleapis.com" && init?.method === "PATCH") { patches++; return Response.json({ id: "event123" }); }
    if (url.host === "www.googleapis.com" && init?.method === "POST") { calendarWrites++; return Response.json({ id: "event456" }); }
    if (url.host === "www.googleapis.com") return Response.json({ etag: '"version"', summary: "Fixture meeting",
      organizer, attendees: [{ email: owner.email, self: true }, { email: SPONSOR }] });
    throw new Error(`Unexpected fixture URL: ${url.host}${url.pathname}`);
  });
});

async function deal(email: string, people?: Record<string, unknown>) {
  await db.db.prepare(`INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, firm_scope, people_json)
    VALUES (?1, 'tlc_2027-01', 'Made Up Brand', ?2, 'https://brand.example/contact', 'west-peek', ?3)`)
    .bind(`deal_${++n}`, email, people ? JSON.stringify(people) : null).run();
}

async function effect(fields: { destination: string; job: string | null; payload?: Record<string, unknown>; thread?: string; messageId?: string }) {
  const id = `eer_fixture_${++n}`;
  await db.db.prepare(`INSERT INTO external_effect_request
      (id, effect_type, destination, payload_json, requested_by_type, requested_by_id, outside_job, gmail_thread_id, rfc_message_id)
    VALUES (?1, 'email.send', ?2, ?3, 'HUMAN', ?4, ?5, ?6, ?7)`)
    .bind(id, fields.destination, JSON.stringify(fields.payload ?? { subject: "Hello", text: "Hello" }), owner.firmUserId,
      fields.job, fields.thread ?? null, fields.messageId ?? null).run();
  return id;
}

/** The same database, with the sponsor records unreadable. */
function unreadable(): Env {
  return { ...env, WP_OS_DB: new Proxy(env.WP_OS_DB, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => {
        if (sql.includes("FROM tlc_way_in") && sql.includes("SELECT 1 AS x")) throw new Error("fixture: records unreadable");
        return target.prepare(sql);
      };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  }) };
}

const post = (path: string, user: string, body: BodyInit, type: string, using: Env = env) => handleRequest(
  new Request(`https://fixture.example${path}`, { method: "POST", headers: { "x-wpos-dev-user": user, "content-type": type }, body }), using);

const token = () => notices.filter((m) => [m.to].flat().includes(owner.email))
  .map((m) => m.text.match(/\/api\/chief-approve\/([^\s]+)/)?.[1]).filter(Boolean).at(-1);

async function approve(using: Env = env) {
  const held = token();
  expect(held).toBeTruthy();
  return post(`/api/chief-approve/${held}/decide`, owner.email, "action=APPROVE", "application/x-www-form-urlencoded", using);
}

const reply = { account: owner.email, message_id: "message1", body: "Thursday works for me.", about_lp_or_brokerage: false };
const replyRow = () => db.db.prepare("SELECT state, failure FROM chief_reply").first<{ state: string; failure: string | null }>();

describe("who counts as a sponsor", () => {
  const ask = (recipients: string[], more: { threadId?: string; messageIds?: string[] } = {}) => sponsorMailRefusal(env, { recipients, ...more });

  it("matches the address, a named address, and anyone else at the company", async () => {
    await deal(SPONSOR, { "second@other.example": {} });
    expect(await ask([SPONSOR])).toBe(WHY_SPONSOR_ONLY);
    expect(await ask([`Someone <${SPONSOR.toUpperCase()}>`])).toBe(WHY_SPONSOR_ONLY);
    expect(await ask(["colleague@brand.example"])).toBe(WHY_SPONSOR_ONLY);
    expect(await ask(["friend@nobody.example", "second@other.example"])).toBe(WHY_SPONSOR_ONLY);
    expect(await ask(["friend@nobody.example"])).toBeNull();
  });

  it("matches a shared mail domain on the full address only", async () => {
    await deal("brandperson@gmail.com");
    expect(await ask(["brandperson@gmail.com"])).toBe(WHY_SPONSOR_ONLY);
    expect(await ask(["someoneelse@gmail.com"])).toBeNull();
  });

  it("never holds a partner, even one written down as a contact", async () => {
    await deal(owner.email);
    expect(await ask([owner.email])).toBeNull();
  });

  it("knows a brand conversation by its thread or message, whoever it is addressed to", async () => {
    await effect({ destination: SPONSOR, job: TLC_BRAND_SALES_JOB, thread: THREAD, messageId: PREVIOUS });
    expect(await ask(["new@elsewhere.example"], { threadId: THREAD })).toBe(WHY_SPONSOR_ONLY);
    expect(await ask(["new@elsewhere.example"], { messageIds: [PREVIOUS] })).toBe(WHY_SPONSOR_ONLY);
    expect(await ask(["new@elsewhere.example"], { threadId: "another-thread" })).toBeNull();
  });

  it("refuses when the records cannot be read", async () => {
    expect(await sponsorMailRefusal(unreadable(), { recipients: ["friend@nobody.example"] })).toBe(WHY_SPONSOR_UNREADABLE);
    expect(await sponsorMailRefusal(unreadable(), { recipients: [owner.email] })).toBeNull();
  });
});

describe("a chief's reply in a partner mailbox", () => {
  it("does not reach a sponsor, even with the partner's tap", async () => {
    await deal(SPONSOR);
    await chiefReply(env, wren, "card1", reply);
    await approve();
    expect(sends).toBe(0);
    expect(await replyRow()).toMatchObject({ state: "FAILED", failure: SPONSOR_LANE_ONLY });
  });

  it("does not join a brand's thread from a new address", async () => {
    await effect({ destination: SPONSOR, job: TLC_BRAND_SALES_JOB, thread: THREAD });
    from = "assistant@elsewhere.example";
    await chiefReply(env, wren, "card2", reply);
    await approve();
    expect(sends).toBe(0);
    expect(await replyRow()).toMatchObject({ failure: SPONSOR_LANE_ONLY });
  });

  it("does not send when the sponsor records cannot be read", async () => {
    from = "friend@nobody.example";
    await chiefReply(env, wren, "card3", reply);
    await approve(unreadable());
    expect(sends).toBe(0);
  });
});

describe("Wren's info inbox tool", () => {
  it("does not reach a sponsor, and says why", async () => {
    await deal(SPONSOR);
    const res = await post(`/api/workforce/employees/${wren}/messages`, owner.email, JSON.stringify({ message: "Write to the brand." }), "application/json");
    const card = ((await res.json()) as { id: string }).id;
    const draft = await chiefCorrespondence(env, wren, card, { op: "prepare", to: SPONSOR, subject: "Tuesday", text: "Would Tuesday at 10 work?" }) as { id: string };
    const approval = await db.db.prepare("SELECT approval_id FROM chief_correspondence WHERE id = ?1").bind(draft.id).first<string>("approval_id");
    expect(approval).toBeTruthy();
    await post(`/api/approvals/${approval}/decide`, owner.email, JSON.stringify({ decision: "approved" }), "application/json");
    expect(await chiefCorrespondence(env, wren, card, { op: "send", id: draft.id })).toMatchObject({ ok: false, code: "DELIVERY_REFUSED",
      why: expect.stringContaining("belongs to a sponsor") });
    expect(notices.filter((m) => [m.to].flat().includes(SPONSOR))).toHaveLength(0);
    expect(sends).toBe(0);
    const row = await db.db.prepare("SELECT state, failure FROM chief_correspondence WHERE id = ?1").bind(draft.id).first<{ state: string; failure: string }>();
    expect(row).toMatchObject({ state: "PREPARED", failure: expect.stringContaining("belongs to a sponsor") });
  });
});

describe("a chief's calendar tools", () => {
  it("does not answer an invite a sponsor is on", async () => {
    await deal(SPONSOR);
    organizer = { email: SPONSOR };
    expect(await chiefRsvp(env, wren, { account: owner.email, event_id: "event123", response: "declined" })).toMatchObject({ ok: true, waiting_for_tap: true });
    const answered = await approve();
    expect(await answered.text()).toContain("belongs to a sponsor");
    expect(patches).toBe(0);
  });

  const write = (request: { path: string; method: "POST" | "PATCH"; body: Record<string, unknown> }) =>
    workspaceWriteRequest("calendar", request, [owner.email], { allowExternalGuests: true, sendUpdatesAll: true })!;
  const times = { start: { dateTime: "2027-02-01T10:00:00Z" }, end: { dateTime: "2027-02-01T11:00:00Z" } };

  it("does not invite a sponsor to a new event", async () => {
    await deal(SPONSOR);
    const made = write({ path: "calendars/primary/events", method: "POST", body: { summary: "Call", ...times, attendees: [{ email: SPONSOR }] } });
    expect(await executeChiefWorkspaceWrite(env, made, "fixture-access")).toBe(SPONSOR_LANE_ONLY);
    expect(calendarWrites).toBe(0);
  });

  it("does not change an event a sponsor is already on", async () => {
    await deal(SPONSOR);
    const changed = write({ path: "calendars/primary/events/event123", method: "PATCH", body: { summary: "Moved" } });
    expect(await executeChiefWorkspaceWrite(env, changed, "fixture-access")).toBe(SPONSOR_LANE_ONLY);
    expect(patches).toBe(0);
  });
});

describe("a chief's preview, sent from Home", () => {
  it("does not reach a sponsor", async () => {
    await deal(SPONSOR);
    const filed = await filePreview(env, { employee: "Wren", what: "a note", subject: "Hello", bodyText: "Hello there.", recipient: SPONSOR,
      laneReason: "DEFAULT_OUTSIDE_FIRM", owner });
    const out = await decidePreview(env, filed.approval.id, { action: "SEND", byFirmUserId: owner.firmUserId, via: "HOME" });
    expect(out.sent).toBe(false);
    expect(out.detail).toContain("belongs to a sponsor");
    expect(notices.filter((m) => [m.to].flat().includes(SPONSOR))).toHaveLength(0);
    expect(sends).toBe(0);
  });
});

describe("the one executor every queued email passes", () => {
  const human = { type: "HUMAN" as const, firmUserId: owner.firmUserId, roles: [], firmScopes: ["west-peek"] };
  const refusal = (id: string, using: Env = env) => executeExternalEffect(using, human, id, undefined).then(() => null, (e: unknown) => e as EffectError);

  it("refuses a sponsor under any other label, on the To line or the copy line", async () => {
    await deal(SPONSOR);
    for (const fields of [{ destination: SPONSOR, job: null }, { destination: SPONSOR, job: "info_inbox" },
      { destination: "friend@nobody.example", job: "info_inbox", payload: { subject: "Hi", text: "Hi", cc: [SPONSOR] } }]) {
      expect(await refusal(await effect(fields))).toMatchObject({ code: "tlc_sponsor_lane" });
    }
  });

  it("holds the brand lane to its own rules when only the copy line is outside the firm", async () => {
    env = makeTestEnv(db.db, { WP_OS_SIX_BRANDS_PASSED: "" } as Partial<Env>);
    const id = await effect({ destination: owner.email, job: TLC_BRAND_SALES_JOB, payload: { subject: "Hi", text: "Hi", cc: [SPONSOR] } });
    const error = await refusal(id);
    expect(error?.code).toMatch(/^tlc_/);
    expect(error?.code).not.toBe("tlc_sponsor_lane");
  });
});

describe("no new way out", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
  const callers = (pattern: RegExp) => files("src/worker")
    .filter((file) => readFileSync(file, "utf8").split("\n").some((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && !/\bfunction /.test(line) && pattern.test(line)))
    .map((file) => file.slice("src/worker/".length)).sort();

  // A new caller of a transport is a new way to email a sponsor: put the gate in front of it, then name it here.
  it("every caller of a mail or invite transport is one this file knows", () => {
    expect(callers(/\b(sendViaGmail|sendViaResend|sendViaCloudflare|sendAsInfo|trySendAsPartner|createCalendarEvent|writeChiefWorkspace)\(/)).toEqual([
      "effects/executor.ts", "services/execEmail.ts", "services/firmMailbox.ts", "services/googleConnect.ts",
      "services/previewApproval.ts", "services/tlcCalls.ts",
    ]);
  });
});
