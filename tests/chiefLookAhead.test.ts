import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";

/**
 * THE CHIEF'S LOOK-AHEAD (26 Dec 2026, owner: "can walker and wren anticipate our needs? ... without me having to
 * ask?"). The limits are on the server: one unasked email a day, Wren reads it first, and a stop is a stop.
 * The model is faked by what it is asked to do; the mail is faked at Resend.
 */

type Ask = { purpose: string; prompt: string };
type Answer = { ok: boolean; text: string };
const read = vi.fn<(env: unknown, input: Ask) => Promise<Answer>>();
vi.mock("../src/worker/services/partnerUnderstood", async (original) => ({
  ...(await original<object>()),
  confidentialSeatRead: (env: unknown, input: Ask) => read(env, input),
}));

import { partnerByName } from "../src/shared/registry/partners";
import { updateDue } from "../src/shared/work/lookAhead";
import { applyNoteReply, holdForUnreadReply, readLookAheadSwitch, runLookAhead } from "../src/worker/services/chiefLookAhead";
import { readChiefReminderReply } from "../src/worker/services/chiefReminderRequests";
import { threadReference } from "../src/shared/email/thread";

const scooter = partnerByName("Scooter")!;
/** Monday 28 Dec 2026, 9 am Central, two days after the owner's own roundup. */
const MONDAY = new Date("2026-12-28T15:00:00Z");
const hours = (n: number, from = MONDAY) => new Date(from.getTime() + n * 3_600_000);

const NOTE = { send: true, notLive: [], todo: ["Confirm the Austin dinner date"], changed: ["The deck notes were filed"], due: [] };
const json = (o: unknown): Answer => ({ ok: true, text: JSON.stringify(o) });
const models = (over: { walker?: () => Promise<Answer> | Answer; wren?: () => Promise<Answer> | Answer } = {}) =>
  read.mockReset().mockImplementation(async (_env, input) => {
    if (input.purpose === "Walker's look-ahead note") return over.walker ? over.walker() : json(NOTE);
    if (input.purpose === "Wren reads Walker's look-ahead note") return over.wren ? over.wren() : json({ approve: true, why: "useful and true" });
    return { ok: false, text: "" };
  });

let t: TestDb;
let env: Env;
let posted: Array<{ to: string[]; subject: string; text: string }> = [];
const toHim = () => posted.filter((p) => p.to.includes(scooter.email));
/** What GitHub says about each pull request number: open, merged, or no answer. */
let pulls: Record<string, "open" | "merged" | "down"> = {};

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

beforeEach(async () => {
  await t.db.batch([
    t.db.prepare("DELETE FROM chief_look_ahead WHERE id <> 'cla_owner_roundup_20261226'"),
    t.db.prepare("UPDATE chief_look_ahead_switch SET on_ = 1, unread_reply = NULL"),
    t.db.prepare("DELETE FROM chief_look_ahead_switch WHERE kind <> '*'"),
    t.db.prepare("DELETE FROM chief_setting WHERE key = 'reminders_off'"),
    t.db.prepare("DELETE FROM chief_asks"),
  ]);
  await t.db.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id LIKE 'wc_look_%'").run();
  pulls = {};
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_SECRET_HANDOFF_KEY: btoa("x".repeat(32)),
  } as Partial<Env>);
  posted = [];
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const pull = /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/.exec(String(url));
    if (pull) {
      const state = pulls[pull[1]!] ?? "down";
      if (state === "down") return new Response("", { status: 502 });
      return new Response(JSON.stringify(state === "open" ? { state: "open" } : { state: "closed", merged: true }), { status: 200 });
    }
    if (!String(url).includes("api.resend.com")) throw new Error(`unexpected fetch in test: ${String(url)}`);
    posted.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: `re_${posted.length}` }), { status: 200 });
  });
  models();
  await ask("a1", "Austin dinner date", "OPEN", "2026-12-27T18:00:00.000Z");
});

const ask = (id: string, subject: string, status: string, updatedAt: string) =>
  t.db.prepare("INSERT INTO chief_asks (id, chief, partner, subject, status, proof, created_at, updated_at) VALUES (?1, 'walker', ?2, ?3, ?4, ?6, ?5, ?5)")
    .bind(id, scooter.email.toLowerCase(), subject, status, updatedAt, status === "DONE" ? "https://example.test/done" : null).run();
