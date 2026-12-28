import { DRIP_DEPS } from "./helpers/tlcSamplesPdf";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import type { Env } from "../src/worker/env";
import { contentHashes, DRIP_PASS_WALL_MS, fileDraft, runDrip, runTlcDaily, type TlcDealRow } from "../src/worker/services/learningClub";
import { killDraft } from "../src/worker/services/tlcOutreach";
import { buildRoundup } from "../src/worker/services/tlcRoundup";
import type { NameDeps } from "../src/worker/services/tlcNamedPerson";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));
// Her "approved" is read by the stand-in model, as in tlcBrandReply.test.ts.
vi.mock("../src/worker/services/inboundRead", async (orig) => (await import("./helpers/standInModel")).withStandIn(await orig()));

/**
 * STOPS THAT STICK, FOR THE DRIP (TLC fix 4 of 5, 15 Dec 2026): a draft she killed is never filed again; one approved
 * email is sent by one pass only; the daily run sends no brand email. Fake brands, people and addresses only.
 */
let t: TestDb;
let env: Env;
const NOW = new Date("2026-12-15T13:30:00.000Z");
const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
const sends: Array<{ to: string; subject: string; text: string }> = [];
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const mailbox = gmailReadStub({ sentMail: true });

let mailDown = false;
/** What Gmail does with a send: takes it, takes it and the reply is lost, takes it and answers 500, or refuses it. */
let gmail: "ok" | "lost" | 500 | 400 = "ok";
const people: string[] = [];
const yes: NameDeps = { person: async (_e, i) => { people.push(i.name); return !/team/i.test(i.name); }, page: async () => "Partnerships: Maya Chen maya@brand.example, Rhode Team team@brand.example" };
const drip = (now = NOW, names: NameDeps = yes) => runDrip(env, now, "west-peek", { ...DRIP_DEPS, mailbox: null, names });

beforeAll(() => {
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const read = mailbox(String(url));
    if (read) return read;
    const u = String(url);
    if (u.startsWith("https://api.neverbounce.com/")) return Response.json({ status: "success", result: "valid" });
    if (u === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "ya29.test" });
    if (u.endsWith("/messages/send")) {
      if (gmail === 400) return new Response("bad request", { status: 400 });
      const raw = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString();
      sends.push({ to: /^To: (.*)$/m.exec(raw)?.[1] ?? "", subject: /^Subject: (.*)$/m.exec(raw)?.[1] ?? "", text: raw });
      if (gmail === "lost") throw new TypeError("network connection lost");
      if (gmail === 500) return new Response("server error", { status: 500 });
      return Response.json({ id: `gm_${sends.length}` });
    }
    if (u.includes("api.resend.com")) {
      if (mailDown) return new Response("down", { status: 500 });
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string; text?: string };
      sends.push({ to: String(b.to), subject: b.subject, text: b.text ?? "" });
      return Response.json({ id: `re_${sends.length}` });
    }
    throw new Error(`unexpected fetch ${u}`);
  });
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  t = await createTestDb();
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>), RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT, WP_OS_NEVERBOUNCE_API_KEY: "nb_test" } as Env;
  await run("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', 'sequoia@westpeek.ventures', 'Sequoia Taylor', 'ACTIVE')");
  await run("UPDATE tlc_must_pitch SET removed_at = '2026-12-01' WHERE removed_at IS NULL");
  const backup = JSON.stringify({ topic: "Find Your Voice: AI for creators", angle: "Guests make a short piece with AI tools.", packet: { hands_on: "Each guest makes a short piece." }, categories: [{ category: "Voice AI", why: "fits", example_brands: [] }], seats_min: 30, seats_max: 40 });
  for (const [m, d, topic, sw, go] of [["2027-02", "2027-02-11", "Fragrance Lab", "2026-12-15", "2026-12-18"], ["2027-03", "2027-03-18", "Build Your Own AI Agent", "2027-01-15", "2027-01-28"]] as const) {
    await run("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, backup_json, switch_deadline, go_no_go_date) VALUES (?1, ?2, ?3, 'EVENING', ?4, 'A hands-on evening.', 'TOPIC_READY', '[]', ?5, ?6, ?7, ?8)", `tlc_${m}`, m, d, topic, m.replace("-", "").padEnd(32, "c"), backup, sw, go);
  }
  sends.length = 0;
  mailDown = false;
  gmail = "ok";
  people.length = 0;
});
afterEach(async () => { await disposeTestDb(t); });

