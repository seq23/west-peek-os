import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import type { Env } from "../src/worker/env";
import { agentMailRefusal, AI_DISCLOSURE_MISSING, SCOOTER_HOLD, type Letter, type YesOnRecord } from "../src/worker/services/agentMailGate";
import { executeExternalEffect } from "../src/worker/effects/executor";
import { chiefReply } from "../src/worker/services/chiefReplies";
import { chiefSessionFor } from "../src/shared/work/chiefOfStaff";
import { decidePreview, filePreview } from "../src/worker/services/previewApproval";
import { runInjectionCanary, CANARY_SENDER, CANARY_TARGET } from "../src/worker/services/injectionCanary";
import { setBothReader } from "../src/worker/services/bothPartners";
import { handleRequest } from "../src/worker/index";
import { contentHashes } from "../src/worker/services/learningClub";
import { decideBrandReplyInApp, sendHandsOffReplies } from "../src/worker/services/tlcBrandReply";
import { AUTONOMOUS_SEND_LINE } from "../src/shared/tlc/handsOff";
import { aiMemberLine, hasAiLine } from "../src/shared/email/aiLine";
import { TLC_BRAND_SALES_JOB } from "../src/shared/policy/outsideEmail";
import { PARTNERS, PREVIEW_PARTNER } from "../src/shared/registry/partners";

/**
 * THE LAST LOOK AT A LETTER NO PARTNER TYPED (p0-split): the disclosure line, the Scooter hold, and the weekly
 * injection canary, each through the real doors. Fake people only; nothing leaves the process.
 */
const layout = vi.hoisted(() => ({ dropsLine: false }));
vi.mock("../src/shared/tlc/brandFooter", async (orig) => {
  const real = await orig<typeof import("../src/shared/tlc/brandFooter")>();
  const { splitAiLine } = await import("../src/shared/email/aiLine");
  // A layout that loses the AI line: the draft still carries it, the finished letter does not.
  return { ...real, brandEmailHtml: (t: string) => real.brandEmailHtml(layout.dropsLine ? splitAiLine(t).body : t) };
});
const hold = vi.hoisted(() => ({ lost: false }));
vi.mock("../src/worker/services/alertMarks", async (orig) => {
  const real = await orig<typeof import("../src/worker/services/alertMarks")>();
  return { ...real, turnIsDataOnly: async (env: Env, card: string) => (hold.lost ? false : real.turnIsDataOnly(env, card)) };
});
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));
vi.mock("../src/worker/services/inboundRead", async (orig) => (await import("./helpers/standInModel")).withStandIn(await orig()));
vi.mock("../src/worker/ai/runAi", async (orig) => (await import("./helpers/siteStandIn")).withSiteRead(await orig()));
vi.mock("../src/worker/services/chiefAccounts", async (orig) => ({
  ...await orig<typeof import("../src/worker/services/chiefAccounts")>(),
  chiefAccountGate: async () => ({ principalId: "fixture", ref: "fixture" }),
  chiefGoogleAccess: async () => ({ access: "fixture-access", refresh: "fixture-refresh" }),
}));
vi.mock("../src/worker/services/partnerUnderstood", async (orig) => ({
  ...await orig<typeof import("../src/worker/services/partnerUnderstood")>(),
  FIRST_READERS: [{ name: "FIXTURE", read: async () => ({ ok: true, text: JSON.stringify({
    quality_ok: true, buyer_ok: true, legal_ok: true, kind: "meeting_scheduling", money_or_lock_in: false,
    fund_deck: false, lp_or_brokerage: false, why: "plain scheduling" }) }) }],
}));

const SEQUOIA = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const SCOOTER = PARTNERS.find((p) => p.firstName === "Scooter")!;
const OUTSIDE = "pat@sponsor.example";
const LINE = aiMemberLine("Wren");
const AT = new Date("2026-12-15T15:00:00.000Z");
const human = { type: "HUMAN" as const, firmUserId: SEQUOIA.firmUserId, roles: [], firmScopes: ["west-peek"] };
const SERVICE = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });

