import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { answerBlock, blockCard, resurfaceStaleBlocks, SPEND_SETTING_LANE } from "../src/worker/services/blocks";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import { seeHeld } from "./helpers/ownerPage";

/**
 * THE DAY-1 NOTE (26 Dec 2026, stuck-cards D7): a card waiting on SCOOTER's own answer for more than a day gets one note
 * from Wren in its thread, the question again and what she would go with if he says yes. Proven through the real sweep
 * (`resurfaceStaleBlocks`), the real send (Resend stubbed at the network) and, for his "yes", the real inbound door.
 */

const model = vi.hoisted(() => ({ says: null as string | null, calls: 0 }));
vi.mock("../src/worker/ai/runAi", async (io) => ({
  ...(await io<typeof import("../src/worker/ai/runAi")>()),
  runAi: async (_env: unknown, args: { output?: { name?: string } }) => {
    const ours = args?.output?.name === "day_one_reask";
    if (ours) model.calls += 1;
    return {
      run: !ours || model.says === null
        ? { id: "run_none", status: "FAILED", output_text: null, failure_reason: "x" }
        : { id: "run_model", status: "COMPLETED", output_text: model.says, failure_reason: null },
    };
  },
}));

let t: TestDb;
let env: Env;
let resendDown = false;
const sent: Array<{ to: string; subject: string; text: string; headers: Record<string, string> }> = [];
seeHeld((n) => sent.push({ to: n.to, subject: n.subject, text: n.text, headers: {} }));

const SCOOTER = "scooter@westpeek.ventures";
const SEQUOIA = "sequoia@westpeek.ventures";
const BLOCKED_AT = "2026-10-05T20:00:00.000Z"; // Monday 3pm Central
const after = (hours: number) => new Date(Date.parse(BLOCKED_AT) + hours * 3_600_000);
const CHOICE = "the Thursday slot";
const QUESTION = "Which day should the founder lunch be, Wednesday or Thursday?";
const OFFER = `If you'd like, I'll go with ${CHOICE} — just say yes.`;
const says = (over: Partial<{ money_or_lock_in: boolean; tlc_or_rooms: boolean; safe_choice: string | null }> = {}) =>
  JSON.stringify({ money_or_lock_in: false, tlc_or_rooms: false, safe_choice: CHOICE, ...over });

type Seed = { kind?: string | null; who?: string; reason?: string; requestedBy?: string; context?: string | null; lane?: string | null };
async function seed(id: string, s: Seed = {}): Promise<void> {
  await env.WP_OS_DB.prepare(
    `INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by, kind, requested_by_email,
                            block_who, block_needed, block_reason, block_stopped, block_trying, block_actions_json, blocked_at, block_nag_at, block_nags, created_at, block_context, block_lane)
     VALUES (?1, 'Plan the founder lunch', 'the ask', 'AI', 'aie_porter', 'BLOCKED', 'NORMAL', 'INTERNAL', 'west-peek', 'test', ?2, ?3,
             ?4, ?5, ?6, 'the lunch plan', 'the founder lunch', '[{"key":"ANSWER","label":"Answer"}]', ?7, ?8, 0, ?7, ?9, ?10)`,
  )
    .bind(id, s.kind ?? null, s.requestedBy ?? SCOOTER, s.who ?? "SCOOTER", QUESTION, s.reason ?? "a_question_for_you", BLOCKED_AT, after(48).toISOString(), s.context ?? null, s.lane ?? null)
    .run();
}
const card = async (id: string) =>
  (await env.WP_OS_DB.prepare("SELECT state, block_answered_at, block_nags, description FROM work_card WHERE id = ?1").bind(id)
    .first<{ state: string; block_answered_at: string | null; block_nags: number; description: string }>())!;
const sweep = async (hours: number) => { await resurfaceStaleBlocks(env, after(hours)); };
const dayOne = () => sent.filter((m) => m.text.includes("This has been waiting on your answer since"));

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      if (resendDown) return new Response("down", { status: 500 });
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string; headers?: Record<string, string> };
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text, headers: body.headers ?? {} });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_porter'").run();
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });
beforeEach(async () => {
  // Each test owns the board: earlier cards are closed, so only its own can be swept.
  await env.WP_OS_DB.prepare("UPDATE work_card SET held_at = NULL, held_reason = NULL WHERE held_at IS NOT NULL").run();
  await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE state = 'BLOCKED'").run();
  await env.WP_OS_DB.prepare("DELETE FROM chief_setting WHERE key = 'reminders_off'").run();
  sent.length = 0;
  resendDown = false;
  model.says = says();
  model.calls = 0;
});

