import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";

/**
 * WREN'S MONDAY UPDATE TO SEQUOIA (27 Dec 2026): the second half of the look-ahead. Same code as Walker's, with the
 * chiefs swapped round: Wren writes it, Walker reads it. The model is faked by what it is asked to do; the mail at Resend.
 */

type Ask = { purpose: string; prompt: string; employeeId: string };
type Answer = { ok: boolean; text: string };
const read = vi.fn<(env: unknown, input: Ask) => Promise<Answer>>();
vi.mock("../src/worker/services/partnerUnderstood", async (original) => ({
  ...(await original<object>()),
  confidentialSeatRead: (env: unknown, input: Ask) => read(env, input),
}));

import { partnerByName } from "../src/shared/registry/partners";
import { LOOK_AHEAD_CHIEFS, WREN_NOTE, applyNoteReply, readLookAheadSwitch, runLookAhead, runLookAheads } from "../src/worker/services/chiefLookAhead";
import { FACTS_ARE_RECORDS } from "../src/shared/work/lookAhead";
import { readChiefReminderReply } from "../src/worker/services/chiefReminderRequests";
import { threadReference } from "../src/shared/email/thread";

const sequoia = partnerByName("Sequoia")!;
const scooter = partnerByName("Scooter")!;
/** Monday 28 Dec 2026, 9 am Central. */
const MONDAY = new Date("2026-12-28T15:00:00Z");
const hours = (n: number, from = MONDAY) => new Date(from.getTime() + n * 3_600_000);

const NOTE = { send: true, notLive: [], todo: ["Say yes or no to the venue hold"], changed: ["The deck notes were filed"], due: [] };
const json = (o: unknown): Answer => ({ ok: true, text: JSON.stringify(o) });
const WRITES = "Wren's look-ahead note";
const READS = "Walker reads Wren's look-ahead note";
/** Any chief asked to read says yes unless told otherwise, so only the code can stop a chief passing itself. */
const models = (over: { writes?: () => Promise<Answer> | Answer; reads?: () => Promise<Answer> | Answer } = {}) =>
  read.mockReset().mockImplementation(async (_env, input) => {
    if (input.purpose.includes(" reads ")) return over.reads ? over.reads() : json({ approve: true, why: "useful and true" });
    return over.writes ? over.writes() : json(NOTE);
  });
const asked = (purpose: string) => read.mock.calls.map(([, i]) => i).find((i) => i.purpose === purpose)!;

let t: TestDb;
let env: Env;
let older = new Set<string>();
let posted: Array<{ to: string[]; subject: string; text: string }> = [];
const toHer = () => posted.filter((p) => p.to.includes(sequoia.email));

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

// Made up: the real list is a private setting and is never written in this repo.
const LEAVE_OUT = "anything about Project Nimbus or about Pat at Example Labs";

beforeEach(async () => {
  await t.db.batch([
    t.db.prepare("DELETE FROM chief_look_ahead WHERE id <> 'cla_owner_roundup_20261226'"),
    t.db.prepare("UPDATE chief_look_ahead_switch SET on_ = 1, unread_reply = NULL"),
    t.db.prepare("DELETE FROM chief_look_ahead_switch WHERE kind <> '*'"),
    t.db.prepare("DELETE FROM chief_asks"),
    t.db.prepare("DELETE FROM preview_approval WHERE id LIKE 'pa_wren_%'"),
  ]);
  await t.db.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id LIKE 'wc_wren_%'").run();
  older = new Set((await allNotices()).map((n) => n.id));
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures", WP_OS_SECRET_HANDOFF_KEY: btoa("x".repeat(32)),
    WP_OS_WREN_NOTE_LEAVE_OUT: LEAVE_OUT,
  } as Partial<Env>);
  posted = [];
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes("api.resend.com")) throw new Error(`unexpected fetch in test: ${String(url)}`);
    posted.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: `re_${posted.length}` }), { status: 200 });
  });
  models();
  await ask("w1", "Hold the venue for the spring dinner", "OPEN", "2026-12-27T18:00:00.000Z");
});