const rowFor = (day: string) =>
  t.db.prepare("SELECT state, reason, attempts, subject, wren_read FROM chief_look_ahead WHERE chief_id = 'aie_walker' AND central_day = ?1")
    .bind(day).first<{ state: string; reason: string | null; attempts: number; subject: string | null; wren_read: string | null }>();
const ownerNotices = async () =>
  (await t.db.prepare("SELECT title, body FROM notification WHERE object_type = 'chief_look_ahead' AND firm_user_id = ?1")
    .bind(partnerByName("Sequoia")!.firmUserId).all<{ title: string; body: string }>()).results ?? [];

describe("when the Monday update is due", () => {
  it("is Monday from 8 to 5 Central, through both clock changes", () => {
    // Winter: 8 am Central is 14:00 UTC.
    expect(updateDue(new Date("2027-03-08T13:59:00Z"), null)).toBe(false);
    expect(updateDue(new Date("2027-03-08T14:00:00Z"), null)).toBe(true);
    // The Monday after the clocks go forward, 8 am is 13:00 UTC.
    expect(updateDue(new Date("2027-03-15T12:59:00Z"), null)).toBe(false);
    expect(updateDue(new Date("2027-03-15T13:00:00Z"), null)).toBe(true);
    expect(updateDue(new Date("2027-03-15T22:00:00Z"), null)).toBe(false);
  });

  it("waits out a weekend and a holiday, and goes once a week", () => {
    expect(updateDue(new Date("2027-05-29T15:00:00Z"), null)).toBe(false); // Saturday
    expect(updateDue(new Date("2027-05-31T15:00:00Z"), null)).toBe(false); // Memorial Day
    expect(updateDue(new Date("2027-06-01T15:00:00Z"), null)).toBe(true); // Tuesday
    expect(updateDue(new Date("2027-06-02T15:00:00Z"), "2027-06-01")).toBe(false);
    // The owner's roundup on Saturday does not count for the week that follows.
    expect(updateDue(MONDAY, "2026-12-26")).toBe(true);
  });
});

