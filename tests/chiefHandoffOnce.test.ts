import { replyIntent } from "./helpers/aiShapes";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { appendEvent } from "../src/worker/events";
import { handToChief } from "../src/worker/services/chiefWork";
import { openAssignmentCard, systemIdentity } from "../src/worker/services/dealIntake";
import { openChiefTurn, openPartnerSession } from "../src/worker/services/partnerSession";
import { parseReplyIntent, type ReplyIntentReader } from "../src/worker/services/replyIntent";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { EMAILED_TASK_LIMITS } from "../src/shared/intake/partnerAuthority";
import { PARTNERS } from "../src/shared/registry/partners";

/**
 * ONE HAND-OFF, ONE SESSION, ONE EMAIL. A session is what emails the partner, so two sessions are two emails. The look
 * for an open hand-off and the opening of one were two trips to the database; here both callers look before either writes.
 */
vi.mock("../src/worker/ai/runAi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/worker/ai/runAi")>()),
  runAi: async () => ({ run: { id: "run_none", status: "FAILED", output_text: null, failure_reason: "no model in this test" } }),
}));

let t: TestDb;
let env: Env;
beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_walker', 'aie_wren')").run();
});
afterAll(async () => disposeTestDb(t));

const unclear: ReplyIntentReader = async (_env, input) => ({ ...parseReplyIntent(replyIntent({ intent: "CONTINUE", door: "ANSWER", reason: "several asks" }), input.text), aiRunId: null });

