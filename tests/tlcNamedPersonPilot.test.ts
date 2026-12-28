import { DRIP_DEPS } from "./helpers/tlcSamplesPdf";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { createTestDb, setPlanMoney, disposeTestDb, makeTestEnv, splitSqlStatements, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import type { Env } from "../src/worker/env";
import * as ai from "../src/worker/ai/runAi";
import { applyGoNoGo, categoryRival, contentHashes, fileDraft, NAMES_CARD_PREFIX, runDrip, runDripPass, runTlcCard, runTlcDaily, type TlcDealRow, type TlcEventRow } from "../src/worker/services/learningClub";
import { namesWanted, personCleared, type NameDeps } from "../src/worker/services/tlcNamedPerson";
import { applyOwnerContact } from "../src/worker/services/tlcOwnerInstruction";
import { handleMustPitch } from "../src/worker/services/tlcMustPitch";
import { promoteProspects, readyCount, startedThisWeek } from "../src/worker/services/tlcVolume";
import { sendDraftNotice, unlistedDrafts } from "../src/worker/services/tlcDraftNotice";
import { PILOT_INVITE, processBrandReplies } from "../src/worker/services/tlcBrandReply";
import { buildRoundup } from "../src/worker/services/tlcRoundup";
import { teamResults } from "../src/worker/services/chiefTools";
import { renderBrandPitch } from "../src/shared/tlc/pitch";
import { PILOT_WORDS, withPilotLine } from "../src/shared/tlc/pilot";
import { MONEY_WORDS } from "../src/shared/tlc/brandReply";
import { FOLLOW_UPS_OFF } from "../src/shared/tlc/learningClub";
import { seeHeld } from "./helpers/ownerPage";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));
// Her "approved" is read by the stand-in model, as in tlcBrandReply.test.ts.
vi.mock("../src/worker/services/inboundRead", async (orig) => (await import("./helpers/standInModel")).withStandIn(await orig()));

/**
 * WYNN WRITES ONLY TO A NAMED PERSON, AND FEBRUARY IS A FREE PILOT (owner, 13 Dec 2026; migration 0331). Fake brands,
 * people and addresses only. The model that reads a name is a fake here: "down" is null, exactly what a failed run gives.
 */
let t: TestDb;
let env: Env;
const NOW = new Date("2026-12-15T13:30:00.000Z");
const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
const sends: Array<{ to: string; subject: string; text: string; held?: true }> = [];
seeHeld((n) => sends.push({ to: n.to, subject: n.subject, text: n.text, held: n.held }));
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const mailbox = gmailReadStub({ sentMail: true });

let mailDown = false;
const people: string[] = [];
const yes: NameDeps = { person: async (_e, i) => { people.push(i.name); return !/team/i.test(i.name); }, page: async () => "Partnerships: Maya Chen maya@brand.example, Rhode Team team@brand.example" };
const modelDown: NameDeps = { ...yes, person: async () => null };
const drip = (now = NOW, names: NameDeps = yes) => runDrip(env, now, "west-peek", { ...DRIP_DEPS, mailbox: null, names });

beforeAll(() => {
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const read = mailbox(String(url));
    if (read) return read;
    const u = String(url);
    if (u.startsWith("https://api.neverbounce.com/")) return Response.json({ status: "success", result: "valid" });
    if (u === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "ya29.test" });
    if (u.endsWith("/messages/send")) {
      const raw = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString();
      sends.push({ to: /^To: (.*)$/m.exec(raw)?.[1] ?? "", subject: /^Subject: (.*)$/m.exec(raw)?.[1] ?? "", text: raw });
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
  await setPlanMoney(env);
  await run("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', 'sequoia@westpeek.ventures', 'Sequoia Taylor', 'ACTIVE')");
  await run("UPDATE tlc_must_pitch SET removed_at = '2026-12-01' WHERE removed_at IS NULL");
  const backup = JSON.stringify({ topic: "Find Your Voice: AI for creators", angle: "Guests make a short piece with AI tools.", packet: { hands_on: "Each guest makes a short piece." }, categories: [{ category: "Voice AI", why: "fits", example_brands: [] }], seats_min: 30, seats_max: 40 });
  for (const [m, d, topic, sw, go] of [["2027-02", "2027-02-11", "Fragrance Lab", "2026-12-15", "2026-12-18"], ["2027-03", "2027-03-18", "Build Your Own AI Agent", "2027-01-15", "2027-01-28"]] as const) {
    await run("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, backup_json, switch_deadline, go_no_go_date) VALUES (?1, ?2, ?3, 'EVENING', ?4, 'A hands-on evening.', 'TOPIC_READY', '[]', ?5, ?6, ?7, ?8)", `tlc_${m}`, m, d, topic, m.replace("-", "").padEnd(32, "c"), backup, sw, go);
  }
  sends.length = 0;
  mailDown = false;
  people.length = 0;
});
afterEach(async () => { await disposeTestDb(t); });

