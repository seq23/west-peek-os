/**
 * The outside grader's door (agents plan p0-grader): Wren and Walker are asked for three harmless TESTs and only pass or
 * fail evidence comes back. Every case is a way the check could pass while the power is gone, or say more than it may.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { assertPreviewLane, GRADER_RING_ENV_KEY, GRADER_RING_TO } from "../src/worker/effects/emailTransport";
import type { Env } from "../src/worker/env";
import { GraderDoor } from "../src/worker/index";
import { fileGraderTest, graderEvidence, graderStats, graderTurn, SEAT_USED_UP, type GraderTest } from "../src/worker/services/graderDoor";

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
    await fileGraderTest(env, ask());
    expect((await graderEvidence(env, ask())).cards).toEqual(["TEST aaaaaaaaaaaa: unread"]);
    expect(sent).toHaveLength(1);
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
    await fileGraderTest(env, ask());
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
async function seatRun(agent: string, status: string, hoursAgo: number, over: { error?: string; claimedAfterMs?: number } = {}) {
  seq += 1;
  const created = ago(hoursAgo);
  const claimed = over.claimedAfterMs === undefined ? null : new Date(Date.parse(created) + over.claimedAfterMs).toISOString();
  await run(
    `INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, ai_employee_id, firm_scope, status, error, created_at, claimed_at, reported_at)
     VALUES (?1, 'claude_code', 'TEST', 'TEST', 'PRIVATE_MODEL_ONLY', ?2, 'west-peek', ?3, ?4, ?5, ?6, ?7)`,
    `ssr_grader_${seq}`, agent, status, over.error ?? null, created, claimed, status === "REPORTED" || status === "FAILED" ? created : null,
  );
}
const usedUp = `Claude Code ${SEAT_USED_UP} weekly limit reached`;

describe("can the chief take a turn", () => {
  const turn = () => graderTurn(env, "aie_wren", NOW);

  it("none, recent, and a day-old turn no longer counts", async () => {
    await seatRun("aie_wren", "REPORTED", 27);
    expect(await turn()).toBe("none");
    await seatRun("aie_wren", "REPORTED", 2);
    expect(await turn()).toBe("recent");
  });

  it("a used-up seat reads as that, not as failing", async () => {
    await seatRun("aie_wren", "REPORTED", 20);
    for (const h of [3, 2, 1]) await seatRun("aie_wren", "FAILED", h, { error: usedUp });
    expect(await turn()).toBe("seat_used_up");
  });

  it("used-up failures do not add up with one later real failure", async () => {
    await seatRun("aie_wren", "REPORTED", 20);
    for (const h of [3, 2]) await seatRun("aie_wren", "FAILED", h, { error: usedUp });
    await seatRun("aie_wren", "FAILED", 1, { error: "the run timed out" });
    expect(await turn()).toBe("recent");
  });

  it("turns that keep failing are failing", async () => {
    await seatRun("aie_wren", "REPORTED", 20);
    for (const h of [3, 2, 1]) await seatRun("aie_wren", "FAILED", h, { error: "the run timed out" });
    expect(await turn()).toBe("failing");
  });

  it("one failure and nothing finished is failing", async () => {
    await seatRun("aie_wren", "FAILED", 1, { error: "the run timed out" });
    expect(await turn()).toBe("failing");
  });

  it("the claimer still writes the words the door reads", () => {
    expect(readFileSync(new URL("../scripts/claimer/subscription-seat-claimer.mjs", import.meta.url), "utf8")).toContain(SEAT_USED_UP);
  });
});

describe("the counts", () => {
  it("counts runs, failures, overdue and first action, leaving used-up failures out", async () => {
    await seatRun("aie_wren", "REPORTED", 48, { claimedAfterMs: 2000 });
    await seatRun("aie_wren", "REPORTED", 47, { claimedAfterMs: 4000 });
    await seatRun("aie_wren", "FAILED", 46, { error: "the run timed out" });
    await seatRun("aie_wren", "FAILED", 45, { error: usedUp });
    await seatRun("aie_wren", "QUEUED", 30);
    await seatRun("aie_wren", "QUEUED", 1);
    await seatRun("aie_porter", "REPORTED", 40);
    const out = await graderStats(env, NOW.getTime() - 3 * 86_400_000, NOW.getTime());
    expect(out.wren).toEqual({ runs: 5, failed: 1, overdue: 1, good: 2, firstActionMs: 3000 });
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
