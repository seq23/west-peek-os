import { pauseForSpamComplaint } from "../src/worker/services/tlcSpamPause";
import { planRefusal } from "../src/worker/services/tlcWords";
import { DRIP_DEPS } from "./helpers/tlcSamplesPdf";
import { contactsAreChecked } from "./helpers/namedContacts";
import { inboundRead } from "./helpers/aiShapes";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import type { Env } from "../src/worker/env";
import { contentHashes, DRIP_PAST_DAY_14, SEAT_TAKEN_NO_FOLLOW_UP, openBrandBatchCard, recordBrandMail, runDrip } from "../src/worker/services/learningClub";
import { listDraftsQueue } from "../src/worker/services/tlcOutreach";
import { applyTlcDraftReply, sendDraftNotice } from "../src/worker/services/tlcDraftNotice";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import { decideApproval } from "../src/worker/services/approvals";
import { actorForFirmUser } from "../src/worker/services/authorize";
import { approveByHandsOff, handsOffCovers } from "../src/worker/services/tlcHandsOff";
import { recordBounce } from "../src/worker/services/tlcVolume";
import { HANDS_OFF_SETTING } from "../src/shared/tlc/handsOff";
import { BRAND_MAILING_ADDRESS } from "../src/shared/tlc/brandFooter";
import { WHY_FOLLOW_UP_WAITS, WHY_OLD_PLAN } from "../src/worker/services/tlcWords";
import { FOLLOW_UPS_WAIT } from "../src/shared/tlc/approvalEmail";
import { SPAM_PAUSE_SETTING } from "../src/shared/tlc/learningClub";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
const floor = vi.hoisted(() => ({ at: "2020-01-01T00:00:00.000Z" }));
vi.mock("../src/shared/tlc/sendFloor", () => ({ get BRAND_SEND_FLOOR() { return floor.at; } }));

/**
 * THE 2027 SPONSOR PLAN (owner, 24 Dec 2026). Made-up brands and made-up words only: the real words are private and
 * live in the database. Her approval of email 1 approves email 1 only: every follow-up is held, waiting for Wren. Only
 * she can give the yes; changed words go to nobody until she approves them; and every other safety switch still holds
 * the email.
 */