describe("one hand-off opens one session (#701, 13 Dec 2026)", () => {
  const sequoia = PARTNERS.find((p) => p.firstName === "Sequoia")!.email;
  const toWalker = { to: "aie_walker", words: "She is testing you: say you got it." };
  const emailedToWren = (subject: string) => openAssignmentCard(env, { subject, partnerAddress: sequoia, chiefOfStaff: "Wren", raw: `${subject}: Wren and Walker`, limits: EMAILED_TASK_LIMITS, emlKey: null, readWords: unclear });
  const sessionsFrom = async (fromCard: string) => ((await env.WP_OS_DB.prepare(`SELECT e.object_id AS card, s.work_card_id AS session, c.requested_by_email AS asked FROM event_record e
      LEFT JOIN work_card c ON c.id = e.object_id LEFT JOIN partner_session s ON s.work_card_id = e.object_id
      WHERE e.event_type = 'chief.handoff' AND json_extract(e.payload_json, '$.from_card') = ?1`).bind(fromCard).all<{ card: string; session: string | null; asked: string | null }>()).results ?? []);
  const cards = async () => (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card").first<number>("n"))!;
  /** Both callers read everything they read before either is let write: the interleaving that opened two sessions. */
  const bothLookFirst = (callers: number): Env => {
    let waiting = 0;
    let open = () => {};
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const arrive = async () => { waiting += 1; if (waiting >= callers) open(); await gate; };
    const writesCard = (sql: string) => /INSERT INTO work_card\b/.test(sql);
    const db = env.WP_OS_DB;
    const cardWrites = new WeakSet<object>();
    const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
      cardWrites.add(statement);
      return new Proxy(statement, { get: (target, key) => {
        if (key === "bind") return (...values: unknown[]) => wrap(target.bind(...values));
        if (key === "run") return async () => { await arrive(); return target.run(); };
        if (key === "unwrapped") return target;
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      } });
    };
    const proxy = new Proxy(db, { get: (target, key) => {
      if (key === "prepare") return (sql: string) => writesCard(sql) ? wrap(target.prepare(sql)) : target.prepare(sql);
      if (key === "batch") return async (statements: D1PreparedStatement[]) => {
        const real = statements.map((s) => (s as { unwrapped?: D1PreparedStatement }).unwrapped ?? s);
        if (real.some((s, i) => s !== statements[i])) await arrive();
        return target.batch(real);
      };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    } });
    return { ...env, WP_OS_DB: proxy as D1Database };
  };

  it("two calls for one email at the same moment open one session, and both name the same card", async () => {
    const from = await emailedToWren("Two at once");
    const before = await cards();
    const live = bothLookFirst(2);
    const out = await Promise.all([handToChief(live, "aie_wren", toWalker, from), handToChief(live, "aie_wren", { ...toWalker, words: "Her words, said again another way." }, from)]);
    const rows = await sessionsFrom(from);
    expect(rows, JSON.stringify(out)).toHaveLength(1);
    expect(rows[0]).toEqual({ card: rows[0]!.card, session: rows[0]!.card, asked: sequoia });
    expect(await cards(), "no second card").toBe(before + 1);
    expect(out.map((o) => (o as { card: string }).card)).toEqual([rows[0]!.card, rows[0]!.card]);
    expect(out.filter((o) => (o as { already?: boolean }).already), "one of them joined").toHaveLength(1);
  });

  it("the same note sent twice at once from a turn no email opened is one session; a different note is its own", async () => {
    const from = await openChiefTurn(env, systemIdentity(), "aie_wren", "SCHEDULE", "Your daily review, for the hand-off test.", "west-peek");
    const live = bothLookFirst(2);
    await Promise.all([handToChief(live, "aie_wren", toWalker, from), handToChief(live, "aie_wren", toWalker, from)]);
    expect(await sessionsFrom(from)).toHaveLength(1);
    await handToChief(env, "aie_wren", { to: "aie_walker", words: "A second, different piece of news." }, from);
    expect(await sessionsFrom(from)).toHaveLength(2);
  });

  it("a hand-off that dies while being filed leaves nothing behind, and the retry opens the one session", async () => {
    const from = await emailedToWren("Cut off");
    const before = await cards();
    await env.WP_OS_DB.prepare("CREATE TRIGGER test_handoff_dies BEFORE INSERT ON partner_session BEGIN SELECT RAISE(ABORT, 'the worker was cut off'); END").run();
    try { await expect(handToChief(env, "aie_wren", toWalker, from)).rejects.toThrow(/cut off/); }
    finally { await env.WP_OS_DB.prepare("DROP TRIGGER test_handoff_dies").run(); }
    expect(await cards(), "no card without its session").toBe(before);
    expect(await sessionsFrom(from)).toEqual([]);
    expect(await handToChief(env, "aie_wren", toWalker, from)).toMatchObject({ ok: true, answers: sequoia });
    expect(await sessionsFrom(from)).toHaveLength(1);
  });

  it("an open card marked as a hand-off but never given its session (cut off before this fix) is not joined", async () => {
    const from = await emailedToWren("Left half filed");
    const half = await createWorkCardInternal(env, systemIdentity(), { title: "Left half filed" });
    await appendEvent(env, { eventType: "chief.handoff", actorType: "ai_employee", actorId: "aie_wren", objectType: "work_card", objectId: half.id, payload: { to: "aie_walker", from_card: from } });
    const out = await handToChief(env, "aie_wren", toWalker, from) as { card: string; already?: boolean };
    expect(out.already).toBeUndefined();
    expect(out.card).not.toBe(half.id);
  });

  it.each(["DONE", "CANCELLED"])("a hand-off after the first one's card is %s opens a new session; while it is at work it joins", async (closed) => {
    const from = await emailedToWren(`Asked again ${closed}`);
    const first = await handToChief(env, "aie_wren", toWalker, from) as { card: string };
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'IN_PROGRESS' WHERE id = ?1").bind(first.card).run();
    expect(await handToChief(env, "aie_wren", toWalker, from)).toEqual({ ok: true, card: first.card, already: true, answers: sequoia });
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = ?2 WHERE id = ?1").bind(first.card, closed).run();
    const second = await handToChief(env, "aie_wren", toWalker, from) as { card: string; already?: boolean };
    expect(second.already).toBeUndefined();
    expect(second.card).not.toBe(first.card);
    // A partner's late reply reopens the first card while the second is open: nothing in the database forbids it.
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'IN_PROGRESS' WHERE id = ?1").bind(first.card).run();
    expect(await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(first.card).first<string>("state")).toBe("IN_PROGRESS");
  });

  it("a session is never opened on a card that does not exist", async () => {
    await expect(openPartnerSession(env, { cardId: "wc_not_there", request: "x", requestedBy: sequoia })).rejects.toThrow(/no work card/);
  });
});
