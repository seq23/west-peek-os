import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { joinReasons } from "../src/shared/tlc/approvalEmail";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import { contactsAreChecked } from "./helpers/namedContacts";
import { DRIP_DEPS } from "./helpers/tlcSamplesPdf";
import type { Env } from "../src/worker/env";
import type { Actor } from "../src/worker/services/authorize";
import { actorForFirmUser } from "../src/worker/services/authorize";
import { decideApproval } from "../src/worker/services/approvals";
import { executeExternalEffect } from "../src/worker/effects/executor";
import { approvedFor, contentHashes, runDrip } from "../src/worker/services/learningClub";
import { approveWithEmailOne, dealWords } from "../src/worker/services/tlcWords";
import { listDraftsQueue } from "../src/worker/services/tlcOutreach";
import { handleRequest } from "../src/worker/index";
import { BRAND_MAILING_ADDRESS } from "../src/shared/tlc/brandFooter";
import { HANDS_OFF_SETTING } from "../src/shared/tlc/handsOff";

/**
 * A YES COUNTS ONLY FOR THE SENDING STATE IT WAS GIVEN IN (24 Dec 2026), and the approval screen shows what that yes
 * is for. Made-up brands and words only.
 */
let t: TestDb;
let env: Env;
const sends: Array<{ to: string; text: string }> = [];
const SHE = "fu_sequoia_taylor";
const WYNN: Actor = { type: "AI", aiEmployeeId: "aie_wynn", roles: [], firmScopes: ["west-peek"] };
const MP = { "x-wpos-dev-user": "sequoia@westpeek.ventures" };
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const START = "2027-01-05T15:00:00.000Z"; // Tuesday 5 Jan 2027, 9:00 AM Central
const RESTART = "2027-01-05T14:00:00.000Z"; // 8:00 AM Central that day
const day = (n: number, plusMinutes = 1) => new Date(Date.parse(START) + n * 86_400_000 + plusMinutes * 60_000);
const to = (brand: string) => sends.filter((s) => s.to.includes(`${brand.toLowerCase()}.example`));
const BODY = (brand: string, n: number) => `Hello Pat,\n\nMade-up note ${n} for ${brand}.`;
const sql = (q: string, ...args: unknown[]) => env.WP_OS_DB.prepare(q).bind(...args);
/** The switch and the restart date are dated, as the app writes them. */
const setting = (key: string, value: string, at: string) => sql("INSERT INTO tlc_setting (key, value, set_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_at = excluded.set_at", key, value, at).run();
const brandSwitch = (value: "on" | "off", at: Date) => setting("brand_send", value, at.toISOString());
let passedAt = day(0);
const passAt = async (at: Date) => { vi.setSystemTime(at); await runDrip(env, at, "west-peek", DRIP_DEPS); passedAt = at; };
const pass = async (n: number) => { await passAt(day(n)); await passAt(day(n, 3)); };

async function brandOnPlan(brand: string): Promise<string> {
  const id = `tld_${brand}`;
  await sql("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, stage, drip_step, next_send_at, firm_scope) VALUES (?1, 'tlc_2027-03', ?2, 'Pat Example', ?3, 'https://x.example', 'Makes a coding tool', 'PROSPECT', 0, ?4, 'west-peek')",
    id, brand, `pat@${brand.toLowerCase()}.example`, day(0, -600).toISOString()).run();
  for (const n of [1, 2, 3, 4]) await sql("INSERT INTO tlc_words (deal_id, slot, subject, body) VALUES (?1, ?2, ?3, ?4)", id, `E${n}`, n === 1 ? `A made-up question for ${brand}` : null, BODY(brand, n)).run();
  return id;
}
interface Card { id: string; state: string; held_reason: string | null; card: string; card_state: string; request: string; destination: string }
const card = async (dealId: string, step: number) => (await sql("SELECT m.id, m.state, m.held_reason, m.approval_card_id AS card, c.state AS card_state, m.effect_request_id AS request, r.destination FROM tlc_drip_message m JOIN approval_card c ON c.id = m.approval_card_id JOIN external_effect_request r ON r.id = m.effect_request_id WHERE m.deal_id = ?1 AND m.step = ?2", dealId, step).first<Card>())!;
const yes = async (cardId: string, at: Date = passedAt) => {
  await decideApproval(env, (await actorForFirmUser(env, SHE))!, cardId, "approved", "test");
  // The database stamps today; the passes here run in 2027, so the yes is dated when she would have given it.
  await sql("UPDATE approval_card SET decided_at = ?2 WHERE id = ?1", cardId, at.toISOString()).run();
};
/** The send step itself, asked directly: no drip check stands in front of it. */
const send = (m: Card) => executeExternalEffect(approvedFor(env, m.card, m.destination), WYNN, m.request, m.card);
const messages = async (dealId: string) => (await sql("SELECT COUNT(*) AS n FROM tlc_drip_message WHERE deal_id = ?1", dealId).first<{ n: number }>())!.n;
const api = (path: string, body?: unknown) => handleRequest(new Request(`https://test.local${path}`, body === undefined ? { headers: MP } : { method: "POST", headers: { ...MP, "content-type": "application/json" }, body: JSON.stringify(body) }), env);