const ask = (id: string, subject: string, status: string, updatedAt: string, chief = "wren", partner = sequoia.email, proof: string | null = status === "DONE" ? "https://example.test/done" : null) =>
  t.db.prepare("INSERT INTO chief_asks (id, chief, partner, subject, status, proof, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?7, ?6, ?6)")
    .bind(id, chief, partner.toLowerCase(), subject, status, updatedAt, proof).run();
const card = (id: string, ownerId: string, state: string, updatedAt: string) =>
  t.db.prepare("INSERT OR REPLACE INTO work_card (id, title, state, owner_type, owner_id, created_by, updated_at) VALUES (?1, 'A card nobody names', ?2, 'AI', ?3, 'test', ?4)")
    .bind(id, state, ownerId, updatedAt).run();
const rowFor = (day: string, chief = "aie_wren") =>
  t.db.prepare("SELECT state, reason, attempts, subject, wren_read FROM chief_look_ahead WHERE chief_id = ?2 AND central_day = ?1")
    .bind(day, chief).first<{ state: string; reason: string | null; attempts: number; subject: string | null; wren_read: string | null }>();
const run = (now = MONDAY) => runLookAhead(env, now, WREN_NOTE);
const allNotices = async () =>
  (await t.db.prepare("SELECT id, title, body FROM notification WHERE object_type = 'chief_look_ahead' AND firm_user_id = ?1 ORDER BY created_at, id")
    .bind(sequoia.firmUserId).all<{ id: string; title: string; body: string }>()).results ?? [];
/** Only what this test raised: earlier tests' notices stay in the table. */
const notices = async () => (await allNotices()).filter((n) => !older.has(n.id)).map(({ title, body }) => ({ title, body }));

/** A database that fails on one statement: every time, or only when bound to one of `values`. */
const breaks = (sqlPart: string, ...values: string[]) =>
  new Proxy(t.db, {
    get(target, key) {
      const v = Reflect.get(target, key) as unknown;
      if (key !== "prepare") return typeof v === "function" ? v.bind(target) : v;
      return (sql: string) => {
        if (!sql.includes(sqlPart)) return target.prepare(sql);
        if (values.length === 0) throw new Error("D1 is down");
        const stmt = target.prepare(sql);
        return new Proxy(stmt, {
          get(s, k) {
            const x = Reflect.get(s, k) as unknown;
            if (k === "bind") return (...binds: unknown[]) => { if (values.some((v) => binds.includes(v))) throw new Error("D1 is down"); return s.bind(...binds); };
            return typeof x === "function" ? x.bind(s) : x;
          },
        });
      };
    },
  });