let t: TestDb;
let env: Env;
let bounceAnswer = "valid";
const sends: Array<{ to: string; subject: string; text: string }> = [];
const SHE = "fu_sequoia_taylor";
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const START = "2027-01-05T15:00:00.000Z";
const day = (n: number, plusMinutes = 1) => new Date(Date.parse(START) + n * 86_400_000 + plusMinutes * 60_000);
const to = (brand: string) => sends.filter((s) => s.to.includes(`${brand.toLowerCase()}.example`));
const footered = (text: string) => `${text}\n\n${BRAND_MAILING_ADDRESS}`;
const BODY = (brand: string, n: number) => `Hello Pat,\n\nMade-up note ${n} for ${brand}.`;
const sql = (q: string, ...args: unknown[]) => env.WP_OS_DB.prepare(q).bind(...args);
const set = (key: string, value: string) => sql("INSERT INTO tlc_setting (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value).run();
let passedAt = day(0);
const pass = async (n: number) => { await runDrip(env, day(n), "west-peek", DRIP_DEPS); await runDrip(env, day(n, 3), "west-peek", DRIP_DEPS); passedAt = day(n, 3); };

async function brandOnPlan(brand: string, plan = true): Promise<string> {
  const id = `tld_${brand}`;
  await sql("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, stage, drip_step, next_send_at, firm_scope) VALUES (?1, 'tlc_2027-03', ?2, 'Pat Example', ?3, 'https://x.example', 'Makes a coding tool', 'PROSPECT', 0, ?4, 'west-peek')",
    id, brand, `pat@${brand.toLowerCase()}.example`, day(0, -5).toISOString()).run();
  if (!plan) return id;
  for (const n of [1, 2, 3, 4]) await sql("INSERT INTO tlc_words (deal_id, slot, subject, body) VALUES (?1, ?2, ?3, ?4)", id, `E${n}`, n === 1 ? `A made-up question for ${brand}` : null, BODY(brand, n)).run();
  return id;
}
const card = (dealId: string, step: number) => sql("SELECT m.state, m.held_reason, m.approval_card_id AS card, c.state AS card_state, c.summary, c.decided_by FROM tlc_drip_message m LEFT JOIN approval_card c ON c.id = m.approval_card_id WHERE m.deal_id = ?1 AND m.step = ?2", dealId, step)
  .first<{ state: string; held_reason: string | null; card: string; card_state: string; summary: string; decided_by: string | null }>();
const approve = async (dealId: string, step: number, who = SHE) => {
  const id = (await card(dealId, step))!.card;
  await decideApproval(env, (await actorForFirmUser(env, who))!, id, "approved", "test");
  // The database stamps today; the passes here run in 2027, so the yes is dated when she would have given it.
  await sql("UPDATE approval_card SET decided_at = ?2 WHERE id = ?1", id, passedAt.toISOString()).run();
};

beforeAll(async () => {
  t = await createTestDb();
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>), RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT, WP_OS_NEVERBOUNCE_API_KEY: "nb_test" } as Env;
  await contactsAreChecked(t.db);
  const mailbox = gmailReadStub({ sentMail: true });
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const read = mailbox(String(url));
    if (read) return read;
    const u = String(url);
    if (u.startsWith("https://api.neverbounce.com/")) return new Response(JSON.stringify({ status: "success", result: bounceAnswer }), { status: 200 });
    if (u === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
    if (u.includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string; text: string };
      sends.push({ to: [b.to].flat().join(","), subject: b.subject, text: b.text });
      return new Response(JSON.stringify({ id: `re_${sends.length}` }), { status: 200 });
    }
    if (u.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/send")) {
      const raw = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString();
      const [head, ...body] = raw.split("\r\n\r\n");
      const h = (name: string) => new RegExp(`^${name}: (.*)$`, "m").exec(head!)?.[1] ?? "";
      // A mail with an HTML twin: the plain part is what is compared.
      const whole = body.join("\r\n\r\n");
      const plain = /Content-Type: text\/plain[^\r\n]*(?:\r\n[^\r\n]+)*\r\n\r\n([\s\S]*?)\r\n--wpos_alt_/.exec(raw)?.[1];
      sends.push({ to: h("To"), subject: h("Subject"), text: plain ?? whole });
      return new Response(JSON.stringify({ id: `gm_${sends.length}`, threadId: "th_1" }), { status: 200 });
    }
    if (u.startsWith("https://gmail.googleapis.com/")) return new Response(JSON.stringify({ id: "gm_x", threadId: "th_1", payload: { headers: [{ name: "Message-ID", value: "<m@x>" }] } }), { status: 200 });
    return new Response("{}", { status: 200 });
  });
  for (const [id, email, name] of [[SHE, "sequoia@westpeek.ventures", "Sequoia Taylor"], ["fu_scooter_taylor", "scooter@westpeek.ventures", "Scooter Taylor"]]) {
    await sql("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES (?1, ?2, ?3, 'ACTIVE')", id, email, name).run();
  }
  await sql("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, switch_deadline, go_no_go_date) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', 'Building with AI', 'a made-up angle', 'TOPIC_READY', '[]', ?1, '2027-02-01', '2027-02-15')", "202703".padEnd(32, "c")).run();
  // The switch is on. NOTHING approves the old pitch page or playbook: the plan does not need them, everything else does.
  await set("brand_send", "on");
  await sql("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
});
beforeEach(async () => {
  sends.length = 0;
  bounceAnswer = "valid";
  await set(HANDS_OFF_SETTING, "off");
  // Each case starts with only its own brand due, and with an earlier case's sends out of today's warm-up count.
  await sql("UPDATE tlc_drip_message SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', sent_at, '-40 days') WHERE sent_at IS NOT NULL").run();
  await sql("UPDATE tlc_deal SET next_send_at = NULL, stop_reason = COALESCE(stop_reason, 'DECLINED')").run();
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("her yes is for email 1 only; follow-ups are held for Wren", () => {
  it("shows email 1 in exact words and says the rest wait, sends nothing before her yes, then email 1 and never a follow-up", async () => {
    const id = await brandOnPlan("Quill");
    await pass(0);
    expect(to("quill"), "nothing before she approves").toEqual([]);
    const first = (await card(id, 0))!;
    expect(first.card_state).toBe("pending_review");
    expect(first.summary).toContain(footered(BODY("Quill", 1)));
    expect(first.summary).toContain(FOLLOW_UPS_WAIT);
    for (const n of [2, 3, 4]) expect(first.summary).not.toContain(`Made-up note ${n}`);
    await approve(id, 0);
    await pass(0);
    for (const n of [3, 7]) await pass(n);
    expect((await card(id, 1))!, "held for Wren, with nothing for anyone to approve").toMatchObject({ state: "HELD", held_reason: WHY_FOLLOW_UP_WAITS, card: null });
    await pass(14);
    await pass(21);
    // The one-click link is added as the email sends; every other word is exactly what she approved.
    const sent = to("quill").map((s) => s.text.replace(/\r\n/g, "\n"));
    const link = /\n\nUnsubscribe: https:\/\/os\.joinwestpeek\.com\/api\/tlc-pitch\/leave\/[0-9a-f]{32}(?=\n\n)/;
    expect(sent[0]).toMatch(link);
    expect(sent.map((text) => text.replace(link, ""))).toEqual([footered(BODY("Quill", 1))]);
    expect(to("quill").map((s) => s.subject)).toEqual(["A made-up question for Quill"]);
    expect((await card(id, 1))!, "after day 14 it stays held and says why it never goes").toMatchObject({ state: "HELD", held_reason: DRIP_PAST_DAY_14, card: null });
  });

  it("the drafts list and her drafts email say under email 1 that follow-ups are held, and show none of their words", async () => {
    const id = await brandOnPlan("Fern");
    await pass(0);
    const row = (await listDraftsQueue(env)).find((d) => d.deal_id === id)!;
    expect(row.followupNote).toBe(FOLLOW_UPS_WAIT);
    await openBrandBatchCard(env, day(0));
    await sql("UPDATE work_card SET state = 'DONE' WHERE kind = 'TLC_BRAND_BATCH'").run();
    await sendDraftNotice(env, day(0, 10), "west-peek");
    const hers = sends.filter((s) => s.to.includes("sequoia@")).map((s) => s.text.replace(/\r\n/g, "\n")).join("\n");
    expect(hers).toContain(FOLLOW_UPS_WAIT);
    for (const n of [2, 3, 4]) expect(hers).not.toContain(`Made-up note ${n}`);
    await sql("UPDATE work_card SET state = 'CANCELLED' WHERE kind = 'TLC_BRAND_BATCH'").run();

    // Her "change 1" asks for other words. With the plan loaded there are none to make: nothing is redrafted.
    const ref = /TLC-[A-Z0-9]{6}/.exec(sends.filter((s) => s.to.includes("sequoia@")).at(-1)!.subject)![0];
    const her = "sequoia@westpeek.ventures";
    const before = (await env.WP_OS_DB.prepare("SELECT deal_id, subject, body FROM tlc_drip_message ORDER BY id").all()).results;
    let redrafts = 0;
    await applyTlcDraftReply(env, {
      fromHeader: `Partner <${her}>`,
      authenticationResults: `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=westpeek-ventures.20251104.gappssmtp.com header.s=20251104; dmarc=none header.from=westpeek.ventures policy.dmarc=none; spf=pass (${TRUSTED_AUTHSERV_ID}: domain of ${her} designates 2607:f8b0:4864:20::f2e as permitted sender) smtp.mailfrom=${her}; arc=none`,
      subject: `Re: ${ref}`,
      body: `change 1: shorter\n\nRef ${ref}`,
    }, { now: day(0, 20), readers: [{ name: "SEAT", read: async () => ({ ok: true, text: inboundRead({ items: [{ n: 1, action: "change", note: "shorter" }] }), detail: "ok", reader: "CLAUDE" }) }], redraft: async () => { redrafts += 1; return { ok: true, subject: "Other words", body: "Other words.", detail: "ok" }; } });
    expect(redrafts).toBe(0);
    expect(sends.filter((s) => s.to.includes("sequoia@")).at(-1)!.text).toContain("not redrafted, the **2027** words are fixed as approved");
    expect((await env.WP_OS_DB.prepare("SELECT deal_id, subject, body FROM tlc_drip_message ORDER BY id").all()).results).toEqual(before);
  });

  it("with the plan loaded, a brand outside it is held before any old-plan email is written", async () => {
    const id = await brandOnPlan("Oldco", false);
    await pass(0);
    expect((await card(id, 0))!).toMatchObject({ state: "HELD", held_reason: WHY_OLD_PLAN });
    expect(await env.WP_OS_DB.prepare("SELECT body FROM tlc_drip_message WHERE deal_id = ?1").bind(id).first()).toEqual({ body: "" });
    expect(to("oldco")).toEqual([]);
  });

  it("an old 'you said yes' pitch still waiting is never turned into an email", async () => {
    const id = await brandOnPlan("Yesco");
    await sql("UPDATE tlc_deal SET stop_reason = 'REPLIED', next_send_at = NULL WHERE id = ?1", id).run();
    // The old pitch page and playbook were approved before the plan came in, so the old pitch gate is open here.
    const h = await contentHashes(env);
    await set("pitch_approved_hash", h.pitch);
    await set("playbook_approved_hash", h.playbook);
    await sql("INSERT INTO tlc_pitch_followup (deal_id, subject, body, state, effect_request_id) VALUES (?1, 'The old pitch', 'Old words.', 'HELD', 'eer_old_pitch')", id).run();
    await pass(0);
    expect(await env.WP_OS_DB.prepare("SELECT state, approval_card_id, held_reason FROM tlc_pitch_followup WHERE deal_id = ?1").bind(id).first())
      .toEqual({ state: "HELD", approval_card_id: null, held_reason: expect.stringMatching(/written before the 2027 plan/) });
    expect(to("yesco")).toEqual([]);
    await sql("DELETE FROM tlc_setting WHERE key IN ('pitch_approved_hash', 'playbook_approved_hash')");
  });

  for (const [why, brand, stop] of [
    ["a reply", "Replyco", () => recordBrandMail(env, { from: "Pat <pat@replyco.example>", subject: "Re: A made-up question for Replyco", now: day(1) })],
    ["an opt-out", "Optco", () => recordBrandMail(env, { from: "Pat <pat@optco.example>", subject: "Re: unsubscribe", now: day(1) })],
    ["a bounce", "Bounceco", () => recordBounce(env, "pat@bounceco.example", day(1))],
    ["a no", "Noco", () => sql("UPDATE tlc_deal SET stop_reason = 'DECLINED' WHERE id = 'tld_Noco'").run()],
  ] as const) {
    it(`${why} stops every follow-up`, async () => {
      const id = await brandOnPlan(brand);
      await pass(0);
      await approve(id, 0);
      await pass(0);
      expect(to(brand)).toHaveLength(1);
      await stop();
      for (const n of [3, 7, 14]) await pass(n);
      expect(to(brand), "only email 1").toHaveLength(1);
    });
  }
});

describe("a seat someone else took ends the follow-ups", () => {
  it("writes no more follow-ups to that brand, and says why", async () => {
    const id = await brandOnPlan("Seatless");
    await pass(0);
    await approve(id, 0);
    await pass(0);
    const rival = await brandOnPlan("Seatwinner");
    await sql("UPDATE tlc_deal SET category = 'Coding tool' WHERE id IN (?1, ?2)", id, rival).run();
    await sql("UPDATE tlc_deal SET stage = 'AGREED', next_send_at = NULL WHERE id = ?1", rival).run();
    await pass(3);
    expect(await card(id, 1)).toMatchObject({ state: "HELD", held_reason: SEAT_TAKEN_NO_FOLLOW_UP, card: null });
    expect(await sql("SELECT next_send_at FROM tlc_deal WHERE id = ?1", id).first("next_send_at")).toBeNull();
    await sql("UPDATE tlc_deal SET stage = 'PITCHED', category = NULL WHERE id IN (?1, ?2)", id, rival).run();
  });
});

describe("only her approval, only the words she saw", () => {
  it("the other partner's approval sends nothing", async () => {
    const id = await brandOnPlan("Partnerco");
    await pass(0);
    // However it got marked approved, it was not hers: the card is stamped as the other partner's and a pass runs.
    await sql("INSERT INTO approval_decision (id, approval_card_id, decision, decided_by, note) VALUES ('apd_partner', ?1, 'approved', 'fu_scooter_taylor', 'test')", (await card(id, 0))!.card).run();
    await sql("UPDATE approval_card SET state = 'approved', decided_by = 'fu_scooter_taylor', decided_at = ?2 WHERE id = ?1", (await card(id, 0))!.card, day(0).toISOString()).run();
    await pass(0);
    expect(to("partnerco")).toEqual([]);
    const request = (await sql("SELECT r.id, r.destination, r.payload_json FROM external_effect_request r JOIN tlc_drip_message m ON m.effect_request_id = r.id WHERE m.deal_id = ?1 AND m.step = 0", id)
      .first<{ id: string; destination: string; payload_json: string }>())!;
    expect(await planRefusal(env, request, id, 0)).toMatch(/owner's own approval/);
  });

  it("hands-off mode never approves an email of the plan", async () => {
    const id = await brandOnPlan("Handsco");
    await set(HANDS_OFF_SETTING, "on");
    await pass(0);
    expect((await card(id, 0))!.card_state).toBe("pending_review");
    const req = await sql("SELECT effect_request_id AS id FROM tlc_drip_message WHERE deal_id = ?1 AND step = 0", id).first<{ id: string }>();
    expect(await handsOffCovers(env, req!.id)).toMatchObject({ ok: false, reason: "a_plan_email_waits_for_the_owner" });
    await set(HANDS_OFF_SETTING, "off");
    expect(to("handsco")).toEqual([]);
  });

  it("hands-off cannot send a follow-up whose words her yes never showed", async () => {
    const id = await brandOnPlan("Offco");
    await set(HANDS_OFF_SETTING, "on");
    await pass(0);
    await approve(id, 0);
    await pass(0);
    expect(to("offco"), "email 1 goes on her yes").toHaveLength(1);
    await sql("UPDATE tlc_words SET body = ?2 WHERE deal_id = ?1 AND slot = 'E2'", id, "Hello Pat,\n\nA changed follow-up.").run();
    await pass(3);
    expect(to("offco"), "the changed words do not go").toHaveLength(1);
    // No card is filed for it at all, so there is nothing for the policy to say yes to.
    expect((await card(id, 1))!).toMatchObject({ state: "HELD", held_reason: WHY_FOLLOW_UP_WAITS, card: null });
  });

  it("the policy's own yes forged onto a follow-up's card sends nothing", async () => {
    const id = await brandOnPlan("Forgeco");
    await set(HANDS_OFF_SETTING, "on");
    await pass(0);
    // A follow-up with a card can only be a forgery now: email 1's filed request, restamped as step 1.
    const waiting = (await card(id, 0))!;
    await sql("UPDATE tlc_drip_message SET step = 1 WHERE deal_id = ?1 AND step = 0", id).run();
    await approveByHandsOff(env, waiting.card, "west-peek");
    await pass(3);
    const request = (await sql("SELECT r.id, r.destination, r.payload_json FROM external_effect_request r JOIN tlc_drip_message m ON m.effect_request_id = r.id WHERE m.deal_id = ?1 AND m.step = 1", id)
      .first<{ id: string; destination: string; payload_json: string }>())!;
    expect(await handsOffCovers(env, request.id)).toMatchObject({ ok: false });
    expect(await planRefusal(env, request, id, 1)).toBe(WHY_FOLLOW_UP_WAITS);
    expect(to("forgeco")).toEqual([]);
  });

  it("words changed after her approval of email 1 go to nobody; the new words wait for her", async () => {
    const id = await brandOnPlan("Editco");
    await pass(0);
    await approve(id, 0);
    await sql("UPDATE tlc_words SET body = ?2 WHERE deal_id = ?1 AND slot = 'E1'", id, "Hello Pat,\n\nA changed note.").run();
    await pass(0);
    expect(to("editco"), "the old words do not go").toEqual([]);
    const again = (await card(id, 0))!;
    expect(again.card_state, "asked again").toBe("pending_review");
    expect(again.summary).toContain("A changed note.");
  });

  it("words changed while email 1 still waits for her replace the card, so she never reads the old ones", async () => {
    const id = await brandOnPlan("Freshco");
    await pass(0);
    const old = (await card(id, 0))!.card;
    await sql("UPDATE tlc_words SET body = ?2 WHERE deal_id = ?1 AND slot = 'E1'", id, "Hello Pat,\n\nA newer note.").run();
    await pass(0);
    const now = (await card(id, 0))!;
    expect(now.card, "a new card").not.toBe(old);
    expect(now.card_state).toBe("pending_review");
    expect(now.summary).toContain("A newer note.");
    expect(await sql("SELECT state FROM approval_card WHERE id = ?1", old).first<{ state: string }>()).toMatchObject({ state: "rejected" });
    expect(to("freshco")).toEqual([]);
  });

  it("a follow-up whose words changed after email 1 went files no card for anyone, and neither version goes", async () => {
    const id = await brandOnPlan("Laterco");
    await pass(0);
    await approve(id, 0);
    await pass(0);
    await sql("UPDATE tlc_words SET body = 'Hello Pat,\n\nA new second note.' WHERE deal_id = ?1 AND slot = 'E2'", id).run();
    await pass(3);
    await pass(4);
    expect(to("laterco")).toHaveLength(1);
    expect((await card(id, 1))!).toMatchObject({ state: "HELD", held_reason: WHY_FOLLOW_UP_WAITS, card: null });
  });

  it("an address changed after her approval gets no follow-up by itself", async () => {
    const id = await brandOnPlan("Moveco");
    await pass(0);
    await approve(id, 0);
    await pass(0);
    await sql("UPDATE tlc_deal SET contact_email = 'sam@moveco.example', contact_name = 'Sam Example' WHERE id = ?1", id).run();
    // The new person is a checked one, so the named-person rule is not what holds the follow-up.
    await sql("INSERT INTO tlc_person_check (name_key, email, is_person, on_page, checked_at) VALUES ('sam example', 'sam@moveco.example', 1, 1, ?1)", day(0).toISOString()).run();
    await pass(3);
    await pass(6);
    expect(to("moveco")).toHaveLength(1);
    expect((await card(id, 1))!, "the follow-up is not offered for any address").toMatchObject({ state: "HELD", held_reason: WHY_FOLLOW_UP_WAITS, card: null });
  });

  it("an email she approved is refused at the send door once it stands as a follow-up", async () => {
    const id = await brandOnPlan("Coverco");
    await pass(0);
    await approve(id, 0);
    const request = (await sql("SELECT r.id, r.destination, r.payload_json FROM external_effect_request r JOIN tlc_drip_message m ON m.effect_request_id = r.id WHERE m.deal_id = ?1 AND m.step = 0", id)
      .first<{ id: string; destination: string; payload_json: string }>())!;
    expect(await planRefusal(env, request, id, 0), "as email 1 it may go").toBeNull();
    expect(await planRefusal(env, request, id, 1), "the same approved words as a follow-up may not").toBe(WHY_FOLLOW_UP_WAITS);
    // The forged case on the real path: her yes, the words and the address all stand, only the step says follow-up.
    await sql("UPDATE tlc_drip_message SET step = 1 WHERE deal_id = ?1 AND step = 0", id).run();
    await pass(0);
    expect(to("coverco")).toEqual([]);
  });

  it("a recipient changed on the request after her approval gets nothing", async () => {
    const id = await brandOnPlan("Swapco");
    await pass(0);
    await approve(id, 0);
    await sql("UPDATE external_effect_request SET destination = 'other@swapco.example' WHERE id = (SELECT effect_request_id FROM tlc_drip_message WHERE deal_id = ?1 AND step = 0)", id).run();
    await pass(0);
    expect(to("swapco")).toEqual([]);
  });

  it("a brand with only email 1 loaded is offered to her", async () => {
    const id = await brandOnPlan("Onlyco");
    await sql("DELETE FROM tlc_words WHERE deal_id = ?1 AND slot <> 'E1'", id).run();
    await pass(0);
    expect((await card(id, 0))!.card_state).toBe("pending_review");
  });

  it("a brand on the plan with email 1 missing is held and nothing is drafted", async () => {
    const id = await brandOnPlan("Halfco");
    await sql("DELETE FROM tlc_words WHERE deal_id = ?1 AND slot = 'E1'", id).run();
    await pass(0);
    expect((await card(id, 0))!).toMatchObject({ state: "HELD", held_reason: "the approved words for this brand are not all loaded" });
  });
});

/** A database that cannot answer one question (about one deal, or about any), and counts how often it was asked. */
function unreadable(question: RegExp, about: string | null): { env: Env; asked: () => number } {
  const db = env.WP_OS_DB;
  let asked = 0;
  const prepare = (q: string) => {
    const statement = db.prepare(q);
    if (!question.test(q)) return statement;
    return { bind: (...args: unknown[]) => {
      if (about && !args.includes(about)) return statement.bind(...args);
      // The answer fails when it is read, as D1's does, so a `.catch` around the read would swallow it here too.
      const fail = async () => { asked += 1; throw new Error("D1_ERROR: unreadable"); };
      return { first: fail, all: fail, run: fail };
    } };
  };
  return { env: { ...env, WP_OS_DB: { prepare, batch: db.batch.bind(db) } } as unknown as Env, asked: () => asked };
}

describe("an unreadable answer holds the email", () => {
  for (const [name, brand, question, aboutTheDeal] of [
    ["whether the deal is on the plan", "Blindco", /SELECT 1 AS x FROM tlc_words/, true],
    ["the plan's words for the deal", "Dimco", /SELECT subject, body FROM tlc_words/, true],
    ["whether the approval was hers", "Murkco", /FROM tlc_approved_email a JOIN approval_card/, false],
  ] as const) {
    it(name, async () => {
      const id = await brandOnPlan(brand);
      await pass(0);
      await approve(id, 0);
      const broken = unreadable(question, aboutTheDeal ? id : null);
      const run = runDrip(broken.env, day(0, 3), "west-peek", DRIP_DEPS);
      // Asked at the send door the error is caught there and the send refused; asked earlier it stops the whole pass.
      if (aboutTheDeal) await expect(run).rejects.toThrow("unreadable");
      else await run;
      expect(broken.asked()).toBeGreaterThan(0);
      expect(to(brand)).toEqual([]);
      await pass(0);
      expect(to(brand), "it goes once the answer can be read").toHaveLength(1);
    });
  }
});

describe("every other switch still holds an approved email of the plan", () => {
  for (const [name, brand, hold, release] of [
    ["the brand switch off", "Switchco", () => set("brand_send", "off"), () => set("brand_send", "on")],
    ["the switch value unreadable", "Muddleco", () => set("brand_send", "yes please"), () => set("brand_send", "on")],
    ["a restart date ahead", "Restartco", () => set("brand_send_resume_at", "2030-01-01T00:00:00Z"), () => set("brand_send_resume_at", "2026-01-01T00:00:00Z")],
    ["no restart date at all", "Dateless", () => sql("DELETE FROM tlc_setting WHERE key = 'brand_send_resume_at'").run(), () => set("brand_send_resume_at", "2026-01-01T00:00:00Z")],
    ["a spam complaint", "Spamco", () => pauseForSpamComplaint(env, { brands: ["Spamco"], subject: "complaint", now: day(0), firmScope: "west-peek" }), () => set("brand_send", "on")],
    ["outside email not allowed", "Outco", () => sql("UPDATE outside_email_allow SET allowed = 0").run(), () => sql("UPDATE outside_email_allow SET allowed = 1").run()],
  ] as const) {
    it(name, async () => {
      const id = await brandOnPlan(brand);
      await pass(0);
      await approve(id, 0);
      await hold();
      await pass(0);
      expect(to(brand)).toEqual([]);
      await release();
    });
  }

  it("an earlier restart date in the live row sends nothing before 8 AM Central on 5 January, and sends after it", async () => {
    const id = await brandOnPlan("Earlyco");
    await set("brand_send_resume_at", "2026-01-01T00:00:00Z");
    // The spam-complaint case above stamped the switch at its own clock. This case is about the restart date,
    // so the switch here was turned on long before her yes.
    await sql("UPDATE tlc_setting SET set_at = '2026-01-01T00:00:00.000Z' WHERE key = 'brand_send'").run();
    await pass(0);
    await approve(id, 0);
    await sql("UPDATE approval_card SET decided_at = '2027-01-05T13:00:00.000Z' WHERE id = ?1", (await card(id, 0))!.card).run();
    await sql("UPDATE tlc_deal SET next_send_at = '2027-01-05T13:00:00.000Z' WHERE id = ?1", id).run();
    // The real floor, and the send door's own clock standing either side of it.
    const stoodBack = floor.at;
    floor.at = (await vi.importActual<typeof import("../src/shared/tlc/sendFloor")>("../src/shared/tlc/sendFloor")).BRAND_SEND_FLOOR;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2027-01-05T13:59:59Z"));
      await runDrip(env, new Date("2027-01-05T13:59:59Z"), "west-peek", DRIP_DEPS);
      expect(to("Earlyco")).toEqual([]);
      vi.setSystemTime(day(0, 5));
      await runDrip(env, day(0, 5), "west-peek", DRIP_DEPS);
      expect(to("Earlyco")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      floor.at = stoodBack;
    }
  });

  it("an address NeverBounce does not pass gets no first email, even one she gave herself", async () => {
    bounceAnswer = "catchall";
    const id = await brandOnPlan("Bouncyco");
    await sql("UPDATE tlc_deal SET contact_source_url = 'owner-supplied: her list' WHERE id = ?1", id).run();
    await pass(0);
    expect(await card(id, 0), "nothing is even drafted to it").toBeNull();
    expect(to("bouncyco")).toEqual([]);
  });
});

describe("the pace of the plan", () => {
  it("writes to at most 15 new people in a week, counted over every pass, and the rest the week after", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 17; i += 1) ids.push(await brandOnPlan(`Pace${i}co`));
    const firsts = () => sends.filter((s) => /@pace\d+co\.example/.test(s.to) && !s.subject.startsWith("Re:")).length;
    await pass(35);
    for (const id of ids) await approve(id, 0);
    // Tuesday to Friday of one week: the day's warm-up has room for more than 15, the week does not.
    for (const n of [35, 36, 37, 38]) await pass(n);
    expect(firsts()).toBe(15);
    for (const n of [42, 43]) await pass(n);
    expect(firsts()).toBe(17);
  }, 300_000);

  it("holds a company that was emailed in the last 60 days, saying why, and writes to it after", async () => {
    await sql("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, stage, drip_step, last_sent_at, stop_reason, firm_scope) VALUES ('tld_earlier', 'tlc_2027-03', 'Twiceco Labs', 'Lee', 'lee@twiceco.example', 'https://x.example', 'x', 'PITCHED', 1, ?1, NULL, 'another-scope')", day(-30).toISOString()).run();
    const id = await brandOnPlan("Twiceco");
    await pass(0);
    expect((await card(id, 0))!.state).toBe("HELD");
    expect((await card(id, 0))!.held_reason).toMatch(/under 60 days ago/);
    await pass(31);
    expect((await card(id, 0))!.card_state).toBe("pending_review");
  });
});