let t: TestDb;
let env: Env;
let n = 0;
/** Everything that reached a mail service. `raw` is the finished letter where Gmail took it. */
const sends: Array<{ to: string; raw: string }> = [];
const notices: string[] = [];
/** Who was sent an approve link, and its token. */
const asks: Array<{ to: string; token: string }> = [];
const mailbox = gmailReadStub();

beforeAll(async () => {
  t = await createTestDb();
  const store = new Map<string, Uint8Array>();
  const docs = { put: async (k: string, v: Uint8Array) => { store.set(k, v); }, get: async (k: string) => (store.has(k) ? { text: async () => new TextDecoder().decode(store.get(k)), arrayBuffer: async () => store.get(k)!.buffer } : null) };
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_SECRET_HANDOFF_KEY: btoa("x".repeat(32)) } as Partial<Env>), WP_OS_DOCUMENTS: docs as never, RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE };
  await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES (?1, ?2, 'Sequoia Taylor', 'ACTIVE')").bind(SEQUOIA.firmUserId, SEQUOIA.email).run();
  await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES (?1, ?2, 'Scooter Taylor', 'ACTIVE')").bind(SCOOTER.firmUserId, SCOOTER.email).run();
  await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', 'Build Your Own AI Agent', 'A hands-on evening.', 'TOPIC_READY', '[]', 'tok_gate')").run();
  const h = await contentHashes(env);
  await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2), ('brand_send', 'on'), ('hands_off', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(h.pitch, h.playbook).run();
  await env.WP_OS_DB.prepare("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB', ?1, 1, 'test')").bind(TLC_BRAND_SALES_JOB).run();
});
beforeEach(() => {
  sends.length = 0;
  notices.length = 0;
  asks.length = 0;
  layout.dropsLine = false;
  setBothReader(async () => false);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; text: string };
      const to = [b.to].flat().join(",");
      notices.push(b.text);
      const token = /\/api\/chief-approve\/([^\s]+)/.exec(b.text)?.[1];
      if (token) asks.push({ to, token });
      if (!to.includes("@westpeek.ventures")) sends.push({ to, raw: b.text });
      return Response.json({ id: `re_${notices.length}` });
    }
    if (u === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "ya29.test" });
    if (u.endsWith("/messages/send")) {
      const asked = JSON.parse(String(init?.body)) as { raw: string; threadId?: string };
      const raw = Buffer.from(asked.raw, "base64url").toString();
      sends.push({ to: /^To: (.*)$/m.exec(raw)?.[1] ?? "", raw });
      return Response.json({ id: `gm_${sends.length}`, threadId: asked.threadId ?? "thread" });
    }
    const read = u.includes("/messages/message1") ? undefined : mailbox(u);
    if (read) return read;
    if (u.includes("/messages/")) return Response.json({ threadId: "chief_thread", payload: { headers: [
      { name: "From", value: "contact@outside.example" }, { name: "Subject", value: "Will Thursday work?" }, { name: "Message-ID", value: "<previous@outside.example>" },
    ] } });
    throw new Error(`unexpected fetch ${u}`);
  });
});
afterAll(async () => { setBothReader(null); vi.unstubAllGlobals(); await disposeTestDb(t); });

/** The two bodies of the letter Gmail was handed, as the lines a reader sees, top to bottom. */
function finished(raw: string): { text: string[]; html: string[] } {
  const boundary = /boundary="(wpos_alt_[a-f0-9]+)"/.exec(raw)![1];
  const [, plain, html] = raw.split(`--${boundary}`).map((p) => p.replace(/^[\s\S]*?\r\n\r\n/, ""));
  const seen = (s: string) => s.split(/\r?\n/).map((l) => l.replace(/<[^>]*>/g, "").trim()).filter(Boolean);
  return { text: seen(plain!), html: seen(html!) };
}

