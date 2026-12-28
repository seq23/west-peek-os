import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import type { Env } from "../src/worker/env";
import { contentHashes } from "../src/worker/services/learningClub";
import { sendHandsOffReplies } from "../src/worker/services/tlcBrandReply";
import { approveByHandsOff, handsOffCovers } from "../src/worker/services/tlcHandsOff";
import { verifyAuthorizationReceipt } from "../src/worker/services/authorize";
import { AUTONOMOUS_SEND_LINE, HANDS_OFF_SETTING, TLC_HANDS_OFF_POLICY, mentionsMoneyOrCommitment, replyWaitsForHer } from "../src/shared/tlc/handsOff";
import { SPAM_PAUSE_SETTING } from "../src/shared/tlc/learningClub";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));
vi.mock("../src/worker/services/inboundRead", async (orig) => (await import("./helpers/standInModel")).withStandIn(await orig()));

/**
 * HANDS OFF UNTIL MONEY OR BOOKING (owner, 15 Dec 2026: "it needs to run 99.99% hands off until the end when its time
 * to send a one pager asking for money and /or when its time to book things"). With the partners' switch on, Wynn's
 * plain emails go on their own; anything with a price, a file or a time waits for her. Off by default. Fake brands only.
 */
let t: TestDb;
let env: Env;
const sends: Array<{ via: "resend" | "gmail"; to: string; subject: string; raw?: string }> = [];
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const AT = new Date("2026-12-15T15:00:00.000Z");
const mailbox = gmailReadStub();
const toBrand = () => sends.filter((s) => s.via === "gmail");
const set = (key: string, value: string) => env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value).run();
const unset = (key: string) => env.WP_OS_DB.prepare("DELETE FROM tlc_setting WHERE key = ?1").bind(key).run();
const replyState = async (id: string) => (await env.WP_OS_DB.prepare("SELECT state, held_reason, approval_card_id FROM tlc_brand_reply WHERE id = ?1").bind(id).first<{ state: string; held_reason: string | null; approval_card_id: string | null }>())!;

async function draft(id: string, body: string, o: { kind?: string | null; intent?: string; attachments?: string; offered?: string | null } = {}): Promise<string> {
  await env.WP_OS_DB.prepare(
    "INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, stage, drip_step, first_sent_at, last_sent_at, firm_scope, stop_reason) VALUES (?1, 'tlc_2027-03', ?2, 'Pat Lee', ?3, 'https://example.test', 'fit', 'PITCHED', 1, '2026-12-01T15:00:00.000Z', '2026-12-01T15:00:00.000Z', 'west-peek', 'REPLIED')",
  ).bind(`tld_${id}`, `${id} Co`, `pat@${id}.example`).run();
  await env.WP_OS_DB.prepare(
    "INSERT INTO tlc_brand_reply (id, deal_id, brand_message_id, their_subject, their_text, received_at, intent, draft_subject, draft_body, state, firm_scope, kind, attachments_json, offered_slots_json) VALUES (?1, ?2, ?3, ?4, 'Tell me more.', ?5, ?6, ?4, ?7, 'DRAFTED', 'west-peek', ?8, ?9, ?10)",
  ).bind(`tbr_${id}`, `tld_${id}`, `${id}@brand.example`, `Re: ${id} Co + a small room in New York`, AT.toISOString(), o.intent ?? "QUESTION", body, o.kind === undefined ? "ANSWER" : o.kind, o.attachments ?? "[]", o.offered ?? null).run();
  return `tbr_${id}`;
}

