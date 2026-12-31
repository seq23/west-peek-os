/**
 * ALERT CARDS HOLD PEOPLE'S DETAILS (30 Dec 2026). A lead-form or sponsor alert names a person, so
 * its card and every turn on it stay on private lanes; a folded line keeps its own deadline; "done"
 * needs proof; and handing the card on moves the deadline, the hold and the alert record with it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/worker/env";
import { ALERT_DAILY_LIST, ALERT_RAISED, escalateAlerts, holdsAlert, raiseAlert } from "../src/worker/services/alertRing";
import { asksAtDone } from "../src/worker/services/partnerUnderstood";
import { runPartnerSessionCard } from "../src/worker/services/partnerSession";
import { applyDecision, assignCard } from "../src/worker/services/employeeWork";
import { sweepIdentity } from "../src/worker/services/workSweep";
import { reportRun } from "../src/worker/ai/subscriptionSeats";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const drafts: unknown[] = [];
vi.mock("../src/worker/ai/runAi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/worker/ai/runAi")>()),
  runAi: async (_env: unknown, input: unknown) => {
    drafts.push(input);
    return { run: { id: "air_draft", status: "COMPLETED", output_text: "A draft." } };
  },
}));

const NIGHT = new Date("2027-01-12T08:00:00.000Z");
const after = (min: number) => new Date(NIGHT.getTime() + min * 60_000);
const MAC = "mac-test-jobs";

let t: TestDb;
let env: Env;

const seat = (id: string) => t.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = ?1").bind(id).run();
const card = async (id: string) => (await t.db.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, any>>())!;
const lead = (over: Record<string, unknown> = {}) => ({ kind: "lead_watch", key: "form:join", title: "A submission did not arrive", detail: "count 1", ...over });
const raised = (cardId: string) =>
  t.db.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_type = 'work_card' AND object_id = ?1 AND event_type = ?2")
    .bind(cardId, ALERT_RAISED).first<{ n: number }>().then((r) => r!.n);
const runs = async (cardId: string) =>
  (await t.db.prepare("SELECT id, model_access FROM subscription_seat_run WHERE work_card_id = ?1 ORDER BY created_at, rowid")
    .bind(cardId).all<{ id: string; model_access: string }>()).results;

/** A chief-turn alert, mid-turn: the card and the row the sweep would hand to the session. */
async function chiefTurn() {
  const { card: id } = await raiseAlert(env, lead({ kind: "sponsor_stopped", key: "k" }) as never, NIGHT);
  await t.db.prepare("UPDATE work_card SET state = 'IN_PROGRESS' WHERE id = ?1").bind(id).run();
  await runPartnerSessionCard(env, (await card(id)) as never);
  return id;
}

async function macReports(runId: string, report: unknown) {
  await t.db.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3 WHERE id = ?1")
    .bind(runId, MAC, new Date().toISOString()).run();
  const got = await reportRun(env, { runId, deviceId: MAC, outputText: JSON.stringify(report) });
  expect(got.accepted).toBe(true);
}

const routing = async (cardId: string) =>
  (await t.db.prepare("SELECT report_json FROM partner_session WHERE work_card_id = ?1").bind(cardId).first<{ report_json: string }>())?.report_json ?? "";

const ctx = () => ({ request: new Request("https://os.joinwestpeek.com/internal/test"), env, identity: sweepIdentity(), params: {} });
const decideDone = async (cardId: string, extra: Record<string, unknown> = {}) =>
  applyDecision(env, ctx() as never, (await card(cardId)) as never, { action: "done", finding: "I looked at it.", ...extra } as never, 1, "Parker", "aie_parker", null);

beforeEach(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  drafts.length = 0;
  for (const id of ["aie_wren", "aie_walker", "aie_porter"]) await seat(id);
});
afterEach(() => disposeTestDb(t));

