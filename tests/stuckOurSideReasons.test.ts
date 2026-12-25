/**
 * OUR OWN FAULTS NEVER LAND ON A PARTNER (25 Dec 2026).
 *
 * Scooter emailed an ask, the Mac step failed on `git worktree add`, and he was told to "tell Porter what to do
 * differently". The four reasons that mean the system fell short stop on our side: no partner door, no partner email.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { createWorkCardInternal } from "../src/worker/services/workCards";
import { blockCard } from "../src/worker/services/blocks";
import { MAX_WORK_ATTEMPTS, announceOutcome, sweepIdentity, sweepOnce, type SweepCard } from "../src/worker/services/workSweep";
import { OUR_SIDE_REASONS } from "../src/shared/work/blocks";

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

async function scootersCard(title: string): Promise<SweepCard> {
  const made = await createWorkCardInternal(env, sweepIdentity(), { title, owner_type: "AI", owner_id: "aie_wyatt", firm_scope: "west-peek" });
  await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = 'scooter@westpeek.ventures' WHERE id = ?1").bind(made.id).run();
  return (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(made.id).first<SweepCard>())!;
}

async function stored(id: string) {
  return (await env.WP_OS_DB.prepare("SELECT state, block_reason, block_who, block_needed, block_actions_json, next_action, block_raw FROM work_card WHERE id = ?1")
    .bind(id)
    .first<{ state: string; block_reason: string; block_who: string; block_needed: string; block_actions_json: string; next_action: string; block_raw: string | null }>())!;
}

const doors = (json: string): string[] => (JSON.parse(json) as Array<{ key: string }>).map((a) => a.key);

describe("a fault on our side is never the requester's to clear", () => {
  it.each([...OUR_SIDE_REASONS])("%s: ENGINEER, a plain retry only, no partner email", async (reason) => {
    const card = await scootersCard(`Our fault: ${reason}`);
    const before = sent.length;
    // An explicit partner `who` does not hand our fault to them either.
    await blockCard(env, card, { reason, trying: card.title, employee: "Wyatt", who: "SCOOTER", detail: GIT });
    await announceOutcome(env, card, "BLOCKED", GIT);
    const row = await stored(card.id);
    expect(row.block_who).toBe("ENGINEER");
    expect(doors(row.block_actions_json)).toEqual(["RETRY"]);
    expect(row.block_needed).toMatch(/Nothing is needed from you/);
    expect(row.block_raw, "the diagnosis is kept for whoever repairs it").toContain("git worktree add");
    expect(sent.slice(before)).toHaveLength(0);
  });

  it("a failing Mac command found by the sweep blocks on our side and Scooter gets no mail", async () => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE state IN ('OPEN','IN_PROGRESS')").run();
    const card = await scootersCard("Add the new page");
    const before = sent.length;
    const failing = async () => ({ finished: false, blocked: false, detail: GIT, steps: [{ action: "failed", detail: GIT }] });
    for (let i = 0; i < MAX_WORK_ATTEMPTS; i++) await sweepOnce(env, new Date(NOW.getTime() + i * 60_000), { general: failing });
    const row = await stored(card.id);
    expect(row.state).toBe("BLOCKED");
    expect(row.block_who).toBe("ENGINEER");
    expect(doors(row.block_actions_json)).toEqual(["RETRY"]);
    expect(row.next_action).not.toMatch(/differently/);
    expect(sent.slice(before).filter((m) => m.to === "scooter@westpeek.ventures")).toHaveLength(0);
  });
});
