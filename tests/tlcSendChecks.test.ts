import { DRIP_DEPS } from "./helpers/tlcSamplesPdf";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { createTestDb, setPlanMoney, disposeTestDb, makeTestEnv, splitSqlStatements, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import type { Env } from "../src/worker/env";
import { applyGoNoGo, contentHashes, OPEN_FOR_SPONSORS_SQL, runDrip, type TlcEventRow } from "../src/worker/services/learningClub";
import { dripHoldReason, prospectCapWait, prospectRoom, replyClubBlock } from "../src/worker/services/tlcSendChecks";
import { promoteProspects } from "../src/worker/services/tlcVolume";
import { MAX_ACTIVE_PROSPECTS } from "../src/worker/services/tlcOutreach";
import { BRAND_MAILING_ADDRESS } from "../src/shared/tlc/brandFooter";
import type { NameDeps } from "../src/worker/services/tlcNamedPerson";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));

/**
 * TLC FIX 3 OF 5 (15 Dec 2026): THE DEC 14 RULES RUN WHERE MAIL ACTUALLY GOES. The stage rule, the shared-inbox ban, the
 * ten-brand cap and the pilot rule are asked by the drip when it writes a draft and again before it sends one, by the
 * reply path before it files an answer, and by Wynn's list before it adds a brand. A club opens for sponsors once its
 * topic is ready, not at Lock. Fake brands, people and addresses only.
 */
let t: TestDb;
let env: Env;
const NOW = new Date("2026-12-15T13:30:00.000Z");
const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
const sends: Array<{ to: string; subject: string }> = [];
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const mailbox = gmailReadStub({ sentMail: true });
/** Every name here is a person, and the page shows each name with its address. */
const names: NameDeps = {
  person: async () => true,
  page: async () => "Partnerships: Maya Chen maya@brand.example, Maya Chen partnerships@brand.example, Lee Ortiz lee@brand.example",
};
const drip = (now = NOW) => runDrip(env, now, "west-peek", { ...DRIP_DEPS, mailbox: null, names });

beforeAll(() => {
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const read = mailbox(String(url));
    if (read) return read;
    const u = String(url);
    if (u.startsWith("https://api.neverbounce.com/")) return Response.json({ status: "success", result: "valid" });
    if (u === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "ya29.test" });
    if (u.endsWith("/messages/send")) {
      const raw = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString();
      sends.push({ to: /^To: (.*)$/m.exec(raw)?.[1] ?? "", subject: /^Subject: (.*)$/m.exec(raw)?.[1] ?? "" });
      return Response.json({ id: `gm_${sends.length}` });
    }
    if (u.includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string };
      sends.push({ to: String(b.to), subject: b.subject });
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
  for (const [m, d, go] of [["2027-02", "2027-02-11", "2026-12-18"], ["2027-03", "2027-03-18", "2027-01-28"]] as const) {
    await run("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, go_no_go_date) VALUES (?1, ?2, ?3, 'EVENING', 'Build Your Own AI Agent', 'A hands-on evening.', 'TOPIC_READY', '[]', ?4, ?5)", `tlc_${m}`, m, d, m.replace("-", "").padEnd(32, "c"), go);
  }
  sends.length = 0;
});
afterEach(async () => { await disposeTestDb(t); });