describe("one note at day 1, never a second", () => {
  it("25 h: one note to Scooter with the question and the default; 23 h, 26 h and the next day add none", async () => {
    await seed("wc_d7_sim");
    await sweep(23);
    expect(sent).toEqual([]);
    await sweep(25);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(SCOOTER);
    expect(sent[0]!.subject).toContain("Plan the founder lunch");
    expect(sent[0]!.text).toContain(QUESTION);
    expect(sent[0]!.text).toContain(OFFER);
    expect(sent[0]!.text.match(/If you'd like/g)).toHaveLength(1);
    expect(sent[0]!.text).toContain("If I don't hear back, it stays where it is. I do not take that choice unless you say yes.");
    await sweep(26);
    await sweep(35);
    expect(sent).toHaveLength(1);
    expect(model.calls).toBe(1);
    // The existing day-2 reminder still goes, once, and is not a second day-1 note.
    await sweep(49);
    expect(dayOne()).toHaveLength(1);
    expect(sent).toHaveLength(2);
    expect((await card("wc_d7_sim")).block_nags).toBe(1);
  });

  it("never acts on the default: the card stays blocked and unanswered, and the card says what a yes would mean", async () => {
    await seed("wc_d7_hold");
    await sweep(25);
    await sweep(72);
    const c = await card("wc_d7_hold");
    expect(c.state).toBe("BLOCKED");
    expect(c.block_answered_at).toBeNull();
    expect(c.description).toContain(`offered: ${CHOICE}. A plain "yes" from him to the question asked on Mon, Oct 5 means that. His silence is not a yes.`);
  });

  const reblock = (id: string, at: Date) =>
    blockCard(env, { id, title: "Plan the founder lunch", firm_scope: "west-peek" }, { reason: "a_question_for_you", trying: "Plan the founder lunch", employee: "Porter", detail: QUESTION }, at);
  const release = (id: string) =>
    env.WP_OS_DB.prepare("UPDATE work_card SET state = 'IN_PROGRESS' WHERE id = ?1").bind(id).run();
  const reaskEvents = async (id: string) =>
    (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.reask_not_emailed'").bind(id).first<{ n: number }>())!.n;

  it("a card blocked again by the system, with no answer from anyone, gets no second note", async () => {
    await seed("wc_d7_loop");
    await sweep(25);
    expect(sent).toHaveLength(1);
    await release("wc_d7_loop");
    await reblock("wc_d7_loop", after(30));
    await sweep(56);
    expect(dayOne()).toHaveLength(1);
    expect(await reaskEvents("wc_d7_loop")).toBe(0);
  });

  it("after he answers, a new block on the same card gets its own one note", async () => {
    await seed("wc_d7_again");
    await sweep(25);
    const scooterId = (await env.WP_OS_DB.prepare("SELECT id FROM firm_user WHERE email = ?1").bind(SCOOTER).first<{ id: string }>())!.id;
    // The note's own time is the real clock's; put it in the past so his answer is after it.
    await env.WP_OS_DB.prepare("UPDATE work_card_notice SET sent_at = '2026-01-01T00:00:00.000Z' WHERE work_card_id = 'wc_d7_again'").run();
    expect((await answerBlock(env, "wc_d7_again", scooterId, { action: "ANSWER", text: "Thursday" })).ok).toBe(true);
    sent.length = 0;
    await reblock("wc_d7_again", after(30));
    await sweep(56);
    await sweep(57);
    expect(dayOne()).toHaveLength(1);
  });

  it("a reminder already counted on the card means no day-1 note", async () => {
    await seed("wc_d7_counted");
    await env.WP_OS_DB.prepare("UPDATE work_card SET block_nags = 1, block_nag_at = ?2 WHERE id = ?1").bind("wc_d7_counted", after(72).toISOString()).run();
    await sweep(25);
    expect(dayOne()).toEqual([]);
  });

  it("his yes on the note's own thread answers that card", async () => {
    await seed("wc_d7_yes");
    await sweep(25);
    const parent = sent[0]!.headers["References"];
    expect(parent).toBeTruthy();
    const to = "os@westpeek.ventures";
    const headers = new Headers({
      from: SCOOTER, to, subject: `Re: ${sent[0]!.subject}`, "message-id": `<${crypto.randomUUID()}@mail.test>`, "in-reply-to": parent!, references: parent!,
      "authentication-results": `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=westpeek-ventures.20251104.gappssmtp.com header.s=20251104; ` +
        `dmarc=none header.from=westpeek.ventures policy.dmarc=none; spf=pass (${TRUSTED_AUTHSERV_ID}: domain of ${SCOOTER} designates 2607:f8b0:4864:20::f2e as permitted sender) smtp.mailfrom=${SCOOTER}; arc=none`,
    });
    const head = [...headers].map(([k, v]) => `${k}: ${v}`).join("\r\n");
    const bytes = new TextEncoder().encode(`${head}\r\ncontent-type: text/plain\r\n\r\nyes`);
    await handleInboundEmail({ from: SCOOTER, to, headers, raw: new Blob([bytes as unknown as BlobPart]).stream() as never, rawSize: bytes.length }, env);
    const c = await card("wc_d7_yes");
    expect(c.block_answered_at).not.toBeNull();
    expect(c.state).not.toBe("BLOCKED");
  });

  it("a sweep down until hour 37 sends nothing: the day-2 reminder owns the card from there", async () => {
    await seed("wc_d7_late");
    await sweep(37);
    expect(sent).toEqual([]);
  });

  it("five in one sweep, the rest in the next", async () => {
    for (let i = 0; i < 7; i += 1) await seed(`wc_d7_many_${i}`);
    await sweep(25);
    expect(sent).toHaveLength(5);
    await sweep(26);
    expect(sent).toHaveLength(7);
  });

  it("an email that did not leave is tried again, with the model asked once", async () => {
    await seed("wc_d7_down");
    resendDown = true;
    await sweep(25);
    expect(sent).toEqual([]);
    expect((await card("wc_d7_down")).description).not.toContain("offered:");
    resendDown = false;
    await sweep(26);
    expect(dayOne()).toHaveLength(1);
    expect(model.calls).toBe(1);
  });
});

describe("the default is offered only where a bare yes approves that and nothing else", () => {
  async function noteWith(id: string, s: Seed = {}): Promise<string> {
    await seed(id, s);
    await sweep(25);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain(QUESTION);
    return sent[0]!.text;
  }

  it("a card with a kind of its own: the question only", async () => {
    expect(await noteWith("wc_d7_kind", { kind: "WEEKLY_HIRE_SEARCH" })).not.toContain("If you'd like");
  });
  it("money or a lock-in: the question only", async () => {
    model.says = says({ money_or_lock_in: true });
    expect(await noteWith("wc_d7_money")).not.toContain("If you'd like");
  });
  it("a card too full to write the choice on: the question only", async () => {
    await seed("wc_d7_full");
    await env.WP_OS_DB.prepare("UPDATE work_card SET description = ?1 WHERE id = 'wc_d7_full'").bind("y".repeat(15_900)).run();
    await sweep(25);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).not.toContain("If you'd like");
    expect((await card("wc_d7_full")).description).toBe("y".repeat(15_900));
  });
  it("a long choice is dropped, and a trailing full stop is not doubled", async () => {
    model.says = says({ safe_choice: "x".repeat(201) });
    expect(await noteWith("wc_d7_long")).not.toContain("If you'd like");
    sent.length = 0;
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = 'wc_d7_long'").run();
    model.says = says({ safe_choice: `${CHOICE}.` });
    expect(await noteWith("wc_d7_stop")).toContain(OFFER);
  });
});

describe("Scooter gets no TLC or Rooms traffic unless money or a lock-in", () => {
  it("a TLC card and a Rooms packet: nothing", async () => {
    await seed("wc_d7_tlc", { kind: "TLC_TOPICS" });
    await seed("wc_d7_room", { kind: "ROOM_PACKET" });
    await sweep(25);
    expect(sent).toEqual([]);
  });
  it("a plain card a model reads as TLC or Rooms: nothing", async () => {
    model.says = says({ tlc_or_rooms: true });
    await seed("wc_d7_tlc_words");
    await sweep(25);
    expect(sent).toEqual([]);
  });
  it("a card no model can read may be TLC: nothing, asked again only after three hours, sent once it reads", async () => {
    model.says = null;
    await seed("wc_d7_unread");
    await sweep(25);
    await sweep(26);
    await sweep(27);
    expect(sent).toEqual([]);
    expect(model.calls).toBe(1);
    await sweep(28);
    expect(model.calls).toBe(2);
    expect(sent).toEqual([]);
    model.says = says();
    await sweep(31);
    expect(dayOne()).toHaveLength(1);
  });
  it("unread, but the money is already known from the card: the question still goes, with no default", async () => {
    model.says = null;
    await seed("wc_d7_price_unread", { kind: "TLC_SPONSOR_DECISION" });
    await seed("wc_d7_lane_unread", { lane: SPEND_SETTING_LANE });
    await sweep(25);
    expect(dayOne()).toHaveLength(2);
    expect(sent.every((m) => !m.text.includes("If you'd like"))).toBe(true);
  });
  it("a TLC price decision, or TLC money the model reads: sent, with no default", async () => {
    await seed("wc_d7_tlc_price", { kind: "TLC_SPONSOR_DECISION" });
    await sweep(25);
    expect(dayOne()).toHaveLength(1);
    model.says = says({ money_or_lock_in: true });
    await seed("wc_d7_tlc_money", { kind: "TLC_BRAND_TALK" });
    await sweep(26);
    expect(dayOne()).toHaveLength(2);
    expect(sent.every((m) => !m.text.includes("If you'd like"))).toBe(true);
  });
});

describe("what never gets the note", () => {
  const skips: Array<[string, Seed]> = [
    ["waiting on Sequoia", { who: "SEQUOIA" }],
    ["a daily limit", { reason: "daily_limit_reached" }],
    ["a wait that asks him nothing", { context: '{"wait":"MAC_ASLEEP"}' }],
    ["a fault on our side", { reason: "tried_and_could_not_finish" }],
  ];
  it.each(skips)("%s", async (name, s) => {
    await seed(`wc_d7_skip_${skips.findIndex(([n]) => n === name)}`, s);
    await sweep(25);
    expect(dayOne()).toEqual([]);
  });

  it("a card already answered or held", async () => {
    await seed("wc_d7_answered");
    await seed("wc_d7_held");
    await env.WP_OS_DB.prepare("UPDATE work_card SET block_answered_at = ?1 WHERE id = 'wc_d7_answered'").bind(after(2).toISOString()).run();
    await env.WP_OS_DB.prepare("UPDATE work_card SET held_at = ?1, held_reason = 'she said wait' WHERE id = 'wc_d7_held'").bind(after(2).toISOString()).run();
    await sweep(25);
    expect(sent).toEqual([]);
  });

  it("he has said when he is back: nothing until then", async () => {
    await seed("wc_d7_away");
    await env.WP_OS_DB.prepare("UPDATE work_card SET partner_back_at = ?1 WHERE id = 'wc_d7_away'").bind(after(30).toISOString()).run();
    await sweep(25);
    expect(sent).toEqual([]);
    await sweep(31);
    expect(dayOne()).toHaveLength(1);
  });

  it("a preview wait whose pull request cannot be read: nothing", async () => {
    await seed("wc_d7_preview");
    await env.WP_OS_DB.prepare(
      `INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, pr_url, branch, check_state, check_green_at, preview_url, publish_ready, preview_only)
       VALUES ('wc_d7_preview', 'topbarz-voting', 'topbarz-voting.pages.dev', 'the voting page', 'BUILD', 'https://github.com/seq23/topbarz-voting/pull/9', 'work/wpc-test', 'GREEN', ?1, 'https://x.topbarz-voting.pages.dev', 0, 1)`,
    ).bind(BLOCKED_AT).run();
    await sweep(25);
    expect(sent).toEqual([]);
  });

  it("one card that fails is named and does not stop the next", async () => {
    await seed("wc_d7_bad");
    await seed("wc_d7_good");
    await env.WP_OS_DB.prepare("UPDATE work_card SET blocked_at = ?1 WHERE id = 'wc_d7_bad'").bind(after(-0.1).toISOString()).run();
    const db = env.WP_OS_DB;
    // The read of the bad card's own row throws, as a database hiccup would.
    const flaky = {
      batch: db.batch.bind(db),
      prepare: (sql: string) => {
        const statement = db.prepare(sql);
        if (!sql.startsWith("SELECT id, title, kind, firm_scope, requested_by_email")) return statement;
        return { bind: (...args: unknown[]) => { if (args[0] === "wc_d7_bad") throw new Error("the database hiccuped"); return statement.bind(...args); } };
      },
    } as unknown as Env["WP_OS_DB"];
    await resurfaceStaleBlocks({ ...env, WP_OS_DB: flaky }, after(25));
    expect(dayOne()).toHaveLength(1);
    expect(sent[0]!.text).toContain("wc_d7_good");
    const named = await db.prepare("SELECT payload_json FROM event_record WHERE object_id = 'wc_d7_bad' AND event_type = 'work_card.reask_not_emailed'").first<{ payload_json: string }>();
    expect(named?.payload_json).toContain("the database hiccuped");
  });

  it("Wren's reminders off stops it; Walker's switch does not", async () => {
    await env.WP_OS_DB.prepare("INSERT INTO chief_setting (chief_id, key, value, updated_by) VALUES ('aie_wren', 'reminders_off', '1', 'test')").run();
    await seed("wc_d7_off");
    await sweep(25);
    expect(sent).toEqual([]);
    await env.WP_OS_DB.prepare("DELETE FROM chief_setting WHERE key = 'reminders_off'").run();
    await env.WP_OS_DB.prepare("INSERT INTO chief_setting (chief_id, key, value, updated_by) VALUES ('aie_walker', 'reminders_off', '1', 'test')").run();
    await sweep(26);
    expect(dayOne()).toHaveLength(1);
  });

  it("a card Sequoia asked for that waits on him: the note goes to him, not her", async () => {
    await seed("wc_d7_hers", { requestedBy: SEQUOIA });
    await sweep(25);
    expect(sent.map((m) => m.to)).toEqual([SCOOTER]);
  });
});
