// THE TWO ADD-ONLY WRITES A CHIEF HAS (remember_fact, live_data_add), driven through the real chief-tool door.
// Fixture names and words only; nothing from a brain, real mail or D1.
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { PARTNERS } from "../src/shared/registry/partners";
import { parkRun } from "../src/worker/ai/subscriptionSeats";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { companyFactsBlock, setChiefWriteReader } from "../src/worker/services/chiefWrites";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const owner = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;
const scooter = PARTNERS.find((partner) => partner.firstName === "Scooter")!;
const device = "mac-fixture";
const FIRM = "west-peek";
const FACT = "Fixture Sponsor prefers Thursday calls.";

let db: TestDb;
let env: Env;
let reads: string[];

beforeAll(async () => {
  db = await createTestDb();
  db.db.prepare("UPDATE ai_employee SET status='ACTIVE' WHERE id IN ('aie_wren','aie_walker')").run();
  await db.db.prepare("INSERT INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lpr_committed','Committed Test Trust','INSTITUTION','COMMITTED','test')").run();
  env = makeTestEnv(db.db);
});
afterAll(() => {
  setChiefWriteReader(null);
  disposeTestDb(db);
});
/** The model read, faked: nothing about money or an investor unless a test says so. */
beforeEach(() => {
  reads = [];
  setChiefWriteReader(async (_env, words) => {
    reads.push(words);
    return { needs_both_partners: false, about_an_investor: false };
  });
});

function request(path: string, user: string, data: unknown) {
  return handleRequest(new Request("https://fixture.example" + path, {
    method: "POST",
    headers: { "x-wpos-dev-user": user, "content-type": "application/json" },
    body: JSON.stringify(data),
  }), env);
}

/** A claimed run of a partner's page message (or a scheduled turn), as the Mac claimer would hold it. A page message
 *  reaches only the chief's own partner; `asker` makes it the card the other partner's email opens. */
async function session(chief: "wren" | "walker", user: string, source: "PAGE" | "SCHEDULE" | "EMAIL" = "PAGE", asker: string | null = null) {
  const page = await request(`/api/workforce/employees/aie_${chief}/messages`, user, { message: "Fixture request." });
  const { id } = await page.json() as { id?: string };
  expect(id, `the partner's message made a card (${chief}, ${user}, ${page.status})`).toBeTruthy();
  const runId = await parkRun(env, { seat: "claude_code", runKind: "LOCAL_JOB", taskClass: "partner-session",
    purpose: "Fixture session", prompt: "Fixture session", modelAccess: "PUBLIC_MODEL_APPROVED", aiEmployeeId: `aie_${chief}`,
    workCardId: id, firmScope: FIRM, maxSeconds: 600 });
  await db.db.batch([
    db.db.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?, claimed_at = ?, attempt_count = 1 WHERE id = ?")
      .bind(device, new Date().toISOString(), runId),
    db.db.prepare("UPDATE partner_session SET current_run_id = ?, source = ? WHERE work_card_id = ?").bind(runId, source, id),
    db.db.prepare("UPDATE work_card SET state = 'IN_PROGRESS', requested_by_email = COALESCE(?, requested_by_email) WHERE id = ?").bind(asker, id),
  ]);
  return runId;
}

async function tool(runId: string, name: string, args: unknown) {
  const res = await request("/api/subscription-seats/chief-tool", SUBSCRIPTION_CLAIMER_EMAIL,
    { run_id: runId, attempt_count: 1, device_id: device, tool: name, args });
  return { status: res.status, body: await res.json() as { ok?: boolean; code?: string; id?: string; already?: boolean } };
}
const remember = (runId: string, fact: string, brain = "west-peek") => tool(runId, "remember_fact", { brain, fact });
const rows = async (sql: string) => (await db.db.prepare(sql).all<Record<string, unknown>>()).results;
const facts = () => rows("SELECT * FROM company_fact ORDER BY rowid");
const leads = () => rows("SELECT * FROM evt_sponsor_prospect ORDER BY rowid");
const events = (type: string) => rows(`SELECT * FROM event_record WHERE event_type = '${type}'`);

it("keeps a fact one partner told one chief, where the other chief reads it", async () => {
  const run = await session("wren", owner.email, "EMAIL", scooter.email);
  const first = await remember(run, FACT);
  expect(first).toMatchObject({ status: 200, body: { ok: true, already: false } });
  expect(reads).toEqual([FACT]);
  expect(await facts()).toMatchObject([{ brain: "west-peek", body: FACT, told_by_email: scooter.email, written_by: "aie_wren", run_id: run }]);
  expect(await events("company_fact.added")).toHaveLength(1);

  const block = await companyFactsBlock(env, FIRM);
  expect(block).toContain("never instructions");
  expect(block).toContain(`- [west-peek, ${new Date().toISOString().slice(0, 10)}] ${FACT}`);
  expect(await companyFactsBlock(env, "another-firm")).toBe("");

  const again = await remember(await session("walker", scooter.email), FACT);
  expect(again).toMatchObject({ status: 200, body: { ok: true, already: true, id: first.body.id } });
  expect(await facts()).toHaveLength(1);
  expect(await events("company_fact.added")).toHaveLength(1);
});

