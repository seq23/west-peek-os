import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const boom = { watch: false };
vi.mock("../src/worker/services/chiefWatch", async (orig) => {
  const real = await orig<typeof import("../src/worker/services/chiefWatch")>();
  return {
    ...real,
    prepareChiefWatch: (...a: Parameters<typeof real.prepareChiefWatch>) =>
      boom.watch ? Promise.reject(new Error("watch broke")) : real.prepareChiefWatch(...a),
  };
});

import { alarmDue, centralDay, judgeSponsor, pausedLines, previousWorkingDay, sponsorAlarmEmail, walkerLine, type SponsorFacts } from "../src/shared/work/chiefWatch";
import { DEVELOPER_ALARM_TO } from "../src/shared/work/stuckAlarm";
import type { Env } from "../src/worker/env";
import { prepareChiefWatch } from "../src/worker/services/chiefWatch";
import { runJob } from "../src/worker/services/jobs";
import { contentHashes, contentTexts } from "../src/worker/services/learningClub";
import { replyToRequester } from "../src/worker/services/requestReply";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const at = (iso: string): number => Date.parse(iso);
// 2027-01: the 11th is a Monday, the 15th a Friday.
const MON = new Date("2027-01-11T16:00:00.000Z");
const WED = new Date("2027-01-13T16:00:00.000Z");
const FRI = new Date("2027-01-15T16:00:00.000Z");

const facts = (over: Partial<SponsorFacts> = {}): SponsorFacts => ({
  owed: 2, oldestDueAt: at("2027-01-07T16:00:00Z"), waitingApproval: 0, gate: { open: true, reasons: [] }, contentPause: null,
  switchOn: true, switchBy: null, switchAt: null, spamPause: false, restartHold: null, lastSentAt: at("2027-01-04T16:00:00Z"), ...over,
});

