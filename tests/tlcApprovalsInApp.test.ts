import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, setPlanMoney, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import type { Env } from "../src/worker/env";
import { contentHashes } from "../src/worker/services/learningClub";
import { decideBrandReplyInApp, listReplyQueue, type ReplyDrafter } from "../src/worker/services/tlcBrandReply";
import { handleTlcV2Overview, handleTlcV2ReplyDecide } from "../src/worker/services/tlcOutreach";
import { THREE_THINGS_OFFER } from "../src/shared/tlc/brandReply";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));
vi.mock("../src/worker/services/inboundRead", async (orig) => (await import("./helpers/standInModel")).withStandIn(await orig()));

/**
 * APPROVALS WORK AGAIN, IN THE PAGE (15 Dec 2026). After the email doors were retired on 14 Dec, Wynn's answers to
 * brands (the priced one-pager and the agreement among them) had no place to be approved. The Drafts Queue lists them,
 * and a partner approves, skips or sends notes there under the email answer's rules: round 1 is Sequoia's alone; a
 * priced draft needs both partners; one claim, so nothing goes twice. Fake brands only.
 */
let t: TestDb;
let env: Env;
const sends: Array<{ via: "resend" | "gmail"; to: string; subject: string }> = [];
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const AT = new Date("2026-12-15T15:00:00.000Z");
const drafter: ReplyDrafter = async (_e, _a, i) => ({ ok: true, body: `Hi,\n\nRedrafted. ${THREE_THINGS_OFFER}`, detail: "ok", changes: (i.notes ?? []).map((n) => ({ who: n.who, note: n.note.slice(0, 40), done: "applied" })) });
const PDF = { renderPdf: async () => ({ pdfBase64: btoa("%PDF-1.4 sheet"), reason: null }) } as never;
const deps = { now: AT, drafter, samples: PDF };
const toBrand = () => sends.filter((s) => s.via === "gmail");
let loseReply = false;
const mailbox = gmailReadStub();
const SEQUOIA = "fu_sequoia_taylor";
const SCOOTER = "fu_scooter_taylor";
const state = async (id: string) => (await env.WP_OS_DB.prepare("SELECT state, round, inputs_json FROM tlc_brand_reply WHERE id = ?1").bind(id).first<{ state: string; round: string | null; inputs_json: string | null }>())!;

async function draft(id: string, brand: string, email: string, body: string, kind: string | null = null): Promise<string> {
  await env.WP_OS_DB.prepare(
    "INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, stage, drip_step, first_sent_at, last_sent_at, firm_scope, stop_reason) VALUES (?1, 'tlc_2027-03', ?2, 'Pat Lee', ?3, 'https://example.test', 'fit', 'PITCHED', 1, '2026-12-01T15:00:00.000Z', '2026-12-01T15:00:00.000Z', 'west-peek', 'REPLIED')",
  ).bind(`tld_${id}`, brand, email).run();
  await env.WP_OS_DB.prepare(
    "INSERT INTO tlc_brand_reply (id, deal_id, brand_message_id, their_subject, their_text, received_at, intent, draft_subject, draft_body, state, firm_scope, kind, attachments_json) VALUES (?1, ?2, ?3, ?4, 'Tell me more.', ?5, 'QUESTION', ?4, ?6, 'DRAFTED', 'west-peek', ?7, '[]')",
  ).bind(`tbr_${id}`, `tld_${id}`, `${id}@brand.example`, `Re: ${brand} + a small room in New York`, AT.toISOString(), body, kind).run();
  return `tbr_${id}`;
}

const identity = (id: string) => ({ id, email: `${id}@example.test`, fullName: id, status: "ACTIVE", roles: ["MANAGING_PARTNER"], authorityScopes: [] });
const ctx = (id: string, body: unknown = null, params: Record<string, string> = {}) => ({
  env,
  identity: identity(id) as never,
  params,
  request: new Request("https://os.test/api", { method: body ? "POST" : "GET", ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) }),
});