async function run(sql: string, ...b: unknown[]): Promise<void> { await t.db.prepare(sql).bind(...b).run(); }
const one = <T = Record<string, unknown>>(sql: string, ...b: unknown[]) => t.db.prepare(sql).bind(...b).first<T>();
const event = (m: string) => one<TlcEventRow>("SELECT * FROM tlc_event WHERE id = ?1", `tlc_${m}`).then((e) => e!);
const dealRow = (id: string) => one<TlcDealRow>("SELECT * FROM tlc_deal WHERE id = ?1", id).then((d) => d!);
async function insert(table: string, row: Record<string, unknown>): Promise<void> {
  const k = Object.keys(row);
  await run(`INSERT INTO ${table} (${k.join(", ")}) VALUES (${k.map((_, i) => `?${i + 1}`).join(", ")})`, ...k.map((x) => row[x]));
}
async function deal(id: string, o: Record<string, unknown> = {}): Promise<string> {
  await insert("tlc_deal", { id, event_id: "tlc_2027-03", brand: id, category: null, contact_name: null, contact_email: `hello@${id}.example`, contact_source_url: "https://brand.example/team", next_send_at: NOW.toISOString(), created_at: at(-3).toISOString(), ...o });
  return id;
}
/** A brand emailed three days ago whose second email is due now. */
const emailed = async (id: string, o: Record<string, unknown> = {}) => {
  await deal(id, { stage: "PITCHED", drip_step: 1, first_sent_at: at(-3).toISOString(), last_sent_at: at(-3).toISOString(), ...o });
  await insert("tlc_drip_message", { id: `m0_${id}`, deal_id: id, step: 0, subject: `${id} + a small room in New York`, body: "x", state: "SENT", sent_at: at(-3).toISOString() });
  return id;
};
const prospect = (id: string, o: Record<string, unknown> = {}) => insert("tlc_prospect", { id, event_id: "tlc_2027-03", brand: id, band: "PARTNER", category: null, contact_name: null, contact_email: `hello@${id}.example`, contact_source_url: "https://brand.example/team", ...o });
const MAYA = { contact_name: "Maya Chen", contact_email: "maya@brand.example" };
const TEAM = { contact_name: "Rhode Team", contact_email: "team@brand.example" };
async function openGate(): Promise<void> {
  const h = await contentHashes(env);
  await run("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2), ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value", h.pitch, h.playbook);
  await run("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')");
}
/** The data statements of 0331 on the club as it stands in production; its columns and table are already there. */
async function migrate0331(): Promise<void> {
  for (const s of splitSqlStatements(readFileSync(new URL("../migrations/0331_tlc_named_person_and_pilot.sql", import.meta.url), "utf8"))) {
    if (!/^(?:\s*--[^\n]*\n|\s)*(?:ALTER|CREATE)\b/i.test(s)) await t.db.prepare(s).run();
  }
}
const held = (id: string) => one<{ state: string; held_reason: string }>("SELECT state, held_reason FROM tlc_drip_message WHERE deal_id = ?1 ORDER BY step DESC LIMIT 1", id);
const toBrands = () => sends.filter((s) => /\.example/.test(s.to));