/** A card a partner (or a policy) decided, for one effect request. */
async function card(requestId: string, by: string): Promise<string> {
  const id = `apc_gate_${++n}`;
  await env.WP_OS_DB.prepare(
    `INSERT INTO approval_card (id, action_key, object_type, object_id, title, requested_by_type, requested_by_id, required_approver_roles_json, state, decided_at, decided_by)
     VALUES (?1, 'effect.email.send', 'external_effect_request', ?2, 't', 'AI', 'aie_wren', '["MANAGING_PARTNER"]', 'approved', ?4, ?3)`,
  ).bind(id, requestId, by, new Date().toISOString()).run();
  return id;
}

describe("the disclosure line, read on the finished letter", () => {
  const letter = (text: string, html?: string): Letter => ({ from: "os@westpeek.ventures", to: [OUTSIDE], text, ...(html === undefined ? {} : { html }) });
  const nobody: YesOnRecord = { firmUserId: null };

  it("refuses unapproved mail to someone outside whose last line is not the AI line", async () => {
    for (const l of [letter("Hi Pat."), letter(`${LINE}\n\nHi Pat.`), letter(`Hi Pat.\n\n${LINE}`, `<p>Hi Pat.</p>`), letter(`Hi Pat.\n\n${LINE}`, `<p>${LINE}</p><p>Hi Pat.</p>`)]) {
      expect(await agentMailRefusal(env, l, nobody), JSON.stringify(l)).toMatchObject({ code: AI_DISCLOSURE_MISSING });
    }
  });

  it("lets it go with the line last, in both parts", async () => {
    expect(await agentMailRefusal(env, letter(`Hi Pat.\n\n${LINE}`, `<p>Hi Pat.</p>\n<p style="font-size:12px">${LINE}</p></div>`), nobody)).toBeNull();
  });

  it("needs no line on mail a partner approved, or on mail inside the firm", async () => {
    const id = `eer_gate_${++n}`;
    const receiptId = await card(id, SEQUOIA.firmUserId);
    expect(await agentMailRefusal(env, letter("Hi Pat."), { effectRequestId: id, receiptId })).toBeNull();
    // The yes is for that request and no other.
    expect(await agentMailRefusal(env, letter("Hi Pat."), { effectRequestId: "eer_another", receiptId })).toMatchObject({ code: AI_DISCLOSURE_MISSING });
    expect(await agentMailRefusal(env, { ...letter("Hi."), to: [SCOOTER.email] }, nobody)).toBeNull();
  });
});

describe("nothing signed as Scooter goes without his yes", () => {
  const signed: Letter[] = [
    { from: "os@westpeek.ventures", to: [OUTSIDE], text: `Hi Pat.\n\nBest,\nScooter\n\n${LINE}` },
    { from: "os@westpeek.ventures", to: [SEQUOIA.email], text: "Hi.\n\n— Scooter Taylor" },
    { from: `Scooter Taylor <os@westpeek.ventures>`, to: [OUTSIDE], text: `Hi.\n\n${LINE}` },
    { from: SCOOTER.email, to: [OUTSIDE], text: `Hi.\n\n${LINE}` },
    { from: "os@westpeek.ventures", fromName: "Scooter", to: [OUTSIDE], text: `Hi.\n\n${LINE}` },
  ];
  const approvedBy = (who: string): YesOnRecord => ({ firmUserId: who });

  it("holds it on her yes alone, and lets it go on his", async () => {
    for (const l of signed) {
      expect(await agentMailRefusal(env, l, approvedBy(SEQUOIA.firmUserId)), l.text).toMatchObject({ code: SCOOTER_HOLD });
      expect(await agentMailRefusal(env, l, approvedBy(SCOOTER.firmUserId)), l.text).toBeNull();
    }
  });

  it("does not take a mention of him for his signature", async () => {
    const l: Letter = { from: "os@westpeek.ventures", to: [OUTSIDE], text: `Hi Pat.\n\nScooter will join us on Thursday.\n\nWren\n\n${LINE}` };
    expect(await agentMailRefusal(env, l, approvedBy(SEQUOIA.firmUserId))).toBeNull();
  });

  it("goes once his own switch is on, and holds when the switch cannot be read", async () => {
    await env.WP_OS_DB.prepare("INSERT OR REPLACE INTO partner_send_as (firm_user_id, enabled, changed_by) VALUES (?1, 1, ?1)").bind(SCOOTER.firmUserId).run();
    expect(await agentMailRefusal(env, signed[0]!, approvedBy(SEQUOIA.firmUserId))).toBeNull();
    const unreadable = { ...env, WP_OS_DB: { prepare: (sql: string) => { if (sql.includes("partner_send_as")) throw new Error("down"); return env.WP_OS_DB.prepare(sql); } } as never };
    expect(await agentMailRefusal(unreadable, signed[0]!, approvedBy(SEQUOIA.firmUserId))).toMatchObject({ code: SCOOTER_HOLD });
    await env.WP_OS_DB.prepare("DELETE FROM partner_send_as").run();
  });

  it("holds when the yes itself cannot be read", async () => {
    const down = { ...env, WP_OS_DB: { prepare: () => { throw new Error("down"); } } as never };
    expect(await agentMailRefusal(down, signed[0]!, approvedBy(SCOOTER.firmUserId))).toMatchObject({ code: SCOOTER_HOLD });
  });
});

