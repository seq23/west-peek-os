import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { brandGateFor, carryPitchTemplateApproval, contentHashes, openBrandBatchCard } from "../src/worker/services/learningClub";
import { sendDraftNotice } from "../src/worker/services/tlcDraftNotice";
import { HANDS_OFF_SETTING, namesAPrice } from "../src/shared/tlc/handsOff";
import { PITCH_TEMPLATE_APPROVAL_HASH_SETTING, pitchApprovalState, type ContentHashes } from "../src/shared/tlc/learningClub";
import { roomChoices } from "../src/shared/tlc/roomChoices";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));
vi.mock("../src/worker/services/inboundRead", async (orig) => (await import("./helpers/standInModel")).withStandIn(await orig()));

/**
 * TLC COMES TO HER TWICE (owner, 16 Dec 2026: "it should not bother me and it should find sponors and come to me when
 * its ready to send someone an ask for money and when someone responds yes"). With hands-off mode on, the system finds
 * sponsors and pitches them on its own; she is asked only when a priced ask is ready to send and when a brand says yes.
 * These tests hold the new gates: the pitch approved once as a template (not every month), the weekly email skipped
 * only when nothing waits for her, and Parker's rooms offered on the club's card after a yes. Fake brands only.
 */
let t: TestDb;
let env: Env;
const NOW = new Date("2026-12-16T15:00:00.000Z");
const sends: Array<{ to: string; subject: string }> = [];
const run = (sql: string, ...binds: unknown[]) => env.WP_OS_DB.prepare(sql).bind(...binds).run();
const set = (key: string, value: string, by = "test") => run("INSERT INTO tlc_setting (key, value, set_by, set_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_by = excluded.set_by", key, value, by, NOW.toISOString());
const unset = (key: string) => run("DELETE FROM tlc_setting WHERE key = ?1", key);
const setting = async (key: string) => env.WP_OS_DB.prepare("SELECT value, set_by FROM tlc_setting WHERE key = ?1").bind(key).first<{ value: string; set_by: string | null }>();
const club = (month: string, topic: string, angle = "A hands-on evening.") =>
  run("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES (?1, ?2, ?3, 'EVENING', ?4, ?5, 'TOPIC_READY', '[]', ?6)",
    `tlc_${month}`, month, `${month}-18`, topic, angle, month.replace("-", "").padEnd(32, "c"));

