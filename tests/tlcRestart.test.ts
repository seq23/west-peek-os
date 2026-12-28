import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import { contactsAreChecked } from "./helpers/namedContacts";
import { DRIP_DEPS } from "./helpers/tlcSamplesPdf";
import type { Env } from "../src/worker/env";
import { actorForFirmUser, type Actor } from "../src/worker/services/authorize";
import { decideApproval } from "../src/worker/services/approvals";
import { executeExternalEffect } from "../src/worker/effects/executor";
import { approvedFor, contentHashes, fileDraft, runDrip } from "../src/worker/services/learningClub";
import { BRAND_RESUME_SETTING, TLC_SETTING_KEYS, TLC_SETTING_PREFIXES, brandRestartHold } from "../src/shared/tlc/learningClub";
import { HANDS_OFF_SETTING } from "../src/shared/tlc/handsOff";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { brandEmailOff } from "../scripts/ops/brand-email-off.mjs";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));

/**
 * THE RESTART DATE, AND AN OFF THAT IS REAL (24 Dec 2026). Brand mail restarts Monday 28 Dec at 8:00 AM Central and not
 * before; a cancelled club, a shared inbox or our own research note is refused where the email leaves; and a setting
 * nothing reads cannot be written. Fake brands and addresses only.
 */
let t: TestDb;
let env: Env;
const sends: Array<{ to: string; text: string }> = [];
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const RELEASE = "2026-12-28T14:00:00.000Z"; // Monday 28 Dec 2026, 8:00 AM Central
const WYNN: Actor = { type: "AI", aiEmployeeId: "aie_wynn", roles: [], firmScopes: ["west-peek"] };
const BEFORE = new Date("2026-12-28T13:59:00.000Z");
const AT = new Date(RELEASE);
const sentTo = (brand: string) => sends.filter((s) => s.to.includes(`${brand}.example`));
const sql = (q: string, ...v: Array<string | number | null>) => env.WP_OS_DB.prepare(q).bind(...v);
// Stamped with this file's clock, as the real switch stamps its own: left to the database's default it took the real
// clock, and from 28 Dec 8:00 AM Central every yes in this file read as older than the switch.
const setting = (key: string, value: string) =>
  sql("INSERT INTO tlc_setting (key, value, set_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_at = excluded.set_at", key, value, new Date().toISOString()).run();
const pastRestart = () => setting(BRAND_RESUME_SETTING, "2026-01-01T00:00:00.000Z");
const pass = async (at: Date) => { vi.setSystemTime(at); return runDrip(env, at, "west-peek", DRIP_DEPS); };

interface Queued { id: string; state: string; held_reason: string | null; effect_request_id: string; approval_card_id: string; deal: string; email: string }

/**
 * A first email drafted and approved before the restart date existed: the state every approved email waits in.
 * `event` is the club it is pitched for. (Follow-ups are retired, so a waiting email is a first email.)
 */