describe("1 · only a named person is written to", () => {
  const contact = { brand: "Rhode", contact_source_url: "https://brand.example/team" };
  it("requests a boolean model answer and waits on prose or invalid JSON fields", async () => {
    const result = (output_text: string, status = "COMPLETED") =>
      ({ run: { status, output_text } }) as ai.AIRunResult;
    const model = vi.spyOn(ai, "runAi")
      .mockResolvedValueOnce(result('My guess: {"is_person": true}'))
      .mockResolvedValueOnce(result('{"is_person": "true"}'))
      .mockResolvedValueOnce(result('{"is_person": true}', "FAILED"))
      .mockResolvedValueOnce(result('{"is_person": false}'))
      .mockResolvedValueOnce(result('{"is_person": true}'));
    const check = (person = MAYA) => personCleared(env, { ...contact, ...person }, true, NOW, { page: yes.page });
    try {
      for (let i = 0; i < 3; i++) expect(await check()).toHaveProperty("wait");
      expect(await one("SELECT 1 FROM tlc_person_check")).toBeNull();
      expect(await check({ contact_name: "Acme Team", contact_email: "acme@brand.example" })).toHaveProperty("needsName");
      expect(await check()).toEqual({ ok: true });
      const output = model.mock.calls[0]?.[1].output;
      expect(output?.schema.safeParse({ is_person: true }).success).toBe(true);
      expect(output?.schema.safeParse({ is_person: "true" }).success).toBe(false);
    } finally {
      model.mockRestore();
    }
  });

  it("a person shown on the page with a fitting role passes, wherever the address came from; a team, an empty name, a name not on the page or a shared inbox does not", async () => {
    expect(await personCleared(env, { ...contact, ...MAYA }, true, NOW, yes)).toEqual({ ok: true });
    expect(await personCleared(env, { ...contact, ...TEAM }, true, NOW, yes)).toHaveProperty("needsName");
    expect(await personCleared(env, { ...contact, contact_name: "  ", contact_email: "press@brand.example" }, true, NOW, yes)).toHaveProperty("needsName");
    expect(await personCleared(env, { ...contact, contact_name: "Omar Reyes", contact_email: "maya@brand.example" }, true, NOW, yes)).toHaveProperty("needsName");
    // 15 Dec 2026 ("Loosen the rule"): the page shows the person and their role; the address may come from elsewhere.
    expect(await personCleared(env, { ...contact, contact_name: "Maya Chen", contact_email: "maya.chen@brand.example" }, true, NOW, yes)).toEqual({ ok: true });
    // ...but never a shared inbox, even with her name on it, and never a name shown with no fitting role.
    expect(await personCleared(env, { ...contact, contact_name: "Maya Chen", contact_email: "press@brand.example" }, true, NOW, yes)).toEqual({ ok: false, needsName: "press@brand.example is a shared inbox, not Maya Chen's own address" });
    expect(await personCleared(env, { ...contact, contact_name: "Maya Chen", contact_email: "hello@brand.example" }, false, NOW, yes)).toHaveProperty("needsName");
    expect(await personCleared(env, { ...contact, contact_name: "Maya Chen", contact_email: "mc@brand.example" }, true, NOW, { ...yes, page: async () => "Thanks to everyone who came. Maya Chen was at table four with friends." })).toHaveProperty("needsName");
    // Read once, then kept.
    people.length = 0;
    expect(await personCleared(env, { ...contact, ...MAYA }, true, NOW, modelDown)).toEqual({ ok: true });
  });

  it("no model, or no page, is waiting: never named, and nothing is stored as a yes", async () => {
    expect(await personCleared(env, { ...contact, ...MAYA }, true, NOW, modelDown)).toHaveProperty("wait");
    expect(await personCleared(env, { ...contact, ...MAYA }, true, NOW, { ...yes, person: async () => { throw new Error("down"); } })).toHaveProperty("wait");
    expect(await personCleared(env, { ...contact, ...MAYA }, true, NOW, { ...yes, page: async () => null })).toHaveProperty("wait");
    await openGate();
    await deal("waits", { contact_name: "Lee Ortiz", contact_email: "lee@brand.example" });
    const out = await drip(NOW, modelDown);
    expect(out.nameWaiting).toEqual(["waits"]);
    expect(await one("SELECT 1 FROM tlc_drip_message WHERE deal_id = 'waits'")).toBeNull();
    expect((await dealRow("waits")).next_send_at).not.toBeNull();
  });

  it("listed brands: the named one is queued; the unnamed and the team stay on the list, not dropped, and do not read as ready", async () => {
    await prospect("named", MAYA);
    await prospect("teamonly", TEAM);
    await prospect("inbox");
    const out = await promoteProspects(env, NOW, "west-peek", fetch, yes);
    expect(out.promoted).toEqual(["named (March 2027)"]);
    expect(out.needsName).toHaveLength(2);
    expect((await one<{ n: number }>("SELECT COUNT(*) AS n FROM tlc_prospect WHERE dropped_reason IS NULL AND promoted_at IS NULL"))!.n).toBe(2);
    expect(await readyCount(env, "tlc_2027-03")).toBe(0);
    expect((await namesWanted(env, "tlc_2027-03", NOW)).map((w) => w.id).sort()).toEqual(["inbox", "teamonly"]);
  });

  it("a must-pitch brand whose page names nobody is a way-in item, never queued to its inbox", async () => {
    await run("INSERT INTO tlc_must_pitch (id, month, brand, reason, added_by) VALUES ('mp1', '2027-03', 'Acme', 'r', 'Sequoia')");
    const out = await handleMustPitch(env, { events: [{ id: "tlc_2027-03", month: "2027-03" }], existing: [], findings: [{ brand: "Acme", contact_name: "", contact_email: "partnerships@acme.example", contact_source_url: "https://acme.example/contact", pages_checked: [] }], firmScope: "west-peek", now: NOW }, async () => true, async () => "partnerships@acme.example");
    expect(out.queued).toEqual([]);
    expect(await one("SELECT state, why FROM tlc_way_in WHERE brand_key = 'acme'")).toEqual({ state: "OPEN", why: "no named person on the page" });
  });

  it("names research puts a person on the brand only when the page shows them with their role; not found stays listed; search down marks nothing", async () => {
    await prospect("found");
    await prospect("wrong");
    await prospect("worked");
    await deal("other", { stage: "STOPPED" });
    await run("UPDATE tlc_event SET pilot = 1 WHERE id = 'tlc_2027-02'");
    await runDripPass(env, NOW);
    const card = (await one<{ id: string; kind: string; title: string; firm_scope: string }>("SELECT * FROM work_card WHERE title LIKE ?1", `${NAMES_CARD_PREFIX}%`))!;
    const prompts: string[] = [];
    const go = (text: string, ok = true) => runTlcCard(env, card as never, { now: NOW, search: async (_e, _a, p) => { prompts.push(p); return { ok, text, detail: ok ? "ok" : "seat down" }; }, urlCheck: async () => true, pageText: yes.page, interpret: (async () => ({ ok: true, understood: "", steer: "", cannot: [] })) as never });
    await go("", false);
    expect((await one<{ n: number }>("SELECT COUNT(*) AS n FROM tlc_prospect WHERE name_checked_at IS NOT NULL OR contact_name IS NOT NULL"))!.n).toBe(0);
    await go(JSON.stringify({ contacts: [{ brand: "found", contact_name: "Maya Chen", contact_email: "maya@brand.example", contact_source_url: "https://brand.example/team" }, { brand: "wrong", contact_name: "Omar Reyes", contact_email: "omar@brand.example", contact_source_url: "https://brand.example/team" }, { brand: "worked", contact_name: "Maya Chen", contact_email: "", email_domain: "worked.example", contact_source_url: "https://brand.example/team" }] }));
    expect(prompts.at(-1)).toMatch(/partnerships, brand marketing, community or events/);
    expect(await one("SELECT contact_name, contact_email FROM tlc_prospect WHERE id = 'found'")).toEqual(MAYA);
    expect(await one("SELECT contact_name, dropped_reason FROM tlc_prospect WHERE id = 'wrong'")).toEqual({ contact_name: null, dropped_reason: null });
    // No address printed anywhere (owner, 15 Dec 2026): worked out from the name and domain; NeverBounce's first valid is the one used.
    expect(await one("SELECT contact_name, contact_email FROM tlc_prospect WHERE id = 'worked'")).toEqual({ contact_name: "Maya Chen", contact_email: "maya.chen@worked.example" });
    expect(await one("SELECT kind, pattern FROM tlc_address_guess WHERE email = 'maya.chen@worked.example'")).toEqual({ kind: "VALID", pattern: "first.last" });
    expect(await namesWanted(env, "tlc_2027-03", NOW)).toEqual([expect.objectContaining({ id: "found" })].slice(1));
  });
});