describe("Wren's note", () => {
  it("is written by Wren, read by Walker, and emailed to Sequoia only", async () => {
    expect(await run()).toBe("sent");
    expect(posted).toHaveLength(1);
    expect(posted[0]!.to).toEqual(["sequoia@westpeek.ventures"]);
    expect(posted[0]!.subject).toBe("ACTION REQUIRED: your Monday update, 1 waiting on you");
    expect(posted[0]!.text).toContain("Sequoia,");
    expect(posted[0]!.text).toContain('Reply "stop" and it ends');
    expect(posted[0]!.text.trimEnd()).toMatch(/\nWren$/);
    expect(asked(WRITES).employeeId).toBe("aie_wren");
    expect(asked(READS).employeeId).toBe("aie_walker");
    expect(asked(READS).prompt).toContain("Wren, your boss, wants to send Sequoia the note below");
    expect(await rowFor("2026-12-28")).toMatchObject({ state: "SENT", wren_read: "useful and true" });
  });

  it("is never read by its own writer", async () => {
    for (const chief of LOOK_AHEAD_CHIEFS) expect(chief.readerId).not.toBe(chief.id);
    expect(await runLookAhead(env, MONDAY, { ...WREN_NOTE, readerId: "aie_wren" })).toBe("held");
    expect(posted).toHaveLength(0);
    expect((await rowFor("2026-12-28"))!.reason).toBe("there is no other chief to read it");
  });

  it("does not go when Walker says no", async () => {
    models({ reads: () => json({ approve: false, why: "it chases Scooter" }) });
    expect(await run()).toBe("refused");
    expect(posted).toHaveLength(0);
    expect((await notices()).at(-1)!.body).toContain("Walker did not pass it: it chases Scooter");
  });

  it.each([
    ["nobody can write it", { writes: () => ({ ok: false, text: "" }) }, "no model could write it"],
    ["Walker cannot read it", { reads: () => ({ ok: false, text: "" }) }, "Walker has not read it"],
  ])("when %s it waits, tries three times an hour apart, says so, and tries again the next day", async (_name, down, reason) => {
    models(down);
    expect(await run()).toBe("held");
    expect(await run(hours(0.5))).toBe("done_today");
    expect(await notices()).toHaveLength(0);
    expect(await run(hours(1))).toBe("held");
    expect(await run(hours(2))).toBe("held");
    expect(await run(hours(3))).toBe("done_today");
    expect(posted).toHaveLength(0);
    expect(await notices()).toEqual([{ title: "Wren's Monday update is held", body: `Not sent to Sequoia today: ${reason}.` }]);
    models();
    expect(await run(hours(24))).toBe("sent");
    expect(toHer()).toHaveLength(1);
  });

  it("starts at 8 am Central on Monday", async () => {
    expect(await run(new Date("2026-12-28T13:59:00Z"))).toBe("not_due");
    expect(await run(new Date("2026-12-28T14:00:00Z"))).toBe("sent");
  });

  it("is one a day for each chief: two ticks together send one, and Walker's does not use up Wren's", async () => {
    await ask("s1", "Austin dinner date", "OPEN", "2026-12-27T18:00:00.000Z", "walker", scooter.email);
    await Promise.all([runLookAheads(env, MONDAY), runLookAheads(env, MONDAY)]);
    expect(posted.map((p) => p.to[0]).sort()).toEqual([scooter.email, sequoia.email].sort());
    for (const later of [hours(0), hours(1), hours(24), hours(96)]) await runLookAheads(env, later);
    expect(posted).toHaveLength(2);
  });

  it("still goes after Walker's already has", async () => {
    await ask("s1", "Austin dinner date", "OPEN", "2026-12-27T18:00:00.000Z", "walker", scooter.email);
    expect(await runLookAhead(env, MONDAY)).toBe("sent");
    expect(await run()).toBe("sent");
    expect(toHer()).toHaveLength(1);
  });

  it.each([["aie_walker", "aie_wren", "aie_wren"], ["aie_wren", "aie_walker", "aie_walker"]])(
    "still goes when %s's tick breaks",
    async (broken, _other, sent) => {
      await ask("s1", "Austin dinner date", "OPEN", "2026-12-27T18:00:00.000Z", "walker", scooter.email);
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(runLookAheads({ ...env, WP_OS_DB: breaks("FROM chief_look_ahead_switch", broken) } as Env, MONDAY)).resolves.toBeUndefined();
      expect(quiet.mock.calls.map((c) => String(c[0]))).toContain(`look-ahead tick failed for ${broken}`);
      quiet.mockRestore();
      expect(posted).toHaveLength(1);
      expect((await rowFor("2026-12-28", sent))!.state).toBe("SENT");
    },
  );

  it("is run by the every-minute cron, both chiefs", async () => {
    const { readFileSync } = await import("node:fs");
    const index = readFileSync("src/worker/index.ts", "utf8");
    expect(index).toContain("ctx.waitUntil(runLookAheads(env, new Date()));");
  });

  it("is not sent again when a send never reported back, and Walker's tick leaves it alone", async () => {
    await t.db.prepare(
      `INSERT INTO chief_look_ahead (id, chief_id, partner_email, central_day, kind, state, attempts, created_at, updated_at, subject, note_text)
       VALUES ('cla_stuck', 'aie_wren', ?1, '2026-12-28', 'monday_update', 'SENDING', 1, ?2, ?2, 'Your Monday update', 'Sequoia,')`,
    ).bind(sequoia.email.toLowerCase(), hours(-1).toISOString()).run();
    await runLookAhead(env, MONDAY);
    expect((await rowFor("2026-12-28"))!.state).toBe("SENDING");
    expect(await run()).toBe("not_due");
    expect((await rowFor("2026-12-28"))!.state).toBe("UNKNOWN");
    expect((await notices()).map((n) => n.title)).toContain("Wren's Monday update may not have reached Sequoia");
    await run(hours(24));
    expect(toHer()).toHaveLength(0);
  });

  /** Resend as it breaks: the request left, and what came back does not say the mail stayed. */
  const resendAnswers = (answer: () => Response) =>
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => { posted.push(JSON.parse(String(init?.body))); return answer(); });

  it.each([
    ["a dropped connection", (): Response => { throw new TypeError("network connection lost"); }],
    ["a 502", () => new Response("bad gateway", { status: 502 })],
  ])("writes no second note after %s, because the first may have arrived", async (_name, answer) => {
    resendAnswers(answer);
    expect(await run()).toBe("unknown");
    expect((await rowFor("2026-12-28"))!.state).toBe("UNKNOWN");
    expect((await notices()).map((n) => n.title)).toEqual(["Wren's Monday update may not have reached Sequoia"]);
    await run(hours(24));
    expect(posted).toHaveLength(1);
  });

  it("is held and tried again, not recorded unknown, when it breaks before the mail leaves", async () => {
    const down = { ...env, WP_OS_DB: breaks("INTO email_thread") } as Env;
    expect(await runLookAhead(down, MONDAY, WREN_NOTE)).toBe("held");
    expect((await rowFor("2026-12-28"))!.state).toBe("HELD");
    expect(posted).toHaveLength(0);
    expect(await run(hours(2))).toBe("sent");
    expect(toHer()).toHaveLength(1);
  });

  it("writes a fresh one the next day when Resend plainly refused it", async () => {
    resendAnswers(() => new Response("bad address", { status: 422 }));
    expect(await run()).toBe("failed");
    expect((await rowFor("2026-12-28"))!.state).toBe("FAILED");
    await run(hours(24));
    expect(posted).toHaveLength(2);
  });

  it("stays claimed as sending when the database goes away after the send, and never goes twice", async () => {
    const down = { ...env, WP_OS_DB: breaks("SET state = ?2", "SENT", "UNKNOWN") } as Env;
    expect(await runLookAhead(down, MONDAY, WREN_NOTE)).toBe("unknown");
    expect((await rowFor("2026-12-28"))!.state).toBe("SENDING");
    await run(hours(1));
    expect((await rowFor("2026-12-28"))!.state).toBe("SENT");
    await run(hours(24));
    expect(toHer()).toHaveLength(1);
  });

  /** The write of one state reaches the database and its answer is lost; the write of another never gets there. */
  const loses = (answerLost: string, neverLands: string) =>
    new Proxy(t.db, {
      get(target, key) {
        const v = Reflect.get(target, key) as unknown;
        if (key !== "prepare") return typeof v === "function" ? v.bind(target) : v;
        return (sql: string) => {
          const stmt = target.prepare(sql);
          if (!sql.includes("SET state = ?2")) return stmt;
          return {
            bind: (...binds: unknown[]) => {
              const bound = stmt.bind(...binds);
              if (binds[1] !== answerLost && binds[1] !== neverLands) return bound;
              return {
                run: async () => {
                  if (binds[1] === answerLost) await bound.run();
                  throw new Error("Network connection lost");
                },
              };
            },
          };
        };
      },
    });

  it.each([
    ["the sent mark lands unheard and the unknown mark fails", "SENT", "UNKNOWN", "SENT"],
    ["the sent mark fails and the unknown mark lands unheard", "UNKNOWN", "SENT", "UNKNOWN"],
  ])("never holds a note that has gone: %s", async (_name, answerLost, neverLands, left) => {
    await runLookAhead({ ...env, WP_OS_DB: loses(answerLost, neverLands) } as Env, MONDAY, WREN_NOTE);
    expect((await rowFor("2026-12-28"))!.state).toBe(left);
    await run(hours(1));
    await run(hours(24));
    expect(toHer()).toHaveLength(1);
  });
});

