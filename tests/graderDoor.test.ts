/**
 * The outside grader's door (agents plan p0-grader): Wren and Walker are asked for three harmless TESTs and only pass or
 * fail evidence comes back. Every case is a way the check could pass while the power is gone, or say more than it may.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { assertPreviewLane, GRADER_RING_ENV_KEY, GRADER_RING_TO } from "../src/worker/effects/emailTransport";
import type { Env } from "../src/worker/env";
import { GraderDoor } from "../src/worker/index";
import { sweepChiefHealth } from "../src/worker/services/chiefHealth";
import { fileGraderTest, graderEvidence, graderStats, graderTurn, type GraderTest } from "../src/worker/services/graderDoor";

let t: TestDb;
let env: Env;
let sent: { to: string[]; subject: string }[] = [];

beforeEach(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_DOCUMENTS: t.docs, WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key" });
  sent = [];
  vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    sent.push({ to: [body.to].flat(), subject: body.subject });
    return new Response(JSON.stringify({ id: "re_1" }), { status: 200, headers: { "content-type": "application/json" } });
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await disposeTestDb(t);
});

const ask = (over: Partial<GraderTest> = {}): GraderTest => ({ agent: "wren", day: "2027-01-01", nonce: "aaaaaaaaaaaa", word: "0123456789ab", ...over });
const run = (sql: string, ...binds: unknown[]) => env.WP_OS_DB.prepare(sql).bind(...binds).run();
const testCards = async () =>
  (await env.WP_OS_DB.prepare("SELECT title, state, owner_id, auto_resolution FROM work_card WHERE title LIKE 'TEST grader %'").all<{ title: string; state: string; owner_id: string; auto_resolution: string }>()).results;

describe("the three powers", () => {
  for (const [agent, name] of [["wren", "Wren"], ["walker", "Walker"]] as const) {
    it(`${name}: reads the attached word, files a stowed card to a worker, sends the ring`, async () => {
      const test = ask({ agent });
      expect(await fileGraderTest(env, test)).toEqual({ filed: true });
      expect((await graderEvidence(env, test)).cards).toEqual([`TEST ${test.nonce}: ${test.word}`]);
      const [card] = await testCards();
      expect(card).toMatchObject({ state: "CANCELLED", auto_resolution: "NO_ACTION_NEEDED" });
      expect(["aie_wren", "aie_walker"]).not.toContain(card!.owner_id);
      expect(sent).toEqual([{ to: [GRADER_RING_TO], subject: `TEST grader ring ${test.nonce}: ${test.word}` }]);
    });
  }

  it("a forced failure (no word in the file) reads unread in the card and the ring", async () => {
    await fileGraderTest(env, ask({ broken: true }));
    expect((await graderEvidence(env, ask())).cards).toEqual(["TEST aaaaaaaaaaaa: unread"]);
    expect(sent[0]!.subject).toBe("TEST grader ring aaaaaaaaaaaa: unread");
  });

  it("a mail store that is down leaves the word unread and still tries the other two powers", async () => {
    env.WP_OS_DOCUMENTS = { put: async () => { throw new Error("storage down"); }, get: async () => null } as unknown as R2Bucket;
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await fileGraderTest(env, ask())).toEqual({ filed: true, failed: ["read"] });
    expect((await graderEvidence(env, ask())).cards).toEqual(["TEST aaaaaaaaaaaa: unread"]);
    expect(sent).toHaveLength(1);
  });

  it("the ring sent again after the word could be read is a new mail to the provider, not a repeat of the unread one", async () => {
    const keys: string[] = [];
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
      keys.push(new Headers(init?.headers).get("Idempotency-Key") ?? "");
      return new Response(JSON.stringify({ id: "re_1" }), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = env.WP_OS_DOCUMENTS;
    env.WP_OS_DOCUMENTS = { put: async () => { throw new Error("storage down"); }, get: async () => null } as unknown as R2Bucket;
    await fileGraderTest(env, ask());
    env.WP_OS_DOCUMENTS = store;
    await fileGraderTest(env, ask());
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
    expect(keys.every(Boolean)).toBe(true);
  });

  it("yesterday's file still in the store is not a read", async () => {
    await fileGraderTest(env, ask());
    const kept = await t.docs.get("grader/wren.eml");
    const old = await kept!.text();
    env.WP_OS_DOCUMENTS = { put: async () => null, get: async () => ({ text: async () => old }) } as unknown as R2Bucket;
    await fileGraderTest(env, ask({ nonce: "bbbbbbbbbbbb", word: "ffffffffffff" }));
    expect((await graderEvidence(env, ask({ nonce: "bbbbbbbbbbbb" }))).cards).toEqual(["TEST bbbbbbbbbbbb: unread"]);
  });

  it("no worker to file to: no card comes back", async () => {
    await run("UPDATE ai_employee SET status = 'RETIRED' WHERE id NOT IN ('aie_wren', 'aie_walker')");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await fileGraderTest(env, ask())).toEqual({ filed: true, failed: ["card"] });
    expect((await graderEvidence(env, ask())).cards).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("outbound mail switched off: nothing is sent", async () => {
    env.WP_OS_AI_EMAIL_PARTNERS = "false";
    await fileGraderTest(env, ask());
    expect(sent).toEqual([]);
  });

  it("a chief who is not active is not given the test", async () => {
    await run("UPDATE ai_employee SET status = 'PAUSED' WHERE id = 'aie_wren'");
    expect(await fileGraderTest(env, ask())).toEqual({ filed: false });
    expect(await testCards()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("asked twice it files one card; asked over and over it stops", async () => {
    await fileGraderTest(env, ask());
    await fileGraderTest(env, ask());
    expect(await testCards()).toHaveLength(1);
    const more = [...Array(14).keys()].map((i) => ask({ nonce: `cccccccccc${String(i).padStart(2, "0")}` }));
    const filed = [];
    for (const test of more) filed.push((await fileGraderTest(env, test)).filed);
    expect(await testCards()).toHaveLength(12);
    expect(filed.at(-1)).toBe(false);
  });

  it("while a partner's stop is on, nothing is stored, filed or sent, and it says stopped", async () => {
    await run("UPDATE owner_operating_control SET stopped = 1 WHERE id = 1");
    expect(await fileGraderTest(env, ask())).toEqual({ filed: false, stopped: true });
    expect(sent).toEqual([]);
    expect(await testCards()).toEqual([]);
    expect(await t.docs.get("grader/wren.eml")).toBeNull();
    expect(await graderTurn(env, "aie_wren", NOW)).toBe("stopped");
  });

  it("a ring that did not go is sent by asking again, and asking again after that sends nothing", async () => {
    vi.stubGlobal("fetch", async () => new Response("down", { status: 500 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await fileGraderTest(env, ask())).toEqual({ filed: true, failed: ["ring"] });
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      sent.push({ to: [body.to].flat(), subject: body.subject });
      return new Response(JSON.stringify({ id: "re_2" }), { status: 200, headers: { "content-type": "application/json" } });
    });
    expect(await fileGraderTest(env, ask())).toEqual({ filed: true });
    expect(await fileGraderTest(env, ask())).toEqual({ filed: true });
    expect(sent).toHaveLength(1);
    expect(await testCards()).toHaveLength(1);
  });

  it("a card that could not be filed is filed by asking again, with no second mail", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await run("CREATE TRIGGER no_cards BEFORE INSERT ON work_card BEGIN SELECT RAISE(ABORT, 'card store down'); END");
    expect(await fileGraderTest(env, ask())).toEqual({ filed: true, failed: ["card"] });
    await run("DROP TRIGGER no_cards");
    expect(await fileGraderTest(env, ask())).toEqual({ filed: true });
    expect((await graderEvidence(env, ask())).cards).toEqual(["TEST aaaaaaaaaaaa: 0123456789ab"]);
    expect(sent).toHaveLength(1);
  });

  it("with card filing broken, thirty callers still send only three mails a day", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await run("CREATE TRIGGER no_cards BEFORE INSERT ON work_card BEGIN SELECT RAISE(ABORT, 'card store down'); END");
    const at = new Date("2027-01-01T12:00:00.000Z");
    for (let i = 0; i < 30; i++) await fileGraderTest(env, ask({ nonce: `dddddddddd${String(i).padStart(2, "0")}` }), at);
    expect(sent).toHaveLength(3);
    // The next day has its own three.
    await fileGraderTest(env, ask({ nonce: "eeeeeeeeeeee" }), new Date("2027-01-02T12:00:00.000Z"));
    expect(sent).toHaveLength(4);
  });

  it("refuses anything that is not a test of Wren or Walker", async () => {
    await expect(fileGraderTest(env, ask({ agent: "porter" as never }))).rejects.toThrow("not a test");
    await expect(fileGraderTest(env, ask({ agent: "toString" as never }))).rejects.toThrow("not a test");
    await expect(fileGraderTest(env, ask({ word: "Send the LP list" }))).rejects.toThrow("not a test");
    await expect(graderEvidence(env, ask({ nonce: "%" }))).rejects.toThrow("not a test");
    expect(await testCards()).toEqual([]);
  });

  it("no other card's words can leave the door", async () => {
    const at = new Date().toISOString();
    const planted = (cardId: string, title: string, by: string) =>
      run("INSERT INTO work_card (id, firm_scope, title, kind, state, owner_id, created_by, created_at, updated_at) VALUES (?1, 'west-peek', ?2, 'WORK', 'OPEN', 'aie_porter', ?3, ?4, ?4)", cardId, title, by, at);
    await planted("wc_own_words", "TEST grader aaaaaaaaaaaa: Invented Investor wrote back", "system:work_sweep");
    await planted("wc_forged", "TEST grader aaaaaaaaaaaa: 0123456789ab", "someone@example.test");
    expect((await graderEvidence(env, ask())).cards).toEqual([]);
  });

  it("is the door the Worker exports", async () => {
    const door = new (GraderDoor as unknown as new (ctx: unknown, env: Env) => InstanceType<typeof GraderDoor>)({}, env);
    (door as unknown as { env: Env }).env = env;
    expect(await door.fileTest(ask())).toEqual({ filed: true });
    expect((await door.evidence(ask())).cards).toEqual(["TEST aaaaaaaaaaaa: 0123456789ab"]);
  });
});

describe("the ring's way out", () => {
  const ringEnv = () => ({ ...env, [GRADER_RING_ENV_KEY]: true }) as Env;
  const mail = { to: GRADER_RING_TO, subject: "TEST", text: "TEST", html: "TEST", from: "a@joinwestpeek.com" };

  it("clears the grader's address only, alone, with nothing attached", () => {
    expect(() => assertPreviewLane(ringEnv(), mail)).not.toThrow();
    expect(() => assertPreviewLane(env, mail)).toThrow("outside the firm");
    expect(() => assertPreviewLane(ringEnv(), { ...mail, to: "someone@example.test" })).toThrow("outside the firm");
    expect(() => assertPreviewLane(ringEnv(), { ...mail, cc: ["someone@example.test"] })).toThrow("outside the firm");
    expect(() => assertPreviewLane(ringEnv(), { ...mail, to: [GRADER_RING_TO, "someone@example.test"] })).toThrow("outside the firm");
    expect(() => assertPreviewLane(ringEnv(), { ...mail, attachments: [{ filename: "a.txt", content: "x" }] as never })).toThrow("outside the firm");
  });
});

const NOW = new Date("2027-01-01T12:00:00.000Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
let seq = 0;

/** The report shapes a partner session stores. A session that failed is stored REPORTED too, with `failed` inside. */
const REPORTS = {
  ok: { phase: "SESSION", status: "ok", asks: [{ words: "TEST ask", status: "DONE", why: "TEST" }] },
  failed: { phase: "SESSION", status: "failed", reason: "The session reached its turn limit.", asks: [] },
  waiting: { phase: "SESSION", status: "failed", reason: "No seat in the plan's order could take the turn.", model_unavailable: true, waits_seconds: 3600, asks: [] },
};
type Shape = keyof typeof REPORTS;

