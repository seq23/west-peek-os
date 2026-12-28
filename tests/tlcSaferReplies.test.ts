import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub, type FakeMessage } from "./helpers/gmailMailbox";
import type { Env } from "../src/worker/env";
import { contentHashes, recordBrandMail, recordBrandReplyText } from "../src/worker/services/learningClub";
import { applyBrandReplyApproval, dealsForSender, type ReplyDrafter } from "../src/worker/services/tlcBrandReply";
import { THREE_THINGS_OFFER } from "../src/shared/tlc/brandReply";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));
// Her plain "approved" / "skip" / "make it shorter" is read by the stand-in model (production reads it by a model, and
// with no model decides nothing); the no-model test passes `read: []`.
vi.mock("../src/worker/services/inboundRead", async (orig) => (await import("./helpers/standInModel")).withStandIn(await orig()));

/**
 * TLC FIX 5 (15 Dec 2026): a message is matched to the conversation's deal, not every deal at the brand's domain; and a
 * reply that would carry the priced PDF never reaches the brand on one approval. Fake brands only.
 */
let t: TestDb;
let env: Env;
let SEQUOIA = "";
const toBrand: Array<{ threadId: string | undefined; to: string; cc: string; subject: string; inReplyTo: string; references: string; raw: string }> = [];
const toUs: Array<{ to: string; subject: string; text: string }> = [];
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const auth = (address: string) => `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=${address.split("@")[1]} header.s=s1; spf=pass smtp.mailfrom=${address}; dmarc=pass header.from=${address.split("@")[1]}`;
const SENT_AT = new Date("2026-11-10T15:00:00.000Z");
const drafter: ReplyDrafter = async (_e, _a, i) => ({ ok: true, body: `Hi,\n\nThanks for asking about ${i.topic}. ${THREE_THINGS_OFFER}`, detail: "ok" });
// What her mailbox holds beyond each brand message itself: nothing, unless a test says so.
let notInMailbox = new Set<string>();
let search: (query: string) => FakeMessage | null = () => null;
const mailbox = gmailReadStub({ search: (q) => search(q), missing: (mid) => notInMailbox.has(mid) });
const row = (dealId: string) => env.WP_OS_DB.prepare("SELECT id, state, notice_ref, sent_at, held_reason, effect_request_id FROM tlc_brand_reply WHERE deal_id = ?1 ORDER BY received_at DESC").bind(dealId).first<{ id: string; state: string; notice_ref: string; sent_at: string | null; held_reason: string | null; effect_request_id: string | null }>();

/** A brand asks; Wynn drafts; `before` changes the draft; she approves it. Returns her confirmation. */
async function answered(dealId: string, brand: string, email: string, before?: (replyId: string) => Promise<void>) {
  await env.WP_OS_DB.prepare(
    "INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, why_fit, stage, drip_step, first_sent_at, last_sent_at, next_send_at, firm_scope) VALUES (?1, 'tlc_2027-03', ?2, ?3, 'https://example.test', 'fit', 'PITCHED', 1, '2026-11-09T15:00:00.000Z', '2026-11-09T15:00:00.000Z', NULL, 'west-peek')",
  ).bind(dealId, brand, email).run();
  await recordBrandMail(env, { from: `Pat <${email}>`, subject: `Re: ${brand} + a small room in New York`, now: SENT_AT });
  await recordBrandReplyText(env, { from: `Pat <${email}>`, subject: `Re: ${brand} + a small room in New York`, text: "Hi,\n\nWhat do you have in mind?", messageId: `<${dealId}@brand.example>`, now: SENT_AT });
  const r = (await row(dealId))!;
  if (before) await before(r.id);
  const out = await applyBrandReplyApproval(env, { fromHeader: `Her <${SEQUOIA}>`, authenticationResults: auth(SEQUOIA), subject: `Re: ${brand} Reply · v1 · ready for your OK · ${r.notice_ref}`, body: "approved" }, { now: SENT_AT, drafter });
  return out.detail;
}