describe("what Wren's note is made of", () => {
  const facts = () => asked(WRITES).prompt.split("FACTS:")[1]!;

  it("is Wren's asks, what waits on her and what is due, never Walker's", async () => {
    await ask("w2", "Waiting on the caterer quote", "WAITING", "2026-12-20T18:00:00.000Z");
    await ask("w3", "Sent the recap", "DONE", "2026-12-27T12:00:00.000Z");
    await ask("s1", "Austin dinner date", "OPEN", "2026-12-27T18:00:00.000Z", "walker", scooter.email);
    await ask("s2", "A Walker ask she once made", "OPEN", "2026-12-27T18:00:00.000Z", "walker");
    await t.db.prepare(
      `INSERT INTO preview_approval (id, employee, what, subject, body_text, recipient, proposed_recipient, lane_reason, owner_firm_user_id, token_sha256, expires_at, created_at)
       VALUES ('pa_wren_1', 'Wren', 'an email to a venue', 'Spring dinner hold', 'x', 'venue@example.test', 'venue@example.test', 'DEFAULT_OUTSIDE_FIRM', ?1, 'tok_wren_1', '2027-01-05T00:00:00.000Z', '2026-12-27T00:00:00.000Z')`,
    ).bind(sequoia.firmUserId).run();
    await t.db.prepare(
      "INSERT OR REPLACE INTO work_card (id, title, state, requested_by_email, due_at, created_by, updated_at) VALUES ('wc_wren_due', 'File the annual report', 'OPEN', ?1, '2026-12-31T18:00:00.000Z', 'test', '2026-12-27T17:00:00.000Z')",
    ).bind(sequoia.email.toLowerCase()).run();
    expect(await run()).toBe("sent");
    for (const line of ["Hold the venue for the spring dinner", "Waiting on the caterer quote", "Sent the recap", "Wren: Spring dinner hold (an email to a venue)", "File the annual report (due 2026-12-31)"]) {
      expect(facts()).toContain(line);
    }
    expect(facts()).toContain("Emails held for her approval");
    expect(facts()).not.toContain("Austin dinner date");
    expect(facts()).not.toContain("A Walker ask she once made");
  });

  it("ends with one line counting Walker's cards that have not moved, which Wren writes nothing into", async () => {
    await card("wc_wren_old1", "aie_walker", "IN_PROGRESS", "2026-12-01T00:00:00.000Z");
    await card("wc_wren_old2", "aie_walker", "OPEN", "2026-12-02T00:00:00.000Z");
    await card("wc_wren_new", "aie_walker", "IN_PROGRESS", "2026-12-27T00:00:00.000Z");
    await card("wc_wren_done", "aie_walker", "DONE", "2026-12-01T00:00:00.000Z");
    await card("wc_wren_mine", "aie_wren", "OPEN", "2026-12-01T00:00:00.000Z");
    expect(await run()).toBe("sent");
    const line = "Walker has 2 open cards that have not moved since Mon 21 Dec.";
    expect(posted[0]!.text).toContain(`WALKER\n- ${line}`);
    expect(posted[0]!.text).not.toContain("A card nobody names");
    expect(asked(WRITES).prompt).not.toContain(line);
    expect(asked(READS).prompt).toContain(line);
  });

  it("carries the owner's leave-out list to the writer and the reader", async () => {
    expect(await run()).toBe("sent");
    for (const purpose of [WRITES, READS]) {
      for (const words of [/bank (and )?(or )?card alert/i, /information/, LEAVE_OUT]) expect(asked(purpose).prompt).toMatch(words);
    }
  });

  it.each([["is not set", undefined], ["is blank", "  "]])("holds the note, unwritten, when her leave-out list %s", async (_name, value) => {
    expect(await runLookAhead({ ...env, WP_OS_WREN_NOTE_LEAVE_OUT: value } as Env, MONDAY, WREN_NOTE)).toBe("held");
    expect((await rowFor("2026-12-28"))!.reason).toBe("her leave-out list (WP_OS_WREN_NOTE_LEAVE_OUT) is not set");
    expect(read).not.toHaveBeenCalled();
    expect(posted).toHaveLength(0);
  });

  it("tells the reader which lines the system added, and both what a 'marked done' heading supports", async () => {
    await ask("w3", "Sent the recap", "DONE", "2026-12-27T12:00:00.000Z");
    expect(await run()).toBe("sent");
    const [system, facts] = asked(READS).prompt.split("The system itself adds these lines to every note.");
    expect(system).toBeTruthy();
    const own = facts!.slice(0, facts!.indexOf("FACTS:"));
    // Every line of the sent note the chief did not write: subject, greeting, the reply line, each heading, the signature.
    // Read off the sent note itself: the bullets are the chief's, every other line is ours.
    const ours = posted[0]!.text.split("\n").filter((l) => l.trim() && !l.startsWith("- "));
    expect(ours).toEqual(expect.arrayContaining(["(B) YOUR TO-DO", "CHANGED SINCE MON 21 DEC"]));
    for (const line of [posted[0]!.subject, ...ours]) expect(own).toContain(`"${line}"`);
    expect(own).toContain('"Reply stop" line is our fixed footer, not a claim to judge');
    for (const purpose of [WRITES, READS]) {
      expect(asked(purpose).prompt).toContain(FACTS_ARE_RECORDS);
      // The heading that sentence speaks of is in the facts both of them are given.
      expect(asked(purpose).prompt.split("FACTS:")[1]).toContain("Her asks marked done since then");
    }
  });

  it("keeps an old card that is due, however many newer ones are done", async () => {
    await card("wc_wren_olddue", "aie_wren", "OPEN", "2026-11-01T00:00:00.000Z");
    await t.db.prepare("UPDATE work_card SET title = 'Renew the venue licence', requested_by_email = ?1, due_at = '2026-12-31T18:00:00.000Z' WHERE id = 'wc_wren_olddue'")
      .bind(sequoia.email.toLowerCase()).run();
    for (let i = 0; i < 61; i++) {
      await card(`wc_wren_many${i}`, "aie_wren", "DONE", "2026-12-27T00:00:00.000Z");
      await t.db.prepare("UPDATE work_card SET requested_by_email = ?2 WHERE id = ?1").bind(`wc_wren_many${i}`, sequoia.email.toLowerCase()).run();
    }
    expect(await run()).toBe("sent");
    expect(facts()).toContain("Renew the venue licence");
    await t.db.prepare("DELETE FROM work_card WHERE id LIKE 'wc_wren_many%' OR id = 'wc_wren_olddue'").run();
  });

  it.each([["her asks", "FROM chief_asks"], ["Walker's cards", "COUNT(*) AS n FROM work_card"]])(
    "is held, never called empty, when %s cannot be read",
    async (_name, sql) => {
      expect(await runLookAhead({ ...env, WP_OS_DB: breaks(sql) } as Env, MONDAY, WREN_NOTE)).toBe("held");
      expect((await rowFor("2026-12-28"))!.reason).toBe("couldn't check: D1 is down");
      expect(posted).toHaveLength(0);
    },
  );

  it("is nothing at all on an empty week, even with a card of Walker's sitting", async () => {
    await t.db.prepare("DELETE FROM chief_asks").run();
    await card("wc_wren_old1", "aie_walker", "IN_PROGRESS", "2026-12-01T00:00:00.000Z");
    expect(await run()).toBe("nothing");
    expect(read).not.toHaveBeenCalled();
    expect(posted).toHaveLength(0);
  });

  it("may name an LP her own ask already names", async () => {
    await t.db.prepare("INSERT OR IGNORE INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lpr_wren', 'Quillfeather Harbor Trust', 'INSTITUTION', 'COMMITTED', 'test')").run();
    await ask("lp1", "Send Quillfeather Harbor Trust the signed pages", "OPEN", "2026-12-27T18:00:00.000Z");
    models({ writes: () => json({ ...NOTE, changed: ["Your Quillfeather Harbor Trust ask is open"] }) });
    expect(await run()).toBe("sent");
    await t.db.prepare("DELETE FROM lp_record WHERE id = 'lpr_wren'").run();
  });

  it("never names an LP that no mail to her carried", async () => {
    await t.db.prepare("INSERT OR IGNORE INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lpr_wren', 'Quillfeather Harbor Trust', 'INSTITUTION', 'COMMITTED', 'test')").run();
    models({ writes: () => json({ ...NOTE, changed: ["Quillfeather Harbor Trust sent the signed pages"] }) });
    expect(await run()).toBe("refused");
    expect(posted).toHaveLength(0);
    await t.db.prepare("DELETE FROM lp_record WHERE id = 'lpr_wren'").run();
  });
});

