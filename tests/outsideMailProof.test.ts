/**
 * THE TWO DEVELOPER DOORS THAT PROVE OUTSIDE MAIL ON PRODUCTION, and the AI line on a draft filed before it existed.
 * Nothing leaves this file: both email hosts and the reader are stubs.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => ({ verdict: null as Record<string, unknown> | null }));
vi.mock("../src/worker/services/partnerUnderstood", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/worker/services/partnerUnderstood")>(),
  FIRST_READERS: [{ name: "FIXTURE", read: async () => read.verdict
    ? { ok: true, text: JSON.stringify(read.verdict) } : { ok: false, text: "" } }],
}));

import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { chiefCorrespondence } from "../src/worker/services/chiefCorrespondence";
import { alarmGateUnreadable } from "../src/worker/services/gateAlarm";
import { aiMemberLine } from "../src/shared/email/aiLine";
import { DEVELOPER_ALARM_TO } from "../src/shared/work/stuckAlarm";
import { PARTNERS } from "../src/shared/registry/partners";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const other = PARTNERS.find((p) => p.firstName === "Scooter")!;
const WREN = "aie_wren";
const developer = DEVELOPER_ALARM_TO[0]!;

type Resend = { to: string | string[]; subject: string; text: string };
type Gmail = { as: string; raw: string };
let db: TestDb;
let env: Env;
let resend: Resend[] = [];
let gmail: Gmail[] = [];

beforeAll(async () => {
  db = await createTestDb();
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey) as ArrayBuffer).toString("base64");
  const private_key = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
  env = makeTestEnv(db.db, { WP_OS_SECRET_HANDOFF_KEY: btoa("x".repeat(32)), WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_fixture", WP_OS_EMAIL_FROM: "os@westpeek.ventures",
    WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: "firm@fixture.test", private_key }) } as Partial<Env>);
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status='ACTIVE' WHERE id IN ('aie_wren','aie_walker')").run();
  await env.WP_OS_DB.prepare("UPDATE outside_email_mode SET mode='ONLY_ALLOWED' WHERE id=1").run();
  await env.WP_OS_DB.prepare("UPDATE outside_email_allow SET allowed = 1 WHERE item_id = 'info_inbox'").run();
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(db); });
beforeEach(() => {
  read.verdict = { quality_ok: true, buyer_ok: true, legal_ok: true, kind: "meeting_scheduling", money_or_lock_in: true,
    fund_deck: false, lp_or_brokerage: false, why: "waits for both partners" };
  resend = [];
  gmail = [];
  let as = "";
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host === "api.resend.com") {
      resend.push(JSON.parse(String(init?.body)) as Resend);
      return Response.json({ id: `re-${resend.length}` });
    }
    if (url.host === "oauth2.googleapis.com") {
      const assertion = new URLSearchParams(String(init?.body)).get("assertion")!;
      as = (JSON.parse(Buffer.from(assertion.split(".")[1]!, "base64url").toString()) as { sub: string }).sub;
      return Response.json({ access_token: "token" });
    }
    if (url.host === "gmail.googleapis.com" && url.pathname === "/gmail/v1/users/me/messages/send") {
      gmail.push({ as, raw: Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString("utf8") });
      return Response.json({ id: `gm-${gmail.length}`, threadId: "thread-1" });
    }
    throw new Error(`unexpected fetch ${url.host}${url.pathname}`);
  });
});

const post = (path: string, user: string, body: BodyInit = "{}", withEnv: Env = env, type = "application/json") => handleRequest(
  new Request(`https://fixture.example${path}`, { method: "POST", headers: { "x-wpos-dev-user": user, "content-type": type }, body }), withEnv);
const EMAIL_DOOR = "/api/developer/outside-email-test";
const ALARM_DOOR = "/api/developer/gate-alarm-test";
const count = async (sql: string) => (await env.WP_OS_DB.prepare(sql).first<number>("n")) ?? 0;
/** The message's headers as one string per name, folded lines joined. */
const headers = (raw: string) => raw.split(/\r?\n\r?\n/)[0]!.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/);
/** The whole message with any base64 part read back into words. */
const words = (raw: string) => raw + raw.split(/\r?\n\r?\n/).map((part) => Buffer.from(part.split(/\r?\n--/)[0]!.replace(/\s/g, ""), "base64").toString("utf8")).join("\n");