beforeAll(async () => {
  t = await createTestDb();
  const store = new Map<string, Uint8Array>();
  const docs = { put: async (k: string, v: Uint8Array) => { store.set(k, v); }, get: async (k: string) => (store.has(k) ? { text: async () => new TextDecoder().decode(store.get(k)), arrayBuffer: async () => store.get(k)!.buffer } : null) };
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled" } as Partial<Env>), WP_OS_DOCUMENTS: docs as never, RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT } as Env;
  await setPlanMoney(env);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string };
      sends.push({ via: "resend", to: Array.isArray(b.to) ? b.to.join(",") : b.to, subject: b.subject });
      return new Response(JSON.stringify({ id: `re_${sends.length}` }), { status: 200 });
    }
    if (String(url) === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
    const read = mailbox(String(url));
    if (read) return read;
    if (String(url) === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
      const raw = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString();
      const to = /^To: (.*)$/m.exec(raw.split("\r\n\r\n")[0]!)?.[1] ?? "";
      sends.push({ via: "gmail", to, subject: /^Subject: (.*)$/m.exec(raw)?.[1] ?? "" });
      // The mail service took it and its answer never came back.
      if (loseReply) { loseReply = false; throw new TypeError("network connection lost"); }
      return new Response(JSON.stringify({ id: `gm_${sends.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${String(url)}`);
  });
  await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', 'Build Your Own AI Agent', 'A hands-on evening.', 'TOPIC_READY', '[]', ?1)").bind("e".repeat(32)).run();
  const h = await contentHashes(env);
  await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2), ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(h.pitch, h.playbook).run();
  await env.WP_OS_DB.prepare("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
});
afterEach(() => { sends.length = 0; });
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("Wynn's answers to brands are listed and decided in the Drafts Queue", () => {
  it("a waiting answer is listed with its exact words, recipient and who must approve", async () => {
    const id = await draft("list", "List Co", "pat@list.example", "Hi Pat,\n\nHappy to share more.");
    const item = (await listReplyQueue(env)).find((r) => r.id === id)!;
    expect(item).toMatchObject({ brand: "List Co", to: "pat@list.example", round: "OWNER", pricing: false, needed: ["Sequoia"] });
    expect(item.body).toContain("Happy to share more.");
  });

  it("round 1 is Sequoia's alone: Scooter's approval is refused and nothing is sent", async () => {
    const id = await draft("him", "Him Co", "pat@him.example", "Hi Pat,\n\nThanks.");
    const out = await decideBrandReplyInApp(env, id, SCOOTER, { decision: "approve" }, deps);
    expect(out).toMatchObject({ ok: false, status: 403 });
    expect(toBrand()).toHaveLength(0);
    expect((await state(id)).state).toBe("DRAFTED");
  });

  it("an answer with no prices: her approval sends it once, and a second press sends nothing", async () => {
    const id = await draft("plain", "Plain Co", "pat@plain.example", "Hi Pat,\n\nThanks for writing back.");
    const first = await decideBrandReplyInApp(env, id, SEQUOIA, { decision: "approve" }, deps);
    expect(first).toMatchObject({ ok: true });
    expect(toBrand()).toHaveLength(1);
    expect(toBrand()[0]!.to).toContain("pat@plain.example");
    expect((await state(id)).state).toBe("SENT");
    const again = await decideBrandReplyInApp(env, id, SEQUOIA, { decision: "approve" }, deps);
    expect(again).toMatchObject({ ok: false, status: 409 });
    expect(toBrand()).toHaveLength(1);
  });

  it("an answer with prices needs both partners: nothing reaches the brand until Scooter approves too", async () => {
    const id = await draft("price", "Price Co", "pat@price.example", "Hi Pat,\n\nLead partner, $10,000 per event.", "PROPOSAL");
    expect((await decideBrandReplyInApp(env, id, SEQUOIA, { decision: "approve" }, deps)).ok).toBe(true);
    expect((await state(id)).round).toBe("PARTNERS");
    expect(toBrand()).toHaveLength(0);
    const item = (await listReplyQueue(env)).find((r) => r.id === id)!;
    expect(item).toMatchObject({ round: "PARTNERS", pricing: true, needed: ["Sequoia", "Scooter"] });
    const hers = await decideBrandReplyInApp(env, id, SEQUOIA, { decision: "approve" }, deps);
    expect(hers).toMatchObject({ ok: true, detail: expect.stringContaining("waiting on Scooter") });
    expect(toBrand()).toHaveLength(0);
    const his = await decideBrandReplyInApp(env, id, SCOOTER, { decision: "approve" }, deps);
    expect(his).toMatchObject({ ok: true, detail: expect.stringContaining("sent from") });
    expect(toBrand()).toHaveLength(1);
  });

  it("a lost reply from the mail service says Send unconfirmed, never NOT sent, and nothing goes again", async () => {
    const id = await draft("lost", "Lost Co", "pat@lost.example", "Hi Pat,\n\nThanks for writing back.");
    loseReply = true;
    const out = await decideBrandReplyInApp(env, id, SEQUOIA, { decision: "approve" }, deps);
    expect(out.detail).toContain("Send unconfirmed: check ");
    expect(out.detail).toContain("Sent mail before sending anything again");
    expect(out.detail).not.toMatch(/not sent/i);
    const row = await env.WP_OS_DB.prepare("SELECT state, held_reason, send_retry_due FROM tlc_brand_reply WHERE id = ?1").bind(id).first<{ state: string; held_reason: string; send_retry_due: string | null }>();
    expect(row).toMatchObject({ state: "FAILED", send_retry_due: null });
    expect(row!.held_reason).toContain("Send unconfirmed");
    expect(await decideBrandReplyInApp(env, id, SEQUOIA, { decision: "approve" }, deps)).toMatchObject({ ok: false, status: 409 });
    expect(toBrand()).toHaveLength(1);
  });

  it("skip sends nothing and takes it off the queue", async () => {
    const id = await draft("skip", "Skip Co", "pat@skip.example", "Hi Pat,\n\nThanks.");
    expect((await decideBrandReplyInApp(env, id, SEQUOIA, { decision: "skip" }, deps)).ok).toBe(true);
    expect((await state(id)).state).toBe("SKIPPED");
    expect((await listReplyQueue(env)).some((r) => r.id === id)).toBe(false);
    expect(toBrand()).toHaveLength(0);
  });

  it("the route is for partners only", async () => {
    const id = await draft("route", "Route Co", "pat@route.example", "Hi Pat,\n\nThanks.");
    const res = await handleTlcV2ReplyDecide(ctx("fu_someone_else", { decision: "approve" }, { id }) as never);
    expect(res.status).toBe(403);
    expect(toBrand()).toHaveLength(0);
  });
});

describe("the page shows the real send gate and the approvals it rests on", () => {
  it("a new club's pitch closes the gate: the overview says so, with the reason, and offers the pitch to approve", async () => {
    await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json) VALUES ('tlc_2027-04', '2027-04', '2027-04-15', 'EVENING', 'Ship a Small Model', 'A practical evening.', 'TOPIC_READY', '[]')").run();
    const res = await handleTlcV2Overview(ctx(SEQUOIA) as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { global_sending_on: boolean; send_gate: { open: boolean; reasons: string[] }; approvals: { pitch: { state: string; hash: string } }; replies: unknown[] };
    expect(body.global_sending_on).toBe(true);
    expect(body.send_gate.open).toBe(false);
    expect(body.send_gate.reasons.join(" ")).toMatch(/pitch/i);
    expect(body.approvals.pitch.state).not.toBe("APPROVED");
    expect(body.approvals.pitch.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(Array.isArray(body.replies)).toBe(true);
  });
});