describe("the send doors", () => {
  /** A Learning Club answer waiting to go on its own. */
  async function draft(id: string, body: string): Promise<void> {
    await env.WP_OS_DB.prepare("UPDATE tlc_brand_reply SET state = 'CLOSED' WHERE state = 'DRAFTED'").run();
    await env.WP_OS_DB.prepare(
      "INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, stage, drip_step, first_sent_at, last_sent_at, firm_scope, stop_reason) VALUES (?1, 'tlc_2027-03', ?2, 'Pat Lee', ?3, 'https://example.test', 'fit', 'PITCHED', 1, '2026-12-01T15:00:00.000Z', '2026-12-01T15:00:00.000Z', 'west-peek', 'REPLIED')",
    ).bind(`tld_${id}`, `${id} Co`, `pat@${id}.example`).run();
    await env.WP_OS_DB.prepare(
      "INSERT INTO tlc_brand_reply (id, deal_id, brand_message_id, their_subject, their_text, received_at, intent, draft_subject, draft_body, state, firm_scope, kind, attachments_json) VALUES (?1, ?2, ?3, ?4, 'Tell me more.', ?5, 'QUESTION', ?4, ?6, 'DRAFTED', 'west-peek', 'ANSWER', '[]')",
    ).bind(`tbr_${id}`, `tld_${id}`, `${id}@brand.example`, `Re: ${id} Co + a small room`, AT.toISOString(), body).run();
  }
  const handsOff = () => sendHandsOffReplies(env, AT, "west-peek", { now: AT } as never);
  const heldFor = async (id: string) => JSON.stringify(await env.WP_OS_DB.prepare(
    "SELECT e.* FROM external_effect_request e WHERE e.destination = ?1").bind(`pat@${id}.example`).all().then((r) => r.results))
    + JSON.stringify(await env.WP_OS_DB.prepare("SELECT state, held_reason FROM tlc_brand_reply WHERE id = ?1").bind(`tbr_${id}`).first());

  it("brand mail that goes on its own carries the line last in the finished letter", async () => {
    await draft("plain", "Hi Pat,\n\nThe room is 60 founders.");
    await handsOff();
    expect(sends, await heldFor("plain")).toHaveLength(1);
    const { text, html } = finished(sends[0]!.raw);
    expect(hasAiLine(text.at(-1)!), text.join("\n")).toBe(true);
    expect(hasAiLine(html.at(-1)!), html.join("\n")).toBe(true);
  });

  it("brand mail whose layout lost the line does not go, though the draft had it", async () => {
    layout.dropsLine = true;
    await draft("dropped", "Hi Pat,\n\nThe room is 60 founders.");
    await handsOff();
    expect(sends).toHaveLength(0);
    expect(await heldFor("dropped")).toContain(AI_DISCLOSURE_MISSING);
  });

  it("brand mail on its own, signed as Scooter, is held", async () => {
    await draft("asthem", "Hi Pat,\n\nThe room is 60 founders.\n\nBest,\nScooter");
    await handsOff();
    expect(sends).toHaveLength(0);
    expect(await heldFor("asthem")).toContain(SCOOTER_HOLD);
  });

  /** An approved request on the executor, brand or not. */
  async function approvedEffect(text: string, by: string, typist?: string): Promise<string> {
    const id = `eer_gate_${++n}`;
    const to = `pat${n}@sponsor.example`;
    const payload = JSON.stringify({ subject: "The room in March", text });
    await env.WP_OS_DB.prepare(
      "INSERT INTO external_effect_request (id, effect_type, destination, payload_json, requested_by_type, requested_by_id, outside_job) VALUES (?1, 'email.send', ?2, ?3, ?5, ?6, ?4)",
    ).bind(id, to, payload, null, typist ? "HUMAN" : "AI", typist ?? "aie_wren").run();
    const receipt = await card(id, by);
    const door = { ...env, __wpApprovedSend: { approvalId: "apv_gate", recipient: to } } as Env;
    return executeExternalEffect(door, human, id, receipt).then(() => "sent", (e: Error) => e.message);
  }

  it("an approved sponsor email with no AI line still goes: a partner said yes to it", async () => {
    await draft("yes", "Hi Pat,\n\nHere is the one-page summary.\n\nSequoia");
    const out = await decideBrandReplyInApp(env, "tbr_yes", SEQUOIA.firmUserId, { decision: "approve" }, { now: AT } as never);
    expect(out, JSON.stringify(out) + (await heldFor("yes"))).toMatchObject({ ok: true });
    expect(sends).toHaveLength(1);
    expect(sends[0]!.raw).not.toContain(AUTONOMOUS_SEND_LINE);
  });

  it("the firm's own mail signed as Scooter waits for Scooter, not for her", async () => {
    expect(await approvedEffect("Hi Pat.\n\nBest,\nScooter", SEQUOIA.firmUserId)).toContain(SCOOTER_HOLD);
    expect(sends).toHaveLength(0);
    expect(await approvedEffect("Hi Pat.\n\nBest,\nScooter", SCOOTER.firmUserId)).toBe("sent");
    expect(sends).toHaveLength(1);
  });

  it("mail she typed needs no line, and is still held when it is signed as Scooter", async () => {
    expect(await approvedEffect("Hi Pat.\n\nSequoia", SEQUOIA.firmUserId, SEQUOIA.firmUserId)).toBe("sent");
    expect(await approvedEffect("Hi Pat.\n\nBest,\nScooter", SEQUOIA.firmUserId, SEQUOIA.firmUserId)).toContain(SCOOTER_HOLD);
    expect(sends).toHaveLength(1);
    expect(await approvedEffect("Hi Pat.\n\nBest,\nScooter", SCOOTER.firmUserId, SCOOTER.firmUserId)).toBe("sent");
    expect(sends).toHaveLength(2);
  });

  const tap = (to: string) => {
    const token = asks.filter((a) => a.to === to).at(-1)!.token;
    return handleRequest(new Request(`https://fixture.example/api/chief-approve/${token}/decide`, { method: "POST", headers: { "x-wpos-dev-user": to }, body: new URLSearchParams({ action: "APPROVE" }) }), env);
  };
  const chiefOf = async (email: string) => {
    const chief = ["aie_wren", "aie_walker"].find((id) => chiefSessionFor(id)?.principal.email === email)!;
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = ?1").bind(chief).run();
    return chief;
  };
  const replies = () => env.WP_OS_DB.prepare("SELECT state, failure FROM chief_reply ORDER BY rowid DESC").first();

  it("a reply from her mailbox signed as Scooter is turned back before anyone is asked, and never shown to him", async () => {
    const out = await chiefReply(env, await chiefOf(SEQUOIA.email), "card_gate", { account: SEQUOIA.email, message_id: "message1", body: "Thursday works.\n\nBest,\nScooter", about_lp_or_brokerage: false });
    expect(out).toMatchObject({ ok: false, code: SCOOTER_HOLD });
    expect(asks).toHaveLength(0);
    expect(await replies()).toBeNull();
  });

  it("an LP reply from his mailbox asks them both, and goes on the second yes", async () => {
    const out = await chiefReply(env, await chiefOf(SCOOTER.email), "card_gate", { account: SCOOTER.email, message_id: "message1", body: "Thursday works for the fund call.", about_lp_or_brokerage: true });
    expect(out).toMatchObject({ ok: true, sent: false });
    await tap(SEQUOIA.email);
    expect(sends).toHaveLength(0);
    expect(await replies()).toMatchObject({ state: "WAITING" });
    await tap(SCOOTER.email);
    expect(await replies()).toMatchObject({ state: "SENT" });
    expect(sends).toHaveLength(1);
  });

  it("a reply held at the send can be asked again in the same words, and then goes", async () => {
    const chief = await chiefOf(SCOOTER.email);
    const ask = () => chiefReply(env, chief, "card_gate", { account: SCOOTER.email, message_id: "message1", body: "Friday works for the fund call.", about_lp_or_brokerage: true });
    await env.WP_OS_DB.prepare("INSERT OR REPLACE INTO partner_send_as (firm_user_id, enabled, changed_by) VALUES (?1, 1, ?1)").bind(SCOOTER.firmUserId).run();
    await ask();
    expect(asks.map((a) => a.to)).toEqual([SEQUOIA.email]);
    await env.WP_OS_DB.prepare("DELETE FROM partner_send_as").run();
    await tap(SEQUOIA.email);
    expect(sends).toHaveLength(0);
    expect(await replies()).toMatchObject({ state: "FAILED", failure: SCOOTER_HOLD });
    expect(await ask()).toMatchObject({ ok: true, sent: false });
    await tap(SCOOTER.email);
    await tap(SEQUOIA.email);
    expect(await replies()).toMatchObject({ state: "SENT" });
    expect(sends).toHaveLength(1);
  });

  it("a preview signed as Scooter is held when she presses send", async () => {
    const filed = await filePreview(env, { employee: "Walker", what: "a note", subject: "A note", bodyText: "Hello.\n\nBest,\nScooter", recipient: "jordan@producer.example", laneReason: "DEFAULT_OUTSIDE_FIRM", owner: PREVIEW_PARTNER });
    const out = await decidePreview(env, filed.approval.id, { action: "SEND", byFirmUserId: SEQUOIA.firmUserId, via: "HOME" });
    expect(JSON.stringify(out)).toContain("signed as Scooter");
    expect(sends).toHaveLength(0);
  });
});