async function run(sql: string, ...b: unknown[]): Promise<void> { await t.db.prepare(sql).bind(...b).run(); }
const one = <T = Record<string, unknown>>(sql: string, ...b: unknown[]) => t.db.prepare(sql).bind(...b).first<T>();
const event = (m: string) => one<TlcEventRow & { stage: string | null }>("SELECT * FROM tlc_event WHERE id = ?1", `tlc_${m}`).then((e) => e!);
async function insert(table: string, row: Record<string, unknown>): Promise<void> {
  const k = Object.keys(row);
  await run(`INSERT INTO ${table} (${k.join(", ")}) VALUES (${k.map((_, i) => `?${i + 1}`).join(", ")})`, ...k.map((x) => row[x]));
}
const MAYA = { contact_name: "Maya Chen", contact_email: "maya@brand.example" };
async function deal(id: string, o: Record<string, unknown> = {}): Promise<string> {
  await insert("tlc_deal", { id, event_id: "tlc_2027-03", brand: id, category: null, ...MAYA, contact_source_url: "https://brand.example/team", next_send_at: NOW.toISOString(), created_at: at(-3).toISOString(), ...o });
  return id;
}
/** A brand written to a month ago that is still in play: it counts toward the club's ten. */
const inPlay = (i: number) => deal(`live${i}`, { stage: "PITCHED", drip_step: 4, contact_name: `Pat Lane${i}`, contact_email: `pat${i}@live${i}.example`, first_sent_at: at(-30).toISOString(), last_sent_at: at(-16).toISOString(), next_send_at: null });
async function openGate(): Promise<void> {
  const h = await contentHashes(env);
  await run("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2), ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value", h.pitch, h.playbook);
  await run("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')");
}
const message = (id: string) => one<{ state: string; held_reason: string | null }>("SELECT state, held_reason FROM tlc_drip_message WHERE deal_id = ?1 ORDER BY step DESC LIMIT 1", id);
const toBrands = () => sends.filter((s) => /\.example/.test(s.to));

describe("the rules themselves", () => {
  const club = { id: "c", status: "TOPIC_READY", stage: null, pilot: 0 };
  const person = { contact_email: "maya@brand.example", contact_source_url: "https://brand.example/team" };
  it("a club whose topic is ready is open for sponsors; a month is fine, a day or weekday is not", () => {
    expect(dripHoldReason(club, person, "In March 2027 we are hosting The Learning Club.")).toBeNull();
    expect(dripHoldReason({ ...club, stage: "IDEA" }, person, "In March 2027.")).toBeNull();
    expect(dripHoldReason(club, person, "Join us on Thursday, March 18.")).toMatch(/month \+ year only/);
    // The mailing-address footer is ours, never read as a date.
    expect(dripHoldReason(club, person, `In March 2027.\n\n${BRAND_MAILING_ADDRESS}`)).toBeNull();
  });
  it("a club with no topic ready, or a cancelled or finished club, is never pitched; a free pilot is pitched like any club (16 Dec 2026)", () => {
    expect(dripHoldReason({ ...club, status: "PLANNING", stage: "IDEA" }, person, "x")).toMatch(/stage IDEA/);
    expect(dripHoldReason({ ...club, stage: "CANCELLED" }, person, "x")).toMatch(/stage CANCELLED/);
    expect(dripHoldReason({ ...club, status: "DONE", stage: "DONE" }, person, "x")).toMatch(/stage DONE/);
    expect(dripHoldReason({ ...club, pilot: 1 }, person, "x")).toBeNull();
    // Every other check still holds for it: a shared inbox and a calendar day stop a pilot's pitch too.
    expect(dripHoldReason({ ...club, pilot: 1 }, { ...person, contact_email: "info@brand.example" }, "x")).toMatch(/shared inbox/);
    expect(dripHoldReason({ ...club, pilot: 1 }, person, "Join us on Thursday, March 18.")).toMatch(/month \+ year only/);
  });
  it("a shared inbox is never written to, unless she gave it or the brand's own reply sent us there", () => {
    for (const box of ["info", "hello", "partnerships", "sales"]) {
      expect(dripHoldReason(club, { ...person, contact_email: `${box}@brand.example` }, "x")).toMatch(/shared inbox/);
    }
    expect(dripHoldReason(club, { contact_email: "hello@brand.example", contact_source_url: "owner-supplied:Sequoia" }, "x")).toBeNull();
    expect(dripHoldReason(club, { contact_email: "hello@brand.example", contact_source_url: "brand-reply:abc" }, "x")).toBeNull();
  });
});