describe("her stop", () => {
  const thread = async () => (await t.db.prepare("SELECT token FROM email_thread WHERE object_type = 'chief_look_ahead' AND lower(to_address) = ?1 ORDER BY created_at DESC")
    .bind(sequoia.email.toLowerCase()).first<{ token: string }>())!.token;

  it("ends Wren's note on a reply to it, says so by name, and leaves Walker's on", async () => {
    expect(await run()).toBe("sent");
    const done = await readChiefReminderReply(env, {
      partnerAddress: sequoia.email, fromHeader: sequoia.email, subject: "Re: your Monday update", inReplyTo: threadReference(await thread()),
      references: null, messageId: "<wren-stop-1@example.test>", words: "stop",
    }, []);
    expect(done).toMatchObject({ reminders: false, note: "stop" });
    expect((await readLookAheadSwitch(env, "aie_wren", "monday_update")).on).toBe(false);
    expect((await readLookAheadSwitch(env, "aie_walker", "monday_update")).on).toBe(true);
    expect((await notices()).some((n) => n.body.includes("Wren's Monday update is off"))).toBe(true);
    posted = [];
    expect(await run(hours(7 * 24))).toBe("off");
    expect(posted).toHaveLength(0);
  });

  it("is read for Wren by name, whatever the wording", async () => {
    expect(await run()).toBe("sent");
    const prompts: string[] = [];
    const reader = { read: async (_env: unknown, prompt: unknown) => { prompts.push(JSON.stringify(prompt)); return { ok: true, text: JSON.stringify({ stop: false, also: false, note: "less" }) }; } };
    const done = await readChiefReminderReply(env, {
      partnerAddress: sequoia.email, fromHeader: sequoia.email, subject: "Re: your Monday update", inReplyTo: threadReference(await thread()),
      references: null, messageId: "<wren-less-1@example.test>", words: "fewer of these from you please",
    }, [reader] as never);
    expect(done).toMatchObject({ note: "less" });
    expect(prompts.join(" ")).toContain("Wren");
    expect(prompts.join(" ")).not.toContain("Walker");
    expect((await readLookAheadSwitch(env, "aie_wren", "monday_update")).on).toBe(false);
    expect((await notices()).some((n) => n.body.includes("No more of Wren's Monday update"))).toBe(true);
  });

  it.each(["start", "more"] as const)("comes back on '%s'", async (wish) => {
    await applyNoteReply(env, { chiefId: "aie_wren", wish: wish === "start" ? "stop" : "less", by: sequoia.firmUserId, words: "stop", partnerName: "Sequoia" });
    expect(await run()).toBe("off");
    const line = await applyNoteReply(env, { chiefId: "aie_wren", wish, by: sequoia.firmUserId, words: wish, partnerName: "Sequoia" });
    expect(line).toBe("Wren's Monday update is back on.");
    expect(await run()).toBe("sent");
  });

  it("wins over a note that is being read when it arrives", async () => {
    models({
      reads: async () => {
        await applyNoteReply(env, { chiefId: "aie_wren", wish: "stop", by: sequoia.firmUserId, words: "stop", partnerName: "Sequoia" });
        return json({ approve: true, why: "fine" });
      },
    });
    expect(await run()).toBe("off");
    expect(posted).toHaveLength(0);
  });
});