beforeAll(async () => {
  t = await createTestDb();
  const store = new Map<string, Uint8Array>();
  const docs = { put: async (k: string, v: Uint8Array) => { store.set(k, v); }, get: async (k: string) => (store.has(k) ? { text: async () => new TextDecoder().decode(store.get(k)), arrayBuffer: async () => store.get(k)!.buffer } : null) };
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled" } as Partial<Env>), WP_OS_DOCUMENTS: docs as never, RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT } as Env;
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
      sends.push({ via: "gmail", to, subject: /^Subject: (.*)$/m.exec(raw)?.[1] ?? "", raw });
      return new Response(JSON.stringify({ id: `gm_${sends.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${String(url)}`);
  });
  await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', 'sequoia@westpeek.ventures', 'Sequoia Taylor', 'ACTIVE')").run();
  await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', 'Build Your Own AI Agent', 'A hands-on evening.', 'TOPIC_READY', '[]', ?1)").bind("e".repeat(32)).run();
  const h = await contentHashes(env);
  await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2), ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(h.pitch, h.playbook).run();
  await env.WP_OS_DB.prepare("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
});
// Each test starts clean: its drafts and any pause are its own.
afterEach(async () => {
  sends.length = 0;
  await unset(HANDS_OFF_SETTING);
  await unset(SPAM_PAUSE_SETTING);
  await set("brand_send", "on");
  await env.WP_OS_DB.prepare("UPDATE tlc_brand_reply SET state = 'CLOSED' WHERE state = 'DRAFTED'").run();
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("which answers may go on their own", () => {
  it("only a plain answer to a question, with no price, file, samples or time", () => {
    const plain = { kind: null, intent: "QUESTION", draft_body: "Hi Pat,\n\nThe room is 60 founders and operators. Happy to share past speakers." };
    expect(replyWaitsForHer(plain)).toBeNull();
    expect(replyWaitsForHer({ ...plain, kind: "REPLY" })).toBeNull();
    // the kind the reply pipeline writes for a plain answer (tlcBrandReply processOne): it must qualify
    expect(replyWaitsForHer({ ...plain, kind: "ANSWER" })).toBeNull();
    expect(replyWaitsForHer({ ...plain, kind: "CALL" })).not.toBeNull();
    expect(replyWaitsForHer({ ...plain, kind: "SAMPLES" })).not.toBeNull();
    expect(replyWaitsForHer({ ...plain, kind: "PROPOSAL" })).toMatch(/proposal/);
    expect(replyWaitsForHer({ ...plain, kind: "CONFIRM" })).toMatch(/confirmation/);
    expect(replyWaitsForHer({ ...plain, kind: "PILOT_INVITE" })).not.toBeNull();
    expect(replyWaitsForHer({ ...plain, kind: "SAMPLE_EVENT" })).not.toBeNull();
    expect(replyWaitsForHer({ ...plain, intent: "YES" })).toMatch(/yes/);
    expect(replyWaitsForHer({ ...plain, intent: "CALL" })).toMatch(/call/);
    expect(replyWaitsForHer({ ...plain, round: "PARTNERS" })).toMatch(/both partners/);
    expect(replyWaitsForHer({ ...plain, samples_id: "tsm_1" })).toMatch(/sample/);
    expect(replyWaitsForHer({ ...plain, agreed_slot: "2027-01-05T16:00:00.000Z" })).toMatch(/books/);
    expect(replyWaitsForHer({ ...plain, offered_slots_json: '["2027-01-05T16:00:00.000Z"]' })).toMatch(/books/);
    expect(replyWaitsForHer({ ...plain, offered_slots_json: "[]" })).toBeNull();
    expect(replyWaitsForHer({ ...plain, attachments_json: '[{"name":"sheet.pdf"}]' })).toMatch(/file/);
    expect(replyWaitsForHer({ ...plain, draft_body: "Lead partner is $10,000." })).toMatch(/money/);
  });

  it("the free samples and times offered for a call are the only other answers that go on their own (16 Dec 2026)", () => {
    const samples = { kind: "SAMPLES", intent: "YES", samples_id: "tsm_1", samples_free: 1, draft_body: "Here are the three sample pages." };
    expect(replyWaitsForHer(samples)).toBeNull();
    expect(replyWaitsForHer({ ...samples, samples_free: 0 })).toMatch(/price/);
    expect(replyWaitsForHer({ ...samples, samples_free: null })).not.toBeNull();
    expect(replyWaitsForHer({ ...samples, samples_id: null })).not.toBeNull();
    expect(replyWaitsForHer({ ...samples, intent: "QUESTION" })).not.toBeNull();
    expect(replyWaitsForHer({ ...samples, round: "PARTNERS" })).toMatch(/both partners/);
    expect(replyWaitsForHer({ ...samples, agreed_slot: "2027-01-05T16:00:00.000Z" })).toMatch(/books/);
    expect(replyWaitsForHer({ ...samples, offered_slots_json: '["2027-01-05T16:00:00.000Z"]' })).toMatch(/books/);
    expect(replyWaitsForHer({ ...samples, draft_body: "Lead partner is $10,000." })).toMatch(/money/);
    expect(replyWaitsForHer({ ...samples, draft_subject: "Our pricing" })).toMatch(/money/);
    const call = { kind: "CALL", intent: "CALL", offered_slots_json: '["2027-01-05T16:00:00.000Z"]', draft_body: "Do any of these times work?" };
    expect(replyWaitsForHer(call)).toBeNull();
    expect(replyWaitsForHer({ ...call, offered_slots_json: "[]" })).toMatch(/call/);
    expect(replyWaitsForHer({ ...call, intent: "YES" })).toMatch(/call/);
    expect(replyWaitsForHer({ ...call, agreed_slot: "2027-01-05T16:00:00.000Z" })).toMatch(/books/);
    expect(replyWaitsForHer({ ...call, samples_id: "tsm_1" })).toMatch(/sample/);
    expect(replyWaitsForHer({ ...call, attachments_json: '[{"name":"a.pdf"}]' })).toMatch(/file/);
    expect(replyWaitsForHer({ ...call, draft_body: "Lead partner is $10,000." })).toMatch(/money/);
    expect(replyWaitsForHer({ ...call, round: "PARTNERS" })).toMatch(/both partners/);
    // Everything that asks for money or says yes still waits.
    for (const kind of ["PROPOSAL", "CONFIRM", "PILOT_INVITE", "SAMPLE_EVENT"]) expect(replyWaitsForHer({ ...samples, kind }), kind).not.toBeNull();
  });

  it("money and commitment words keep it with her", () => {
    for (const w of ["$5k", "$ 2,500", "10k", "5000 USD", "our pricing", "the invoice", "a deposit", "sign the agreement", "the contract", "what it costs", "a fee", "your budget"]) expect(mentionsMoneyOrCommitment(`About ${w}.`), w).toBe(true);
    for (const w of ["Thanks for writing back.", "The room is 60 people.", "Happy to share last month's speakers."]) expect(mentionsMoneyOrCommitment(w), w).toBe(false);
  });
});

describe("plain answers go on their own only while the partners' switch is on", () => {
  it("off by default: nothing goes, and the answer waits for her", async () => {
    const id = await draft("idle", "Hi Pat,\n\nThanks for writing back. The room is 60 founders.");
    expect(await sendHandsOffReplies(env, AT, "west-peek", { now: AT } as never)).toBe("");
    expect(toBrand()).toHaveLength(0);
    expect((await replyState(id)).state).toBe("DRAFTED");
  });

  it("on: a plain answer goes once, from her mailbox on the thread, decided by the policy; a priced one, a file and a time wait", async () => {
    await set(HANDS_OFF_SETTING, "on");
    const plain = await draft("plain", "Hi Pat,\n\nThanks for writing back. The room is 60 founders and operators.");
    const priced = await draft("priced", "Hi Pat,\n\nLead partner is $10,000 per evening.");
    const file = await draft("file", "Hi Pat,\n\nHere it is.", { attachments: '[{"name":"sheet.pdf","key":"x"}]' });
    const time = await draft("time", "Hi Pat,\n\nDoes Tuesday work?", { intent: "CALL", offered: '["2027-01-05T16:00:00.000Z"]' });
    const out = await sendHandsOffReplies(env, AT, "west-peek", { now: AT } as never);
    expect(out).toMatch(/1 answer\(s\) sent on their own/);
    expect(toBrand()).toHaveLength(1);
    expect(toBrand()[0]!.to).toContain("pat@plain.example");
    expect(toBrand()[0]!.raw).toContain(AUTONOMOUS_SEND_LINE);
    const r = await replyState(plain);
    expect(r.state).toBe("SENT");
    expect(await env.WP_OS_DB.prepare("SELECT decided_by FROM approval_card WHERE id = ?1").bind(r.approval_card_id).first()).toEqual({ decided_by: TLC_HANDS_OFF_POLICY });
    for (const id of [priced, file, time]) expect((await replyState(id)).state, id).toBe("DRAFTED");
    // A second pass sends nothing again.
    await sendHandsOffReplies(env, AT, "west-peek", { now: AT } as never);
    expect(toBrand()).toHaveLength(1);
  });

  it("the switch off, or a spam pause, stops it", async () => {
    await set(HANDS_OFF_SETTING, "on");
    const id = await draft("paused", "Hi Pat,\n\nThanks for writing back.");
    await set("brand_send", "off");
    expect(await sendHandsOffReplies(env, AT, "west-peek", { now: AT } as never)).toBe("");
    await set("brand_send", "on");
    await set(SPAM_PAUSE_SETTING, JSON.stringify({ at: AT.toISOString() }));
    expect(await sendHandsOffReplies(env, AT, "west-peek", { now: AT } as never)).toBe("");
    await unset(SPAM_PAUSE_SETTING);
    expect(toBrand()).toHaveLength(0);
    expect((await replyState(id)).state).toBe("DRAFTED");
  });

  it("once the 2027 words are loaded, nothing replies on its own, even with the switch on and the gate open", async () => {
    await set(HANDS_OFF_SETTING, "on");
    const id = await draft("newplan", "Hi Pat,\n\nThanks for writing back. The room is 60 founders and operators.");
    await env.WP_OS_DB.prepare("INSERT INTO tlc_words (deal_id, slot, subject, body) VALUES ('tld_newplan', 'E1', 'A made-up subject', 'A made-up body.')").run();
    try {
      expect(await sendHandsOffReplies(env, AT, "west-peek", { now: AT } as never)).toBe("");
      expect(toBrand()).toHaveLength(0);
      expect((await replyState(id)).state).toBe("DRAFTED");
    } finally {
      await env.WP_OS_DB.prepare("DELETE FROM tlc_words").run();
    }
  });
});

describe("the authorizer re-checks every hands-off decision when the email would go", () => {
  async function filed(id: string, payload: Record<string, unknown>, link: (requestId: string) => Promise<unknown>): Promise<string> {
    const requestId = `eer_${id}`;
    await env.WP_OS_DB.prepare("INSERT INTO external_effect_request (id,effect_type,destination,payload_json,requested_by_type,requested_by_id,outside_job) VALUES (?1,'email.send','pat@x.example',?2,'AI','aie_wynn','tlc_brand_sales')").bind(requestId, JSON.stringify(payload)).run();
    await env.WP_OS_DB.prepare("INSERT INTO approval_card (id, action_key, object_type, object_id, title, payload_json, requested_by_type, requested_by_id, required_approver_roles_json, state) VALUES (?1,'effect.email.send','external_effect_request',?2,'x','{}','AI','aie_wynn','[\"MANAGING_PARTNER\"]','pending_review')").bind(`apc_${id}`, requestId).run();
    await approveByHandsOff(env, `apc_${id}`, "west-peek");
    await link(requestId);
    return requestId;
  }
  const verify = (id: string, requestId: string) => verifyAuthorizationReceipt(env, `apc_${id}`, "effect.email.send", { objectType: "external_effect_request", objectId: requestId });

  it("an answer: taken while the mode and the switch are on, refused once either is off", async () => {
    await draft("onoff", "Hi Pat,\n\nThanks.");
    const requestId = await filed("onoff", { subject: "Re: x", text: "Thanks for writing back." }, (rq) => env.WP_OS_DB.prepare("UPDATE tlc_brand_reply SET effect_request_id = ?1 WHERE id = 'tbr_onoff'").bind(rq).run());
    expect(await verify("onoff", requestId)).toMatchObject({ ok: false, reason: expect.stringContaining("hands_off_mode_off") });
    await set(HANDS_OFF_SETTING, "on");
    expect(await verify("onoff", requestId)).toMatchObject({ ok: true });
    await set("brand_send", "off");
    expect(await verify("onoff", requestId)).toMatchObject({ ok: false, reason: expect.stringContaining("brand_send_off") });
    await set("brand_send", "on");
  });

  it("a drip email is never the policy's: a first email and a follow-up are refused with everything on (24 Dec 2026)", async () => {
    await set(HANDS_OFF_SETTING, "on");
    for (const [step, why] of [[0, "a_first_email_waits_for_the_owner"], [1, "a_follow_up_waits_for_a_partner"], [3, "a_follow_up_waits_for_a_partner"]] as const) {
      const id = `drip${step}`;
      await draft(id, "unused");
      const requestId = await filed(id, { subject: "x", text: "y" }, (rq) => env.WP_OS_DB.prepare("INSERT INTO tlc_drip_message (id, deal_id, step, subject, body, state, effect_request_id, approval_card_id) VALUES (?1, ?2, ?3, 'x', 'y', 'AWAITING_APPROVAL', ?4, ?5)").bind(`tdm_${id}`, `tld_${id}`, step, rq, `apc_${id}`).run());
      expect(await handsOffCovers(env, requestId)).toEqual({ ok: false, reason: why });
      expect(await verify(id, requestId)).toMatchObject({ ok: false, reason: expect.stringContaining(why) });
    }
  });

  it("an answer: refused when it carries a file or names money, even if its row looks plain", async () => {
    await set(HANDS_OFF_SETTING, "on");
    await draft("withfile", "Hi Pat,\n\nThanks.");
    const withFile = await filed("withfile", { subject: "Re: x", text: "Thanks.", attachments: [{ filename: "a.pdf" }] }, (rq) => env.WP_OS_DB.prepare("UPDATE tlc_brand_reply SET effect_request_id = ?1 WHERE id = 'tbr_withfile'").bind(rq).run());
    expect(await verify("withfile", withFile)).toMatchObject({ ok: false, reason: expect.stringContaining("file") });
    await draft("money", "Hi Pat,\n\nThanks.");
    const money = await filed("money", { subject: "Re: x", text: "Lead is $10,000." }, (rq) => env.WP_OS_DB.prepare("UPDATE tlc_brand_reply SET effect_request_id = ?1 WHERE id = 'tbr_money'").bind(rq).run());
    expect(await verify("money", money)).toMatchObject({ ok: false, reason: expect.stringContaining("money") });
    await draft("fine", "Hi Pat,\n\nThanks.");
    const fine = await filed("fine", { subject: "Re: x", text: "Thanks for writing back." }, (rq) => env.WP_OS_DB.prepare("UPDATE tlc_brand_reply SET effect_request_id = ?1 WHERE id = 'tbr_fine'").bind(rq).run());
    expect(await verify("fine", fine)).toMatchObject({ ok: true });
  });

  it("free samples go with their own 3-page PDF only; another file, a priced or unready samples record, or a booked time is refused (16 Dec 2026)", async () => {
    await set(HANDS_OFF_SETTING, "on");
    const samplesReply = async (id: string, samples: { state: string; prices?: string; pdf?: string | null }, files: unknown[], text = "Here are the three sample pages.") => {
      await draft(id, text, { kind: "SAMPLES", intent: "YES" });
      await env.WP_OS_DB.prepare("INSERT INTO tlc_samples (id, deal_id, input_json, state, pdf_name, approved_prices_json) VALUES (?1, ?2, '{}', ?3, ?4, ?5)").bind(`tsm_${id}`, `tld_${id}`, samples.state, samples.pdf === undefined ? "The Learning Club - Samples.pdf" : samples.pdf, samples.prices ?? "[]").run();
      return filed(id, { subject: "Re: x", text, attachments: files }, (rq) => env.WP_OS_DB.prepare("UPDATE tlc_brand_reply SET effect_request_id = ?1, samples_id = ?2 WHERE id = ?3").bind(rq, `tsm_${id}`, `tbr_${id}`).run());
    };
    const pdf = { filename: "The Learning Club - Samples.pdf", contentType: "application/pdf" };
    expect(await verify("sfree", await samplesReply("sfree", { state: "READY" }, [pdf]))).toMatchObject({ ok: true });
    expect(await verify("sother", await samplesReply("sother", { state: "READY" }, [{ ...pdf, filename: "Partner levels.pdf" }]))).toMatchObject({ ok: false, reason: expect.stringContaining("file") });
    expect(await verify("stwo", await samplesReply("stwo", { state: "READY" }, [pdf, pdf]))).toMatchObject({ ok: false, reason: expect.stringContaining("file") });
    expect(await verify("snone", await samplesReply("snone", { state: "READY" }, []))).toMatchObject({ ok: false, reason: expect.stringContaining("samples PDF") });
    expect(await verify("spriced", await samplesReply("spriced", { state: "READY", prices: '["$5,000"]' }, [pdf]))).toMatchObject({ ok: false, reason: expect.stringContaining("price") });
    expect(await verify("splanned", await samplesReply("splanned", { state: "PLANNED" }, [pdf]))).toMatchObject({ ok: false, reason: expect.stringContaining("not ready") });
    expect(await verify("smoney", await samplesReply("smoney", { state: "READY" }, [pdf], "Here they are. Lead partner is $10,000."))).toMatchObject({ ok: false, reason: expect.stringContaining("money") });
    // Off, it is hers again.
    await unset(HANDS_OFF_SETTING);
    expect(await verify("sfree", "eer_sfree")).toMatchObject({ ok: false, reason: expect.stringContaining("hands_off_mode_off") });
  });

  it("times offered for a call go on their own; an agreed time, a file or money words do not (16 Dec 2026)", async () => {
    await set(HANDS_OFF_SETTING, "on");
    const callReply = async (id: string, extra: string | null, files: unknown[] = [], text = "Happy to talk. Do any of these times work?") => {
      await draft(id, text, { kind: "CALL", intent: "CALL", offered: '["2027-01-05T16:00:00.000Z","2027-01-06T16:00:00.000Z"]' });
      if (extra) await env.WP_OS_DB.prepare(`UPDATE tlc_brand_reply SET ${extra} WHERE id = ?1`).bind(`tbr_${id}`).run();
      return filed(id, { subject: "Re: x", text, attachments: files }, (rq) => env.WP_OS_DB.prepare("UPDATE tlc_brand_reply SET effect_request_id = ?1 WHERE id = ?2").bind(rq, `tbr_${id}`).run());
    };
    expect(await verify("coffer", await callReply("coffer", null))).toMatchObject({ ok: true });
    expect(await verify("cagreed", await callReply("cagreed", "agreed_slot = '2027-01-05T16:00:00.000Z'"))).toMatchObject({ ok: false, reason: expect.stringContaining("books") });
    expect(await verify("cfile", await callReply("cfile", null, [{ filename: "a.pdf", contentType: "application/pdf" }]))).toMatchObject({ ok: false, reason: expect.stringContaining("file") });
    expect(await verify("cmoney", await callReply("cmoney", null, [], "Happy to talk pricing: Lead is $10,000."))).toMatchObject({ ok: false, reason: expect.stringContaining("money") });
    expect(await verify("cnoslots", await callReply("cnoslots", "offered_slots_json = '[]'"))).toMatchObject({ ok: false, reason: expect.stringContaining("call") });
  });

  it("anything that is neither a drip email nor an answer is refused", async () => {
    await set(HANDS_OFF_SETTING, "on");
    const loose = await filed("loose", { subject: "x", text: "y" }, async () => undefined);
    expect(await verify("loose", loose)).toMatchObject({ ok: false, reason: expect.stringContaining("not_a_drip_email_or_answer") });
    expect(await handsOffCovers(env, "eer_nothing")).toMatchObject({ ok: false });
  });
});