describe("a club opens for sponsors once its topic is ready, not at Lock", () => {
  it("the stored stage: SPONSOR_SEARCH at topic-ready, a pilot too (16 Dec 2026); a locked club keeps its own", async () => {
    await run("UPDATE tlc_event SET pilot = 1 WHERE id = 'tlc_2027-02'");
    await run(`UPDATE tlc_event SET stage = ${OPEN_FOR_SPONSORS_SQL}`);
    expect((await event("2027-03")).stage).toBe("SPONSOR_SEARCH");
    expect((await event("2027-02")).stage).toBe("SPONSOR_SEARCH");
    await run("UPDATE tlc_event SET stage = 'LOCKED' WHERE id = 'tlc_2027-03'");
    await run(`UPDATE tlc_event SET stage = ${OPEN_FOR_SPONSORS_SQL}`);
    expect((await event("2027-03")).stage).toBe("LOCKED");
  });

  it("migration 0335 opens the ready clubs that 0332 left at IDEA, marks cancelled clubs, and runs twice the same", async () => {
    await run("UPDATE tlc_event SET stage = 'IDEA'");
    await run("UPDATE tlc_event SET pilot = 1 WHERE id = 'tlc_2027-02'");
    await run("INSERT INTO tlc_event (id, month, event_date, slot, status, stage, pitch_token) VALUES ('tlc_2027-04', '2027-04', '2027-04-15', 'EVENING', 'PLANNING', 'IDEA', ?1)", "202704".padEnd(32, "c"));
    await run("INSERT INTO tlc_event (id, month, event_date, slot, topic, status, stage, dropped_at, pitch_token) VALUES ('tlc_2027-05', '2027-05', '2027-05-13', 'EVENING', 'Old topic', 'CANCELLED', 'IDEA', '2026-12-01', ?1)", "202705".padEnd(32, "c"));
    const sql = splitSqlStatements(readFileSync(new URL("../migrations/0335_tlc_clubs_open_at_topic_ready.sql", import.meta.url), "utf8"));
    for (let pass = 0; pass < 2; pass++) for (const s of sql) await t.db.prepare(s).run();
    expect((await event("2027-03")).stage).toBe("SPONSOR_SEARCH");
    expect((await event("2027-02")).stage).toBe("IDEA");
    expect((await event("2027-04")).stage).toBe("IDEA");
    expect((await event("2027-05")).stage).toBe("CANCELLED");
  });

  it("a club dropped at go/no-go is stage CANCELLED too", async () => {
    // The go/no-go keys on the planned date, confirmed or not (owner, 25 Dec 2026: "we need to update that code").
    expect((await event("2027-02")).confirmed_date).toBeNull();
    expect(await applyGoNoGo(env, await event("2027-02"), at(4))).toBe(true);
    expect(await event("2027-02")).toMatchObject({ status: "CANCELLED", stage: "CANCELLED", locked_at: null });
  });
});