describe("2 · follow-ups to unnamed contacts are held", () => {
  it("held with a plain reason, sent mail untouched, and the next passes do not queue it again", async () => {
    await openGate();
    await emailed("inbox");
    await emailed("person", MAYA);
    const out = await drip();
    expect(out.heldForName).toEqual(["inbox"]);
    // Follow-ups are off (24 Dec 2026): the named person's is held too, and there is nothing to approve.
    expect(out.awaitingApproval).toBe(0);
    expect(out.followUpsOff).toEqual(["person"]);
    expect(await held("person")).toMatchObject({ state: "HELD", held_reason: FOLLOW_UPS_OFF });
    expect(await held("inbox")).toMatchObject({ state: "HELD", held_reason: expect.stringMatching(/no named partnership person/) });
    expect((await one<{ state: string }>("SELECT state FROM tlc_drip_message WHERE id = 'm0_inbox'"))!.state).toBe("SENT");
    // Even when something gives it a date again (an auto-reply's return date does), it stays held.
    await run("UPDATE tlc_deal SET next_send_at = ?1 WHERE id = 'inbox'", NOW.toISOString());
    for (const m of [30, 60]) {
      await drip(new Date(NOW.getTime() + m * 60_000));
      expect((await held("inbox"))!.state).toBe("HELD");
      expect((await held("person"))!.state).toBe("HELD");
    }
    expect(toBrands()).toEqual([]);
  });

  it("a follow-up already approved and waiting to go is held, not sent", async () => {
    await openGate();
    await emailed("inbox");
    const card = await fileDraft(env, await dealRow("inbox"), { subject: "s", text: "b" }, "west-peek", null, [], DRIP_DEPS.thread);
    await run("UPDATE approval_card SET state = 'approved' WHERE id = ?1", card);
    await drip();
    expect((await held("inbox"))!.state).toBe("HELD");
    expect(toBrands()).toEqual([]);
  });

  it("a held brand is not live: its category, its inbox and its place in the week are free for the next one", async () => {
    await emailed("held", { category: "Voice AI" });
    // The same inbox the next brand's person uses, held for another club.
    await emailed("heldfeb", { event_id: "tlc_2027-02", contact_email: "maya@brand.example" });
    await deal("heldnew", { category: "Video", created_at: NOW.toISOString() });
    const next = { ...(await dealRow("held")), id: "next", brand: "next" };
    expect(await categoryRival(env, next, NOW)).toBe("held");
    await drip();
    expect(await categoryRival(env, next, NOW)).toBeNull();
    expect(await startedThisWeek(env, "tlc_2027-03", NOW)).toBe(0);
    await prospect("next", { ...MAYA, category: "Voice AI" });
    const out = await promoteProspects(env, NOW, "west-peek", fetch, yes);
    expect(out.promoted).toContain("next (March 2027)");
    // A held brand that writes back is live again.
    await run("UPDATE tlc_deal SET stop_reason = 'REPLIED' WHERE id = 'held'");
    expect(await categoryRival(env, next, NOW)).toBe("held");
  });

  it("the approval email never lists a draft to an unnamed inbox", async () => {
    await openGate();
    await deal("inbox");
    await deal("person", MAYA);
    await fileDraft(env, await dealRow("inbox"), { subject: "to nobody", text: "b" });
    await fileDraft(env, await dealRow("person"), { subject: "to Maya", text: "b" });
    await run("INSERT INTO tlc_person_check VALUES ('maya chen', 'maya@brand.example', 1, 1, 'x')");
    expect((await unlistedDrafts(env, "west-peek")).map((d) => d.subject)).toEqual(["to Maya"]);
    await sendDraftNotice(env, NOW);
    expect(sends.map((s) => s.text).join()).not.toContain("to nobody");
  });

  it("a held brand she gives a contact for goes back on the drip, to her contact", async () => {
    await deal("acme");
    await drip();
    expect((await dealRow("acme")).hold_reason).toBe("NEEDS_NAME");
    await applyOwnerContact(env, { brand: "acme", brandKey: "acme", email: "ana@acme.example", contactName: "Ana Ruiz", angle: null, months: ["2027-03"] }, [{ id: "tlc_2027-03", month: "2027-03", topic: "x" }] as never, NOW);
    expect(await dealRow("acme")).toMatchObject({ hold_reason: null, contact_email: "ana@acme.example", next_send_at: expect.any(String) });
  });

  it("an address she gave, or one the brand's own reply sent us to, still goes to her for approval", async () => {
    await openGate();
    await deal("hers", { contact_source_url: "owner-supplied:Sequoia" });
    await deal("theirs", { contact_source_url: "brand-reply:abc" });
    const out = await drip();
    expect(out.newDrafts.map((d) => d.brand).sort()).toEqual(["hers", "theirs"]);
  });
});