describe("a card holding an alert stays on private lanes", () => {
  it("marks a plain alert card private", async () => {
    const { card: id } = await raiseAlert(env, lead() as never, NIGHT);
    expect((await card(id)).model_access).toBe("PRIVATE_MODEL_ONLY");
  });

  it("marks a chief-turn alert and its seat run private", async () => {
    const id = await chiefTurn();
    expect((await card(id)).model_access).toBe("PRIVATE_MODEL_ONLY");
    const [run] = await runs(id);
    expect(run?.model_access).toBe("PRIVATE_MODEL_ONLY");
  });

  it("marks the card that rings the boss about a late alert private", async () => {
    await raiseAlert(env, lead() as never, NIGHT);
    await escalateAlerts(env, after(61));
    const bosses = (await t.db.prepare("SELECT model_access FROM work_card WHERE title LIKE 'Alert not handled:%'").all<{ model_access: string }>()).results;
    expect(bosses.length).toBe(1);
    expect(bosses[0]!.model_access).toBe("PRIVATE_MODEL_ONLY");
  });

  it("writes no text draft for it when both seats are out", async () => {
    const id = await chiefTurn();
    const [run] = await runs(id);
    await macReports(run!.id, {
      phase: "SESSION", status: "failed", reason: "Neither seat could take the turn.", waits_seconds: 1800, model_unavailable: true,
      routing: ["Claude Code was out of usage.", "Codex was out of usage."],
    });
    await runPartnerSessionCard({ ...env, WP_OS_CHIEF_WORKERS_AI_FREE_ONLY: "true" } as Env, (await card(id)) as never);
    expect(await routing(id)).toContain("holds private details");
    expect(drafts).toEqual([]);
  });

  it("reads what a partner asked for on it as confidential", async () => {
    const { card: id } = await raiseAlert(env, lead() as never, NIGHT);
    await t.db.prepare(
      "INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, work_card_id, firm_scope) VALUES ('inb_1', 'm1', 'r2/1', 'scooter@westpeek.ventures', 'os@joinwestpeek.com', 'TEST', ?2, 10, ?1, 'westpeek')",
    ).bind(id, NIGHT.toISOString()).run();
    await t.db.prepare(
      "INSERT INTO partner_ask (id, work_card_id, inbound_message_id, seq, words, firm_scope, created_at) VALUES ('ask_1', ?1, 'inb_1', 1, 'call them', 'westpeek', ?2)",
    ).bind(id, NIGHT.toISOString()).run();
    const seen: boolean[] = [];
    await asksAtDone(env, { id, title: "t", owner_id: "aie_porter", firm_scope: "westpeek", requested_by_email: "scooter@westpeek.ventures" }, "did it",
      (async (_env: unknown, input: { confidential: boolean }) => { seen.push(input.confidential); return { ok: false, detail: "x" }; }) as never);
    expect(seen).toEqual([true]);
  });
});

/** Twenty open alert cards of Porter's: the next one folds into one card of the boss's. */
async function fillUp() {
  for (let i = 0; i < 20; i += 1) await raiseAlert(env, lead({ key: `k${i}` }) as never, NIGHT);
}