describe("judging sponsor sending", () => {
  const now = MON.getTime();

  it("nothing owed is fine, whatever the gate says", () => {
    const v = judgeSponsor(facts({ owed: 0, gate: { open: false, reasons: ["closed"] } }), now);
    expect(v.stopped).toBe(false);
    expect(v.line).toContain("none due and unsent");
  });

  it("a partner's own switch is stated with who and since, and not alarmed", () => {
    const v = judgeSponsor(facts({ switchOn: false, switchBy: "brand-email-off", switchAt: at("2027-01-05T16:00:00Z"), gate: { open: false, reasons: ["off"] } }), now);
    expect(v.stopped).toBe(false);
    expect(v.line).toContain('switched off by "brand-email-off"');
    expect(v.line).toContain("Leave it off");
  });

  it("a switch off with nobody on record, and a spam pause, are both stoppages", () => {
    const nobody = judgeSponsor(facts({ switchOn: false, gate: { open: false, reasons: ["off"] } }), now);
    expect(nobody.stopped).toBe(true);
    expect(nobody.recommendation).toContain("Nobody is on record");
    const spam = judgeSponsor(facts({ switchOn: false, switchBy: "system", spamPause: true, gate: { open: false, reasons: ["spam"] } }), now);
    expect(spam.stopped).toBe(true);
    expect(spam.recommendation).toContain("complaint");
  });

  it("a dated restart is held on purpose only when it is the one reason", () => {
    const hold = "held until Monday";
    expect(judgeSponsor(facts({ restartHold: hold, gate: { open: false, reasons: [hold] } }), now).stopped).toBe(false);
    expect(judgeSponsor(facts({ restartHold: hold, gate: { open: false, reasons: [hold, "words changed"] } }), now).stopped).toBe(true);
  });

  it("changed words stop sending and ask for one yes", () => {
    const v = judgeSponsor(facts({ gate: { open: false, reasons: ["changed"] }, contentPause: "Brand emails are paused: the pitch changed." }), now);
    expect(v.stopped).toBe(true);
    expect(v.cause).toContain("the pitch changed");
    expect(v.recommendation).toContain("one click");
  });

  it("an open gate is stopped only after two quiet working days and a day overdue", () => {
    expect(judgeSponsor(facts(), now).stopped).toBe(true);
    // Sent on Friday, read on Monday: one working day.
    expect(judgeSponsor(facts({ lastSentAt: at("2027-01-08T16:00:00Z") }), now).stopped).toBe(false);
    // Came due this morning after a quiet week: not missed yet.
    expect(judgeSponsor(facts({ oldestDueAt: at("2027-01-11T13:00:00Z") }), now).stopped).toBe(false);
    expect(judgeSponsor(facts({ waitingApproval: 3 }), now).cause).toContain("waiting for a partner's yes");
  });

  it("the alarm repeats after two working days, over a weekend too, and not once answered", () => {
    const friday = FRI.getTime();
    expect(alarmDue(null, false, friday)).toBe(true);
    expect(alarmDue(friday, false, at("2027-01-18T16:00:00Z"))).toBe(false);
    expect(alarmDue(friday, false, at("2027-01-19T16:00:00Z"))).toBe(true);
    expect(alarmDue(friday, true, at("2027-01-29T16:00:00Z"))).toBe(false);
  });

  it("the alarm email is action-marked, says how long, and escapes what it is given", () => {
    const v = { stopped: true, cause: "<b>x</b>", recommendation: "Do it", line: "" };
    const first = sponsorAlarmEmail(v, facts(), now, now);
    expect(first.subject).toBe("ACTION REQUIRED: sponsor emails are stopped");
    expect(first.html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(first.text).toContain("approved nothing and sent nothing");
    expect(sponsorAlarmEmail(v, facts(), at("2027-01-06T16:00:00Z"), now).subject).toMatch(/stopped for \d+ days/);
  });
});

describe("paused jobs and Walker's run", () => {
  it("a pause nobody chose is named as a fault; a chosen one carries who and why", () => {
    const [nobody, chosen] = pausedLines([
      { name: "A", reason: null, who: null, since: MON.getTime() },
      { name: "B", reason: "Folded into another job.", who: "fu_x", since: null },
    ]);
    expect(nobody).toContain("NOBODY CHOSE IT");
    expect(chosen).toContain("by fu_x. Why: Folded into another job.");
    expect(chosen).toContain("unrecorded date");
  });

  it("Monday takes Friday's run as fine, and anything older as did not run", () => {
    const base = { jobActive: true, lastState: "DONE", findings: "Two things owed." };
    expect(walkerLine({ ...base, lastAt: at("2027-01-08T16:30:00Z") }, MON.getTime())).toContain("What Walker found: Two things owed.");
    expect(walkerLine({ ...base, lastAt: at("2027-01-07T16:30:00Z") }, MON.getTime())).toContain("WALKER_DID_NOT_RUN");
    expect(walkerLine({ ...base, lastAt: null, jobActive: false }, MON.getTime())).toContain("the job is PAUSED");
    expect(walkerLine({ ...base, lastAt: MON.getTime(), findings: null }, MON.getTime())).toContain("nothing written yet");
    expect(walkerLine({ ...base, lastAt: MON.getTime(), findings: null }, MON.getTime()), "a card filed is not a session run").not.toContain("Walker ran on");
  });

  it("a day is the Central calendar's, daylight time included", () => {
    expect(centralDay(at("2027-07-14T05:30:00Z")), "00:30 in July").toBe("2027-07-14");
    expect(centralDay(at("2027-01-14T05:30:00Z")), "23:30 in January").toBe("2027-01-13");
    expect(previousWorkingDay(at("2027-07-12T05:30:00Z")), "00:30 on a Monday").toBe("2027-07-09");
    expect(previousWorkingDay(at("2027-03-15T05:30:00Z")), "the Monday after the clocks change").toBe("2027-03-12");
  });
});

type Sent = { to: string[]; subject: string; text: string };
const sent: Sent[] = [];

function stubMail(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith("https://api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as Sent;
      sent.push(body);
      return new Response(JSON.stringify({ id: `m_${sent.length}` }), { status: 200 });
    }
    return new Response("no network in tests", { status: 500 });
  }));
}

async function setUp(): Promise<{ t: TestDb; env: Env }> {
  const t = await createTestDb();
  const env = {
    ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs }),
    RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Env;
  await t.db.prepare("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor','sequoia@westpeek.ventures','Sequoia Taylor','ACTIVE')").run();
  return { t, env };
}

async function approveWords(env: Env): Promise<void> {
  const h = await contentHashes(env);
  const w = await contentTexts(env);
  for (const [key, value] of [["pitch_approved_hash", h.pitch], ["playbook_approved_hash", h.playbook], ["pitch_approved_text", w.pitch], ["playbook_approved_text", w.playbook], ["brand_send", "on"]]) {
    await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value, set_by) VALUES (?1, ?2, 'test') ON CONFLICT(key) DO UPDATE SET value = ?2").bind(key, value).run();
  }
}