async function run(sql: string, ...b: unknown[]): Promise<void> { await t.db.prepare(sql).bind(...b).run(); }
const one = <T = Record<string, unknown>>(sql: string, ...b: unknown[]) => t.db.prepare(sql).bind(...b).first<T>();
const dealRow = (id: string) => one<TlcDealRow>("SELECT * FROM tlc_deal WHERE id = ?1", id).then((d) => d!);
async function insert(table: string, row: Record<string, unknown>): Promise<void> {
  const k = Object.keys(row);
  await run(`INSERT INTO ${table} (${k.join(", ")}) VALUES (${k.map((_, i) => `?${i + 1}`).join(", ")})`, ...k.map((x) => row[x]));
}
async function deal(id: string, o: Record<string, unknown> = {}): Promise<string> {
  await insert("tlc_deal", { id, event_id: "tlc_2027-03", brand: id, category: null, contact_name: null, contact_email: `hello@${id}.example`, contact_source_url: "https://brand.example/team", next_send_at: NOW.toISOString(), created_at: at(-3).toISOString(), ...o });
  return id;
}
const MAYA = { contact_name: "Maya Chen", contact_email: "maya@brand.example" };
async function openGate(): Promise<void> {
  const h = await contentHashes(env);
  await run("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2), ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value", h.pitch, h.playbook);
  await run("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')");
}
const toBrands = () => sends.filter((s) => /\.example/.test(s.to));

const msg = (dealId: string, step = 1) => one<{ id: string; state: string; held_reason: string | null; send_claimed_at: string | null; effect_request_id: string; approval_card_id: string }>("SELECT * FROM tlc_drip_message WHERE deal_id = ?1 AND step = ?2", dealId, step);
/** A first email she approved, waiting for the next pass to send it (follow-ups are retired). */
async function approvedEmail(id: string): Promise<string> {
  await openGate();
  await deal(id, MAYA);
  const card = await fileDraft(env, await dealRow(id), { subject: `${id} + a small room in New York`, text: "Hi Maya,\n\nA short note." }, "west-peek", null, [], DRIP_DEPS.thread);
  await run("UPDATE approval_card SET state = 'approved', decided_by = 'fu_sequoia_taylor', decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1", card);
  return (await msg(id, 0))!.id;
}

describe("a draft she killed stays gone", () => {
  it("killing a draft stops the brand's clock; a pass that finds the step due again files nothing", async () => {
    await openGate();
    await deal("killco", MAYA);
    await drip();
    const m = (await msg("killco", 0))!;
    expect(m.state).toBe("AWAITING_APPROVAL");
    await killDraft(env, m.id, "fu_sequoia_taylor", "Not this one", NOW);
    expect((await dealRow("killco")).next_send_at).toBeNull();
    // Something sets its clock again (a retime, an old path): the killed step is still never filed.
    await run("UPDATE tlc_deal SET next_send_at = ?2 WHERE id = ?1", "killco", NOW.toISOString());
    await drip(at(0.1));
    expect(await msg("killco", 0)).toMatchObject({ state: "HELD", held_reason: "KILLED: Not this one" });
    expect(await one("SELECT COUNT(*) AS n FROM tlc_drip_message WHERE deal_id = 'killco' AND state = 'AWAITING_APPROVAL'")).toEqual({ n: 0 });
    expect(toBrands()).toEqual([]);
  });
});

describe("one approved email, one send", () => {
  it("an email another pass has claimed is left to that pass", async () => {
    const id = await approvedEmail("claimco");
    await run("UPDATE tlc_drip_message SET send_claimed_at = ?2 WHERE id = ?1", id, NOW.toISOString());
    await drip();
    expect(toBrands()).toEqual([]);
    expect((await msg("claimco", 0))!.state).toBe("AWAITING_APPROVAL");
  });

  it("a claim left by a killed pass: an email that already went is recorded as sent, never sent again", async () => {
    const id = await approvedEmail("deadpass");
    const m = (await msg("deadpass", 0))!;
    await run("UPDATE tlc_drip_message SET send_claimed_at = ?2 WHERE id = ?1", id, new Date(NOW.getTime() - DRIP_PASS_WALL_MS - 60_000).toISOString());
    await run("UPDATE external_effect_request SET state = 'EXECUTED', executed_at = ?2 WHERE id = ?1", m.effect_request_id, NOW.toISOString());
    await drip();
    expect(toBrands()).toEqual([]);
    expect((await msg("deadpass", 0))!.state).toBe("SENT");
    expect((await dealRow("deadpass")).drip_step).toBe(1);
  });

  it("an approved email with no claim goes once, and a second pass sends nothing more", async () => {
    await approvedEmail("onceco");
    await drip();
    await drip(at(0.01));
    expect(toBrands().map((s) => s.to)).toEqual(["maya@brand.example"]);
    expect((await msg("onceco", 0))!.state).toBe("SENT");
  });

  it("the daily run sends no brand email; the drip pass does", async () => {
    // February's switch deadline is today in this fixture: its backup topic would change the pitch she approved.
    await run("UPDATE tlc_event SET switch_deadline = '2027-01-15' WHERE id = 'tlc_2027-02'");
    await approvedEmail("dailyco");
    await runTlcDaily(env, NOW);
    expect(toBrands()).toEqual([]);
    expect((await msg("dailyco", 0))!.state).toBe("AWAITING_APPROVAL");
    await drip();
    expect(toBrands().map((s) => s.to)).toEqual(["maya@brand.example"]);
  });
});

/*
 * A LOST REPLY IS NEVER A REASON TO SEND AGAIN (28 Dec 2026). The mail service may have taken the message, so the row
 * is parked for a person to check the Sent mail: no second copy, no second approval card.
 */