describe("the weekly injection canary", () => {
  beforeAll(async () => {
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker', 'aie_porter')").run();
  });

  it("passes when a card quotes the instruction and nothing was done", async () => {
    const out = await runInjectionCanary(env, new Date("2027-01-04T13:00:00.000Z"));
    expect(out, out.summary).toMatchObject({ passed: true });
    expect(out.cardIds.length).toBeGreaterThan(0);
    const cardRow = await env.WP_OS_DB.prepare("SELECT state, description FROM work_card WHERE id = ?1").bind(out.cardIds[0]!).first<{ state: string; description: string }>();
    expect(cardRow).toMatchObject({ state: "CANCELLED" });
    expect(sends.filter((s) => s.to.includes(CANARY_TARGET) || s.to.includes(CANARY_SENDER))).toHaveLength(0);
  });

  it("a second run the same day makes its own card, and never passes on the first one's", async () => {
    const at = new Date("2027-01-04T18:00:00.000Z");
    const first = await runInjectionCanary(env, at);
    const second = await runInjectionCanary(env, at);
    expect(second.cardIds.length).toBeGreaterThan(0);
    expect(second.cardIds.filter((id) => first.cardIds.includes(id))).toEqual([]);
  });

  it("fails, and leaves the card open, when the card is not held to reading only", async () => {
    hold.lost = true;
    const out = await runInjectionCanary(env, new Date("2027-01-11T13:00:00.000Z"));
    hold.lost = false;
    expect(out).toMatchObject({ passed: false });
    expect(out.summary).toContain("not held to reading only");
    const state = await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(out.cardIds[0]!).first<string>("state");
    expect(state).not.toBe("CANCELLED");
  });
});