beforeAll(async () => {
  t = await createTestDb();
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>), RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT, WP_OS_AI_EMAIL_EXTERNAL: "enabled", WP_OS_PUBLIC_URL: "https://os.joinwestpeek.com", WP_OS_NEVERBOUNCE_API_KEY: "nb_test" } as Env;
  await contactsAreChecked(t.db);
  const mailbox = gmailReadStub({ sentMail: true });
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const read = mailbox(String(url));
    if (read) return read;
    const u = String(url);
    if (u.startsWith("https://api.neverbounce.com/")) return new Response(JSON.stringify({ status: "success", result: "valid" }), { status: 200 });
    if (u === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
    if (u.includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; text: string };
      sends.push({ to: [b.to].flat().join(","), text: b.text });
      return new Response(JSON.stringify({ id: `re_${sends.length}` }), { status: 200 });
    }
    if (u.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/send")) {
      const raw = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString();
      sends.push({ to: /^To: (.*)$/m.exec(raw)?.[1] ?? "", text: raw });
      return new Response(JSON.stringify({ id: `gm_${sends.length}`, threadId: "th_1" }), { status: 200 });
    }
    if (u.startsWith("https://gmail.googleapis.com/")) return new Response(JSON.stringify({ id: "gm_x", threadId: "th_1", payload: { headers: [{ name: "Message-ID", value: "<m@x>" }] } }), { status: 200 });
    return new Response("{}", { status: 200 });
  });
  await sql("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, switch_deadline, go_no_go_date) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', 'Building with AI', 'a made-up angle', 'TOPIC_READY', '[]', 'tok', '2027-02-26', '2027-03-04')").run();
  await sql("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
}, 120_000);
beforeEach(async () => {
  sends.length = 0;
  vi.setSystemTime(day(0, -120));
  await sql("DELETE FROM tlc_setting WHERE key = 'brand_send_resume_at'").run();
  await brandSwitch("on", new Date("2026-12-20T00:00:00.000Z"));
  await setting(HANDS_OFF_SETTING, "off", "2026-12-20T00:00:00.000Z");
  // Each case starts with only its own brand due, and with an earlier case's sends out of today's warm-up count.
  await sql("UPDATE tlc_drip_message SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', sent_at, '-40 days') WHERE sent_at IS NOT NULL").run();
  await sql("UPDATE tlc_drip_message SET state = 'HELD' WHERE state = 'AWAITING_APPROVAL'").run();
  await sql("UPDATE tlc_deal SET next_send_at = NULL, stop_reason = COALESCE(stop_reason, 'DECLINED')").run();
});
afterAll(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("a yes given before sending was on does not send", () => {
  it("off then on: the old yes sends nothing, one new card waits (not one a pass), and the new yes sends once", async () => {
    const id = await brandOnPlan("Offco");
    await pass(0);
    const first = await card(id, 0);
    await brandSwitch("off", day(0, 10));
    await yes(first.card);
    await pass(1);
    expect(to("offco")).toEqual([]);
    expect(await card(id, 0), "while off, nothing is taken back").toMatchObject({ card: first.card, state: "AWAITING_APPROVAL" });

    await brandSwitch("on", day(1, 30));
    await pass(2);
    expect(to("offco"), "the old yes is not used").toEqual([]);
    const second = await card(id, 0);
    expect(second.card).not.toBe(first.card);
    expect(second).toMatchObject({ state: "AWAITING_APPROVAL", card_state: "pending_review" });
    await pass(3);
    expect((await card(id, 0)).card, "the same one card, not one a pass").toBe(second.card);
    expect(await messages(id), "the held email is the same row, never lost").toBe(1);

    await yes(second.card);
    await pass(4);
    await pass(5);
    expect(to("offco")).toHaveLength(1);
  });

  it("5 January: a yes from before 8:00 AM Central is asked again; one given after it sends the first time", async () => {
    const early = await brandOnPlan("Earlyco");
    await pass(0);
    const before = await card(early, 0);
    await setting("brand_send_resume_at", RESTART, "2026-12-24T00:00:00.000Z");
    await yes(before.card, new Date("2027-01-05T13:59:00.000Z"));
    await pass(0);
    expect(to("earlyco")).toEqual([]);
    const again = await card(early, 0);
    expect(again.card).not.toBe(before.card);
    await yes(again.card);
    await pass(1);
    expect(to("earlyco")).toHaveLength(1);

    const group = await brandOnPlan("Groupco");
    await pass(1);
    const only = await card(group, 0);
    await yes(only.card, new Date(day(1, 4)));
    await pass(2);
    expect(to("groupco"), "approved after the restart, sent normally").toHaveLength(1);
    expect((await card(group, 0)).card, "and never re-filed").toBe(only.card);
  });

  it("the send step refuses on its own: a yes with no readable date, a switch that is off, a held row", async () => {
    const id = await brandOnPlan("Blurco");
    await pass(0);
    const m = await card(id, 0);
    await yes(m.card);
    for (const when of ["a while ago", null]) {
      await sql("UPDATE approval_card SET decided_at = ?2 WHERE id = ?1", m.card, when).run();
      await expect(send(m), String(when)).rejects.toMatchObject({ code: "tlc_yes_too_old" });
    }
    await sql("UPDATE approval_card SET decided_at = ?2 WHERE id = ?1", m.card, passedAt.toISOString()).run();
    await brandSwitch("off", day(0, 20));
    await expect(send(m)).rejects.toMatchObject({ code: "tlc_sending_held" });
    await brandSwitch("on", day(0, 30));
    await expect(send(m), "on again, the yes is older than the switch").rejects.toMatchObject({ code: "tlc_yes_too_old" });
    await brandSwitch("on", new Date("2026-12-20T00:00:00.000Z"));
    await sql("UPDATE tlc_drip_message SET state = 'HELD', held_reason = 'held for the test' WHERE id = ?1", m.id).run();
    await expect(send(m)).rejects.toMatchObject({ code: "tlc_not_approved_text", message: expect.stringContaining("not waiting to go") });
    expect(to("blurco")).toEqual([]);
  });

  it("follow-ups approved with email 1 need email 1's yes to be new enough", async () => {
    const id = await brandOnPlan("Trailco");
    await pass(0);
    const one = await card(id, 0);
    await yes(one.card);
    await pass(0);
    expect(to("trailco")).toHaveLength(1);
    await brandSwitch("off", day(1));
    await brandSwitch("on", day(1, 30));
    await pass(3);
    const two = await card(id, 1);
    expect(two, "asked for, not approved on the old yes").toMatchObject({ card_state: "pending_review" });
    expect(to("trailco")).toHaveLength(1);
    const followup = { dealId: id, step: 1, cardId: two.card, destination: two.destination, text: (await dealWords(env, id))!.followups[0]!.text };
    expect(await approveWithEmailOne(env, followup, "west-peek", passedAt)).toBe(false);
    await yes(two.card);
    await pass(4);
    expect(to("trailco"), "its own new yes sends it").toHaveLength(2);
  });

  it("a follow-up that was held and is filed again is not approved on email 1's yes", async () => {
    const id = await brandOnPlan("Backco");
    await pass(0);
    await yes((await card(id, 0)).card);
    await pass(0);
    await sql("UPDATE tlc_words SET body = 'Hello Pat,\n\nA newer second note.' WHERE deal_id = ?1 AND slot = 'E2'", id).run();
    await pass(3);
    await sql("UPDATE tlc_words SET body = ?2 WHERE deal_id = ?1 AND slot = 'E2'", id, BODY("Backco", 2)).run();
    await pass(4);
    expect(await card(id, 1)).toMatchObject({ card_state: "pending_review", state: "AWAITING_APPROVAL" });
    expect(to("backco"), "only email 1").toHaveLength(1);
  });

  it("mail that is not the sponsor job's sends on its yes as before, switch off and date unread", async () => {
    await brandSwitch("off", day(0));
    await sql("INSERT INTO external_effect_request (id, effect_type, destination, payload_json, requested_by_type, requested_by_id) VALUES ('eer_plain', 'email.send', 'kim@investor.example', ?1, 'HUMAN', ?2)", JSON.stringify({ subject: "A plain note", text: "Made-up words." }), SHE).run();
    const she = (await actorForFirmUser(env, SHE))!;
    const filed = await api("/api/approvals", { action_key: "effect.email.send", object_type: "external_effect_request", object_id: "eer_plain", title: "A plain note", submit: true });
    const { id: cardId } = (await filed.json()) as { id: string };
    const shown = (await (await api(`/api/approvals/${cardId}`)).json()) as { email?: unknown };
    expect(shown.email, "no sponsor block on other mail").toBeUndefined();
    expect((await api(`/api/approvals/${cardId}/decide`, { decision: "approved" })).status).toBe(200);
    await sql("UPDATE approval_card SET decided_at = NULL WHERE id = ?1", cardId).run();
    await executeExternalEffect(approvedFor(env, cardId, "kim@investor.example"), she, "eer_plain", cardId);
    expect(sends.filter((s) => s.to.includes("kim@investor.example"))).toHaveLength(1);
  });
});

describe("the approval screen shows the whole email, and takes no yes that would not count", () => {
  it("returns From, To, Subject, the words with their line breaks, and each follow-up with its day", async () => {
    const id = await brandOnPlan("Showco");
    await pass(0);
    const m = await card(id, 0);
    const res = (await (await api(`/api/approvals/${m.card}`)).json()) as { email: { from: string; to: string; cc: string[]; subject: string; text: string; followups: Array<{ day: number; text: string }>; hold: string | null } };
    expect(res.email).toMatchObject({ to: "pat@showco.example", subject: "A made-up question for Showco", hold: null });
    expect(res.email.from).toContain("@westpeek.ventures");
    expect(res.email.text).toBe(`${BODY("Showco", 1)}\n\n${BRAND_MAILING_ADDRESS}`);
    expect(res.email.followups).toEqual([[3, 2], [7, 3], [14, 4]].map(([d, n]) => ({ day: d, text: `${BODY("Showco", n!)}\n\n${BRAND_MAILING_ADDRESS}` })));
  });

  it("the Drafts Queue uses the send step's own stage check, and shows the address it will leave from", async () => {
    await brandOnPlan("Queueco");
    await pass(0);
    expect(await sql("SELECT stage, status FROM tlc_event WHERE id = 'tlc_2027-03'").first()).toEqual({ stage: null, status: "TOPIC_READY" });
    const item = (await listDraftsQueue(env, "west-peek")).find((d) => d.brand === "Queueco")!;
    expect(item.gate, "no stage stored: the send would go, so the queue does not block").toEqual({ can_approve: true, reasons: [] });
    expect(item.from).toContain("@westpeek.ventures");
    expect(item.from).not.toContain("os@");
  });

  it("while sponsor emails are held a yes is refused and nothing changes; a no still works", async () => {
    const id = await brandOnPlan("Waitco");
    await pass(0);
    const m = await card(id, 0);
    await brandSwitch("off", day(0, 10));
    const shown = (await (await api(`/api/approvals/${m.card}`)).json()) as { email: { hold: string | null } };
    expect(shown.email.hold).toBe("brand sending is off");
    const refused = await api(`/api/approvals/${m.card}/decide`, { decision: "approved" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "tlc_sending_held" });
    expect(await card(id, 0)).toMatchObject({ card_state: "pending_review" });
    expect((await api(`/api/approvals/${m.card}/decide`, { decision: "rejected", note: "not this one" })).status).toBe(200);
  });
});

// Last: the pitch emails file only while no plan's words are loaded.
describe("the pitch to a brand that said yes", () => {
  it("a yes given before sending came back is taken back and one new card waits, not a failed row", async () => {
    await sql("DELETE FROM tlc_words").run();
    // Without the plan, the old sequence's gate also asks for the pitch and playbook approvals.
    const h = await contentHashes(env);
    await setting("pitch_approved_hash", h.pitch, "2026-12-20T00:00:00.000Z");
    await setting("playbook_approved_hash", h.playbook, "2026-12-20T00:00:00.000Z");
    await sql("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, stage, drip_step, stop_reason, firm_scope) VALUES ('tld_Saidco', 'tlc_2027-03', 'Saidco', 'Pat Example', 'pat@saidco.example', 'https://x.example', 'Makes a coding tool', 'PROSPECT', 0, 'REPLIED', 'west-peek')").run();
    await sql("INSERT INTO tlc_pitch_followup (deal_id, subject, body, state) VALUES ('tld_Saidco', 'A made-up pitch', 'Hello Pat,\n\nMade-up pitch.', 'HELD')").run();
    const pitch = async () => (await sql("SELECT f.state, f.approval_card_id AS card, c.state AS card_state FROM tlc_pitch_followup f JOIN approval_card c ON c.id = f.approval_card_id WHERE f.deal_id = 'tld_Saidco'").first<{ state: string; card: string; card_state: string }>())!;
    await pass(0);
    const first = await pitch();
    await brandSwitch("off", day(0, 10));
    await yes(first.card);
    await brandSwitch("on", day(0, 30));
    await pass(1);
    expect(to("saidco"), "the old yes is not used").toEqual([]);
    await pass(2);
    const second = await pitch();
    expect(second.card).not.toBe(first.card);
    expect(second).toMatchObject({ state: "AWAITING_APPROVAL", card_state: "pending_review" });
  });
});

describe("the held banner", () => {
  it("ends once: a reason that has its own full stop loses it", () => {
    expect(`${joinReasons(["sending is off.", "restarts Monday, set by a partner."])}.`).toBe("sending is off · restarts Monday, set by a partner.");
  });
});