async function approvedEmail(brand: string, opts: { event?: string; email?: string } = {}): Promise<Queued> {
  const event = opts.event ?? "tlc_2027-03";
  const email = opts.email ?? `pat@${brand.toLowerCase()}.example`;
  const deal = `tld_${brand}`;
  const due = "2026-12-22T15:00:00.000Z";
  await pastRestart();
  await sql("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, stage, drip_step, next_send_at, firm_scope) VALUES (?1, ?2, ?3, 'Pat Example', ?4, 'https://example.test/team', 'they make memory', 'PROSPECT', 0, ?5, 'west-peek')", deal, event, brand, email, due).run();
  const out = await pass(new Date(Date.parse(due) + 60_000));
  const row = await sql("SELECT id, state, held_reason, effect_request_id, approval_card_id FROM tlc_drip_message WHERE deal_id = ?1 AND step = 0", deal).first<Omit<Queued, "deal" | "email">>();
  expect(row, `${brand} has an email waiting: ${row?.held_reason ?? JSON.stringify(out)}`).toMatchObject({ state: "AWAITING_APPROVAL" });
  expect(sentTo(brand.toLowerCase()), "drafted, not yet sent").toHaveLength(0);
  // Her yes on the card: with hands-off on, a first email still has no other way to be approved.
  await decideApproval(env, (await actorForFirmUser(env, "fu_sequoia_taylor"))!, row!.approval_card_id, "approved", "test");
  await setting(BRAND_RESUME_SETTING, RELEASE);
  return { ...row!, deal, email };
}
/** Her yes on the card a redrawn email is waiting on now. */
const sheApproves = async (messageId: string) => {
  const card = (await sql("SELECT approval_card_id AS card FROM tlc_drip_message WHERE id = ?1", messageId).first<{ card: string }>())!.card;
  await decideApproval(env, (await actorForFirmUser(env, "fu_sequoia_taylor"))!, card, "approved", "test");
  return card;
};
const message = (id: string) => sql("SELECT state, held_reason, send_claimed_at FROM tlc_drip_message WHERE id = ?1", id).first<{ state: string; held_reason: string | null; send_claimed_at: string | null }>();
/** The door every route goes through, asked directly: the drip's own checks are not in front of it. */
const send = (m: Queued) => executeExternalEffect(approvedFor(env, m.approval_card_id, m.email), WYNN, m.effect_request_id, m.approval_card_id);