describe("what Wren's note claims as finished", () => {
  const facts = () => asked(WRITES).prompt.split("FACTS:")[1]!;
  const finished = async (id: string, title: string, change: { pr?: string; sha?: string; proof?: string } | null) => {
    await card(id, "aie_wren", "DONE", "2026-12-27T00:00:00.000Z");
    await t.db.prepare("UPDATE work_card SET title = ?2, requested_by_email = ?3 WHERE id = ?1").bind(id, title, sequoia.email.toLowerCase()).run();
    if (!change) return;
    await t.db.prepare(
      "INSERT OR REPLACE INTO web_property_change (work_card_id, target_repo, phase, publish_ready, preview_only, pr_url, merge_sha, live_proof) VALUES (?1, 'joinwestpeek', 'BUILD', 0, 1, ?2, ?3, ?4)",
    ).bind(id, change.pr ?? null, change.sha ?? null, change.proof ?? null).run();
  };

  it("lists finished work only with its live link or merged pull request beside it", async () => {
    const pr = "https://github.com/seq23/joinwestpeek/pull/7";
    await finished("wc_wren_live", "Put the dinner page up", { proof: "curl https://example.test/dinner -> 200" });
    await finished("wc_wren_merged", "Fix the footer", { pr, sha: "abc1234def" });
    await finished("wc_wren_bare", "Add the podcast cards", { pr });
    await finished("wc_wren_plain", "Tidy the guest list", null);
    await ask("d1", "Send the recap", "DONE", "2026-12-27T12:00:00.000Z", "wren", sequoia.email, "Sent: https://example.test/recap.");
    await ask("d2", "Ring the florist", "DONE", "2026-12-27T12:00:00.000Z", "wren", sequoia.email, "rang them");
    expect(await run()).toBe("sent");
    expect(facts()).toContain("Put the dinner page up, live: https://example.test/dinner");
    expect(facts()).toContain(`Fix the footer, merged: ${pr}`);
    expect(facts()).toContain("Send the recap, proof: https://example.test/recap");
    for (const unproven of ["Add the podcast cards", "Tidy the guest list", "Ring the florist"]) expect(facts()).not.toContain(unproven);
    await t.db.prepare("DELETE FROM web_property_change WHERE work_card_id LIKE 'wc_wren_%'").run();
  });
});

