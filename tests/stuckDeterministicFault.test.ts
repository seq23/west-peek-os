/**
 * A FAULT THAT FAILS THE SAME WAY EVERY TIME IS NOT RETRIED (25 Dec 2026).
 *
 * Scooter's ask failed three times on the same `git worktree add`. Now the card stops on the first try and one Porter
 * repair is recorded for the fault. A 503, a 429 or a timeout is still tried again.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { ringChiefs, sweepIdentity, sweepOnce } from "../src/worker/services/workSweep";
import { deterministicFault } from "../src/shared/work/stuckAlarm";

let t: TestDb;
let env: Env;
const sent: Array<{ to: string; text: string }> = [];
const NOW = new Date("2026-09-14T12:00:00.000Z");
const GIT = "Command failed: git worktree add /tmp/w origin/main\nfatal: '/tmp/w' already exists";

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; text: string };
      sent.push({ to: body.to[0]!, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});
// One card in play at a time, so a sweep can only pick up the card under test.
beforeEach(async () => {
  await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE state IN ('OPEN', 'IN_PROGRESS', 'BLOCKED')").run();
  sent.length = 0;
});

async function card(title: string, kind?: string): Promise<string> {
  const made = await createWorkCardInternal(env, sweepIdentity(), { title, owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
  await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = 'scooter@westpeek.ventures' WHERE id = ?1").bind(made.id).run();
  if (kind) await env.WP_OS_DB.prepare("UPDATE work_card SET kind = ?2 WHERE id = ?1").bind(made.id, kind).run();
  return made.id;
}

/** Sweep `times` hours running, every run failing with `detail`; returns how many runs there were. */
async function sweepFailing(detail: string, times = 3, on: Env = env): Promise<number> {
  let runs = 0;
  const fail = async () => {
    runs += 1;
    return { finished: false, blocked: false, detail, steps: [{ action: "failed", detail }] };
  };
  for (let i = 1; i <= times; i += 1) await sweepOnce(on, new Date(NOW.getTime() + i * 3_600_000), { general: fail, productionsHire: fail } as never);
  return runs;
}

async function stored(id: string) {
  return (await env.WP_OS_DB.prepare("SELECT state, owner_id, work_attempts, block_who FROM work_card WHERE id = ?1")
    .bind(id)
    .first<{ state: string; owner_id: string; work_attempts: number; block_who: string | null }>())!;
}

async function repairs(id: string): Promise<Array<{ repair_id: string; signature: string; card: string; side: string; step: string }>> {
  const rows = await env.WP_OS_DB.prepare("SELECT payload_json FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.porter_repair_opened'")
    .bind(id)
    .all<{ payload_json: string }>();
  return rows.results.map((r) => JSON.parse(r.payload_json));
}

async function sweptRepairId(id: string): Promise<string | null> {
  const row = await env.WP_OS_DB.prepare("SELECT json_extract(payload_json, '$.repair_id') AS r FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.swept' ORDER BY created_at DESC LIMIT 1")
    .bind(id)
    .first<{ r: string | null }>();
  return row?.r ?? null;
}