describe("the one-click proof send", () => {
  it("goes to the developer alone, marked TEST, with both one-click headers, whatever the caller asks", async () => {
    const res = await post(EMAIL_DOOR, SUBSCRIPTION_CLAIMER_EMAIL, JSON.stringify({ to: "someone@brand.example", cc: ["else@brand.example"], subject: "Not this" }));
    expect(await res.json()).toMatchObject({ ok: true, provider: "gmail", message_id: "gm-1" });
    expect(res.status).toBe(200);
    expect(gmail).toHaveLength(1);
    expect(resend).toHaveLength(0);
    const head = headers(gmail[0]!.raw);
    expect(head.filter((h) => /^To:/i.test(h))).toEqual([`To: ${developer}`]);
    expect(head.filter((h) => /^(Cc|Bcc):/i.test(h))).toEqual([]);
    expect(head.find((h) => /^Subject:/i.test(h))).toBe("Subject: TEST: West Peek one-click unsubscribe proof");
    const link = /^List-Unsubscribe: <(https:\/\/\S+\/api\/tlc-pitch\/leave\/[0-9a-f]{32})>$/.exec(head.find((h) => /^List-Unsubscribe:/i.test(h)) ?? "")?.[1];
    expect(link).toBeTruthy();
    expect(head).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
    expect(words(gmail[0]!.raw)).toContain(`Unsubscribe: ${link}`);
    expect(words(gmail[0]!.raw)).not.toContain("brand.example");
    expect(await count("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'email.outside_test_sent'")).toBe(1);
  });

  it("sends nothing while the send switch is off, and says so", async () => {
    const res = await post(EMAIL_DOOR, SUBSCRIPTION_CLAIMER_EMAIL, "{}", { ...env, WP_OS_EMAIL_SEND: "disabled" } as Env);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "not_sent", detail: expect.stringContaining("nothing sent") });
    expect([...gmail, ...resend]).toHaveLength(0);
  });

  it("opens for the Mac's own identity and nobody else, a Managing Partner included", async () => {
    for (const door of [EMAIL_DOOR, ALARM_DOOR]) {
      for (const who of [owner.email, other.email]) expect((await post(door, who)).status).toBe(403);
    }
    expect([...gmail, ...resend]).toHaveLength(0);
  });

  it("never says sent when the mail service refuses, on either door", async () => {
    const stubbed = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const host = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).host;
      return host === "gmail.googleapis.com" || host === "api.resend.com" ? Response.json({ error: "down" }, { status: 503 }) : stubbed(input, init);
    });
    const events = "SELECT COUNT(*) AS n FROM event_record WHERE event_type IN ('email.outside_test_sent','gate.alarm_sent')";
    const before = await count(events);
    const email = await post(EMAIL_DOOR, SUBSCRIPTION_CLAIMER_EMAIL);
    expect(email.status).toBe(409);
    expect(await email.json()).toMatchObject({ error: "not_sent" });
    expect(await (await post(ALARM_DOOR, SUBSCRIPTION_CLAIMER_EMAIL)).json()).toMatchObject({ ok: false, sent_now: false });
    expect(await count(events)).toBe(before);
  });
});

describe("the gate alarm, tripped on purpose", () => {
  it("emails the developer once, marked TEST, files nobody a turn and silences no real gate", async () => {
    const cards = () => count("SELECT COUNT(*) AS n FROM work_card");
    const before = await cards();
    const first = await post(ALARM_DOOR, SUBSCRIPTION_CLAIMER_EMAIL);
    expect(await first.json()).toMatchObject({ ok: true, sent_now: true, sent_ever: 1 });
    const second = await post(ALARM_DOOR, SUBSCRIPTION_CLAIMER_EMAIL);
    expect(await second.json()).toMatchObject({ ok: false, sent_now: false, sent_ever: 1 });
    expect(resend).toHaveLength(1);
    expect([resend[0]!.to].flat()).toEqual([...DEVELOPER_ALARM_TO]);
    expect(resend[0]!.subject).toMatch(/^🔴 STUCK — NEEDS YOU: .*TEST: /);
    expect(resend[0]!.text).toContain("nothing is broken");
    expect(await cards()).toBe(before);
    await alarmGateUnreadable(env, "unsubscribe_link", new Error("a real one"));
    expect(resend).toHaveLength(2);
    expect(resend[1]!.subject).not.toContain("TEST");
    expect(await cards()).toBe(before + 1);
  });
});

describe("a chief's draft filed before the AI line existed", () => {
  it("leaves carrying the line, once", async () => {
    const made = await post(`/api/workforce/employees/${WREN}/messages`, owner.email, JSON.stringify({ message: "Email the sponsor contact." }));
    const card = ((await made.json()) as { id: string }).id;
    const to = "early@brand.example";
    const draft = await chiefCorrespondence(env, WREN, card, { op: "prepare", to, subject: "Tuesday", text: "Would Tuesday at 10 work?" }) as { ok: boolean; id: string };
    expect(draft.ok).toBe(true);
    // Make the filed words what a draft from before the line holds.
    const filed = await env.WP_OS_DB.prepare("SELECT e.id, e.payload_json FROM external_effect_request e JOIN chief_correspondence c ON c.effect_id = e.id WHERE c.id = ?1")
      .bind(draft.id).first<{ id: string; payload_json: string }>();
    const payload = JSON.parse(filed!.payload_json) as { text: string };
    const line = aiMemberLine("Wren");
    expect(payload.text).toContain(line);
    payload.text = payload.text.replace(`${line}\n\n`, "");
    expect(payload.text).not.toContain("AI member");
    await env.WP_OS_DB.prepare("UPDATE external_effect_request SET payload_json = ?2 WHERE id = ?1").bind(filed!.id, JSON.stringify(payload)).run();

    for (const partner of [owner.email, other.email]) {
      const token = resend.filter((m) => [m.to].flat().includes(partner)).map((m) => m.text.match(/\/api\/chief-approve\/([^\s]+)/)?.[1]).filter(Boolean).at(-1)!;
      await post(`/api/chief-approve/${token}/decide`, partner, new URLSearchParams({ action: "APPROVE" }).toString(), env, "application/x-www-form-urlencoded");
    }
    const sent = resend.filter((m) => [m.to].flat().includes(to));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text.split(line)).toHaveLength(2);
  });
});