beforeAll(async () => {
  t = await createTestDb();
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled" } as Partial<Env>), RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Env;
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string };
      sends.push({ to: Array.isArray(b.to) ? b.to.join(",") : b.to, subject: b.subject });
      return new Response(JSON.stringify({ id: `re_${sends.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${String(url)}`);
  });
  await run("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', 'sequoia@westpeek.ventures', 'Sequoia Taylor', 'ACTIVE')");
  await run("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')");
  await club("2027-03", "Build Your Own AI Agent");
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("what counts as naming a price in a month's own words", () => {
  it("a dollar figure, a price, a rate card, a discount or an invoice; not a topic about budgets or signing up", () => {
    for (const w of ["$5,000", "$ 2k", "3,000 dollars", "10k", "500 USD", "our prices", "pricing", "the rate card", "discounted seats", "an invoice"]) expect(namesAPrice(`Partners: ${w}.`), w).toBe(true);
    for (const w of ["Build Your Own AI Agent", "Budgeting apps for creators", "Sign up for the hands-on hour", "Find Your Voice: AI for creators"]) expect(namesAPrice(w), w).toBe(false);
  });
});

describe("the pitch is approved once, as a template, not every month", () => {
  const h: ContentHashes = { pitch: "p2", playbook: "b", pitchWords: "words 2", pitchTemplate: "t1", pitchTemplateWords: "template words", clubWordsWithPrice: [] };
  const approved = { pitch_approved_hash: "p1", pitch_approved_text: "words 1", [PITCH_TEMPLATE_APPROVAL_HASH_SETTING]: "t1", pitch_template_approved_text: "template words" };
  it("with hands-off mode on, a pitch she approved whose template is unchanged and whose months name no price is approved", () => {
    expect(pitchApprovalState({ ...approved, [HANDS_OFF_SETTING]: "on" }, h)).toBe("APPROVED");
    expect(pitchApprovalState({ ...approved, [HANDS_OFF_SETTING]: "on", pitch_approved_hash: "p2" }, h)).toBe("APPROVED");
  });
  it("fails closed: mode off or not exactly 'on', a month naming a price, an unknown price check, a changed template, no template approval, never approved", () => {
    expect(pitchApprovalState(approved, h)).toBe("CHANGED");
    expect(pitchApprovalState({ ...approved, [HANDS_OFF_SETTING]: "ON" }, h)).toBe("CHANGED");
    const on = { ...approved, [HANDS_OFF_SETTING]: "on" };
    expect(pitchApprovalState(on, { ...h, clubWordsWithPrice: ["2027-04"] })).toBe("CHANGED");
    expect(pitchApprovalState(on, { ...h, clubWordsWithPrice: undefined })).toBe("CHANGED");
    expect(pitchApprovalState(on, { ...h, pitchTemplate: "t2", pitchTemplateWords: "new template words" })).toBe("CHANGED");
    expect(pitchApprovalState(on, { ...h, pitchTemplate: undefined })).toBe("CHANGED");
    expect(pitchApprovalState({ ...on, [PITCH_TEMPLATE_APPROVAL_HASH_SETTING]: undefined }, h)).toBe("CHANGED");
    expect(pitchApprovalState({ [HANDS_OFF_SETTING]: "on", [PITCH_TEMPLATE_APPROVAL_HASH_SETTING]: "t1", pitch_template_approved_text: "template words" }, h)).toBe("NOT_APPROVED");
  });

  it("a new month changes the pitch but not its template; a month whose own words name a price is listed", async () => {
    const before = await contentHashes(env);
    await club("2027-04", "Make Music With AI");
    const after = await contentHashes(env);
    expect(after.pitch).not.toBe(before.pitch);
    expect(after.pitchTemplate).toBe(before.pitchTemplate);
    expect(after.pitchTemplate).toMatch(/^[0-9a-f]{64}$/);
    expect(after.clubWordsWithPrice).toEqual([]);
    await run("UPDATE tlc_event SET angle = 'Partners from $2,000 an evening.' WHERE id = 'tlc_2027-04'");
    expect((await contentHashes(env)).clubWordsWithPrice).toEqual(["2027-04"]);
    await run("DELETE FROM tlc_event WHERE id = 'tlc_2027-04'");
  });

  it("her exact approval carries to the template once, by her; with hands-off on, a new month keeps sending open", async () => {
    const h0 = await contentHashes(env);
    expect(await carryPitchTemplateApproval(env, NOW)).toBe(false); // nothing she approved yet
    await set("pitch_approved_hash", h0.pitch, "fu_sequoia_taylor");
    await set("playbook_approved_hash", h0.playbook, "fu_sequoia_taylor");
    await set("brand_send", "on");
    expect(await carryPitchTemplateApproval(env, NOW)).toBe(true);
    expect(await setting(PITCH_TEMPLATE_APPROVAL_HASH_SETTING)).toEqual({ value: h0.pitchTemplate, set_by: "fu_sequoia_taylor" });
    expect(await carryPitchTemplateApproval(env, NOW)).toBe(false); // once
    expect((await brandGateFor(env)).open).toBe(true);

    await club("2027-04", "Make Music With AI");
    // Hands-off off: exactly as before, a new month pauses sending until she approves again.
    expect(await brandGateFor(env)).toMatchObject({ open: false, reasons: [expect.stringMatching(/changed after it was approved/)] });
    await set(HANDS_OFF_SETTING, "on");
    expect((await brandGateFor(env)).open).toBe(true);
    // A month's own words naming a price take it back to her.
    await run("UPDATE tlc_event SET angle = 'Partners from $2,000 an evening.' WHERE id = 'tlc_2027-04'");
    expect((await brandGateFor(env)).open).toBe(false);
    await run("UPDATE tlc_event SET angle = 'A hands-on evening.' WHERE id = 'tlc_2027-04'");
    expect((await brandGateFor(env)).open).toBe(true);
    // A changed template (new wording or prices) takes it back to her.
    await set(PITCH_TEMPLATE_APPROVAL_HASH_SETTING, "0".repeat(64));
    await set("pitch_template_approved_text", "an older template");
    expect((await brandGateFor(env)).open).toBe(false);
    await set(PITCH_TEMPLATE_APPROVAL_HASH_SETTING, h0.pitchTemplate!);
    expect((await brandGateFor(env)).open).toBe(true);
    // Never approved: no template stands in for her.
    await unset("pitch_approved_hash");
    expect(await brandGateFor(env)).toMatchObject({ open: false, reasons: [expect.stringMatching(/not approved/)] });
    await set("pitch_approved_hash", h0.pitch, "fu_sequoia_taylor");
    await unset(HANDS_OFF_SETTING);
  });
});

describe("the weekly email comes only when something waits for her", () => {
  const batch = async (): Promise<string> => {
    await run("DELETE FROM tlc_draft_notice");
    await run("UPDATE work_card SET state = 'CANCELLED' WHERE kind = 'TLC_BRAND_BATCH'");
    const opened = await openBrandBatchCard(env, NOW);
    expect(opened.cardId).toBeTruthy();
    await run("UPDATE work_card SET state = 'DONE' WHERE id = ?1", opened.cardId);
    return opened.cardId!;
  };

  it("with hands-off on, sending on and no draft waiting: recorded, no email", async () => {
    await set(HANDS_OFF_SETTING, "on");
    expect((await brandGateFor(env)).open).toBe(true);
    const cardId = await batch();
    sends.length = 0;
    expect(await sendDraftNotice(env, NOW)).toMatch(/^this week: no draft waits for her; no email \(hands-off mode\), recorded as TLC-[A-Z0-9]{6}$/);
    expect(sends).toEqual([]);
    expect(await env.WP_OS_DB.prepare("SELECT items_json FROM tlc_draft_notice WHERE batch_card_id = ?1").bind(cardId).first()).toEqual({ items_json: "[]" });
    await unset(HANDS_OFF_SETTING);
  });

  it("with hands-off off, or with sending stopped, the week's email still goes, so a stop is never silent", async () => {
    await batch();
    sends.length = 0;
    expect(await sendDraftNotice(env, NOW)).toMatch(/^this week's email TLC-/);
    expect(sends).toHaveLength(1);
    await set(HANDS_OFF_SETTING, "on");
    await set("brand_send", "off");
    await batch();
    sends.length = 0;
    expect(await sendDraftNotice(env, NOW)).toMatch(/^this week's email TLC-/);
    expect(sends).toHaveLength(1);
    await set("brand_send", "on");
    await unset(HANDS_OFF_SETTING);
  });
});

describe("Parker's rooms are offered on the club's card, after a yes, to fill Lock", () => {
  it("a pilot's free rooms: name, address and what is and is not free; only live https pages; no repeats", () => {
    const pack = JSON.stringify({ rooms: [
      { name: "Library Room", address: "1 Main St, New York", url: "https://library.example/room", ask: "Email the events desk", free: "the room and wifi", not: "cleaning" },
      { name: "No Page", url: "http://plain.example" },
      { name: "Library Room", url: "https://library.example/other" },
      { name: "", url: "https://blank.example" },
    ] });
    expect(roomChoices(pack)).toEqual([{ name: "Library Room", address: "1 Main St, New York", url: "https://library.example/room", note: "Free: the room and wifi. Not free: cleaning." }]);
  });
  it("a sponsored club's donated leads and paid venues, with price and book-by date; nothing for bad or missing JSON", () => {
    const pack = JSON.stringify({ pack: {
      donatedVenueLeads: [{ name: "Brand Showroom", url: "https://showroom.example", priceUsd: 0, bookBy: "2027-02-01" }],
      paidVenues: [{ name: "Greene Loft", address: "2 Greene St", url: "https://loft.example", priceUsd: 3500, bookBy: "2027-02-04" }],
    } });
    expect(roomChoices(pack)).toEqual([
      { name: "Brand Showroom", address: null, url: "https://showroom.example", note: "Donated venue lead, $0, book by 2027-02-01." },
      { name: "Greene Loft", address: "2 Greene St", url: "https://loft.example", note: "Paid venue, $3,500, book by 2027-02-04." },
    ]);
    expect(roomChoices(null)).toEqual([]);
    expect(roomChoices("not json")).toEqual([]);
    expect(roomChoices('"text"')).toEqual([]);
  });
});