describe("3 · February is a free pilot", () => {
  it("0331 gives February its backup topic and the pilot mark; March is untouched; a dropped club stays dropped", async () => {
    const march = await event("2027-03");
    await migrate0331();
    const feb = await event("2027-02");
    expect(feb).toMatchObject({ pilot: 1, topic: "Find Your Voice: AI for creators", seats_min: 25, seats_max: 25, status: "TOPIC_READY" });
    expect(JSON.parse(feb.packet_json!)).toEqual({ hands_on: "Each guest makes a short piece." });
    expect(JSON.parse(feb.backup_json!)).toMatchObject({ switched_from: "Fragrance Lab", applied_at: expect.any(String) });
    expect(await event("2027-03")).toEqual(march);
    await run("UPDATE tlc_event SET pilot = 0, status = 'CANCELLED' WHERE id = 'tlc_2027-02'");
    await migrate0331();
    expect(await event("2027-02")).toMatchObject({ pilot: 0, status: "CANCELLED" });
  });

  it("on and after 15 and 18 Dec it keeps its topic and goes ahead; Parker gets no room card until a sponsor agrees, then one; nothing else is opened", async () => {
    await migrate0331();
    // Even with another backup still unused, the pilot mark alone keeps the topic.
    await run("UPDATE tlc_event SET backup_json = json_set(json_remove(backup_json, '$.applied_at'), '$.topic', 'Another Topic') WHERE id = 'tlc_2027-02'");
    const febCards = async () => (await t.db.prepare("SELECT title, description FROM work_card WHERE kind = 'TLC_BOOKING_PACK' AND title LIKE '%February%'").all<{ title: string; description: string }>()).results;
    for (const day of ["2026-12-15", "2026-12-18"]) await runTlcDaily(env, new Date(`${day}T13:30:00Z`));
    // ROOMS WAIT FOR A SPONSOR (owner, 16 Dec 2026: "Pilot waits too"): no sponsor in writing, no room search.
    expect(await febCards()).toEqual([]);
    await deal("febsponsor", { event_id: "tlc_2027-02", stage: "PITCHED" });
    await runTlcDaily(env, new Date("2027-01-05T13:30:00Z"));
    expect(await febCards()).toEqual([]);
    await run("UPDATE tlc_deal SET stage = 'AGREED' WHERE id = 'febsponsor'");
    await runTlcDaily(env, new Date("2027-01-30T13:30:00Z"));
    expect(await event("2027-02")).toMatchObject({ topic: "Find Your Voice: AI for creators", status: "TOPIC_READY", dropped_at: null, swap_flagged_at: null });
    const cards = await febCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]!.description).toMatch(/books nothing/);
    expect(sends.filter((s) => /February/.test(s.subject))).toEqual([]);
  });

  it("without the pilot mark the same days switch and then drop it, and March keeps that rule", async () => {
    await runTlcDaily(env, NOW);
    expect((await event("2027-02")).topic).toBe("Find Your Voice: AI for creators");
    // No room-confirmed date is needed: the planned date's go/no-go drops it (owner, 25 Dec 2026).
    expect((await event("2027-02")).confirmed_date ?? null).toBeNull();
    expect(await applyGoNoGo(env, await event("2027-02"), at(3))).toBe(true);
    expect(await event("2027-02")).toMatchObject({ status: "CANCELLED" });
    await migrate0331();
    expect(await applyGoNoGo(env, await event("2027-03"), new Date("2027-01-28T13:30:00Z"))).toBe(true);
  });

  it("Wynn pitches brands for it like any club (16 Dec 2026), and everything about it says our first one, free, with no partner price", async () => {
    await migrate0331();
    await prospect("febbrand", { ...MAYA, event_id: "tlc_2027-02" });
    expect((await promoteProspects(env, NOW, "west-peek", fetch, yes)).promoted).toEqual([expect.stringMatching(/^febbrand/)]);
    const view = (pilot: boolean) => ({ priceUsd: 4321, topic: "Find Your Voice", angle: "x", month: "2027-02", eventDate: "2027-02-11", slot: "EVENING", whyNow: null, sources: [], categories: [], handsOn: null, takeHome: null, recap: null, ...(pilot ? { pilot } : {}) });
    expect(renderBrandPitch(view(true))).toContain(PILOT_WORDS);
    expect(renderBrandPitch(view(true))).not.toMatch(/\$\d/);
    expect(renderBrandPitch(view(true))).not.toMatch(/25\+|your goals|your product/);
    expect(renderBrandPitch(view(false))).toMatch(/\$\d/);
    expect(renderBrandPitch(view(false))).not.toContain(PILOT_WORDS);
    await openGate();
    await drip();
    // Since 16 Dec 2026 the pilot's pitch is drafted like any club's (for the brand promoted above), and still says
    // plainly it is our first one, free.
    const feb = (await one<{ body: string; state: string; held_reason: string | null }>("SELECT m.body, m.state, m.held_reason FROM tlc_drip_message m JOIN tlc_prospect p ON p.deal_id = m.deal_id WHERE p.id = 'febbrand'"))!;
    expect(feb.body).toContain(PILOT_WORDS);
    expect(feb.body).not.toMatch(/\$\d/);
    expect(feb.state).not.toBe("HELD");
    expect(feb.held_reason ?? "").not.toMatch(/free pilot/);
    expect(withPilotLine("Hi,\n\nx", { month: "2027-03", pilot: 0 })).toBe("Hi,\n\nx");
  });

  it("a free-room card opened before a sponsor agreed runs no search and emails nothing until one does", async () => {
    await migrate0331();
    await deal("febsponsor", { event_id: "tlc_2027-02", stage: "AGREED" });
    await runTlcDaily(env, NOW);
    const card = (await one("SELECT * FROM work_card WHERE title LIKE '%free room%'"))!;
    await run("UPDATE tlc_deal SET stage = 'DECLINED' WHERE id = 'febsponsor'");
    let searched = 0;
    sends.length = 0;
    const r = await runTlcCard(env, card as never, { now: NOW, search: async () => { searched += 1; return { ok: true, text: JSON.stringify({ rooms: [] }), detail: "" }; }, urlCheck: async () => true, interpret: (async () => ({ ok: true, understood: "", steer: "", cannot: [] })) as never });
    expect(r).toMatchObject({ finished: false, blocked: false });
    expect(searched).toBe(0);
    expect(sends).toEqual([]);
    expect((await event("2027-02")).booking_pack_at).toBeNull();
  });

  it("Parker's free-room card lists what is free and what is not, and books nothing; a search that failed is not an answer", async () => {
    await migrate0331();
    await deal("febsponsor", { event_id: "tlc_2027-02", stage: "AGREED" });
    await runTlcDaily(env, NOW);
    const card = (await one("SELECT * FROM work_card WHERE title LIKE '%free room%'"))!;
    const go = (ok: boolean) => runTlcCard(env, card as never, { now: NOW, search: async () => ({ ok, text: JSON.stringify({ rooms: [{ name: "Library Room B", url: "https://library.example/b", how_to_ask: "the form on the page", free: "the room and wifi", not_free: "a security guard after hours" }, { name: "Dead Page Hall", url: "https://dead.example", free: "all" }] }), detail: "seat down" }), urlCheck: async (u) => !u.includes("dead"), interpret: (async () => ({ ok: true, understood: "", steer: "", cannot: [] })) as never });
    sends.length = 0;
    expect((await go(false)).finished).toBe(false);
    expect(sends).toEqual([]);
    mailDown = true;
    expect((await go(true)).finished).toBe(false);
    expect((await event("2027-02")).booking_pack_at).toBeNull();
    mailDown = false;
    expect((await go(true)).finished).toBe(true);
    const mail = sends.at(-1)!;
    expect(mail.to).toBe("sequoia@westpeek.ventures");
    expect(mail.held, "her step: emailed, not held").toBeUndefined();
    expect(mail.text).toContain("the room and wifi");
    expect(mail.text).toContain("a security guard after hours");
    expect(mail.text).not.toContain("Dead Page Hall");
  });
});