const sentMailbox = gmailReadStub({ sentMail: true });

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T15:00:00.000Z"));
  t = await createTestDb();
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>), RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT, WP_OS_AI_EMAIL_EXTERNAL: "enabled", WP_OS_PUBLIC_URL: "https://os.joinwestpeek.com", WP_OS_NEVERBOUNCE_API_KEY: "nb_test" } as Env;
  await contactsAreChecked(t.db);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const read = sentMailbox(String(url));
    if (read) return read;
    const u = String(url);
    if (u.startsWith("https://api.neverbounce.com/")) return new Response(JSON.stringify({ status: "success", result: "valid" }), { status: 200 });
    if (u.includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; text: string };
      sends.push({ to: Array.isArray(b.to) ? b.to.join(",") : b.to, text: b.text });
      return new Response(JSON.stringify({ id: `re_${sends.length}` }), { status: 200 });
    }
    if (u === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
    if (u.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/send")) {
      const raw = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString();
      const [head, ...body] = raw.split("\r\n\r\n");
      sends.push({ to: /^To: (.*)$/m.exec(head!)?.[1] ?? "", text: body.join("\r\n\r\n") });
      return new Response(JSON.stringify({ id: `gm_${sends.length}`, threadId: "th_1" }), { status: 200 });
    }
    if (u.startsWith("https://gmail.googleapis.com/")) return new Response(JSON.stringify({ id: "gm_x", threadId: "th_1", payload: { headers: [{ name: "Message-ID", value: "<m@x>" }] } }), { status: 200 });
    return new Response("{}", { status: 200 });
  });
  await sql("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', 'sequoia@westpeek.ventures', 'Sequoia Taylor', 'ACTIVE')").run();
  for (const [id, month, date] of [["tlc_2027-03", "2027-03", "2027-03-18"], ["tlc_2027-02", "2027-02", "2027-02-18"]] as const) {
    await sql("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, switch_deadline, go_no_go_date) VALUES (?1, ?2, ?3, 'EVENING', 'Build Your Own AI Agent', 'A hands-on evening.', 'TOPIC_READY', '[]', ?4, '2027-01-15', '2027-02-01')", id, month, date, month.replace("-", "").padEnd(32, "c")).run();
  }
  const h = await contentHashes(env);
  await setting("pitch_approved_hash", h.pitch);
  await setting("playbook_approved_hash", h.playbook);
  await setting("brand_send", "on");
  await setting(HANDS_OFF_SETTING, "on");
  await sql("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
}, 120_000);
afterEach(() => { sends.length = 0; });
afterAll(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("brand mail restarts on 28 Dec at 8:00 AM Central, not before", () => {
  it("the migration sets that instant, and it reads as Central time", () => {
    const file = readFileSync(path.join(__dirname, "..", "migrations", "0344_tlc_restart_date_and_known_settings.sql"), "utf8");
    expect(file).toContain(`VALUES ('brand_send_resume_at', '${RELEASE}'`);
    expect(brandRestartHold({ [BRAND_RESUME_SETTING]: RELEASE }, BEFORE)).toBe("restarts Mon 28 Dec at 8:00 AM Central, set by a partner");
    expect(brandRestartHold({ [BRAND_RESUME_SETTING]: RELEASE }, AT)).toBeNull();
  });

  it("an email waits at 7:59; a yes from before the restart is not used, and the yes given after it sends", async () => {
    const m = await approvedEmail("Holdco");
    await pass(new Date("2026-12-27T14:00:00.000Z"));
    await pass(BEFORE);
    await expect(send(m)).rejects.toMatchObject({ code: "tlc_sending_held" });
    expect(sentTo("holdco"), "nothing before the minute").toHaveLength(0);
    expect(await message(m.id)).toMatchObject({ state: "AWAITING_APPROVAL", send_claimed_at: null });
    await pass(AT);
    await pass(new Date("2026-12-28T14:05:00.000Z"));
    // Hands-off is on in this file, and it still gives a first email no yes: the new card waits for hers.
    const now = await sql("SELECT m.approval_card_id AS card, c.decided_at FROM tlc_drip_message m JOIN approval_card c ON c.id = m.approval_card_id WHERE m.id = ?1", m.id)
      .first<{ card: string; decided_at: string | null }>();
    expect(now!.card, "a new card, not the old yes").not.toBe(m.approval_card_id);
    expect(now!.decided_at, "nobody has said yes to it").toBeNull();
    expect(sentTo("holdco"), "so nothing has gone").toHaveLength(0);
    await sheApproves(m.id);
    await pass(new Date("2026-12-28T14:07:00.000Z"));
    expect(sentTo("holdco"), "one email, once").toHaveLength(1);
    await pass(new Date("2026-12-28T14:10:00.000Z"));
    expect(sentTo("holdco"), "and no follow-up comes after it").toHaveLength(1);
  });

  it("no restart date at all holds everything too: a missing row is never \"go\"", async () => {
    expect(brandRestartHold({}, AT)).toBe("no restart date is set for brand emails, so nothing goes; a partner has to set one");
    const m = await approvedEmail("Blankco");
    await sql("DELETE FROM tlc_setting WHERE key = ?1", BRAND_RESUME_SETTING).run();
    await pass(new Date("2026-12-29T15:00:00.000Z"));
    await expect(send(m)).rejects.toMatchObject({ code: "tlc_sending_held", message: expect.stringContaining("no restart date is set") });
    expect(sentTo("blankco")).toHaveLength(0);
    await sql("UPDATE tlc_deal SET stop_reason = 'REPLIED' WHERE id = ?1", m.deal).run(); // out of the way of the tests below
    vi.setSystemTime(BEFORE);
    await setting(BRAND_RESUME_SETTING, RELEASE);
  });

  it("a restart date nobody can read holds everything, however late it is, and so does the switch set to off", async () => {
    const m = await approvedEmail("Fogco");
    await setting(BRAND_RESUME_SETTING, "next monday");
    await pass(new Date("2026-12-29T15:00:00.000Z"));
    await expect(send(m)).rejects.toMatchObject({ code: "tlc_sending_held" });
    await setting(BRAND_RESUME_SETTING, RELEASE);
    await setting("brand_send", "off");
    await pass(new Date("2026-12-29T15:05:00.000Z"));
    await expect(send(m)).rejects.toMatchObject({ code: "tlc_sending_held" });
    expect(sentTo("fogco")).toHaveLength(0);
    vi.setSystemTime(BEFORE); // back on, for the tests below, from before the restart
    await setting("brand_send", "on");
  });

  it("at the release, a brand that replied gets nothing", async () => {
    const answered = await approvedEmail("Answeredco");
    await sql("UPDATE tlc_deal SET stop_reason = 'REPLIED' WHERE id = ?1", answered.deal).run();
    await pass(AT);
    expect(sentTo("answeredco")).toHaveLength(0);
    expect(await message(answered.id)).toMatchObject({ state: "HELD" });
  });

  it("at the release, a follow-up queued before the retirement is taken back, never sent", async () => {
    await sql("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, stage, drip_step, first_sent_at, last_sent_at, firm_scope) VALUES ('tld_Oldco', 'tlc_2027-03', 'Oldco', 'Pat Example', 'pat@oldco.example', 'https://example.test/team', 'they make memory', 'PITCHED', 1, ?1, ?1, 'west-peek')", "2026-12-22T15:00:00.000Z").run();
    await fileDraft(env, { id: "tld_Oldco", brand: "Oldco", contact_email: "pat@oldco.example", drip_step: 1 }, { subject: "Oldco + a small room", text: "Hi Pat,\n\nOld words." });
    await pass(AT);
    expect(sentTo("oldco")).toHaveLength(0);
    const row = await sql("SELECT state, held_reason FROM tlc_drip_message WHERE deal_id = 'tld_Oldco' AND step = 1").first<{ state: string; held_reason: string }>();
    expect(row).toMatchObject({ state: "HELD" });
    expect(row!.held_reason).toMatch(/^RETIRED/);
  });
});

describe("what never goes, refused where the email leaves", () => {
  it("a cancelled club's email, even after it is approved again", async () => {
    const m = await approvedEmail("Februaryco", { event: "tlc_2027-02" });
    await sql("UPDATE tlc_event SET status = 'CANCELLED', stage = 'CANCELLED' WHERE id = 'tlc_2027-02'").run();
    vi.setSystemTime(AT);
    await expect(send(m)).rejects.toMatchObject({ code: "tlc_club_cancelled" });
    await pass(AT);
    expect(await message(m.id)).toMatchObject({ state: "HELD" });
    await sql("UPDATE tlc_drip_message SET state = 'AWAITING_APPROVAL', held_reason = NULL WHERE id = ?1", m.id).run();
    await expect(send(m)).rejects.toMatchObject({ code: "tlc_club_cancelled" });
    await pass(new Date("2026-12-28T15:00:00.000Z"));
    expect(sentTo("februaryco")).toHaveLength(0);
  });

  it("a drip email to a shared inbox", async () => {
    const m = await approvedEmail("Inboxco");
    const shared = "press@inboxco.example";
    await sql("UPDATE tlc_deal SET contact_email = ?2 WHERE id = ?1", m.deal, shared).run();
    vi.setSystemTime(AT);
    await expect(send({ ...m, email: shared })).rejects.toMatchObject({ code: "tlc_shared_inbox" });
    expect(sentTo("inboxco")).toHaveLength(0);
  });

  it("an email that repeats our own research note never goes: the drip writes it again without it", async () => {
    const m = await approvedEmail("Noteco");
    const note = "likely has a small devrel budget and no events lead yet";
    await sql("UPDATE tlc_deal SET why_fit = ?2 WHERE id = ?1", m.deal, note).run();
    const stored = await sql("SELECT payload_json FROM external_effect_request WHERE id = ?1", m.effect_request_id).first<{ payload_json: string }>();
    const payload = JSON.parse(stored!.payload_json) as { text: string };
    await sql("UPDATE external_effect_request SET payload_json = ?2 WHERE id = ?1", m.effect_request_id, JSON.stringify({ ...payload, text: `I am writing because ${note}.\n\n${payload.text}` })).run();
    vi.setSystemTime(AT);
    await expect(send(m)).rejects.toMatchObject({ code: "tlc_internal_note" });
    await pass(AT);
    expect(sentTo("noteco")).toHaveLength(0);
    // The same pass files a fresh draft in the refused one's place; the refused words are never the ones that go.
    const after = await sql("SELECT effect_request_id FROM tlc_drip_message WHERE id = ?1", m.id).first<{ effect_request_id: string }>();
    expect(after!.effect_request_id).not.toBe(m.effect_request_id);
    await pass(new Date(AT.getTime() + 20 * 60_000));
    expect(sentTo("noteco"), "the fresh draft waits for her yes").toHaveLength(0);
    await sheApproves(m.id);
    await pass(new Date(AT.getTime() + 25 * 60_000));
    expect(sentTo("noteco")).toHaveLength(1);
    expect(JSON.stringify(sentTo("noteco"))).not.toContain("small devrel budget");
  });
});

describe("a setting nothing reads cannot be written", () => {
  const write = (key: string) => sql("INSERT INTO tlc_setting (key, value) VALUES (?1, 'x')", key).run();

  it("refuses the 14 Dec key, any other unknown key, and renaming a real one", async () => {
    for (const key of ["brand_send_enabled", "brand_send ", "Brand_Send", "brand_emails_off"]) {
      await expect(write(key), key).rejects.toThrow(/TLC_UNKNOWN_SETTING/);
    }
    await expect(sql("UPDATE tlc_setting SET key = 'brand_send_enabled' WHERE key = 'brand_send'").run()).rejects.toThrow(/TLC_UNKNOWN_SETTING/);
  });

  it("takes every key the code writes, per-reply ones included", async () => {
    for (const key of [...TLC_SETTING_KEYS, ...TLC_SETTING_PREFIXES.map((p) => `${p}tbr_example`)]) {
      await sql("DELETE FROM tlc_setting WHERE key = ?1", key).run();
      await expect(write(key), key).resolves.toBeDefined();
      await expect(sql("UPDATE tlc_setting SET value = 'y' WHERE key = ?1", key).run(), key).resolves.toBeDefined();
      await sql("DELETE FROM tlc_setting WHERE key = ?1", key).run();
    }
  });

  it("every setting name declared in the source is on the list", () => {
    const root = path.join(__dirname, "..", "src");
    const names = (readdirSync(root, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f))
      .flatMap((f) => [...readFileSync(path.join(root, f), "utf8").matchAll(/_SETTING(?:_PREFIX)? *= *"([^"]+)"/g)].map((x) => x[1]!));
    expect(names.length, "the scan read the source").toBeGreaterThan(10);
    for (const name of names) {
      expect([...TLC_SETTING_KEYS, ...TLC_SETTING_PREFIXES] as string[], name).toContain(name);
    }
  });
});

describe("the stop script says off only when the switch reads off", () => {
  const sqlOn = (rows: unknown[]) => () => rows;

  it("writes the real switch and confirms it on a real database", async () => {
    const seen: string[] = [];
    let value = "on";
    const run = (sql: string) => {
      seen.push(sql);
      if (sql.startsWith("INSERT")) value = "off";
      return [{ value }];
    };
    expect(brandEmailOff(run).code).toBe(0);
    expect(seen[0]).toContain("'brand_send', 'off'");
    const fresh = await createTestDb();
    await fresh.db.prepare(seen[0]!).run();
    expect((await fresh.db.prepare(seen[1]!).first<{ value: string }>())!.value).toBe("off");
    await disposeTestDb(fresh);
  });

  it("a read back that is not off, or a database that cannot be reached, is never a success", () => {
    expect(brandEmailOff(sqlOn([{ value: "on" }])).code).toBe(2);
    expect(brandEmailOff(sqlOn([])).code).toBe(2);
    expect(brandEmailOff(() => { throw new Error("no network"); }).line).toContain("treat brand sending as still on");
  });
});