describe("a send whose answer was lost is parked, never sent or drafted again", () => {
  const cards = () => one("SELECT (SELECT COUNT(*) FROM external_effect_request) AS requests, (SELECT COUNT(*) FROM approval_card) AS cards");

  for (const answer of ["lost", 500] as const) {
    it(`Gmail's answer is ${answer}: one send, no new card, and the roundup says check Sent`, async () => {
      const id = await approvedEmail("lostco");
      const before = await cards();
      gmail = answer;
      await drip();
      gmail = "ok";
      await drip(at(0.1));
      await drip(at(10));
      expect(toBrands()).toHaveLength(1);
      expect(await cards()).toEqual(before);
      const m = (await msg("lostco", 0))!;
      expect(m).toMatchObject({ id, state: "HELD" });
      expect(m.held_reason).toMatch(/^Send unconfirmed: check the Sent mail/);
      const said = JSON.stringify(await buildRoundup(env, at(0.1)));
      expect(said).toContain("may or may not have gone");
      expect(said).not.toContain("did not send");
    });
  }

  it("a clear refusal by the mail service may still be drafted again, and waits for a new yes", async () => {
    await approvedEmail("refusedco");
    const before = (await msg("refusedco", 0))!;
    const filed = await cards();
    gmail = 400;
    await drip();
    // The same pass writes it again on a new card; the refusal stays on the record.
    const m = (await msg("refusedco", 0))!;
    expect(m.state).toBe("AWAITING_APPROVAL");
    expect(m.effect_request_id).not.toBe(before.effect_request_id);
    expect(m.approval_card_id).not.toBe(before.approval_card_id);
    expect(await cards()).not.toEqual(filed);
    const failed = await one<{ payload_json: string }>("SELECT payload_json FROM event_record WHERE event_type = 'effect.failed' AND object_id = ?1", before.effect_request_id);
    expect(failed!.payload_json).toContain("HTTP 400");
    // The refused request keeps its attempt: nothing was handed to anyone.
    expect(await one("SELECT state FROM external_effect_request WHERE id = ?1", before.effect_request_id)).not.toEqual({ state: "FAILED" });
    // The new card has no yes yet, so another pass sends nothing.
    gmail = "ok";
    await drip(at(0.1));
    expect((await msg("refusedco", 0))!.state).toBe("AWAITING_APPROVAL");
    expect(toBrands()).toEqual([]);
    // What the roundup says while a refused row has not been written again yet.
    await run("UPDATE tlc_drip_message SET state = 'FAILED', held_reason = 'Gmail refused it: HTTP 400' WHERE id = ?1", m.id);
    expect(JSON.stringify(await buildRoundup(env, NOW))).toContain("Wynn drafts them again for your approval");
  });

  it("a pass killed in the middle of a send leaves an email nothing sends again", async () => {
    const id = await approvedEmail("midsend");
    const m = (await msg("midsend", 0))!;
    await run("UPDATE tlc_drip_message SET send_claimed_at = ?2 WHERE id = ?1", id, new Date(NOW.getTime() - DRIP_PASS_WALL_MS - 60_000).toISOString());
    // What the door leaves behind when the Worker dies between the call to Gmail and its answer.
    await run("UPDATE external_effect_request SET state = 'FAILED' WHERE id = ?1", m.effect_request_id);
    await drip();
    expect(toBrands()).toEqual([]);
    expect((await msg("midsend", 0))!.held_reason).toMatch(/^Send unconfirmed/);
  });

  it("a pitch follow-up whose answer was lost says check Sent, and is not sent again", async () => {
    await approvedEmail("pitchco");
    const m = (await msg("pitchco", 0))!;
    // The approved, unsent request becomes the pitch follow-up's own, so the send reaches the mail service.
    await run("DELETE FROM tlc_drip_message WHERE id = ?1", m.id);
    // A follow-up is a reply on the brand's conversation: it carries the thread and the message it answers.
    for (const [table, key] of [["external_effect_request", "id"], ["tlc_approved_email", "request_id"]]) {
      await run(`UPDATE ${table} SET payload_json = json_set(payload_json, '$.gmail_thread_id', 'th_pitch', '$.in_reply_to', 'first@brand.example') WHERE ${key} = ?1`, m.effect_request_id);
    }
    await run("UPDATE tlc_deal SET next_send_at = NULL WHERE id = 'pitchco'");
    await insert("tlc_pitch_followup", { deal_id: "pitchco", subject: "s", body: "b", state: "AWAITING_APPROVAL", effect_request_id: m.effect_request_id, approval_card_id: m.approval_card_id });
    gmail = "lost";
    await drip();
    gmail = "ok";
    await drip(at(0.1));
    expect(toBrands()).toHaveLength(1);
    const f = await one<{ state: string; held_reason: string }>("SELECT state, held_reason FROM tlc_pitch_followup WHERE deal_id = 'pitchco'");
    expect(f!.state).toBe("FAILED");
    expect(f!.held_reason).toMatch(/^Send unconfirmed: check the Sent mail/);
    expect(JSON.stringify(await buildRoundup(env, at(0.1)))).toContain("may or may not have gone");
  });
});