describe("the note", () => {
  it("is on for both chiefs from the start, on the owner's words", async () => {
    const rows = (await t.db.prepare("SELECT chief_id, on_, set_by, words, at FROM chief_look_ahead_switch ORDER BY chief_id").all<{ chief_id: string; on_: number; set_by: string; words: string; at: string }>()).results!;
    expect(rows.map((r) => [r.chief_id, r.on_])).toEqual([["aie_walker", 1], ["aie_wren", 1]]);
    expect(rows[0]!.set_by).toBe("Sequoia Taylor (owner)");
    expect(rows[0]!.words).toContain("if he replies to stop then so be it");
  });

  it("goes to him once, says how to stop it, and only reports what is new since the last roundup", async () => {
    await ask("old", "Filed before the roundup", "DONE", "2026-12-26T12:00:00.000Z");
    await ask("new", "Filed after the roundup", "DONE", "2026-12-27T12:00:00.000Z");
    expect(await runLookAhead(env, MONDAY)).toBe("sent");
    expect(toHim()).toHaveLength(1);
    expect(posted).toHaveLength(1);
    expect(toHim()[0]!.subject).toBe("ACTION REQUIRED: your Monday update, 1 waiting on you");
    expect(toHim()[0]!.text).toContain('Reply "stop" and it ends');
    expect(toHim()[0]!.text).toContain("(B) YOUR TO-DO\n- Confirm the Austin dinner date");
    expect(toHim()[0]!.text).toContain("CHANGED SINCE SAT 26 DEC");
    const prompt = read.mock.calls.find(([, i]) => i.purpose === "Walker's look-ahead note")![1].prompt;
    expect(prompt).toContain("Filed after the roundup");
    expect(prompt).not.toContain("Filed before the roundup");
    expect(await rowFor("2026-12-28")).toMatchObject({ state: "SENT", wren_read: "useful and true" });
    // Every later tick, that day and that week, sends nothing.
    for (const later of [hours(0), hours(1), hours(24), hours(96)]) await runLookAhead(env, later);
    expect(posted).toHaveLength(1);
  });

  it("sends one email when two ticks run at the same moment", async () => {
    const both = await Promise.all([runLookAhead(env, MONDAY), runLookAhead(env, MONDAY)]);
    expect(posted).toHaveLength(1);
    expect(both.filter((o) => o === "sent")).toHaveLength(1);
  });

  it("sends one email when two ticks find it already written", async () => {
    // Written and read by Wren, but the worker stopped before the send.
    await t.db.prepare(
      `INSERT INTO chief_look_ahead (id, chief_id, partner_email, central_day, kind, state, attempts, created_at, updated_at, subject, note_text)
       VALUES ('cla_ready', 'aie_walker', ?1, '2026-12-28', 'monday_update', 'READY', 1, ?2, ?2, 'Your Monday update', ?3)`,
    ).bind(scooter.email.toLowerCase(), MONDAY.toISOString(), "Scooter,\n\nThe deck notes were filed this weekend.\n\nWalker").run();
    const both = await Promise.all([runLookAhead(env, MONDAY), runLookAhead(env, MONDAY)]);
    expect(posted).toHaveLength(1);
    expect(both.sort()).toEqual(["done_today", "sent"]);
  });

  it("is not sent until Wren has read it, and is tried again an hour later", async () => {
    models({ wren: () => ({ ok: false, text: "" }) });
    expect(await runLookAhead(env, MONDAY)).toBe("held");
    expect(await runLookAhead(env, hours(0.5))).toBe("done_today");
    expect(posted).toHaveLength(0);
    models();
    expect(await runLookAhead(env, hours(1))).toBe("sent");
    expect(posted).toHaveLength(1);
    expect((await rowFor("2026-12-28"))!.attempts).toBe(2);
  });

  it("is not sent when Wren says no, and the owner is told why", async () => {
    models({ wren: () => json({ approve: false, why: "nothing here he does not know" }) });
    expect(await runLookAhead(env, MONDAY)).toBe("refused");
    expect(await runLookAhead(env, hours(2))).toBe("done_today");
    expect(posted).toHaveLength(0);
    expect((await ownerNotices()).at(-1)!.body).toContain("nothing here he does not know");
  });

  it("is nothing when there is nothing useful, and held when no model can write it", async () => {
    models({ walker: () => json({ ...NOTE, send: false }) });
    expect(await runLookAhead(env, MONDAY)).toBe("nothing");
    await t.db.prepare("DELETE FROM chief_look_ahead WHERE id <> 'cla_owner_roundup_20261226'").run();
    models({ walker: () => ({ ok: false, text: "" }) });
    expect(await runLookAhead(env, MONDAY)).toBe("held");
    expect(posted).toHaveLength(0);
  });

  it("says it could not check, never that nothing is waiting, when a read fails", async () => {
    const broken = new Proxy(t.db, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (key === "prepare") return (sql: string) => { if (sql.includes("FROM chief_asks")) throw new Error("D1 is down"); return target.prepare(sql); };
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    expect(await runLookAhead({ ...env, WP_OS_DB: broken } as Env, MONDAY)).toBe("held");
    expect((await rowFor("2026-12-28"))!.reason).toBe("couldn't check: D1 is down");
    expect(posted).toHaveLength(0);
  });

  it("never names an LP that no mail to him carried", async () => {
    await t.db.prepare("INSERT OR IGNORE INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lpr_la', 'Quillfeather Harbor Trust', 'INSTITUTION', 'COMMITTED', 'test')").run();
    models({ walker: () => json({ ...NOTE, changed: ["Quillfeather Harbor Trust sent the signed pages"] }) });
    expect(await runLookAhead(env, MONDAY)).toBe("refused");
    expect(posted).toHaveLength(0);
    await t.db.prepare("DELETE FROM lp_record WHERE id = 'lpr_la'").run();
  });
});

describe("his stop", () => {
  it("still sends the note while general reminders are off, and does not touch them", async () => {
    await t.db.prepare("INSERT INTO chief_setting (chief_id, key, value, updated_by) VALUES ('aie_walker', 'reminders_off', '1', ?1)").bind(scooter.firmUserId).run();
    expect(await runLookAhead(env, MONDAY)).toBe("sent");
    await applyNoteReply(env, { chiefId: "aie_walker", wish: "stop", by: scooter.firmUserId, words: "stop", partnerName: "Scooter" });
    expect(await t.db.prepare("SELECT value FROM chief_setting WHERE chief_id = 'aie_walker' AND key = 'reminders_off'").first("value")).toBe("1");
  });

  it("ends it when he replies stop to the note itself, with one line back and a notice to the owner", async () => {
    expect(await runLookAhead(env, MONDAY)).toBe("sent");
    const thread = await t.db.prepare("SELECT token FROM email_thread WHERE object_type = 'chief_look_ahead'").first<{ token: string }>();
    posted = [];
    const done = await readChiefReminderReply(env, {
      partnerAddress: scooter.email, fromHeader: scooter.email, subject: "Re: your Monday update", inReplyTo: threadReference(thread!.token),
      references: null, messageId: "<stop-1@example.test>", words: "stop",
    }, []);
    expect(done).toMatchObject({ reminders: false, note: "stop", confirmed: true });
    expect(posted).toHaveLength(1);
    expect(posted[0]!.to).toEqual([scooter.email]);
    expect(posted[0]!.text).toContain("Monday update is off");
    expect((await ownerNotices()).some((n) => n.body.includes('replied "stop"'))).toBe(true);
    expect((await readLookAheadSwitch(env, "aie_walker", "monday_update")).on).toBe(false);
    posted = [];
    expect(await runLookAhead(env, hours(7 * 24))).toBe("off");
    expect(posted).toHaveLength(0);
  });

  it("ends it on the word stop alone, even when the model reads nothing in it", async () => {
    expect(await runLookAhead(env, MONDAY)).toBe("sent");
    const thread = await t.db.prepare("SELECT token FROM email_thread WHERE object_type = 'chief_look_ahead' ORDER BY created_at DESC").first<{ token: string }>();
    const reader = { read: async () => ({ ok: true, text: JSON.stringify({ stop: false, also: false, note: "none" }) }) };
    const reply = (words: string, id: string) => readChiefReminderReply(env, {
      partnerAddress: scooter.email, fromHeader: scooter.email, subject: "Re: your Monday update", inReplyTo: threadReference(thread!.token),
      references: null, messageId: id, words,
    }, [reader] as never);
    await reply("stop sending the Austin one to Sam", "<stop-3@example.test>");
    expect((await readLookAheadSwitch(env, "aie_walker", "monday_update")).on).toBe(true);
    expect(await reply("Stop.", "<stop-4@example.test>")).toMatchObject({ note: "stop", confirmed: true });
    expect((await readLookAheadSwitch(env, "aie_walker", "monday_update")).on).toBe(false);
  });

  it("takes any wording the model reads as a stop", async () => {
    expect(await runLookAhead(env, MONDAY)).toBe("sent");
    const thread = await t.db.prepare("SELECT token FROM email_thread WHERE object_type = 'chief_look_ahead' ORDER BY created_at DESC").first<{ token: string }>();
    const reader = { read: async () => ({ ok: true, text: JSON.stringify({ stop: false, also: false, note: "stop" }) }) };
    const done = await readChiefReminderReply(env, {
      partnerAddress: scooter.email, fromHeader: scooter.email, subject: "Re: your Monday update", inReplyTo: threadReference(thread!.token),
      references: null, messageId: "<stop-2@example.test>", words: "honestly I can do without these",
    }, [reader] as never);
    expect(done).toMatchObject({ note: "stop" });
    expect((await readLookAheadSwitch(env, "aie_walker", "monday_update")).on).toBe(false);
  });

  it("wins over a note already written and waiting, and over one that arrives while it is being written", async () => {
    models({
      wren: async () => {
        await applyNoteReply(env, { chiefId: "aie_walker", wish: "stop", by: scooter.firmUserId, words: "stop", partnerName: "Scooter" });
        return json({ approve: true, why: "fine" });
      },
    });
    expect(await runLookAhead(env, MONDAY)).toBe("off");
    models();
    expect(await runLookAhead(env, hours(2))).toBe("off");
    expect(posted).toHaveLength(0);
  });

  it("holds everything while a reply of his has not been read", async () => {
    await t.db.prepare("UPDATE chief_look_ahead_switch SET unread_reply = 'maybe not these' WHERE chief_id = 'aie_walker'").run();
    expect(await runLookAhead(env, MONDAY)).toBe("held");
    expect(posted).toHaveLength(0);
  });

  it("keeps a long reply whole until a model can read it", async () => {
    const reply = `${"Some thoughts on the picnic. ".repeat(100)}And no more of these, please.`;
    expect(reply.length).toBeGreaterThan(2000);
    await holdForUnreadReply(env, "aie_walker", reply);
    expect((await readLookAheadSwitch(env, "aie_walker", "monday_update")).unread).toBe(reply);
  });

  it.each([4_100, 7_900])("holds an update reply of %d characters, too long to read as a request", async (length) => {
    expect(await runLookAhead(env, MONDAY)).toBe("sent");
    const thread = await t.db.prepare("SELECT token FROM email_thread WHERE object_type = 'chief_look_ahead'").first<{ token: string }>();
    const reply = `${"x".repeat(length - 30)} And no more of these, please.`;
    await readChiefReminderReply(env, {
      partnerAddress: scooter.email, fromHeader: scooter.email, subject: "Re: Monday update", words: reply,
      inReplyTo: threadReference(thread!.token), references: null, messageId: "<long@example.test>",
    });
    expect((await readLookAheadSwitch(env, "aie_walker", "monday_update")).unread).toBe(reply);
    expect(await runLookAhead(env, hours(168))).toBe("held");
  });

  it("stops one kind on 'less of this' and brings it back on 'more'", async () => {
    await applyNoteReply(env, { chiefId: "aie_walker", wish: "less", by: scooter.firmUserId, words: "less of this", partnerName: "Scooter" });
    expect((await readLookAheadSwitch(env, "aie_walker", "monday_update")).on).toBe(false);
    expect((await readLookAheadSwitch(env, "aie_walker", "another_kind")).on).toBe(true);
    expect((await readLookAheadSwitch(env, "aie_wren", "monday_update")).on).toBe(true);
    expect(await runLookAhead(env, MONDAY)).toBe("off");
    await applyNoteReply(env, { chiefId: "aie_walker", wish: "more", by: scooter.firmUserId, words: "more of this", partnerName: "Scooter" });
    expect(await runLookAhead(env, MONDAY)).toBe("sent");
  });
});

describe("what is waiting on him", () => {
  const LINK = "https://claude-scooter-nye-page-next-version.joinwestpeek.pages.dev/nye?preview=1&build=8c1f2a7d";
  // Stored cut part way through a link, the way live titles are.
  const TITLE = 'Change joinwestpeek.com: "Hey Porter! Here are some changes for the next version of https://joinwestpeek.com/a';

  async function waiting(id: string, pr: number, over: { reason?: string; askedOf?: string } = {}) {
    const at = "2026-12-27T17:00:00.000Z";
    await t.db.batch([
      t.db.prepare(
        `INSERT OR REPLACE INTO work_card (id, title, state, kind, requested_by_email, block_reason, block_needed, created_by, updated_at, block_trying, block_stopped, block_who, block_actions_json)
         VALUES (?1, ?2, 'BLOCKED', 'WEB_PROPERTY_CHANGE', ?3, ?4, 'PREVIEW READY: your word on the preview', 'test', ?5, 'Change the site', 'A preview is waiting', 'SCOOTER', '[{"key":"ANSWER","label":"Answer it"}]')`,
      ).bind(id, TITLE, scooter.email.toLowerCase(), over.reason ?? "a_question_for_you", at),
      t.db.prepare(
        `INSERT OR REPLACE INTO web_property_change (work_card_id, target_repo, phase, publish_ready, preview_only, pr_url, pr_number, check_state, check_green_at, preview_url)
         VALUES (?1, 'joinwestpeek', 'BUILD', 0, 1, ?2, ?3, 'GREEN', '2026-12-27T16:00:00.000Z', ?4)`,
      ).bind(id, `https://github.com/seq23/joinwestpeek/pull/${pr}`, pr, LINK),
      t.db.prepare(
        "INSERT OR REPLACE INTO work_card_notice (id, work_card_id, kind, cause, sent_to, sent, sent_at) VALUES (?1, ?2, 'PREVIEW', 'first', ?3, 1, ?4)",
      ).bind(`wcn_${id}`, id, over.askedOf ?? scooter.email.toLowerCase(), at),
    ]);
  }
  const factsRead = () => read.mock.calls.find((c) => c[1].purpose === "Walker's look-ahead note")![1].prompt.split("FACTS:")[1]!;

  it("carries the whole preview link, with the title cut at a word, into the facts and the note he gets", async () => {
    await waiting("wc_look_open", 41);
    // A finished card is listed by its whole title, so the half link would show there.
    await t.db.prepare(
      "INSERT INTO work_card (id, title, state, kind, requested_by_email, created_by, updated_at) VALUES ('wc_look_finished', ?1, 'DONE', 'WEB_PROPERTY_CHANGE', ?2, 'test', '2026-12-27T17:00:00.000Z')",
    ).bind(TITLE, scooter.email.toLowerCase()).run();
    await t.db.prepare(
      "INSERT OR REPLACE INTO web_property_change (work_card_id, target_repo, phase, publish_ready, preview_only, live_proof) VALUES ('wc_look_finished', 'joinwestpeek', 'BUILD', 0, 1, 'curl https://example.test/live -> 200')",
    ).run();
    pulls = { "41": "open" };
    models({ walker: () => json({ ...NOTE, notLive: [`The new /nye page, waiting on your word: ${LINK}`] }) });
    expect(await runLookAhead(env, MONDAY)).toBe("sent");
    expect(factsRead()).toContain("His cards marked done since then");
    expect(factsRead()).not.toContain("joinwestpeek.com/a");
    const line = factsRead().split("\n").find((l) => l.includes(LINK))!;
    expect(line).toContain(`your word on the preview, look here: ${LINK}`);
    const title = line.split(": your word")[0]!.replace(/^-\s*/, "").replace(/…$|\.\.\.$/, "").trim();
    expect(`${TITLE} `).toContain(`${title} `);
    // Half a link from a cut title would open nothing: the preview is the only link on the line.
    expect(line).not.toContain("joinwestpeek.com/a");
    expect(toHim()[0]!.text).toContain(LINK);
  });

  it("leaves out a change already merged, one stopped on our side, and one that asked somebody else", async () => {
    await waiting("wc_look_merged", 42);
    await waiting("wc_look_ours", 43, { reason: "lane_refused" });
    await waiting("wc_look_other", 44, { askedOf: partnerByName("Sequoia")!.email.toLowerCase() });
    pulls = { "42": "merged", "43": "open", "44": "open" };
    expect(await runLookAhead(env, MONDAY)).toBe("sent");
    expect(factsRead()).not.toContain("your word on the preview");
  });

  it("never lists a card one of whose pull requests is already merged, and tells the owner it still asks", async () => {
    await waiting("wc_look_half", 46);
    for (const [repo, pr] of [["joinwestpeek", 46], ["west-peek-network-os", 47]] as const) {
      await t.db.prepare("INSERT OR REPLACE INTO web_property_change_part (work_card_id, repo, property_host, pr_url, pr_number) VALUES ('wc_look_half', ?1, 'joinwestpeek.com', ?2, ?3)")
        .bind(repo, `https://github.com/seq23/${repo}/pull/${pr}`, pr).run();
    }
    pulls = { "46": "merged", "47": "open" };
    expect(await runLookAhead(env, MONDAY)).toBe("sent");
    expect(factsRead()).not.toContain("your word on the preview");
    expect((await ownerNotices()).map((n) => n.title)).toContain("A card still asks for an answer that is no longer needed");
  });

  it("holds the note when the pull request behind a waiting card cannot be read", async () => {
    await waiting("wc_look_unread", 45);
    expect(await runLookAhead(env, MONDAY)).toBe("held");
    expect(posted).toHaveLength(0);
    expect((await rowFor("2026-12-28"))!.reason).toContain("couldn't check");
  });
});