describe("a deterministic fault gets one try and one repair", () => {
  it("the same git error swept three times runs once, blocks on that try and opens one repair", async () => {
    const id = await card("Change the voting page");
    expect(await sweepFailing(GIT)).toBe(1);
    expect(await stored(id)).toMatchObject({ state: "BLOCKED", work_attempts: 1, owner_id: "aie_wyatt" });
    const opened = await repairs(id);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ card: id, side: "mac", step: "worktree" });
    expect(opened[0]!.repair_id).toMatch(/^rep_/);
    const his = sent.filter((m) => m.to.startsWith("scooter"));
    expect(his, "one status line (D5), never a second").toHaveLength(1);
    expect(his[0]!.text, "Scooter is never asked what Porter should do differently").toContain("Nothing for you to do");
  });

  it("a 503 is tried again", async () => {
    const id = await card("Change the donate page");
    expect(await sweepFailing("the server answered 503 Service Unavailable", 1)).toBe(1);
    expect(await stored(id)).toMatchObject({ state: "IN_PROGRESS", work_attempts: 1 });
    expect(await sweepFailing("the server answered 503 Service Unavailable", 1)).toBe(1);
    expect((await stored(id)).work_attempts).toBe(2);
    expect(await repairs(id)).toEqual([]);
  });

  it("a second card stopped by the same fault joins the first one's repair", async () => {
    const first = await card("First ask");
    await sweepFailing(GIT, 1);
    const [repair] = await repairs(first);
    // The first card stays blocked, so its repair is still open; only the second is in play.
    const second = await card("Second ask");
    await sweepFailing("Command failed: git worktree add /tmp/other-9 origin/main\nfatal: '/tmp/other-9' already exists", 1);
    expect((await stored(second)).state).toBe("BLOCKED");
    expect(await repairs(second)).toEqual([]);
    expect(await sweptRepairId(second)).toBe(repair!.repair_id);
  });

  it("once that card is done, the same fault opens a new repair", async () => {
    const first = await card("The first time it broke");
    await sweepFailing(GIT, 1);
    const [old] = await repairs(first);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE' WHERE id = ?1").bind(first).run();
    const again = await card("It broke again");
    await sweepFailing(GIT, 1);
    const [fresh] = await repairs(again);
    expect(fresh?.repair_id).toMatch(/^rep_/);
    expect(fresh!.repair_id).not.toBe(old!.repair_id);
  });

  it("the chief of staff's turn names the repair record", async () => {
    const id = await card("Change the menu");
    await sweepFailing(GIT, 1);
    const [repair] = await repairs(id);
    await ringChiefs(env, new Date(NOW.getTime() + 2 * 3_600_000));
    const turn = await env.WP_OS_DB.prepare(
      "SELECT s.request_text FROM event_record e JOIN partner_session s ON s.work_card_id = json_extract(e.payload_json, '$.chief_card') WHERE e.object_id = ?1 AND e.event_type = 'work_card.stuck_chief_handed'",
    ).bind(id).first<{ request_text: string }>();
    expect(turn?.request_text).toContain(`Repair record ${repair!.repair_id}`);
  });

  it("a repair that could not be recorded is not named, and the card still stops once", async () => {
    const id = await card("Change the header");
    const db = env.WP_OS_DB;
    let refused = 0;
    // A wrapper, not a spy: the test database is a proxy that ignores a replaced method.
    const broken = {
      prepare: (sql: string) => {
        if (sql.includes("work_card.porter_repair_opened")) {
          refused += 1;
          throw new Error("D1_ERROR: database is locked");
        }
        return db.prepare(sql);
      },
      batch: db.batch.bind(db),
    } as unknown as D1Database;
    expect(await sweepFailing(GIT, 3, { ...env, WP_OS_DB: broken })).toBe(1);
    expect(refused).toBe(1);
    expect((await stored(id)).state).toBe("BLOCKED");
    expect(await repairs(id)).toEqual([]);
    expect(await sweptRepairId(id)).toBeNull();
  });

  it("a push the repo refused blocks on the first try, with no repair record", async () => {
    const id = await card("Change the footer");
    expect(await sweepFailing("Command failed: git push origin HEAD\nremote: error: GH013: Repository rule violations found for refs/heads/x.\n ! [remote rejected] HEAD -> x (push declined due to repository rule violations)")).toBe(1);
    expect((await stored(id)).state).toBe("BLOCKED");
    expect(await repairs(id)).toEqual([]);
  });

  it("our own fault on a Productions card is not put on Scooter's desk", async () => {
    const id = await card("Find a hire", "PRODUCTIONS_HIRE_SEARCH");
    const before = sent.length;
    expect(await sweepFailing(GIT)).toBe(1);
    expect(await stored(id)).toMatchObject({ state: "BLOCKED", block_who: "ENGINEER" });
    const his = sent.slice(before).filter((m) => m.to.startsWith("scooter"));
    expect(his).toHaveLength(1);
    expect(his[0]!.text).toContain("Nothing for you to do");
    const desk = await env.WP_OS_DB.prepare("SELECT title FROM notification WHERE object_id = ?1 AND firm_user_id = 'fu_scooter_taylor' AND title LIKE '%is blocked on%'")
      .bind(id)
      .all<{ title: string }>();
    expect(desk.results).toEqual([]);
  });
});

describe("which failures another try cannot change", () => {
  it.each([
    ["ENOENT: no such file or directory, open '/tmp/a/package.json'", "a file or program that is not there", "mac"],
    ["D1_ERROR: no such column: work_card.porter_repair_id", "a database schema that does not match", "worker"],
    ["WORKTREE_DIRTY: /tmp/w has files nothing made", "a worktree it could not use", "mac"],
    [GIT, "a git command that failed", "mac"],
  ])("%s", (detail, name, side) => {
    expect(deterministicFault(detail)).toMatchObject({ name, side });
  });

  it.each([
    "Command failed: git fetch origin\nfatal: unable to access 'https://github.com/a/b/': Could not resolve host: github.com",
    "Command failed: git worktree add /tmp/w\nfatal: Unable to create '/tmp/r/.git/index.lock': File exists.",
    "Command failed: git commit -m x\nerror: pathspec 'a' did not match any file(s) known to git",
    "Command failed: git worktree add /tmp/w origin/main",
    "the model call timed out",
    "429 rate limit exceeded",
    "the draft did not pass the check",
  ])("tries again: %s", (detail) => {
    expect(deterministicFault(detail)).toBeNull();
  });

  it("gives the same fault the same signature whatever the paths and numbers", () => {
    const a = deterministicFault("Command failed: git worktree add /tmp/w1 origin/main\nfatal: '/tmp/w1' already exists");
    const b = deterministicFault("Command failed: git worktree add /private/var/x/w22 origin/main\nfatal: '/private/var/x/w22' already exists");
    expect(a?.signature).toBe(b?.signature);
  });
});