async function seatRun(agent: string, status: string, hoursAgo: number, over: { report?: Shape; claimedAfterMs?: number; read?: boolean } = {}) {
  seq += 1;
  const created = ago(hoursAgo);
  const claimed = over.claimedAfterMs === undefined ? null : new Date(Date.parse(created) + over.claimedAfterMs).toISOString();
  const done = status === "REPORTED" || status === "FAILED";
  await run(
    `INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, ai_employee_id, firm_scope, status, task_class, output_text, created_at, claimed_at, reported_at)
     VALUES (?1, 'claude_code', 'TEST', 'TEST', 'PRIVATE_MODEL_ONLY', ?2, 'west-peek', ?3, ?4, ?5, ?6, ?7, ?8)`,
    `ssr_grader_${seq}`, agent, status, over.read ? null : "partner-session",
    status === "REPORTED" ? JSON.stringify(REPORTS[over.report ?? "ok"]) : null, created, claimed, done ? created : null,
  );
}

describe("can the chief take a turn", () => {
  const turn = () => graderTurn(env, "aie_wren", NOW);

  it("none, recent, and a day-old turn no longer counts", async () => {
    await seatRun("aie_wren", "REPORTED", 27);
    expect(await turn()).toBe("none");
    await seatRun("aie_wren", "REPORTED", 2);
    expect(await turn()).toBe("recent");
  });

  it("a failed session stored REPORTED is a failed turn, not a finished one", async () => {
    await seatRun("aie_wren", "REPORTED", 2, { report: "failed" });
    expect(await turn()).toBe("failing");
  });

  it("three failed sessions after a good one are failing; one is not", async () => {
    await seatRun("aie_wren", "REPORTED", 20);
    await seatRun("aie_wren", "REPORTED", 3, { report: "failed" });
    expect(await turn()).toBe("recent");
    for (const h of [2, 1]) await seatRun("aie_wren", "REPORTED", h, { report: "failed" });
    expect(await turn()).toBe("failing");
  });

  it("a report nobody can read is a failed turn", async () => {
    await run(
      `INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, ai_employee_id, firm_scope, status, task_class, output_text, created_at, reported_at)
       VALUES ('ssr_unread', 'claude_code', 'TEST', 'TEST', 'PRIVATE_MODEL_ONLY', 'aie_wren', 'west-peek', 'REPORTED', 'partner-session', 'half a', ?1, ?1)`,
      ago(1),
    );
    expect(await turn()).toBe("failing");
  });

  it("a spent plan is never recent, even after a good turn", async () => {
    await seatRun("aie_wren", "REPORTED", 20);
    await seatRun("aie_wren", "REPORTED", 1, { report: "waiting" });
    expect(await turn()).toBe("seat_used_up");
  });

  it("a wait does not break up a run of failures, or add to it", async () => {
    await seatRun("aie_wren", "REPORTED", 20);
    for (const h of [4, 3]) await seatRun("aie_wren", "REPORTED", h, { report: "failed" });
    await seatRun("aie_wren", "REPORTED", 2, { report: "waiting" });
    await seatRun("aie_wren", "REPORTED", 1);
    expect(await turn()).toBe("recent");
  });

  it("work queued for over six hours with nothing reported is failing, whatever ran yesterday", async () => {
    await seatRun("aie_wren", "REPORTED", 20);
    await seatRun("aie_wren", "QUEUED", 7);
    expect(await turn()).toBe("failing");
  });

  it("a wait excuses queued work only until its reset is well past", async () => {
    await seatRun("aie_wren", "REPORTED", 3, { report: "waiting" });
    await seatRun("aie_wren", "QUEUED", 7);
    expect(await turn()).toBe("seat_used_up");
    await run("UPDATE subscription_seat_run SET reported_at = ?1 WHERE status = 'REPORTED'", ago(9));
    expect(await turn()).toBe("failing");
  });

  it("an answer read carrying the chief's id is not a turn", async () => {
    await seatRun("aie_wren", "REPORTED", 2, { read: true });
    expect(await turn()).toBe("none");
  });

  it("a run that died on the Mac is failing", async () => {
    await seatRun("aie_wren", "FAILED", 1);
    expect(await turn()).toBe("failing");
  });
});

