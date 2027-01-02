/*
 * WORDS A PARTNER APPROVED, OR IS APPROVING, NEVER CHANGE UNDER THAT YES (review of #992, 1 Jan 2027).
 * The plain sample-page words are written again once a model returns. Every yes here is recorded by the app's own
 * approval doors. Fake brands and made-up text only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, setPlanMoney, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import { THREE_PAGE_PDF } from "./helpers/tlcSamplesPdf";
import type { Env } from "../src/worker/env";
import { contentHashes } from "../src/worker/services/learningClub";
import { applyBrandReplyApproval, decideBrandReplyInApp, listReplyQueue, sendReplyApprovals } from "../src/worker/services/tlcBrandReply";
import { buildSamples, renderPlannedSamples, type SamplesWriter } from "../src/worker/services/tlcSamples";
import { handleTlcV2ReplyDecide } from "../src/worker/services/tlcOutreach";
import { fallbackWords } from "../src/shared/tlc/samples";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import { withBrandFooter } from "../src/shared/tlc/brandFooter";
import { seeHeld } from "./helpers/ownerPage";

vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));
vi.mock("../src/worker/services/inboundRead", async (orig) => (await import("./helpers/standInModel")).withStandIn(await orig()));

let t: TestDb;
let env: Env;
let SEQUOIA = "";
const sends: Array<{ via: "resend" | "gmail"; to: string; subject: string; text: string }> = [];
seeHeld((n) => sends.push({ via: "resend", to: n.to, subject: n.subject, text: n.text }));
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const auth = (address: string) => `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=${address.split("@")[1]} header.s=s1; spf=pass smtp.mailfrom=${address}; dmarc=pass header.from=${address.split("@")[1]}`;
const AT = new Date("2026-11-10T15:00:00.000Z");
const TOPIC = "Build Your Own AI Agent";
const NEW = "Wiring the fixture in";
const BUSY = { renderPdf: async () => ({ pdfBase64: null, reason: "fixture browser busy" }) } as never;
const GOOD = { renderPdf: async () => THREE_PAGE_PDF } as never;
const newWords = (brand: string) => ({ ok: true, text: JSON.stringify({ ...fallbackWords(brand, TOPIC), segmentTitle: NEW }) });
const writer: SamplesWriter = async () => newWords("Fixture Co");
const toBrand = () => sends.filter((s) => s.via === "gmail");

interface Seeded { id: string; samplesId: string; plain: string; brand: string }

/** A brand with a plain-word sample page and a draft answer that names its segment. `send` emails it to her. */
async function seed(k: string, opts: { price?: boolean; send?: boolean } = {}): Promise<Seeded> {
  const brand = `${k} Co`;
  await env.WP_OS_DB.prepare(
    "INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, why_fit, stage, drip_step, first_sent_at, last_sent_at, firm_scope, stop_reason) VALUES (?1, 'tlc_2027-03', ?2, ?3, 'https://example.test', 'made up', 'PITCHED', 1, '2026-11-09T15:00:00.000Z', '2026-11-09T15:00:00.000Z', 'west-peek', 'REPLIED')",
  ).bind(`tld_${k}`, brand, `pat@${k.toLowerCase()}.example`).run();
  const deal = (await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal WHERE id = ?1").bind(`tld_${k}`).first<never>())!;
  const ev = (await env.WP_OS_DB.prepare("SELECT * FROM tlc_event WHERE id = 'tlc_2027-03'").first<never>())!;
  const built = await buildSamples(env, deal, ev, {}, { writer: async () => ({ ok: false, text: "" }) });
  if (!built.ok) throw new Error(built.detail);
  const plain = fallbackWords(brand, TOPIC).segmentTitle;
  await env.WP_OS_DB.prepare(
    "INSERT INTO tlc_brand_reply (id, deal_id, brand_message_id, their_subject, their_text, received_at, intent, draft_subject, draft_body, state, firm_scope, samples_id) VALUES (?1, ?2, ?3, ?4, 'Sure, send it.', ?5, 'YES', ?4, ?6, 'DRAFTED', 'west-peek', ?7)",
  ).bind(`tbr_${k}`, `tld_${k}`, `<${k}@brand.example>`, `Re: ${brand} + a small room in New York`, AT.toISOString(), `Hi Sam,\n\nYour segment is "${plain}".${opts.price ? "\nLead partner, $10,000 per event." : ""}`, built.row.id).run();
  if (opts.send !== false) await sendReplyApprovals(env, AT);
  return { id: `tbr_${k}`, samplesId: built.row.id, plain, brand };
}

const row = (s: Seeded) => env.WP_OS_DB.prepare("SELECT state, round, version, inputs_json, draft_body, notice_ref, send_retry_due FROM tlc_brand_reply WHERE id = ?1").bind(s.id).first<{ state: string; round: string | null; version: number | null; inputs_json: string | null; draft_body: string; notice_ref: string | null; send_retry_due: string | null }>();
const page = async (s: Seeded) => (await env.WP_OS_DB.prepare("SELECT input_json FROM tlc_samples WHERE id = ?1").bind(s.samplesId).first<{ input_json: string }>())!.input_json;
const seenOf = async (s: Seeded) => withBrandFooter((await row(s))!.draft_body);
const approve = async (s: Seeded, who: string, samples: never) => decideBrandReplyInApp(env, s.id, who, { decision: "approve", seen: await seenOf(s) }, { now: AT, samples });
const rewrite = (w: SamplesWriter = writer) => renderPlannedSamples(env, "west-peek", { writer: w });

const mailbox = gmailReadStub();

beforeAll(async () => {
  t = await createTestDb();
  const store = new Map<string, Uint8Array>();
  const docs = { put: async (k: string, v: Uint8Array) => { store.set(k, v); }, get: async (k: string) => (store.has(k) ? { text: async () => new TextDecoder().decode(store.get(k)), arrayBuffer: async () => store.get(k)!.buffer } : null) };
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled" } as Partial<Env>), WP_OS_DOCUMENTS: docs as never, RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT } as Env;
  await setPlanMoney(env);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string; text: string };
      sends.push({ via: "resend", to: Array.isArray(b.to) ? b.to.join(",") : b.to, subject: b.subject, text: b.text });
      return new Response(JSON.stringify({ id: `re_${sends.length}` }), { status: 200 });
    }
    if (String(url) === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
    const read = mailbox(String(url));
    if (read) return read;
    if (String(url) === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
      const raw = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString();
      const to = /^To: (.*)$/m.exec(raw.split("\r\n\r\n")[0]!)?.[1] ?? "";
      sends.push({ via: "gmail", to, subject: "", text: raw });
      return new Response(JSON.stringify({ id: `gm_${sends.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${String(url)}`);
  });
  SEQUOIA = (await env.WP_OS_DB.prepare("SELECT email FROM firm_user WHERE id = 'fu_sequoia_taylor'").first<{ email: string }>())!.email;
  await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', ?1, 'A hands-on evening.', 'TOPIC_READY', '[]', ?2)").bind(TOPIC, "e".repeat(32)).run();
  const h = await contentHashes(env);
  await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2), ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(h.pitch, h.playbook).run();
  await env.WP_OS_DB.prepare("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("a yes already given keeps the words", () => {
  it("approved, then the PDF service was busy (FAILED, waiting to go): the page and the draft stay as she approved them", async () => {
    const s = await seed("Held");
    await approve(s, "fu_sequoia_taylor", BUSY);
    const before = { reply: (await row(s))!, page: await page(s) };
    expect(before.reply).toMatchObject({ state: "FAILED", inputs_json: null });
    expect(before.reply.send_retry_due).toBeTruthy();
    await rewrite();
    expect(await page(s)).toBe(before.page);
    expect((await row(s))!).toEqual(before.reply);
  });

  it("she approves while the model is still writing: the write itself sees the yes and changes nothing", async () => {
    const s = await seed("Race");
    const before = await page(s);
    let approved = false;
    await rewrite(async () => {
      if (!approved) { approved = true; await approve(s, "fu_sequoia_taylor", BUSY); }
      return newWords(s.brand);
    });
    expect(approved).toBe(true);
    expect((await row(s))!.state).toBe("FAILED");
    expect(await page(s)).toBe(before);
    expect((await row(s))!.draft_body).toContain(s.plain);
  });

  it("her yes on a priced answer moves it to both partners, with no answers recorded yet: the words stay", async () => {
    const s = await seed("Amber", { price: true });
    await approve(s, "fu_sequoia_taylor", GOOD);
    expect((await row(s))!).toMatchObject({ round: "PARTNERS", inputs_json: null });
    const before = await page(s);
    await rewrite();
    expect(await page(s)).toBe(before);
    expect((await row(s))!.draft_body).toContain(s.plain);
    // And with one partner's yes recorded on the round-2 email.
    await sendReplyApprovals(env, AT);
    expect((await approve(s, "fu_scooter_taylor", GOOD)).ok).toBe(true);
    expect((await row(s))!.inputs_json).toContain("fu_scooter_taylor");
    await rewrite();
    expect(await page(s)).toBe(before);
    expect((await row(s))!.inputs_json).toContain("fu_scooter_taylor");
  });

  it("a recorded answer alone (inputs_json) keeps the words", async () => {
    const s = await seed("Recorded");
    await env.WP_OS_DB.prepare("UPDATE tlc_brand_reply SET inputs_json = ?2 WHERE id = ?1").bind(s.id, JSON.stringify({ fu_sequoia_taylor: { approved: true, note: null } })).run();
    const before = await page(s);
    await rewrite();
    expect(await page(s)).toBe(before);
    expect((await row(s))!.draft_body).toContain(s.plain);
  });
});

describe("no yes yet: the words change, the email says so, and an older yes approves nothing", () => {
  it("v2 names what changed; a late yes to the v1 email sends nothing and brings v2 back; a yes to v2 is taken as her yes", async () => {
    const s = await seed("Late");
    const first = sends.filter((x) => x.via === "resend" && x.subject.includes(`${s.brand} `)).at(-1)!;
    expect(first.subject).toContain("· v1 ·");
    await rewrite();
    const changed = (await row(s))!;
    expect(changed).toMatchObject({ state: "DRAFTED", version: 2, notice_ref: null });
    expect(changed.draft_body).toContain(NEW);
    sends.length = 0;
    await sendReplyApprovals(env, AT);
    const second = sends.find((x) => x.subject.includes(`${s.brand} `) && x.subject.includes("· v2 ·"))!;
    expect(second.text).toContain(`Wrote the sample page words for ${s.brand} again`);
    expect(second.text).toContain(`The segment is now "${NEW}" (it was "${s.plain}").`);
    const yes = (subject: string) => applyBrandReplyApproval(env, { fromHeader: `Partner <${SEQUOIA}>`, authenticationResults: auth(SEQUOIA), subject: `Re: ${subject}`, body: "approved" }, { now: AT, samples: GOOD });
    sends.length = 0;
    const late = await yes(first.subject);
    expect(late.detail).toContain("your approval answered v1, and the draft is v2 now, so nothing was sent");
    expect(toBrand()).toHaveLength(0);
    expect(sends.some((x) => x.subject.includes(`${s.brand} `) && x.subject.includes("· v2 ·"))).toBe(true);
    const again = await yes(second.subject);
    // Taken as her yes: it reaches the send door. That door refuses every sample PDF since the 2027 plan
    // (tlcSendGuard), which is the answer here and not a "you answered v1".
    expect(again.detail).toContain("NOT sent (it attaches the old sample sheet");
    expect((await row(s))!).toMatchObject({ state: "FAILED", version: 2 });
  });

  it("the Drafts Queue: a yes on words that changed while she looked is refused, and a yes without them is told to reload", async () => {
    const s = await seed("Queue");
    const seen = await seenOf(s);
    await rewrite();
    sends.length = 0;
    const out = await decideBrandReplyInApp(env, s.id, "fu_sequoia_taylor", { decision: "approve", seen }, { now: AT, samples: GOOD });
    expect(out).toMatchObject({ ok: false, status: 409 });
    expect(toBrand()).toHaveLength(0);
    const identity = { id: "fu_sequoia_taylor", email: "partner@example.test", fullName: "Partner", status: "ACTIVE", roles: ["MANAGING_PARTNER"], authorityScopes: [] };
    // A screen open since before the words and the version were sent, then one that sends the right version but no words.
    for (const old of [{}, { version: (await row(s))!.version }]) {
      const request = new Request("https://os.test/api", { method: "POST", body: JSON.stringify({ decision: "approve", ...old }), headers: { "content-type": "application/json" } });
      const res = await handleTlcV2ReplyDecide({ env, identity: identity as never, params: { id: s.id }, request } as never);
      expect(res.status).toBe(409);
      expect(await res.text()).toContain("reload, read them and decide again. Nothing was sent.");
    }
    expect((await row(s))!.state).not.toBe("SENT");
    expect(toBrand()).toHaveLength(0);
  });

  it("the Drafts Queue: the sample page changed while she looked, cover words the same: the yes is refused until she reads the new version", async () => {
    const s = await seed("Same");
    const shown = (await listReplyQueue(env)).find((q) => q.id === s.id)!;
    const seen = await seenOf(s);
    const before = await page(s);
    await rewrite(async () => ({ ok: true, text: JSON.stringify({ ...fallbackWords(s.brand, TOPIC), segmentDoes: "every table wires the fixture in" }) }));
    expect(await page(s)).not.toBe(before);
    expect(await seenOf(s)).toBe(seen);
    sends.length = 0;
    const identity = { id: "fu_sequoia_taylor", email: "partner@example.test", fullName: "Partner", status: "ACTIVE", roles: ["MANAGING_PARTNER"], authorityScopes: [] };
    const post = async (body: object) => {
      const request = new Request("https://os.test/api", { method: "POST", body: JSON.stringify({ decision: "approve", seen, ...body }), headers: { "content-type": "application/json" } });
      const res = await handleTlcV2ReplyDecide({ env, identity: identity as never, params: { id: s.id }, request } as never);
      return { status: res.status, text: await res.text() };
    };
    for (const stale of [{ version: shown.version }, {}]) {
      const out = await post(stale);
      expect(out.status).toBe(409);
      expect(out.text).toContain("the words changed while you looked at them");
    }
    expect(toBrand()).toHaveLength(0);
    expect((await post({ version: shown.version + 1 })).text).not.toContain("the words changed");
  });

  it("a write that fails changes neither the page nor the draft, names the brand, and the next brand is still done", async () => {
    const bad = await seed("Broken", { send: false });
    const good = await seed("Sound", { send: false });
    await env.WP_OS_DB.prepare(`CREATE TRIGGER fixture_broken BEFORE UPDATE ON tlc_brand_reply WHEN OLD.id = '${bad.id}' BEGIN SELECT RAISE(ABORT, 'fixture write failed'); END`).run();
    const before = await page(bad);
    const lines = await rewrite();
    await env.WP_OS_DB.prepare("DROP TRIGGER fixture_broken").run();
    expect(lines.join("\n")).toMatch(new RegExp(`${bad.brand}: the sample words could not be written again \\(.*fixture write failed`));
    expect(await page(bad)).toBe(before);
    expect(await page(good)).toContain(NEW);
    expect((await row(good))!.draft_body).toContain(NEW);
  });
});