describe("4 · Pinecone gets one invitation, drafted for her", () => {
  const price = { id: "tbr_price", deal_id: "pine", brand_message_id: "their-msg@mail.example", their_subject: "Re: hello", their_text: "How much is this?", received_at: at(-41).toISOString(), intent: "QUESTION", draft_subject: "Re: Pinecone + a small room in New York", draft_body: "Lead is $9,000", state: "SENT", kind: "PROPOSAL", sent_at: at(-35).toISOString(), send_to: "ana@pine.example", send_cc_json: '["mo@pine.example"]' };
  beforeEach(async () => {
    await emailed("pine", { brand: "Pinecone", contact_name: "Mo Diaz", contact_email: "mo@pine.example", stop_reason: "REPLIED", next_send_at: null, people_json: JSON.stringify({ "ana@pine.example": { name: "Ana Ruiz", role: "VP Marketing" } }) });
    await insert("tlc_brand_reply", price);
    // An invitation names a date, so it is written only once a room has confirmed one.
    await t.db.prepare("UPDATE tlc_event SET confirmed_date = event_date WHERE id = 'tlc_2027-02'").run(); // February is the pilot once 0331 runs
  });
  const invite = () => t.db.prepare("SELECT * FROM tlc_brand_reply WHERE kind = ?1").bind(PILOT_INVITE).all<Record<string, string>>().then((r) => r.results);

  it("one draft, same people and subject, the free pilot, no price, emailed to her alone; nothing goes to the brand", async () => {
    await migrate0331();
    await processBrandReplies(env, NOW, "west-peek", { mailbox: null });
    await processBrandReplies(env, at(1), "west-peek", { mailbox: null });
    const rows = await invite();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "NOTIFIED", send_to: "ana@pine.example", send_cc_json: '["mo@pine.example"]', draft_subject: price.draft_subject });
    expect(rows[0]!.draft_body).toMatch(/^Hi Ana,/);
    expect(rows[0]!.draft_body).toContain("Thursday, February 11");
    expect(rows[0]!.draft_body).toContain(PILOT_WORDS);
    expect(rows[0]!.draft_body).not.toMatch(MONEY_WORDS);
    expect(sends.map((s) => s.to)).toEqual(["sequoia@westpeek.ventures"]);
  });

  it("her approved sends it on their conversation, and not before", async () => {
    await migrate0331();
    // The outside-email list alone: an answer she approves does not wait for the new pitch's approval.
    await run("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')");
    // Brand sending is on: with it off, her approved answer waits (TLC fix 4).
    await run("INSERT INTO tlc_setting (key, value) VALUES ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    await processBrandReplies(env, NOW, "west-peek", { mailbox: null });
    const { applyBrandReplyApproval } = await import("../src/worker/services/tlcBrandReply");
    // As drafted it still asks about the quarterly series, which the next test holds back; drop that line here.
    await run("UPDATE tlc_brand_reply SET draft_body = replace(draft_body, ?1, '') WHERE kind = ?2", "And is the quarterly series still interesting to you? A one-line reply is plenty.", PILOT_INVITE);
    const row = (await invite())[0]!;
    const queries: string[] = [];
    const thread = async (_e: Env, w: { query: string } | { id: string }) => { queries.push(JSON.stringify(w)); return { threadId: "th_1", messageId: "<their-msg@mail.example>", references: [], subject: "Re: hello" } as never; };
    expect(toBrands()).toEqual([]);
    const said = await applyBrandReplyApproval(env, { fromHeader: "Her <sequoia@westpeek.ventures>", authenticationResults: `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=westpeek.ventures header.s=s1; spf=pass smtp.mailfrom=sequoia@westpeek.ventures; dmarc=pass header.from=westpeek.ventures`, subject: `Re: ${row.notice_ref}`, body: `approved\n\nRef ${row.notice_ref}` }, { now: at(0.1), mailbox: null, thread });
    expect(said.handled).toBe(true);
    expect(queries.join()).toContain("rfc822msgid:their-msg@mail.example\"");
    expect(toBrands().map((s) => s.to)).toEqual(["ana@pine.example"]);
  });

  it("as drafted it does not go even on her yes: it still asks about the old quarterly series", async () => {
    await migrate0331();
    await run("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')");
    await run("INSERT INTO tlc_setting (key, value) VALUES ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    await processBrandReplies(env, NOW, "west-peek", { mailbox: null });
    const { applyBrandReplyApproval } = await import("../src/worker/services/tlcBrandReply");
    const row = (await invite())[0]!;
    expect(row.draft_body).toContain("quarterly series");
    const said = await applyBrandReplyApproval(env, { fromHeader: "Her <sequoia@westpeek.ventures>", authenticationResults: `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=westpeek.ventures header.s=s1; spf=pass smtp.mailfrom=sequoia@westpeek.ventures; dmarc=pass header.from=westpeek.ventures`, subject: `Re: ${row.notice_ref}`, body: `approved\n\nRef ${row.notice_ref}` }, { now: at(0.1), mailbox: null, thread: async () => ({ threadId: "th_1", messageId: "<their-msg@mail.example>", references: [], subject: "Re: hello" }) as never });
    expect(said.detail).toContain("old six-evening series");
    expect(toBrands()).toEqual([]);
  });

  it("waits, written to nobody, while no room has confirmed the date", async () => {
    await migrate0331();
    await run("UPDATE tlc_event SET confirmed_date = NULL WHERE pilot = 1");
    await processBrandReplies(env, NOW, "west-peek", { mailbox: null });
    expect(await invite()).toEqual([]);
    const order = await t.db.prepare("SELECT value FROM tlc_setting WHERE key LIKE 'brand_pilot_invite:%'").first<{ value: string }>();
    expect(order!.value).toContain("ARMED");
  });

  it("is cancelled once the 2027 plan's words are loaded", async () => {
    await migrate0331();
    await run("INSERT INTO tlc_words (deal_id, slot, subject, body) VALUES ('pine', 'E1', 'A made-up question', 'A made-up note.')");
    await processBrandReplies(env, NOW, "west-peek", { mailbox: null });
    expect(await invite()).toEqual([]);
    const order = await t.db.prepare("SELECT value FROM tlc_setting WHERE key LIKE 'brand_pilot_invite:%'").first<{ value: string }>();
    expect(order!.value).toContain("the 2027 plan replaced this invitation");
  });

  it("is cancelled when they wrote back or no pilot is coming", async () => {
    await migrate0331();
    await insert("tlc_brand_reply", { ...price, id: "tbr_new", brand_message_id: "new@mail.example", received_at: at(-1).toISOString(), kind: "ANSWER", state: "CLOSED", sent_at: null });
    await processBrandReplies(env, NOW, "west-peek", { mailbox: null });
    expect(await invite()).toEqual([]);
    await run("DELETE FROM tlc_brand_reply WHERE id = 'tbr_new'");
    await run("UPDATE tlc_setting SET value = '{\"state\":\"ARMED\"}' WHERE key LIKE 'brand_pilot_invite:%'");
    await run("UPDATE tlc_event SET pilot = 0");
    await processBrandReplies(env, NOW, "west-peek", { mailbox: null });
    expect(await invite()).toEqual([]);
  });
});