/** One approved evening with one brand due since the Monday before. */
async function seedDue(env: Env): Promise<void> {
  const db = env.WP_OS_DB;
  await db.prepare(
    `INSERT INTO tlc_event (id, month, event_date, slot, topic, angle, status, sponsor_categories_json, pitch_token)
     VALUES ('tlc_2027-03','2027-03','2027-03-18','EVENING','Test evening','A hands-on evening.','TOPIC_READY','[]',?1)`,
  ).bind("d".repeat(32)).run();
  await db.prepare(
    `INSERT INTO tlc_deal (id, event_id, brand, category, contact_name, contact_email, contact_source_url, why_fit, next_send_at, firm_scope)
     VALUES ('deal_1','tlc_2027-03','Test Brand','food','Test Person','person@brand.example','https://brand.example','fits','2027-01-04T16:00:00.000Z','west-peek')`,
  ).run();
  await db.prepare("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
  await approveWords(env);
}

const changeWords = (env: Env, angle: string) => env.WP_OS_DB.prepare("UPDATE tlc_event SET angle = ?1 WHERE id = 'tlc_2027-03'").bind(angle).run();

const watch = (env: Env, now: Date) => prepareChiefWatch(env, "aie_wren", "west-peek", now);

describe("Wren's watch on a sponsor stoppage", () => {
  let t: TestDb;
  let env: Env;
  beforeAll(async () => {
    ({ t, env } = await setUp());
    stubMail();
    await seedDue(env);
    await changeWords(env, "Words nobody has approved.");
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await disposeTestDb(t);
  });

  it("names the stoppage and emails the developer, and nobody else", async () => {
    sent.length = 0;
    const { text } = await watch(env, MON);
    expect(text).toContain("SPONSOR EMAILS ARE STOPPED");
    expect(text).toContain("A separate alarm email went to the developer just now");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe("ACTION REQUIRED: sponsor emails are stopped");
    expect(sent[0]!.to).toEqual([...DEVELOPER_ALARM_TO]);
  });

  it("does not repeat the same day, and repeats after two working days", async () => {
    sent.length = 0;
    expect((await watch(env, MON)).text).toContain("The alarm email went on");
    expect(sent).toHaveLength(0);
    await watch(env, WED);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toMatch(/have been stopped for/);
  });

  it("stops repeating once the developer has answered", async () => {
    sent.length = 0;
    await env.WP_OS_DB.prepare(
      `INSERT INTO inbound_message (id, message_id, r2_key, from_address, subject, received_at)
       VALUES ('in_1','<a@test>','k', ?1, 'Re: ACTION REQUIRED: sponsor emails are stopped', '2027-01-14T16:00:00.000Z')`,
    ).bind(`Sequoia <${DEVELOPER_ALARM_TO[1]}>`).run();
    expect((await watch(env, new Date("2027-01-19T16:00:00Z"))).text).toContain("was answered");
    expect(sent).toHaveLength(0);
  });

  it("an alarm that cannot send says so, and is tried again the next run", async () => {
    sent.length = 0;
    await approveWords(env);
    // The first stoppage clears (nothing is due any more), so what follows is a new one.
    const dueOn = (at: string) => env.WP_OS_DB.prepare("UPDATE tlc_deal SET next_send_at = ?1 WHERE id = 'deal_1'").bind(at).run();
    await dueOn("2027-03-01T16:00:00.000Z");
    expect((await watch(env, new Date("2027-01-20T16:00:00Z"))).text).toContain("none due and unsent");
    await dueOn("2027-01-04T16:00:00.000Z");
    await changeWords(env, "Changed again.");
    const muted = { ...env, WP_OS_AI_EMAIL_PARTNERS: undefined } as Env;
    expect((await watch(muted, new Date("2027-01-21T16:00:00Z"))).text).toContain("THE ALARM EMAIL DID NOT SEND");
    expect(sent).toHaveLength(0);
    await watch(env, new Date("2027-01-21T17:00:00Z"));
    expect(sent).toHaveLength(1);
  });

  it("a full evening (three signed sponsors) owes nothing", async () => {
    for (const n of [1, 2, 3]) {
      await env.WP_OS_DB.prepare(
        `INSERT INTO tlc_deal (id, event_id, brand, category, contact_name, contact_email, contact_source_url, why_fit, stage, firm_scope)
         VALUES (?1,'tlc_2027-03',?2,'drink','Test',?3,'https://brand.example','fits','AGREED','west-peek')`,
      ).bind(`deal_paid${n}`, `Paid Brand ${n}`, `paid${n}@brand.example`).run();
    }
    expect((await watch(env, new Date("2027-01-22T16:00:00Z"))).text).toContain("none due and unsent");
  });
});

describe("Wren's watch on jobs, Walker and the plan", () => {
  let t: TestDb;
  let env: Env;
  beforeAll(async () => {
    ({ t, env } = await setUp());
  });
  afterAll(async () => {
    await disposeTestDb(t);
  });

  it("lists a paused job and reminders that are off, with who", async () => {
    await env.WP_OS_DB.prepare("UPDATE scheduled_job SET status = 'PAUSED', pause_reason = NULL WHERE job_key = 'wren_daily_wake'").run();
    await env.WP_OS_DB.prepare("INSERT OR REPLACE INTO chief_setting (chief_id, key, value, updated_by, updated_at) VALUES ('aie_walker','reminders_off','1','fu_scooter_taylor','2027-01-05T16:00:00Z')").run();
    const { text } = await watch(env, MON);
    expect(text).toContain("PAUSED OR SWITCHED OFF");
    expect(text).toContain("NOBODY CHOSE IT");
    expect(text).toContain("Walker's reminders are OFF");
    expect(text).toContain("set by fu_scooter_taylor");
    await env.WP_OS_DB.prepare("UPDATE scheduled_job SET status = 'ACTIVE' WHERE job_key = 'wren_daily_wake'").run();
  });

  it("says Walker did not run when there is no session, and what Walker found when there is", async () => {
    expect((await watch(env, MON)).text).toContain("WALKER_DID_NOT_RUN");
    const ran = await runJob(env, { type: "HUMAN", firmUserId: "fu_sequoia_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] }, "walker_daily_wake", { trigger: "MANUAL", now: MON });
    expect(ran.run.status).toBe("SUCCEEDED");
    const card = await env.WP_OS_DB.prepare("SELECT id FROM work_card WHERE owner_id = 'aie_walker' AND title = 'Walker daily session'").first<{ id: string }>();
    await env.WP_OS_DB.prepare("UPDATE work_card SET created_at = '2027-01-11T16:30:00.000Z' WHERE id = ?1").bind(card!.id).run();
    await env.WP_OS_DB.prepare("UPDATE partner_session SET report_json = ?2 WHERE work_card_id = ?1").bind(card!.id, JSON.stringify({ reply: "Productions owes one plan." })).run();
    expect((await watch(env, MON)).text).toContain("What Walker found: Productions owes one plan.");
  });

  it("asks for the plan review once a month, and only counts it once filed", async () => {
    const line = "MONTHLY PLAN REVIEW is due";
    expect((await watch(env, MON)).text).toContain(line);
    const second = await watch(env, MON);
    expect(second.text).toContain(line);
    await second.filed();
    expect((await watch(env, WED)).text).not.toContain(line);
    expect((await watch(env, new Date("2027-02-01T16:00:00Z"))).text).toContain(line);
  });

  it("each part that cannot be read says so, and none reads as fine", async () => {
    const without = (needle: string): Env => ({
      ...env,
      WP_OS_DB: new Proxy(env.WP_OS_DB, {
        get(db, prop) {
          if (prop === "prepare") {
            return (sql: string) => {
              if (sql.includes(needle)) throw new Error("read failed");
              return db.prepare(sql);
            };
          }
          const value = Reflect.get(db, prop) as unknown;
          return typeof value === "function" ? value.bind(db) : value;
        },
      }),
    });
    const sponsors = (await watch(without("FROM tlc_deal"), MON)).text;
    expect(sponsors).toContain("SPONSOR_UNREAD");
    expect(sponsors).not.toContain("none due and unsent");
    const paused = (await watch(without("FROM chief_setting WHERE key"), MON)).text;
    expect(paused).toContain("PAUSED_UNREAD");
    expect(paused).not.toContain("Nothing is paused");
    expect((await watch(without("FROM work_card c LEFT JOIN"), MON)).text).toContain("WALKER_UNREAD");
  });
});

describe("the daily jobs carry the watch", () => {
  let t: TestDb;
  let env: Env;
  const partner = { type: "HUMAN" as const, firmUserId: "fu_sequoia_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] };
  const request = async (owner: string): Promise<string> =>
    (await env.WP_OS_DB.prepare(
      "SELECT s.request_text AS r FROM partner_session s JOIN work_card c ON c.id = s.work_card_id WHERE c.owner_id = ?1 ORDER BY s.rowid DESC LIMIT 1",
    ).bind(owner).first<{ r: string }>())?.r ?? "";
  const remindersOff = (chief: string) =>
    env.WP_OS_DB.prepare("INSERT OR REPLACE INTO chief_setting (chief_id, key, value, updated_by) VALUES (?1,'reminders_off','1','fu_scooter_taylor')").bind(chief).run();

  beforeAll(async () => {
    ({ t, env } = await setUp());
    stubMail();
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await disposeTestDb(t);
  });

  it("Wren's morning turn carries the watch; Walker's carries his daily check", async () => {
    await runJob(env, partner, "wren_daily_wake", { trigger: "MANUAL", now: MON });
    expect(await request("aie_wren")).toContain("DAILY WATCH, read by code this morning");
    // The run that filed the turn counts the monthly review as asked for; a watch nobody filed would not.
    expect(await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE event_type = 'chief_watch.plan_review_due'").first("n")).toBe(1);
    await runJob(env, partner, "walker_daily_wake", { trigger: "MANUAL", now: MON });
    expect(await request("aie_walker")).toContain("YOUR DAILY CHECK");
  });

  it("a watch that cannot be built is a named stop in the turn", async () => {
    boom.watch = true;
    await runJob(env, partner, "wren_daily_wake", { trigger: "MANUAL", now: WED });
    boom.watch = false;
    expect(await request("aie_wren")).toContain("WATCH_UNREAD");
  });

  it("stopped reminders skip the chief's scheduled work, but never Walker's daily check", async () => {
    await remindersOff("aie_wren");
    await remindersOff("aie_walker");
    const wren = await runJob(env, partner, "wren_daily_wake", { trigger: "SCHEDULED", now: FRI });
    expect(wren.run.outcome_summary).toContain("Skipped");
    const walker = await runJob(env, partner, "walker_daily_wake", { trigger: "SCHEDULED", now: FRI });
    expect(walker.run.outcome_summary).not.toContain("Skipped");
    expect(walker.run.status).toBe("SUCCEEDED");
  });

  it("Walker's daily findings are not emailed to Scooter while his reminders are off", async () => {
    await remindersOff("aie_walker");
    sent.length = 0;
    const out = await replyToRequester(env, { id: "wc_x", title: "Walker daily session", requested_by_email: "scooter@westpeek.ventures", firm_scope: "west-peek" } as Parameters<typeof replyToRequester>[1], "DONE", "Walker", "Findings.");
    expect(out.sent).toBe(false);
    expect(out.reason).toContain("go to Wren");
    expect(sent).toHaveLength(0);
  });
});

describe("the unused tools reach Wren's wake once a week, and no email", () => {
  let t: TestDb;
  let env: Env;
  const partner = { type: "HUMAN" as const, firmUserId: "fu_sequoia_taylor", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] };
  const wake = async (at: string, chief: "wren" | "walker" = "wren", on: Env = env): Promise<string> => {
    await runJob(on, partner, `${chief}_daily_wake`, { trigger: "MANUAL", now: new Date(at) });
    return (await env.WP_OS_DB.prepare(
      "SELECT s.request_text AS r FROM partner_session s JOIN work_card c ON c.id = s.work_card_id WHERE c.owner_id = ?1 ORDER BY s.rowid DESC LIMIT 1",
    ).bind(`aie_${chief}`).first<{ r: string }>())?.r ?? "";
  };
  const ran = (id: string, tool: string, at: string, outcome = "OK") => env.WP_OS_DB.prepare(
    `INSERT INTO agent_action_log (id, call_id, phase, agent_id, tool, kind, decision, reason, outcome, cost_basis, central_day, created_at)
     VALUES (?1, ?1, 'FINISHED', 'aie_walker', ?2, 'read', 'ALLOW', 'OK', ?3, 'NONE', ?4, ?5)`,
  ).bind(id, tool, outcome, at.slice(0, 10), at).run();

  beforeAll(async () => {
    ({ t, env } = await setUp());
    stubMail();
    await ran("a1", "gmail", "2027-01-12T10:00:00.000Z");
    await ran("a2", "briefing", "2026-12-30T10:00:00.000Z");
    await ran("a3", "docs", "2027-01-12T10:00:00.000Z", "REFUSED");
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await disposeTestDb(t);
  });

  it("the first wake after Friday 16:00 Central carries each tool's last good run; a refusal is no use", async () => {
    const text = await wake("2027-01-16T13:00:00.000Z");
    expect(text).toMatch(/Warning: \d+ of the \d+ tools/);
    expect(text).toContain("docs never");
    expect(text).toContain("briefing 2026-12-30");
    expect(text).not.toMatch(/\bgmail \d/);
    expect(text).toContain("Try or repair the ones that should be working and leave the rest");
    expect(await wake("2027-01-16T13:00:00.000Z", "walker")).not.toContain("no good run");
  });

  it("is not said again until the next Friday 16:00 has passed", async () => {
    expect(await wake("2027-01-18T13:00:00.000Z")).not.toContain("no good run");
    expect(await wake("2027-01-22T21:59:00.000Z")).not.toContain("no good run");
    expect(await wake("2027-01-22T22:00:00.000Z")).toMatch(/gmail 2027-01-12/);
  });

  it("says a log it cannot read was not checked, and asks again at the next wake", async () => {
    const blind = { ...env, WP_OS_DB: new Proxy(env.WP_OS_DB, { get: (db, key) => key === "prepare" ? (sql: string) => { if (sql.includes("FROM agent_action_log")) throw new Error("unreadable"); return db.prepare(sql); } : Reflect.get(db, key).bind?.(db) ?? Reflect.get(db, key) }) } as Env;
    const text = await wake("2027-01-30T13:00:00.000Z", "wren", blind);
    expect(text).toContain("Tool use was not checked: the action log could not be read.");
    expect(text).not.toContain("had a good run this week");
    expect(await wake("2027-01-31T13:00:00.000Z")).toContain("no good run this week");
  });
});

describe("partners' open asks reach the chief's daily session", () => {
  let env: Env;
  beforeEach(async () => {
    ({ env } = await setUp());
  });

  const ask = (id: string, chief: "wren" | "walker", subject: string, status = "OPEN", kind = "ask") =>
    env.WP_OS_DB.prepare(
      "INSERT INTO chief_asks (id, chief, partner, subject, summary, status, kind, created_at, updated_at) VALUES (?1, ?2, 'Scooter', ?3, 's', ?4, ?5, '2027-01-04T15:00:00.000Z', '2027-01-04T15:00:00.000Z')",
    )
      .bind(id, chief, subject, status, kind)
      .run();
  const walkerText = async (e: Env) => (await prepareChiefWatch(e, "aie_walker", "fs_west_peek", new Date(MON))).text;

  it("each chief sees their own open and waiting asks, not done ones, reminders or the other chief's", async () => {
    await ask("a1", "wren", "Find a venue for the spring dinner");
    await ask("a2", "wren", "Chase the printer", "WAITING");
    await ask("a3", "wren", "Old finished thing", "DONE");
    await ask("a4", "wren", "Call mum", "OPEN", "reminder");
    await ask("a5", "walker", "Book the Austin hotel");
    const wren = (await watch(env, MON)).text;
    expect(wren).toContain("Scooter, asked January 4, OPEN: Find a venue for the spring dinner");
    expect(wren).toContain("WAITING: Chase the printer");
    expect(wren).not.toContain("Old finished thing");
    expect(wren).not.toContain("Call mum");
    expect(wren).not.toContain("Austin hotel");
    const walker = await walkerText(env);
    expect(walker).toContain("YOUR DAILY CHECK");
    expect(walker).toContain("Book the Austin hotel");
    expect(walker).not.toContain("spring dinner");
  });

  it("a long list says how many are not shown", async () => {
    for (let i = 0; i < 27; i++) await ask(`b${i}`, "wren", `Thing ${i}`);
    expect((await watch(env, MON)).text).toContain("and 2 more");
  });

  it("asks that cannot be read say so, never none", async () => {
    const broken: Env = {
      ...env,
      WP_OS_DB: new Proxy(env.WP_OS_DB, {
        get(db, prop) {
          if (prop === "prepare") {
            return (sql: string) => {
              if (sql.includes("FROM chief_asks")) throw new Error("read failed");
              return db.prepare(sql);
            };
          }
          const value = Reflect.get(db, prop) as unknown;
          return typeof value === "function" ? value.bind(db) : value;
        },
      }),
    };
    for (const text of [(await watch(broken, MON)).text, await walkerText(broken)]) {
      expect(text).toContain("ASKS_UNREAD");
      expect(text).not.toContain("OPEN ASKS: none");
    }
  });
});