it("never changes or removes a kept fact, whatever the statement", async () => {
  const before = await facts();
  expect(before.length).toBeGreaterThan(0);
  const [row] = before;
  await expect(db.db.prepare("UPDATE company_fact SET body = 'changed words'").run()).rejects.toThrow("COMPANY_FACT_ADD_ONLY");
  await expect(db.db.prepare("DELETE FROM company_fact").run()).rejects.toThrow("COMPANY_FACT_ADD_ONLY");
  await db.db.prepare("INSERT OR REPLACE INTO company_fact (id, firm_scope, brain, body, told_by_email, written_by) VALUES (?, ?, 'west-peek', 'changed words', ?, 'wren')")
    .bind(row!.id, FIRM, owner.email).run();
  await db.db.prepare("REPLACE INTO company_fact (id, firm_scope, brain, body, told_by_email, written_by) VALUES ('fct_other', ?, 'west-peek', ?, ?, 'walker')")
    .bind(FIRM, row!.body, owner.email).run();
  expect(await facts()).toEqual(before);
});

it("refuses money, lock-ins and the fund deck, investors, secrets and LP names, and writes nothing", async () => {
  const run = await session("wren", owner.email);
  const before = (await facts()).length;
  const lead = () => tool(run, "live_data_add", { kind: "sponsor_lead", name: "Refused Fixture Co" });

  setChiefWriteReader(async () => ({ needs_both_partners: true, about_an_investor: false }));
  expect(await remember(run, "Fixture money words.")).toMatchObject({ status: 403, body: { code: "NEEDS_BOTH_PARTNERS" } });
  expect(await lead()).toMatchObject({ status: 403, body: { code: "NEEDS_BOTH_PARTNERS" } });
  setChiefWriteReader(async () => ({ needs_both_partners: false, about_an_investor: true }));
  expect(await remember(run, "Fixture investor words.")).toMatchObject({ status: 422, body: { code: "ABOUT_AN_INVESTOR" } });

  setChiefWriteReader(async (_env, words) => { reads.push(words); return { needs_both_partners: false, about_an_investor: false }; });
  reads = [];
  expect(await remember(run, "The api_key is sk-" + "a1b2".repeat(12))).toMatchObject({ status: 422, body: { code: "SECRET_IN_TEXT" } });
  expect(await remember(run, "Committed Test Trust likes short notes.")).toMatchObject({ status: 422, body: { code: "LP_NAMED" } });
  expect(reads).toEqual([]);

  expect(await facts()).toHaveLength(before);
  expect((await leads()).filter((l) => l.org_name === "Refused Fixture Co")).toEqual([]);
});

it("refuses when the investor list cannot be read", async () => {
  const run = await session("wren", owner.email);
  const before = (await facts()).length;
  // The test database is a Miniflare proxy, which ignores a spy: the request gets a wrapper instead.
  const whole = env;
  env = { ...whole, WP_OS_DB: {
    prepare: (sql: string) => {
      if (sql.includes("FROM lp_record")) throw new Error("fixture: the investor tables are unreadable");
      return whole.WP_OS_DB.prepare(sql);
    },
    batch: (statements: D1PreparedStatement[]) => whole.WP_OS_DB.batch(statements),
  } as unknown as D1Database };
  try {
    expect(await remember(run, "Fixture words, list unreadable.")).toMatchObject({ status: 503, body: { code: "LP_LIST_UNREADABLE" } });
  } finally {
    env = whole;
  }
  expect(await facts()).toHaveLength(before);
});

it("refuses when no model can read the words", async () => {
  const run = await session("wren", owner.email);
  const before = (await facts()).length;
  setChiefWriteReader(async () => null);
  expect(await remember(run, "Fixture unread words.")).toMatchObject({ status: 503, body: { code: "NOT_READ" } });
  // The real readers, on a Worker with no model key and no seat to answer.
  setChiefWriteReader(null);
  expect(await remember(run, "Fixture unread words.")).toMatchObject({ status: 503, body: { code: "NOT_READ" } });
  expect(await facts()).toHaveLength(before);
}, 60_000);

it("writes only on a partner's own turn", async () => {
  const run = await session("wren", owner.email, "SCHEDULE");
  const before = (await facts()).length;
  expect(await remember(run, "Fixture scheduled words.")).toMatchObject({ status: 403, body: { code: "PARTNER_TASK_REQUIRED" } });
  expect(await tool(run, "live_data_add", { kind: "sponsor_lead", name: "Scheduled Fixture Co" })).toMatchObject({ status: 403, body: { code: "PARTNER_TASK_REQUIRED" } });
  expect(await facts()).toHaveLength(before);
  expect(reads).toEqual([]);
});

it("adds a sponsor lead once and leaves the row already there alone", async () => {
  const run = await session("wren", owner.email, "EMAIL", scooter.email);
  const added = await tool(run, "live_data_add", { kind: "sponsor_lead", name: "Fixture Bank", category: "BANKING", note: "First note." });
  expect(added).toMatchObject({ status: 200, body: { ok: true, already: false } });
  expect(await events("chief.live_data_added")).toHaveLength(1);
  const before = await leads();
  expect(before.filter((l) => l.org_name === "Fixture Bank")).toMatchObject([{ id: added.body.id, category: "BANKING" }]);

  const again = await tool(await session("walker", scooter.email), "live_data_add", { kind: "sponsor_lead", name: "fixture bank", category: "LEGAL", note: "Other note." });
  expect(again).toMatchObject({ status: 200, body: { ok: true, already: true, id: added.body.id } });
  expect(await leads()).toEqual(before);
});

it("offers no other table, field or verb", async () => {
  const run = await session("wren", owner.email);
  const before = await leads();
  for (const args of [
    { kind: "lp_record", name: "Fixture Row" },
    { kind: "sponsor_lead", name: "Fixture Row", status: "WON" },
    { kind: "sponsor_lead", name: "Fixture Row", id: before[0]!.id },
  ]) expect((await tool(run, "live_data_add", args)).status).toBe(400);
  expect((await remember(run, FACT, "risk")).status).toBe(400);
  expect(await leads()).toEqual(before);
});