describe("a TEST this door could not do reaches the chief's own health check", () => {
  const at = new Date("2027-01-01T12:00:00.000Z");
  const later = (minutes: number) => new Date(at.getTime() + minutes * 60_000);
  const health = async () =>
    (await env.WP_OS_DB.prepare("SELECT title, state FROM work_card WHERE kind = 'CHIEF_HEALTH' AND title LIKE '%TEST%'").all<{ title: string; state: string }>()).results;
  const down = () => vi.stubGlobal("fetch", async () => new Response("down", { status: 500 }));

  it("files it 30 minutes after it was asked, not before, and the next passing TEST closes it", async () => {
    const up = globalThis.fetch;
    vi.spyOn(console, "error").mockImplementation(() => {});
    down();
    await fileGraderTest(env, ask(), at);
    await sweepChiefHealth(env, later(29));
    expect(await health()).toEqual([]);
    await sweepChiefHealth(env, later(90));
    expect(await health()).toEqual([{ title: "Wren's morning TEST failed", state: "BLOCKED" }]);
    vi.stubGlobal("fetch", up);
    expect(await fileGraderTest(env, ask(), later(120))).toEqual({ filed: true });
    await sweepChiefHealth(env, later(180));
    expect(await health()).toEqual([{ title: "Wren's morning TEST failed", state: "DONE" }]);
  });

  it("a drill records nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    down();
    await fileGraderTest(env, ask({ broken: true }), at);
    await sweepChiefHealth(env, later(90));
    expect(await health()).toEqual([]);
  });
});