describe("5 · the roundup and the team's results tell the truth", () => {
  it("how many brands wait for a person, and February a free pilot with no sponsor target", async () => {
    await migrate0331();
    await prospect("a");
    await prospect("b");
    await emailed("inbox");
    await drip();
    await env.WP_OS_DB.prepare("UPDATE tlc_event SET confirmed_date = event_date WHERE month = '2027-03'").run(); // March has its room
    const r = await buildRoundup(env, NOW);
    const all = r.sections.flatMap((s) => s.bullets).join("\n");
    expect(all).toMatch(/2 listed brands wait for a named person, and the emails to 1 more are held/);
    const feb = r.sections.find((s) => s.label.startsWith("February"))!.bullets.join("\n");
    expect(feb).toContain(PILOT_WORDS);
    expect(feb).not.toMatch(/goal|Go\/no-go|Topic switch|\$/);
    expect(r.sections.find((s) => s.label.startsWith("March"))!.bullets.join("\n")).toMatch(/Go\/no-go/);
    const clubs = (await teamResults(env, NOW)).learningClub.clubs as Array<Record<string, unknown>>;
    expect(clubs.find((c) => c.month === "2027-02")).toMatchObject({ status: "PILOT", go_no_go_date: null });
    expect(clubs.find((c) => c.month === "2027-03")).toMatchObject({ status: "TOPIC_READY", go_no_go_date: "2027-01-28", held_until_someone_is_named: 1 });
  });
});