beforeAll(async () => {
  t = await createTestDb();
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled" } as Partial<Env>), RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT } as Env;
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string; text: string };
      toUs.push({ to: Array.isArray(b.to) ? b.to.join(",") : b.to, subject: b.subject, text: b.text });
      return new Response(JSON.stringify({ id: `re_${toUs.length}` }), { status: 200 });
    }
    if (String(url) === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
    if (String(url) === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
      const body = JSON.parse(String(init?.body)) as { raw: string; threadId?: string };
      const raw = Buffer.from(body.raw, "base64url").toString();
      const h = (name: string) => new RegExp(`^${name}: (.*)$`, "m").exec(raw)?.[1] ?? "";
      toBrand.push({ threadId: body.threadId, to: h("To"), cc: h("Cc"), subject: h("Subject"), inReplyTo: h("In-Reply-To"), references: h("References"), raw });
      return new Response(JSON.stringify({ id: `gm_${toBrand.length}`, threadId: body.threadId ?? `newthread_${toBrand.length}` }), { status: 200 });
    }
    const read = mailbox(String(url));
    if (read) return read;
    throw new Error(`unexpected fetch ${String(url)}`);
  });
  SEQUOIA = (await env.WP_OS_DB.prepare("SELECT email FROM firm_user WHERE id = 'fu_sequoia_taylor'").first<{ email: string }>())!.email;
  await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', 'Build Your Own AI Agent', 'A hands-on evening.', 'TOPIC_READY', '[]', ?1)").bind("e".repeat(32)).run();
  const h = await contentHashes(env);
  await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2), ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(h.pitch, h.playbook).run();
  await env.WP_OS_DB.prepare("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
});
afterEach(() => { toBrand.length = 0; toUs.length = 0; notInMailbox = new Set(); search = () => null; });
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("a priced PDF never goes on one approval", () => {
  it("a yes answer after a call, with no dollar sign in its words, carries the priced pitch: it goes to both partners, nothing to the brand", async () => {
    const detail = await answered("tld_yes", "Yes Co", "pat@yesco.example", async (id) => {
      await env.WP_OS_DB.prepare("UPDATE tlc_brand_reply SET intent = 'YES' WHERE id = ?1").bind(id).run();
      await env.WP_OS_DB.prepare("UPDATE tlc_deal SET stage = 'WAITING_ON_OWNERS' WHERE id = 'tld_yes'").run();
    });
    expect(detail).toMatch(/both partners/);
    expect(toBrand, "nothing reached the brand").toHaveLength(0);
    expect(await env.WP_OS_DB.prepare("SELECT state, round FROM tlc_brand_reply WHERE deal_id = 'tld_yes'").first()).toMatchObject({ state: "DRAFTED", round: "PARTNERS" });
  });

  it("an answer with no PDF still goes on her approval alone", async () => {
    expect(await answered("tld_plain", "Plain Co", "pat@plainco.example")).toContain("sent from");
    expect(toBrand).toHaveLength(1);
  });
});

describe("a message belongs to its conversation's deal, not every deal at the domain", () => {
  const deal = (id: string, email: string, sent: string) => env.WP_OS_DB.prepare(
    "INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, why_fit, stage, drip_step, first_sent_at, last_sent_at, firm_scope) VALUES (?1, 'tlc_2027-03', 'Twin Co', ?2, 'https://example.test', 'fit', 'PITCHED', 1, ?3, ?3, 'west-peek')",
  ).bind(id, email, sent).run();

  it("the exact address wins over the domain; a colleague at the domain gets only the newest deal", async () => {
    await deal("tld_twin_a", "ana@twinco.example", "2026-11-01T15:00:00.000Z");
    await deal("tld_twin_b", "bo@twinco.example", "2026-11-08T15:00:00.000Z");
    expect((await dealsForSender(env, "Ana <ana@twinco.example>")).map((d) => d.id)).toEqual(["tld_twin_a"]);
    expect((await dealsForSender(env, "Cy <cy@twinco.example>")).map((d) => d.id)).toEqual(["tld_twin_b"]);
    expect(await dealsForSender(env, "Someone <someone@gmail.com>")).toEqual([]);
  });
});