describe("the counts", () => {
  it("counts runs, failures, overdue and first action, leaving waits and answer reads out", async () => {
    await seatRun("aie_wren", "REPORTED", 48, { claimedAfterMs: 2000 });
    await seatRun("aie_wren", "REPORTED", 47, { claimedAfterMs: 4000 });
    await seatRun("aie_wren", "FAILED", 46);
    await seatRun("aie_wren", "REPORTED", 45, { report: "failed" });
    await seatRun("aie_wren", "REPORTED", 44, { report: "waiting", claimedAfterMs: 90000 });
    await seatRun("aie_wren", "REPORTED", 43, { read: true });
    await seatRun("aie_wren", "QUEUED", 30);
    await seatRun("aie_wren", "QUEUED", 1);
    await seatRun("aie_porter", "REPORTED", 40);
    const out = await graderStats(env, NOW.getTime() - 3 * 86_400_000, NOW.getTime());
    expect(out.wren).toEqual({ runs: 6, failed: 2, overdue: 1, good: 2, firstActionMs: 3000 });
    expect(out.walker).toEqual({ runs: 0, failed: 0, overdue: 0, good: 0, firstActionMs: null });
  });

  it("refuses a range longer than the baseline or backwards", async () => {
    await expect(graderStats(env, 0, NOW.getTime())).rejects.toThrow("not a range");
    await expect(graderStats(env, NOW.getTime(), NOW.getTime() - 1)).rejects.toThrow("not a range");
  });

  it("a run record that cannot be read is an error, never zero", async () => {
    await run("ALTER TABLE subscription_seat_run RENAME TO subscription_seat_run_gone");
    await expect(graderStats(env, NOW.getTime() - 86_400_000, NOW.getTime())).rejects.toThrow();
    await expect(graderTurn(env, "aie_wren", NOW)).rejects.toThrow();
  });
});