describe("folded alerts keep their deadlines", () => {
  it("gives each a line, keeps the earliest deadline, records it and stays private", async () => {
    await fillUp();
    const named = (key: string) => lead({ key, title: `TEST submission ${key} did not arrive` }) as never;
    const first = await raiseAlert(env, named("k20"), after(10));
    const due = async () => (await card(first.card)).due_at as string;
    expect(await due()).toBe(after(70).toISOString());

    const earlier = await raiseAlert(env, named("k21"), NIGHT);
    expect(earlier.card).toBe(first.card);
    expect(await due()).toBe(after(60).toISOString());

    await raiseAlert(env, named("k22"), after(20));
    expect(await due()).toBe(after(60).toISOString());

    const folded = await card(first.card);
    expect(folded.owner_id).toBe("aie_wren");
    expect(folded.model_access).toBe("PRIVATE_MODEL_ONLY");
    for (const ref of ["k20", "k21", "k22"]) expect(folded.description).toContain(`TEST submission ${ref} did not arrive`);
    expect(await raised(first.card)).toBeGreaterThanOrEqual(3);
  });

  it("calls a folded line late by its own deadline, not the card's earliest", async () => {
    await fillUp();
    const named = (key: string) => lead({ key, title: `TEST submission ${key} did not arrive` }) as never;
    const first = await raiseAlert(env, named("k20"), after(10));
    await raiseAlert(env, named("k21"), new Date("2027-01-12T12:20:00.000Z"));
    await escalateAlerts(env, new Date("2027-01-12T12:31:00.000Z"));
    // The words of a turn are kept on its partner session, which is what Wren reads.
    const lists = (await t.db.prepare("SELECT s.request_text FROM partner_session s JOIN work_card c ON c.id = s.work_card_id WHERE c.title LIKE 'Alerts to check,%'").all<{ request_text: string }>()).results;
    const lines = lists.flatMap((l) => l.request_text.split("\n")).filter((line) => line.startsWith(`- ${first.card} `));
    expect(lines.length).toBe(1);
  });
});

describe("the daily list of alerts to check", () => {
  async function manyLate() {
    for (let i = 0; i < 30; i += 1) {
      await raiseAlert(env, lead({ key: `late${i}`, title: `TEST submission ${i} did not arrive ${"x".repeat(300)}`, detail: "d".repeat(300) }) as never, NIGHT);
    }
  }
  const lists = async () =>
    (await t.db.prepare("SELECT title FROM work_card WHERE title LIKE 'Alerts to check,%' ORDER BY title").all<{ title: string }>()).results.map((r) => r.title);
  const marked = async () =>
    (await t.db.prepare("SELECT COUNT(*) AS n FROM event_record WHERE object_type = 'alert_list' AND event_type = ?1").bind(ALERT_DAILY_LIST).first<{ n: number }>())!.n;

  it("pages into parts and marks the day once every part is filed", async () => {
    await manyLate();
    await escalateAlerts(env, new Date("2027-01-12T12:31:00.000Z"));
    const titles = await lists();
    expect(titles.length).toBeGreaterThan(1);
    expect(titles.every((x) => /\(part \d+, /.test(x))).toBe(true);
    expect(await marked()).toBe(1);
  });
});

describe("done needs proof on a card holding an alert", () => {
  it("leaves the card open when a session says DONE with no proof", async () => {
    const id = await chiefTurn();
    const [run] = await runs(id);
    await macReports(run!.id, { phase: "SESSION", status: "ok", asks: [{ words: "check the lead arrived", status: "DONE", why: "looked" }], reply: "Done." });
    await runPartnerSessionCard(env, (await card(id)) as never);
    expect((await card(id)).state).not.toBe("DONE");
  });

  it("refuses an employee's done with no proof and takes it with one", async () => {
    const { card: id } = await raiseAlert(env, lead() as never, NIGHT);
    const refused = await decideDone(id);
    expect(refused.action).toBe("unclear");
    expect(refused.detail).toContain("proof");
    expect((await card(id)).state).not.toBe("DONE");

    await decideDone(id, { proof: "The submission is row TEST-1 in the live store." });
    expect((await card(id)).state).toBe("DONE");
  });
});

describe("handing an alert card on", () => {
  it("moves its deadline, its hold and its alert record", async () => {
    const { card: id } = await raiseAlert(env, lead() as never, NIGHT);
    const old = await card(id);
    const handed = await assignCard(env, old as never, { id: "aie_wren", name: "Wren" }, "Percy", "Find out why it did not arrive.");
    expect(handed.ok).toBe(true);
    const next = await card((handed as { cardId: string }).cardId);
    expect(next.due_at).toBe(old.due_at);
    expect(next.model_access).toBe("PRIVATE_MODEL_ONLY");
    expect(await holdsAlert(env, next.id)).toBe(true);
  });
});
