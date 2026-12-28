import { DRIP_DEPS } from "./helpers/tlcSamplesPdf";
import { contactsAreChecked } from "./helpers/namedContacts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createTestDb, setPlanMoney, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { gmailReadStub } from "./helpers/gmailMailbox";
import type { Env } from "../src/worker/env";
import { applyGoNoGo, contentHashes, recordBrandMail, recordBrandReplyText, runDrip, runTlcDaily, type TlcEventRow } from "../src/worker/services/learningClub";
import { handOverDroppedClub } from "../src/worker/services/tlcEscalation";
import { dripHoldReason, replyClubBlock } from "../src/worker/services/tlcSendChecks";
import { readyCount } from "../src/worker/services/tlcVolume";
import { goNoGoDate } from "../src/shared/tlc/goNoGo";
import { liveStatus } from "../src/shared/work/liveStatus";
import { sweepOnce } from "../src/worker/services/workSweep";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));

/**
 * A DROPPED MONTH (owner, 25 Dec 2026): "if they replied we should have escalated them and they shouldnt keep getting
 * emails abou t the event moving". Fake brands and addresses only.
 */
let t: TestDb;
let env: Env;
const sends: Array<{ to: string; subject: string; text: string }> = [];
const SERVICE_ACCOUNT = JSON.stringify({ client_email: "sa@firm.iam.example", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const BEFORE = new Date("2026-11-09T14:30:00.000Z");
const DROP_DAY = new Date("2027-01-28T12:00:00.000Z");
const AFTER = new Date("2027-02-01T15:30:00.000Z");

const run = (sql: string, ...binds: Array<string | number | null>) => env.WP_OS_DB.prepare(sql).bind(...binds).run();
const one = <T>(sql: string, ...binds: Array<string | number | null>) => env.WP_OS_DB.prepare(sql).bind(...binds).first<T>();
const all = async <T>(sql: string, ...binds: Array<string | number | null>) => (await env.WP_OS_DB.prepare(sql).bind(...binds).all<T>()).results ?? [];
const toBrands = () => sends.filter((s) => s.to.includes(".example") && !s.to.includes("westpeek"));

async function deal(brand: string, month: string, extra: Record<string, string | number | null> = {}): Promise<string> {
  const id = `tld_${brand.replace(/\W/g, "")}`;
  await run("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, why_fit, next_send_at, firm_scope) VALUES (?1, ?2, ?3, 'Pat Example', ?4, 'https://example.test/team', 'they host tastings', ?5, 'west-peek')",
    id, `tlc_${month}`, brand, `pat@${brand.toLowerCase().replace(/\W/g, "")}.example`, BEFORE.toISOString());
  for (const [k, v] of Object.entries(extra)) await run(`UPDATE tlc_deal SET ${k} = ?2 WHERE id = ?1`, id, v);
  return id;
}
const dealRow = (id: string) => one<{ event_id: string; stage: string; next_send_at: string | null; decision_card_id: string | null; replied_at: string | null }>("SELECT * FROM tlc_deal WHERE id = ?1", id);
const club = async (id: string) => (await one<TlcEventRow>("SELECT * FROM tlc_event WHERE id = ?1", id))!;
const cardsNaming = (brand: string) => all<{ id: string; description: string; owner: string }>("SELECT id, description, owner_id AS owner FROM work_card WHERE kind = 'TLC_BRAND_TALK' AND title LIKE ?1", `%${brand}%`);
const draft = (dealId: string) => one<{ state: string; subject: string; body: string; approval_card_id: string | null }>("SELECT * FROM tlc_drip_message WHERE deal_id = ?1 AND step = 0", dealId);

const sentMailbox = gmailReadStub({ sentMail: true });

beforeAll(async () => {
  t = await createTestDb();
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>), RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT, WP_OS_NEVERBOUNCE_API_KEY: "nb_test" } as Env;
  await setPlanMoney(env);
  await contactsAreChecked(t.db);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const read = sentMailbox(String(url));
    if (read) return read;
    const u = String(url);
    if (u.startsWith("https://api.neverbounce.com/")) return new Response(JSON.stringify({ status: "success", result: "valid" }), { status: 200 });
    if (u.includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string; text: string };
      sends.push({ to: Array.isArray(b.to) ? b.to.join(",") : b.to, subject: b.subject, text: b.text });
      return new Response(JSON.stringify({ id: `re_${sends.length}` }), { status: 200 });
    }
    if (u === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
    if (u === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
      const raw = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString();
      const [head, ...body] = raw.split("\r\n\r\n");
      const h = (name: string) => new RegExp(`^${name}: (.*)$`, "m").exec(head!)?.[1] ?? "";
      sends.push({ to: h("To"), subject: h("Subject"), text: body.join("\r\n\r\n") });
      return new Response(JSON.stringify({ id: `gm_${sends.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${u}`);
  });
  await run("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', 'sequoia@westpeek.ventures', 'Sequoia Taylor', 'ACTIVE')");
  for (const [m, d, topic] of [["2027-03", "2027-03-18", "Build Your Own AI Agent"], ["2027-04", "2027-04-15", "Fragrance Lab"]] as const) {
    await run("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, switch_deadline, go_no_go_date) VALUES (?1, ?2, ?3, 'EVENING', ?4, 'A hands-on evening.', 'TOPIC_READY', '[]', ?5, '2026-11-15', ?6)",
      `tlc_${m}`, m, d, topic, m.replace("-", "").padEnd(32, "c"), goNoGoDate(d));
  }
  const h = await contentHashes(env);
  await run("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2), ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value", h.pitch, h.playbook);
  await run("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')");
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("a dropped month", () => {
  it("sends no brand anything: the talking brand keeps one line on its card, the unwritten one gets an ordinary first email next month", async () => {
    const fresh = await deal("Fresh Co", "2027-03");
    await runDrip(env, BEFORE, "west-peek", DRIP_DEPS);
    const old = (await draft(fresh))!;
    expect(old.state).toBe("AWAITING_APPROVAL"); // filed for March, not yet approved on the day March drops

    const written = { first_sent_at: "2026-11-10T00:00:00.000Z", next_send_at: null };
    const talker = await deal("Talker Co", "2027-03", { ...written, stage: "PITCHED", replied_at: "2026-11-12T00:00:00.000Z", stop_reason: "REPLIED" });
    const silent = await deal("Silent Co", "2027-03", { ...written, stage: "PITCHED", next_send_at: "2027-02-20T15:00:00.000Z" });
    await run("INSERT INTO tlc_prospect (id, event_id, brand, band, category, contact_name, contact_email, contact_source_url, why_fit, firm_scope, added_at, found_topic) VALUES ('tlp_listed', 'tlc_2027-03', 'Listed Co', 'PARTNER', 'food', 'Pat', 'pat@listed.example', 'https://example.test/team', 'they host', 'west-peek', ?1, 'Build Your Own AI Agent')", BEFORE.toISOString());

    sends.length = 0;
    expect(await applyGoNoGo(env, await club("tlc_2027-03"), DROP_DAY)).toBe(true);
    expect(toBrands()).toEqual([]);

    // The talking brand stays where its conversation is, with one line that says what to offer.
    const line = "March 2027 dropped; this conversation continues — offer them April 2027";
    const cards = await cardsNaming("Talker Co");
    expect(cards).toHaveLength(1);
    expect(cards[0]!.description.split(line)).toHaveLength(2);
    expect((await dealRow(talker))).toMatchObject({ event_id: "tlc_2027-03", next_send_at: null });
    await handOverDroppedClub(env, await club("tlc_2027-03"), await club("tlc_2027-04"), DROP_DAY);
    expect((await cardsNaming("Talker Co"))[0]!.description.split(line)).toHaveLength(2);

    // The brand written to that never answered gets nothing more, and nothing may go for it.
    expect((await dealRow(silent))).toMatchObject({ event_id: "tlc_2027-03", next_send_at: null });
    expect(await cardsNaming("Silent Co")).toEqual([]);
    expect(await replyClubBlock(env, silent)).toMatch(/dropped/);

    // The unwritten brand moved, so the send check lets its note go; the March draft was withdrawn, not left to approve.
    expect((await dealRow(fresh))!.event_id).toBe("tlc_2027-04");
    expect((await dealRow(fresh))!.next_send_at).not.toBeNull();
    expect(await replyClubBlock(env, fresh)).toBeNull();
    expect((await draft(fresh))!.state).toBe("HELD");
    expect((await one<{ state: string }>("SELECT state FROM approval_card WHERE id = ?1", old.approval_card_id))!.state).toBe("rejected"); // nothing for March is left to approve
    expect((await one<{ event_id: string }>("SELECT event_id FROM tlc_prospect WHERE id = 'tlp_listed'"))!.event_id).toBe("tlc_2027-04");
    expect(await readyCount(env, "tlc_2027-04")).toBe(1); // found for March's topic, still ready to pitch for April

    // Its first email there is the same first email any April brand gets: nothing about a move.
    const native = await deal("Native Co", "2027-04", { next_send_at: AFTER.toISOString() });
    await run("UPDATE tlc_deal SET next_send_at = ?2 WHERE id = ?1", fresh, AFTER.toISOString());
    // The pitch names the open months, so dropping one changes it and waits for her yes again, as it does after any
    // month ends. She gives it; only then are the notes compared.
    const again = await contentHashes(env);
    await run("UPDATE tlc_setting SET value = ?1 WHERE key = 'pitch_approved_hash'", again.pitch);
    await run("UPDATE tlc_setting SET value = ?1 WHERE key = 'playbook_approved_hash'", again.playbook);
    await runDrip(env, AFTER, "west-peek", DRIP_DEPS);
    const moved = (await draft(fresh))!;
    const plain = (await draft(native))!;
    expect(moved).toMatchObject({ state: "AWAITING_APPROVAL", held_reason: null });
    const alike = (s: string, brand: string) => s.split(brand).join("BRAND").split(brand.toLowerCase().replace(/\W/g, "")).join("brand").replace(/https?:\/\/\S+/g, "LINK");
    expect(alike(moved.subject, "Fresh Co")).toBe(alike(plain.subject, "Native Co"));
    expect(alike(moved.body, "Fresh Co")).toBe(alike(plain.body, "Native Co"));
    expect(moved.body).not.toContain("March");
    // The same note passes the drip check for April and is refused for the dropped March.
    const to = { contact_email: "pat@freshco.example", contact_source_url: "https://freshco.example/team" };
    expect(dripHoldReason(await club("tlc_2027-04"), to, `${moved.subject}\n${moved.body}`)).toBeNull();
    expect(dripHoldReason(await club("tlc_2027-03"), to, `${moved.subject}\n${moved.body}`)).not.toBeNull();
  }, 60_000);

  it("a drop that fails part way is finished by the next daily run, once", async () => {
    const goNo = goNoGoDate("2027-06-17");
    await run("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token, switch_deadline, go_no_go_date) VALUES ('tlc_2027-06', '2027-06', '2027-06-17', 'EVENING', 'Pasta Night', 'x', 'TOPIC_READY', '[]', ?1, '2027-01-15', ?2)", "202706".padEnd(32, "d"), goNo);
    const talker = await deal("Halfway Co", "2027-06", { stage: "PITCHED", first_sent_at: BEFORE.toISOString(), next_send_at: null, replied_at: "2026-11-12T00:00:00.000Z", stop_reason: "REPLIED" });
    const day = new Date(`${goNo}T12:00:00.000Z`);
    const broken = { ...env, WP_OS_DB: new Proxy(env.WP_OS_DB, {
      get(target, key) {
        if (key === "prepare") return (sql: string) => { if (/dropped; |FROM tlc_deal WHERE event_id = \?1 ORDER BY created_at/.test(sql)) throw new Error("database busy"); return target.prepare(sql); };
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    }) } as Env;
    await expect(applyGoNoGo(broken, await club("tlc_2027-06"), day)).rejects.toThrow("database busy");
    expect((await club("tlc_2027-06")).status).toBe("CANCELLED");
    const marks = () => one<{ n: number }>("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'tlc.club_dropped' AND object_id = 'tlc_2027-06'");
    expect((await marks())!.n).toBe(0);
    expect((await dealRow(talker))!.decision_card_id).toBeNull();
    await runTlcDaily(env, new Date(day.getTime() + 86_400_000));
    expect((await cardsNaming("Halfway Co"))[0]!.description).toContain("June 2027 dropped; this conversation continues");
    expect((await marks())!.n).toBe(1);
    await runTlcDaily(env, new Date(day.getTime() + 2 * 86_400_000));
    expect((await marks())!.n).toBe(1);
  });

  it("a club a partner cancelled by hand is not finished as a go/no-go drop", async () => {
    await run("INSERT INTO tlc_event (id, month, event_date, slot, status, stage, sponsor_categories_json, dropped_at, dropped_reason) VALUES ('tlc_2027-08', '2027-08', '2027-08-19', 'EVENING', 'CANCELLED', 'CANCELLED', '[]', '2027-05-01T00:00:00.000Z', 'the venue fell through')");
    await runTlcDaily(env, new Date("2027-05-02T12:00:00.000Z"));
    expect((await one<{ n: number }>("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'tlc.club_dropped' AND object_id = 'tlc_2027-08'"))!.n).toBe(0);
  });

  it("a brand that answers is always put in front of someone", async () => {
    const id = await deal("Answer Co", "2027-04", { stage: "PITCHED", first_sent_at: "2026-11-10T00:00:00.000Z", next_send_at: null });
    await recordBrandReplyText(env, { from: "pat@answerco.example", subject: "Re: Learning Club", text: "Yes, tell me more about April. What does it cost?", now: AFTER });
    const after = (await dealRow(id))!;
    const talk = await cardsNaming("Answer Co");
    expect(after.decision_card_id ?? talk[0]?.id).toBeTruthy();
  });

  it("a brand that answers still reaches someone when drafting the answer fails", async () => {
    const id = await deal("Crash Co", "2027-04", { stage: "PITCHED", first_sent_at: "2026-11-10T00:00:00.000Z", next_send_at: null });
    const drafting = vi.spyOn(await import("../src/worker/services/tlcBrandReply"), "takeBrandReply").mockRejectedValueOnce(new Error("drafting failed"));
    // The inbound path as production runs it: the headers first (which stamp the reply), then the words.
    await recordBrandMail(env, { from: "pat@crashco.example", subject: "Re: Learning Club" });
    expect(await cardsNaming("Crash Co")).toEqual([]);
    await expect(recordBrandReplyText(env, { from: "pat@crashco.example", subject: "Re: Learning Club", text: "Yes, tell me more.", now: AFTER })).rejects.toThrow("drafting failed");
    drafting.mockRestore();
    expect((await dealRow(id))!.replied_at).not.toBeNull();
    expect(await cardsNaming("Crash Co")).toHaveLength(1);
  });

  it("a brand that answered with no card is given one by the daily run", async () => {
    const id = await deal("Missed Co", "2027-04", { stage: "PITCHED", first_sent_at: "2026-11-10T00:00:00.000Z", next_send_at: null, replied_at: "2026-11-12T00:00:00.000Z", stop_reason: "REPLIED" });
    expect(await cardsNaming("Missed Co")).toEqual([]);
    await runTlcDaily(env, AFTER);
    expect((await dealRow(id))!.decision_card_id).toBeNull();
    expect(await cardsNaming("Missed Co")).toHaveLength(1);
    await run("UPDATE work_card SET state = 'DONE' WHERE kind = 'TLC_BRAND_TALK' AND title LIKE '%Missed Co%'");
    await runTlcDaily(env, new Date(AFTER.getTime() + 86_400_000));
    expect(await cardsNaming("Missed Co")).toHaveLength(1);
  }, 60_000);

  it("a brand's conversation card is never worked by the sweep, and never reads as queued; a partner's words on it are taken without costing an attempt", async () => {
    await deal("Waiting Co", "2027-04", { stage: "PITCHED", first_sent_at: "2026-11-10T00:00:00.000Z", next_send_at: null, replied_at: "2026-11-12T00:00:00.000Z", stop_reason: "REPLIED" });
    await runTlcDaily(env, AFTER);
    const card = (await one<{ id: string; state: string; kind: string; owner_type: string; owner_id: string; title: string }>("SELECT id, state, kind, owner_type, owner_id, title FROM work_card WHERE kind = 'TLC_BRAND_TALK' AND title LIKE '%Waiting Co%'"))!;
    expect(liveStatus(card, "fu_sequoia_taylor")).toMatchObject({ kind: "WAITING", pill: "In conversation" });

    await run("UPDATE work_card SET state = 'DONE' WHERE COALESCE(kind, '') <> 'TLC_BRAND_TALK'");
    const idle = await sweepOnce(env, AFTER, {}, { housekeeping: false });
    expect(idle.outcome).toBe("NOTHING_WAITING");
    expect(await all("SELECT id FROM work_card WHERE kind = 'TLC_BRAND_TALK' AND COALESCE(work_attempts, 0) > 0")).toEqual([]);

    await run("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES ('wcn_talk', ?1, 'fu_sequoia_taylor', 'offer them April', 'west-peek')", card.id);
    const heard = await sweepOnce(env, AFTER, {}, { housekeeping: false });
    expect(heard.card?.id).toBe(card.id);
    expect(await one("SELECT state <> 'BLOCKED' AS open, COALESCE(work_attempts, 0) AS attempts FROM work_card WHERE id = ?1", card.id)).toEqual({ open: 1, attempts: 0 });
  }, 60_000);

  it("with next month full, an unwritten brand goes back to the list instead, and still gets nothing", async () => {
    await run("UPDATE tlc_event SET status = 'TOPIC_READY', stage = NULL, dropped_at = NULL, dropped_reason = NULL WHERE id = 'tlc_2027-03'");
    const spare = await deal("Spare Co", "2027-03");
    for (let i = 0; i < 10; i += 1) await deal(`Filler ${i}`, "2027-04");
    sends.length = 0;
    await handOverDroppedClub(env, await club("tlc_2027-03"), await club("tlc_2027-04"), DROP_DAY);
    expect((await dealRow(spare))).toMatchObject({ event_id: "tlc_2027-03", stage: "STOPPED", next_send_at: null });
    expect(await one("SELECT event_id FROM tlc_prospect WHERE contact_email = 'pat@spareco.example'")).toEqual({ event_id: "tlc_2027-04" });
    expect(toBrands()).toEqual([]);
  });
});