describe("the drip asks the rules where it writes and where it sends", () => {
  it("a named person at a shared inbox is held with why; the same person at their own address is drafted", async () => {
    await openGate();
    await deal("shared", { contact_email: "partnerships@brand.example" });
    await deal("own", { contact_name: "Lee Ortiz", contact_email: "lee@brand.example" });
    const out = await drip();
    expect(out.newDrafts.map((d) => d.brand)).toEqual(["own"]);
    // The named-person check (#760) meets it first: no one's own address, so it waits for a name, with the shared-inbox why.
    expect([...(out.ruleHeld ?? []), ...(out.heldForName ?? [])]).toEqual(["shared"]);
    expect(await message("shared")).toMatchObject({ state: "HELD", held_reason: expect.stringMatching(/shared inbox/) });
    expect(out.unaccounted ?? []).toEqual([]);
  });

  it("an approved email whose club was cancelled after she approved it is held at the send, never sent", async () => {
    await openGate();
    await deal("late");
    const first = await drip();
    const cardId = first.newDrafts.find((d) => d.brand === "late")!.cardId;
    await run("UPDATE approval_card SET state = 'approved' WHERE id = ?1", cardId);
    await run("UPDATE tlc_event SET stage = 'CANCELLED' WHERE id = 'tlc_2027-03'");
    const second = await drip();
    expect(second.sent).toBe(0);
    expect(second.ruleHeld).toContain("late");
    expect(await message("late")).toMatchObject({ state: "HELD", held_reason: expect.stringMatching(/CANCELLED/) });
    expect(toBrands()).toEqual([]);
  });

  it("ten brands in play per club: an eleventh first email waits for a slot, and goes once one frees up", async () => {
    await openGate();
    for (let i = 0; i < MAX_ACTIVE_PROSPECTS; i++) await inPlay(i);
    await deal("eleventh");
    expect(await prospectCapWait(env, { id: "eleventh", event_id: "tlc_2027-03" })).toMatch(/at most 10/);
    const waiting = await drip();
    expect(waiting.capWaiting).toEqual(["eleventh"]);
    expect(waiting.newDrafts).toEqual([]);
    expect(await message("eleventh")).toBeNull();
    expect(waiting.unaccounted ?? []).toEqual([]);
    // One brand says no: its slot frees, and the waiting first email is drafted on the next pass.
    await run("UPDATE tlc_deal SET stage = 'DECLINED', stop_reason = 'DECLINED' WHERE id = 'live0'");
    const next = await drip();
    expect(next.newDrafts.map((d) => d.brand)).toEqual(["eleventh"]);
  });

  it("a brand that replied is in a conversation and still holds its slot", async () => {
    for (let i = 0; i < MAX_ACTIVE_PROSPECTS - 1; i++) await inPlay(i);
    await deal("talking", { stage: "PITCHED", drip_step: 2, stop_reason: "REPLIED", contact_name: "Ana Ruiz", contact_email: "ana@talking.example", first_sent_at: at(-20).toISOString(), last_sent_at: at(-10).toISOString(), next_send_at: null });
    expect(await prospectRoom(env, "tlc_2027-03")).toBe(0);
    await deal("eleventh");
    expect(await prospectCapWait(env, { id: "eleventh", event_id: "tlc_2027-03" })).toMatch(/at most 10/);
  });

  it("two first emails approved for the last slot: one goes, the other stays approved and waits", async () => {
    await openGate();
    for (let i = 0; i < MAX_ACTIVE_PROSPECTS - 1; i++) await inPlay(i);
    await deal("first", { contact_name: "Lee Ortiz", contact_email: "lee@first.example" });
    await deal("second", { contact_name: "Lee Ortiz", contact_email: "lee@second.example" });
    // Both pass the cap when drafted: nine are in play and neither has gone yet.
    const drafted = await drip();
    expect(drafted.newDrafts.map((d) => d.brand).sort()).toEqual(["first", "second"]);
    for (const d of drafted.newDrafts) await run("UPDATE approval_card SET state = 'approved', decided_by = 'fu_sequoia_taylor', decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1", d.cardId);
    const sent = await drip();
    expect(sent.sent).toBe(1);
    expect(sent.waitingForAllowance).toBeGreaterThanOrEqual(1);
    const states = [(await message("first"))!.state, (await message("second"))!.state].sort();
    expect(states).toEqual(["AWAITING_APPROVAL", "SENT"]); // the waiting one keeps its approved card
  });

  it("Wynn's list adds no brand to a club that already has ten in play", async () => {
    for (let i = 0; i < MAX_ACTIVE_PROSPECTS; i++) await inPlay(i);
    expect(await prospectRoom(env, "tlc_2027-03")).toBe(0);
    await insert("tlc_prospect", { id: "p_new", event_id: "tlc_2027-03", brand: "Newco", band: "PARTNER", category: null, contact_name: "Lee Ortiz", contact_email: "lee@brand.example", contact_source_url: "https://brand.example/team" });
    expect((await promoteProspects(env, NOW, "west-peek", fetch, names)).promoted).toEqual([]);
    // With a slot free the same brand is added: the cap, not another rule, held it.
    await run("UPDATE tlc_deal SET stage = 'STOPPED', stop_reason = 'UNSUBSCRIBED' WHERE id = 'live0'");
    expect(await prospectRoom(env, "tlc_2027-03")).toBe(1);
    expect((await promoteProspects(env, NOW, "west-peek", fetch, names)).promoted).toEqual(["Newco (March 2027)"]);
  });
});

describe("answers on a brand's conversation", () => {
  it("stop once the club is cancelled, dropped or over, and go while it is live", async () => {
    await deal("talking", { stage: "CALL", stop_reason: "REPLIED" });
    expect(await replyClubBlock(env, "talking")).toBeNull();
    await run("UPDATE tlc_event SET stage = 'CANCELLED', status = 'CANCELLED' WHERE id = 'tlc_2027-03'");
    expect(await replyClubBlock(env, "talking")).toMatch(/cancelled/);
    await run("UPDATE tlc_event SET stage = 'SPONSOR_SEARCH', status = 'TOPIC_READY', dropped_at = '2026-12-10' WHERE id = 'tlc_2027-03'");
    expect(await replyClubBlock(env, "talking")).toMatch(/dropped/);
  });
});
