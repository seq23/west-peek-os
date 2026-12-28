import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { brandGateFor, contentHashes, contentTexts, runDrip } from "../src/worker/services/learningClub";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { INTAKE_MAILBOX } from "../src/shared/intake/emailTriggers";
import { PAUSE_ACTION, PAUSE_NOTICE_SETTING, PAUSE_RAISED_SETTING, SEND_PAUSE_LOOP, applySendPauseApproval, changedLines, sendPauseLine } from "../src/worker/services/tlcSendPause";
import { buildRoundup } from "../src/worker/services/tlcRoundup";
import { inboundRead } from "./helpers/aiShapes";
import { NO_MODEL_READER } from "../src/shared/intake/inboundRead";
import type { Reader } from "../src/worker/services/partnerUnderstood";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import { DRIP_DEPS } from "./helpers/tlcSamplesPdf";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));
// A question like "what changed exactly?" is read by the stand-in model as not an answer; outage tests pass `[]`.
vi.mock("../src/worker/services/inboundRead", async (orig) => (await import("./helpers/standInModel")).withStandIn(await orig()));

/**
 * BRAND EMAILS NEVER STOP SILENTLY (owner, 4 Nov 2026). A pitch or playbook change voids her approval and closes the
 * send gate; she is told once per new content and reminded, and the named stop clears when it is approved. Fake data only.
 */
let t: TestDb;
let env: Env;
const sends: Array<{ to: string; subject: string; text: string }> = [];
/** What reached the Boss OS Open Loops intake, with the auth header it carried. */
const loops: Array<{ auth: string | null; body: Record<string, unknown> }> = [];
const SEQUOIA = "sequoia@westpeek.ventures";
const NOW = new Date("2026-11-05T15:00:00.000Z");
const auth = (a: string) => `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=${a.split("@")[1]} header.s=s1; spf=pass smtp.mailfrom=${a}; dmarc=pass header.from=${a.split("@")[1]}`;
const paused = () => sends.filter((s) => /Brand emails are paused/.test(s.subject));
const stops = async () => ((await env.WP_OS_DB.prepare("SELECT payload_json FROM event_record WHERE event_type = 'tlc.send_paused' ORDER BY created_at, rowid").all<{ payload_json: string }>()).results ?? []).map((r) => JSON.parse(r.payload_json) as { loop: string; cleared: boolean });

beforeAll(async () => {
  t = await createTestDb();
  env = { ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>), RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_BOSS_OPEN_LOOPS_TOKEN: "fake-intake-token", WP_OS_BOSS_OPEN_LOOPS_URL: "https://open-loops.example/intake" } as Env;
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) === "https://open-loops.example/intake") {
      loops.push({ auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return new Response("{}", { status: 200 });
    }
    if (String(url).includes("api.resend.com")) {
      const b = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string; text: string };
      sends.push({ to: Array.isArray(b.to) ? b.to.join(",") : b.to, subject: b.subject, text: b.text });
      return new Response(JSON.stringify({ id: `re_${sends.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${String(url)}`);
  });
  await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', ?1, 'Sequoia Taylor', 'ACTIVE')").bind(SEQUOIA).run();
  await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token) VALUES ('tlc_2027-03', '2027-03', '2027-03-18', 'EVENING', 'Build Your Own AI Agent', 'A hands-on evening.', 'TOPIC_READY', '[]', ?1)").bind("d".repeat(32)).run();
  // She approved the content as it stood, words kept.
  const h = await contentHashes(env);
  const w = await contentTexts(env);
  await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2), ('pitch_approved_text', ?3), ('playbook_approved_text', ?4), ('brand_send', 'on') ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(h.pitch, h.playbook, w.pitch, w.playbook).run();
  await env.WP_OS_DB.prepare("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
});
afterEach(() => { sends.length = 0; });
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

/*
 * NO SILENT PAUSE (24 Dec 2026). The notice, the reminders and Monday's roundup were all unhooked from the drip pass
 * on 14 Dec (#733) with the reply-to-approve emails, so the pause from that day was never said again. They are back,
 * asking for a tap on the Learning Club page and never for a reply.
 */