describe("a refusal with a reason", () => {
  const WHY = "the venue hold is not in the facts";
  const no = (why = WHY) => json({ approve: false, why });
  const yes = () => json({ approve: true, why: "useful and true" });
  const writes = () => read.mock.calls.map(([, i]) => i).filter((i) => i.purpose === WRITES).map((i) => i.prompt);
  /** The first answer, then the second for ever after. */
  const inTurn = (first: Answer, then: Answer) => {
    let n = 0;
    return () => (n++ ? then : first);
  };

  it("gets one rewrite carrying the reason, and the draft that passes goes once", async () => {
    models({ reads: inTurn(no(), yes()) });
    expect(await run()).toBe("sent");
    expect(posted).toHaveLength(1);
    expect(writes()).toHaveLength(2);
    expect(writes()[0]).not.toContain(WHY);
    expect(writes()[1]).toContain(WHY);
    expect(await rowFor("2026-12-28")).toMatchObject({ state: "SENT", attempts: 2 });
  });

  it.each([["said twice", WHY, 2], ["given no reason", "  ", 1]])("ends the day when %s", async (_name, why, drafts) => {
    models({ reads: () => no(why) });
    expect(await run()).toBe("refused");
    expect(await run(hours(2))).toBe("done_today");
    expect(writes()).toHaveLength(drafts);
    expect(posted).toHaveLength(0);
    expect((await rowFor("2026-12-28"))!.state).toBe("REFUSED");
  });

  it("is not rewritten on the last try", async () => {
    models({ writes: () => ({ ok: false, text: "" }) });
    expect(await run()).toBe("held");
    expect(await run(hours(1))).toBe("held");
    models({ reads: () => no() });
    expect(await run(hours(2))).toBe("refused");
    expect(writes()).toHaveLength(1);
  });

  it("keeps the reason when the rewrite cannot be written, and gives no second rewrite", async () => {
    models({ writes: inTurn(json(NOTE), { ok: false, text: "" }), reads: () => no() });
    expect(await run()).toBe("held");
    models({ reads: () => no() });
    expect(await run(hours(1))).toBe("refused");
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toContain(WHY);
  });

  it("is refused, not called an empty week, when the rewrite finds nothing", async () => {
    models({ writes: inTurn(json(NOTE), json({ ...NOTE, send: false })), reads: () => no() });
    expect(await run()).toBe("refused");
    expect((await rowFor("2026-12-28"))!.state).toBe("REFUSED");
    expect(posted).toHaveLength(0);
  });
});