const HOUR = 3_600_000;
const later = (hours: number) => new Date(NOW.getTime() + hours * HOUR);
const said = () => sends.filter((s) => /Brand emails are (still )?paused/.test(s.subject));
const changeAngle = (angle: string) => env.WP_OS_DB.prepare("UPDATE tlc_event SET angle = ?1 WHERE id = 'tlc_2027-03'").bind(angle).run();

describe("brand email held for a partner's approval says so until it is approved", () => {
  it("sending on: no pause notice, no email", async () => {
    expect((await runDrip(env, NOW, "west-peek", DRIP_DEPS)).pause).toBe("sending is on");
    expect(said()).toEqual([]);
    expect(await stops()).toEqual([]);
    expect(await sendPauseLine(env, NOW)).toBeNull();
  });

  it("a change tells her once, from the page, with the date it began", async () => {
    await changeAngle("A hands-on evening for builders.");
    expect((await brandGateFor(env)).open).toBe(false);
    const first = await runDrip(env, NOW, "west-peek", DRIP_DEPS);
    expect(first.pause).toMatch(/^paused; she was told \(TLP-/);
    expect(paused()).toHaveLength(1);
    expect(paused()[0]!.text).toContain("since November 5, 2026");
    expect(paused()[0]!.text).toContain("https://os.joinwestpeek.com/#/learning-club");
    expect(paused()[0]!.text).not.toMatch(/Reply .{0,3}approve/i);
    expect(loops).toHaveLength(1);
    expect(JSON.stringify(loops[0]!.body)).toContain("Approve the new words on the Learning Club page");
    await runDrip(env, later(2), "west-peek", DRIP_DEPS);
    expect(said()).toHaveLength(1);
  });

  it("reminds once a day inside weekday hours, never at the weekend", async () => {
    expect((await runDrip(env, later(25), "west-peek", DRIP_DEPS)).pause).toMatch(/^paused since November 5, 2026; reminded/);
    expect(said()).toHaveLength(1);
    expect(said()[0]!.subject).toContain("still paused");
    await runDrip(env, later(26), "west-peek", DRIP_DEPS);
    expect(said()).toHaveLength(1);
    await runDrip(env, later(50), "west-peek", DRIP_DEPS); // Saturday 7 November
    expect(said()).toHaveLength(1);
  });

  it("a newer change gets its own notice and keeps the date the pause began", async () => {
    await changeAngle("A hands-on evening for people who build.");
    await runDrip(env, later(96), "west-peek", DRIP_DEPS); // Monday 9 November
    expect(said()).toHaveLength(1);
    expect(said()[0]!.text).toContain("since November 5, 2026");
  });

  it("Monday's roundup leads with the pause, its date and the one action", async () => {
    const line = (await sendPauseLine(env, later(97)))!;
    expect(line).toContain("since November 5, 2026");
    expect(line).toContain(PAUSE_ACTION);
    const r = await buildRoundup(env, later(97), "west-peek");
    expect(r.sections[0]!.bullets[0]).toBe(line);
    expect(r.tldr).toMatch(/Brand emails are paused/);
    await env.WP_OS_DB.prepare("DELETE FROM tlc_roundup").run();
    const { runDripPass } = await import("../src/worker/services/learningClub");
    const pass = await runDripPass(env, later(97), "west-peek");
    expect(pass.notice).toContain("sent to");
    const mail = sends.find((s) => /TLC roundup/.test(s.subject))!;
    expect(mail.text).toContain("since November 5, 2026");
    expect(mail.text).not.toContain('Reply "approve all"');
  });

  it("the chief of staff's morning request carries it", async () => {
    const { runJob } = await import("../src/worker/services/jobs");
    await runJob(env, { type: "HUMAN", firmUserId: "fu_sequoia_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] }, "wren_daily_wake", { trigger: "MANUAL", now: later(98) });
    const asked = await env.WP_OS_DB.prepare("SELECT request_text FROM partner_session ORDER BY rowid DESC LIMIT 1").first<{ request_text: string }>();
    expect(asked!.request_text).toContain("SAY THIS FIRST IN YOUR NOTE");
    expect(asked!.request_text).toContain("since November 5, 2026");
  });

  it("a read that fails is said in the roundup, never read as not paused", async () => {
    const real = env.WP_OS_DB;
    let asked = 0;
    const db = new Proxy(real, { get: (target, key) => (key === "prepare" ? (sql: string) => {
      if (sql === "SELECT key, value FROM tlc_setting" && asked++ === 0) throw new Error("D1 is away");
      return target.prepare(sql);
    } : Reflect.get(target, key)) });
    const r = await buildRoundup({ ...env, WP_OS_DB: db }, later(99), "west-peek");
    expect(r.sections[0]!.bullets[0]).toContain("COULD NOT CHECK");
  });

  it("nobody is asked while nothing can go: sending off, or before the restart date, no notice and no reminder", async () => {
    const set = (key: string, value: string) => env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2").bind(key, value).run();
    const pauseRows = async () => (await env.WP_OS_DB.prepare("SELECT key, value FROM tlc_setting WHERE key LIKE 'send_pause%' ORDER BY key").all()).results;
    const QUIET = "paused; nobody is asked while nothing can go (brand sending is off, or it waits for its restart date)";
    const before = await pauseRows();
    await set("brand_send", "off");
    // Off for a spam complaint. Tuesday 10 November, 10:00 Central, a day past the last notice: a reminder would be due.
    await set("brand_send_spam_pause", JSON.stringify({ at: later(100).toISOString(), brands: [] }));
    expect((await runDrip(env, later(121), "west-peek", DRIP_DEPS)).pause).toBe(QUIET);
    expect(said()).toEqual([]);
    expect(await sendPauseLine(env, later(121))).toBeNull();
    expect(await pauseRows()).toEqual(before);

    // Off by a partner: the stop is cleared, and still nobody is asked.
    await env.WP_OS_DB.prepare("DELETE FROM tlc_setting WHERE key = 'brand_send_spam_pause'").run();
    expect((await runDrip(env, later(122), "west-peek", DRIP_DEPS)).pause).toMatch(/^brand sending turned off by a partner; .*cleared/);
    await changeAngle("A third angle, changed while sending is off.");
    expect((await runDrip(env, later(145), "west-peek", DRIP_DEPS)).pause).toBe("a partner turned sending off: no pause notice");
    expect(said()).toEqual([]);
    expect(await sendPauseLine(env, later(145))).toBeNull();

    // Switched on, with a restart date still ahead: still nobody asked. Once it has passed, asked.
    await set("brand_send", "on");
    await set("brand_send_resume_at", later(170).toISOString());
    expect((await runDrip(env, later(169), "west-peek", DRIP_DEPS)).pause).toBe(QUIET);
    expect(said()).toEqual([]);
    expect(await sendPauseLine(env, later(169))).toBeNull();
    expect((await runDrip(env, later(171), "west-peek", DRIP_DEPS)).pause).toMatch(/^paused; she was told \(TLP-/);
    expect(said()).toHaveLength(1);
    expect(said()[0]!.text).toContain("since November 12, 2026");
    await env.WP_OS_DB.prepare("UPDATE tlc_setting SET value = '2026-01-01T00:00:00.000Z' WHERE key = 'brand_send_resume_at'").run();
  });

  it("approved on the page before the restart date: the stop clears and the reminders end, and nothing goes early", async () => {
    await env.WP_OS_DB.prepare("INSERT OR REPLACE INTO tlc_setting (key, value) VALUES ('brand_send_resume_at', '2026-12-28T14:00:00.000Z')").run();
    const h = await contentHashes(env);
    await env.WP_OS_DB.prepare("UPDATE tlc_setting SET value = CASE key WHEN 'pitch_approved_hash' THEN ?1 ELSE ?2 END WHERE key IN ('pitch_approved_hash', 'playbook_approved_hash')").bind(h.pitch, h.playbook).run();
    const done = await runDrip(env, later(121), "west-peek", DRIP_DEPS);
    expect(done.pause).toMatch(/words approved; .*cleared/);
    expect(done.gate.open).toBe(false);
    expect((await stops()).at(-1)!.cleared).toBe(true);
    await runDrip(env, later(150), "west-peek", DRIP_DEPS);
    expect(said()).toEqual([]);
    expect(await sendPauseLine(env, later(150))).toBeNull();
    await env.WP_OS_DB.prepare("UPDATE tlc_setting SET value = '2026-01-01T00:00:00.000Z' WHERE key = 'brand_send_resume_at'").run();
  });

  it("with no token here the reporter sends nothing and says so; a refused post never fails the caller", async () => {
    const { reportToOpenLoops } = await import("../src/worker/services/openLoops");
    const report = { repo: "seq23/west-peek-os", business: "west-peek-ventures", finish: "x", known: ["TLC_SEND_PAUSED"], stops: [] };
    const none = vi.fn();
    expect(await reportToOpenLoops(report, { url: "https://open-loops.example/intake", token: "", fetchImpl: none })).toMatchObject({ sent: 0, skipped: 1, line: "open loops: not reported (no BOSS_OPEN_LOOPS_TOKEN here); 1 stop(s) would be sent." });
    expect(none).not.toHaveBeenCalled();
    expect(await reportToOpenLoops(report, { url: "", token: "t", fetchImpl: none })).toMatchObject({ sent: 0, line: "open loops: not reported (no intake URL here); 1 stop(s) would be sent." });
    expect(await reportToOpenLoops(report, { url: "https://open-loops.example/intake", token: "t", fetchImpl: async () => new Response("no", { status: 401 }) })).toMatchObject({ sent: 0, failed: 1 });
  });

  it("lists the changed lines in plain words, and says so when the old words were not kept", () => {
    expect(changedLines("a\nb\nc", "a\nB\nc")).toEqual(["Now: B", "Was: b"]);
    expect(changedLines(null, "x")[0]).toMatch(/were not kept/);
  });
});

/*
 * THE RETIRED REPLY DOOR ANSWERS (24 Dec 2026). Driven through the real Email Worker entry point: since 14 Dec her
 * "approve" to a pause notice or a draft list changed nothing and she was never told.
 */
describe("a reply to a retired approval email is answered, through the real inbound route", () => {
  const nothing = () => sends.filter((s) => /your reply approved nothing/.test(s.subject));
  const deliver = (subject: string, text: string, from = SEQUOIA, authResults = auth(from)) => {
    const headers = { from, to: INTAKE_MAILBOX, subject, "authentication-results": authResults, "message-id": `<${crypto.randomUUID()}@test>` };
    const bytes = new TextEncoder().encode(text);
    return handleInboundEmail({ from, to: INTAKE_MAILBOX, headers: new Headers(headers), raw: new Blob([bytes]).stream(), rawSize: bytes.byteLength }, env);
  };
  const gate = () => env.WP_OS_DB.prepare("SELECT key, value FROM tlc_setting ORDER BY key").all<{ key: string; value: string }>();

  it("an approve reply to a pause notice: told once, with the page link, and nothing is approved", async () => {
    const before = (await gate()).results;
    await deliver("Re: Brand emails are paused", "approve\n\nOn Thu Wynn wrote:\n> Ref TLP-ABC234");
    expect(nothing()).toHaveLength(1);
    expect(nothing()[0]!.to).toBe(SEQUOIA);
    expect(nothing()[0]!.text).toContain("https://os.joinwestpeek.com/#/learning-club");
    expect((await gate()).results).toEqual(before);
    await deliver("Re: Brand emails are paused", "approve\n\n> Ref TLP-ABC234");
    expect(nothing()).toHaveLength(1);
  });

  it("an approve reply to a draft list is answered; a made-up draft ref, a stranger and a failed check are not", async () => {
    await env.WP_OS_DB.prepare("INSERT INTO tlc_draft_notice (ref, items_json, firm_scope, batch_card_id, root_ref, created_at) VALUES ('TLC-ABC234', '[]', 'west-peek', NULL, 'TLC-ABC234', ?1)").bind(NOW.toISOString()).run();
    await deliver("Re: TLC brands", "approve all\n\n> Ref TLC-ZZZ999");
    await deliver("Re: TLC brands", "approve all\n\n> Ref TLC-ABC234", "someone@example.com");
    await deliver("Re: TLC brands", "approve all\n\n> Ref TLC-ABC234", SEQUOIA, `${TRUSTED_AUTHSERV_ID}; spf=fail; dkim=fail; dmarc=fail`);
    expect(nothing()).toEqual([]);
    await deliver("Re: TLC brands", "approve all\n\n> Ref TLC-ABC234");
    expect(nothing()).toHaveLength(1);
    expect(nothing()[0]!.subject).toContain("TLC-ABC234");
  });
});

describe("once the 2027 plan's words are loaded, the old pause notice is closed for good", () => {
  it("no notice, no reminder, no line in the roundup, and a late yes approves nothing and is told it is closed", async () => {
    await env.WP_OS_DB.prepare("UPDATE tlc_setting SET value = '2026-01-01T00:00:00.000Z' WHERE key = 'brand_send_resume_at'").run();
    await env.WP_OS_DB.prepare("UPDATE tlc_setting SET value = 'on' WHERE key = 'brand_send'").run();
    await changeAngle("A newer made-up angle.");
    await runDrip(env, later(1000), "west-peek", DRIP_DEPS);
    expect(await sendPauseLine(env, later(1001))).not.toBeNull();
    const notice = await env.WP_OS_DB.prepare("SELECT value FROM tlc_setting WHERE key = ?1").bind(PAUSE_NOTICE_SETTING).first<{ value: string }>();
    const ref = (JSON.parse(notice!.value) as { ref: string }).ref;
    await env.WP_OS_DB.prepare("INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, stage, firm_scope) VALUES ('tld_planned', 'tlc_2027-03', 'Plannedco', 'Pat Example', 'pat@plannedco.example', 'https://x.example', 'DECLINED', 'west-peek')").run();
    await env.WP_OS_DB.prepare("INSERT INTO tlc_words (deal_id, slot, subject, body) VALUES ('tld_planned', 'E1', 'A made-up question', 'A made-up note.')").run();
    sends.length = 0;
    expect((await runDrip(env, later(1002), "west-peek", DRIP_DEPS)).pause).toMatch(/pause notice closed/);
    expect(await sendPauseLine(env, later(1003))).toBeNull();
    await runDrip(env, later(1200), "west-peek", DRIP_DEPS);
    expect(said()).toEqual([]);
    const gate = () => env.WP_OS_DB.prepare("SELECT key, value FROM tlc_setting ORDER BY key").all<{ key: string; value: string }>();
    const before = (await gate()).results;
    const late = await applySendPauseApproval(env, { fromHeader: SEQUOIA, authenticationResults: auth(SEQUOIA), subject: "Re: Brand emails are paused", body: `approve\n\nRef ${ref}` });
    expect(late).toMatchObject({ handled: false, detail: expect.stringMatching(/is closed/) });
    const bytes = new TextEncoder().encode(`approve\n\n> Ref ${ref}`);
    const headers = { from: SEQUOIA, to: INTAKE_MAILBOX, subject: "Re: Brand emails are paused", "authentication-results": auth(SEQUOIA), "message-id": `<${crypto.randomUUID()}@test>` };
    await handleInboundEmail({ from: SEQUOIA, to: INTAKE_MAILBOX, headers: new Headers(headers), raw: new Blob([bytes]).stream(), rawSize: bytes.byteLength }, env);
    const answer = sends.filter((m) => /your reply approved nothing/.test(m.subject));
    expect(answer).toHaveLength(1);
    expect(answer[0]!.text).toContain("That notice is closed");
    expect(answer[0]!.text).not.toMatch(/Approve it here|approve or change it/);
    expect((await gate()).results).toEqual(before);
  });
});
