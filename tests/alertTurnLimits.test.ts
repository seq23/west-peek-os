/**
 * WHAT A TURN HOLDING AN ALERT MAY DO (30 Dec 2026). The words came from a sender, so they are data:
 * no change tools, no action from the general loop, no build, no standing note, and the hold travels
 * with every card made from it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/worker/env";
import { carriesAlertWords, holdsAlert, raiseAlert } from "../src/worker/services/alertRing";
import { MAX_SESSION_RUNS, runPartnerSessionCard } from "../src/worker/services/partnerSession";
import { applyDecision, assignCard, handBuildToPorter } from "../src/worker/services/employeeWork";
import { checkChiefToolCall } from "../src/worker/services/chiefTools";
import { handToChief, scheduleWork } from "../src/worker/services/chiefWork";
import { sweepIdentity } from "../src/worker/services/workSweep";
import { parkRun, reportRun } from "../src/worker/ai/subscriptionSeats";
import { handleRequest } from "../src/worker/index";
import { PARTNERS } from "../src/shared/registry/partners";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

vi.mock("../src/worker/ai/runAi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/worker/ai/runAi")>()),
  runAi: async () => ({ run: { id: "air_draft", status: "COMPLETED", output_text: "A draft." } }),
}));

const NIGHT = new Date("2027-01-12T08:00:00.000Z");
const MAC = "mac-test-jobs";

let t: TestDb;
let env: Env;

const seat = (id: string) => t.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = ?1").bind(id).run();
const card = async (id: string) => (await t.db.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, any>>())!;
const alert = async (over: Record<string, unknown> = {}) =>
  (await raiseAlert(env, { kind: "lead_watch", key: "form:join", title: "A submission did not arrive", detail: "count 1", ...over } as never, NIGHT)).card;
const runs = async (cardId: string) =>
  (await t.db.prepare("SELECT id FROM subscription_seat_run WHERE work_card_id = ?1 ORDER BY created_at, rowid").bind(cardId).all<{ id: string }>()).results;

/** A chief-turn alert, mid-turn: the card and the row the sweep would hand to the session. */
async function chiefTurn() {
  const id = await alert({ kind: "sponsor_stopped", key: "k" });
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

const ctx = () => ({ request: new Request("https://os.joinwestpeek.com/internal/test"), env, identity: sweepIdentity(), params: {} });
const loopDecides = async (cardId: string, decision: Record<string, unknown>) =>
  applyDecision(env, ctx() as never, (await card(cardId)) as never, decision as never, 1, "Parker", "aie_parker", null);
const childrenOf = async (cardId: string) =>
  (await t.db.prepare("SELECT * FROM work_card WHERE assigned_from_card_id = ?1").bind(cardId).all<Record<string, any>>()).results;

beforeEach(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db);
  for (const id of ["aie_wren", "aie_walker", "aie_porter"]) await seat(id);
});
afterEach(() => disposeTestDb(t));

describe("a turn holding an alert", () => {
  it("is refused every change tool by the check before the call", async () => {
    const id = await chiefTurn();
    const [run] = await runs(id);
    const check = (tool: string) => checkChiefToolCall(env, "aie_wren", { run_id: run!.id, device_id: MAC, attempt_count: 1 } as never, tool);
    for (const tool of ["browser_open", "land_pr", "save_ask"]) expect((await check(tool)).reason).toBe("ALERT_TURN_READ_ONLY");
    for (const tool of ["read_team", "gmail", "hand_to_chief"]) {
      const got = await check(tool);
      expect(got.kind).not.toBe("unknown");
      expect(got.reason).not.toBe("ALERT_TURN_READ_ONLY");
    }
  });

  it("saves no standing note about a partner from that turn", async () => {
    const id = await chiefTurn();
    await t.db.prepare("UPDATE work_card SET requested_by_email = 'scooter@westpeek.ventures' WHERE id = ?1").bind(id).run();
    const [run] = await runs(id);
    await macReports(run!.id, { phase: "SESSION", status: "ok", asks: [{ words: "Alert", status: "done", why: "Read." }], reply: "Read it.", remember: ["Likes short replies."] });
    await runPartnerSessionCard(env, (await card(id)) as never);
    const notes = await t.db.prepare("SELECT COUNT(*) AS n FROM partner_profile_line WHERE kind = 'NOTE'").first<{ n: number }>();
    expect(notes!.n).toBe(0);
  });
});

describe("done without proof, on a chief's turn", () => {
  const savedAsk = async (id: string) =>
    JSON.parse((await t.db.prepare("SELECT report_json FROM partner_session WHERE work_card_id = ?1").bind(id).first<{ report_json: string }>())!.report_json).asks[0];

  it("is saved as still open, and says why", async () => {
    const id = await chiefTurn();
    const [run] = await runs(id);
    await macReports(run!.id, { phase: "SESSION", status: "ok", asks: [{ words: "Alert", status: "done", why: "Handled." }], reply: "Handled it." });
    await runPartnerSessionCard(env, (await card(id)) as never);
    const ask = await savedAsk(id);
    expect(ask.status).toBe("IN_PROGRESS");
    expect(ask.why).toContain("No proof yet");
    expect((await card(id)).state).not.toBe("DONE");
  });

  it("does not close the card when the turn runs out of runs on an ask saved as done mid-run", async () => {
    const id = await chiefTurn();
    const [run] = await runs(id);
    // The Mac saved the ask as done while it worked, then the run was dropped: no report ever checked it for proof.
    await t.db.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED' WHERE id = ?1").bind(run!.id).run();
    const saved = JSON.stringify({ phase: "SESSION", status: "ok", asks: [{ words: "Alert", status: "DONE", why: "Handled." }], reply: "Handled it." });
    await t.db.prepare("UPDATE partner_session SET report_json = ?2, run_count = ?3 WHERE work_card_id = ?1").bind(id, saved, MAX_SESSION_RUNS).run();
    await runPartnerSessionCard(env, (await card(id)) as never);
    expect((await card(id)).state).not.toBe("DONE");
  });
});

describe("the general loop holding an alert card", () => {
  it.each(["email", "visit", "look_at", "open_in_funnel"])("refuses %s", async (action) => {
    const id = await alert();
    const got = await loopDecides(id, { action });
    expect(got.action).toBe("noted");
    expect(JSON.stringify(got)).toContain("is refused: this card holds words from an alert");
  });

  it("keeps the card open and waiting when it hands on, and hands on once", async () => {
    const id = await alert();
    const first = await loopDecides(id, { action: "assign", to: "Percy", brief: "Look at the form." });
    expect(first).toMatchObject({ action: "assigned", kept: true });
    const kept = await card(id);
    expect(kept.state).not.toBe("DONE");
    expect(Date.parse(kept.waiting_until)).toBeGreaterThan(Date.now() + 23 * 3600_000);
    const again = await loopDecides(id, { action: "assign", to: "Percy", brief: "Look at the form again." });
    const children = await childrenOf(id);
    expect(children.length).toBe(1);
    expect(JSON.stringify(again)).toContain(`Already handed on as work card ${children[0]!.id}.`);
  });
});

describe("the hold travels with the alert", () => {
  /** The card a chief is given to take over: Percy's, on the public lane before the alert's hold reaches it. */
  async function percyHolds(id: string) {
    const handed = await assignCard(env, (await card(id)) as never, { id: "aie_wren", name: "Wren" }, "Percy", "Look at the form.");
    expect(handed.ok).toBe(true);
    return (handed as { cardId: string }).cardId;
  }
  const open = (id: string) => t.db.prepare("UPDATE work_card SET model_access = 'PUBLIC_MODEL_APPROVED' WHERE id = ?1").bind(id).run();
  /** Moving the deadline fails, as it would on a lost write: the words must already be held by then. */
  const failTheCarry = () => {
    const real = env.WP_OS_DB.prepare.bind(env.WP_OS_DB);
    return vi.spyOn(env.WP_OS_DB, "prepare").mockImplementation((sql: string) => {
      if (sql.includes("SET due_at = COALESCE")) throw new Error("write lost");
      return real(sql);
    });
  };

  it("holds the words on a hand-off even when the deadline move fails", async () => {
    const id = await alert();
    const cardIds = async () => (await t.db.prepare("SELECT id FROM work_card").all<{ id: string }>()).results.map((r) => r.id);
    const before = await cardIds();
    const spy = failTheCarry();
    await handToChief(env, "aie_wren", { to: "aie_walker", words: "Please look at this alert." }, id).catch(() => null);
    spy.mockRestore();
    // The hand-off card carries no parent link, so it is the one card that was not there before.
    const made = (await cardIds()).filter((c) => !before.includes(c));
    expect(made).toHaveLength(1);
    expect(await carriesAlertWords(env, made[0]!)).toBe(true);
    expect((await card(made[0]!)).model_access).toBe("PRIVATE_MODEL_ONLY");
  });

  it("holds the words on a take-over even when the deadline move fails", async () => {
    const id = await alert();
    const percys = await percyHolds(id);
    await open(percys);
    const spy = failTheCarry();
    await scheduleWork(env, "aie_wren", { op: "take_over", card_id: percys, reason: "Percy has not started it." }, NIGHT).catch(() => null);
    spy.mockRestore();
    const turn = (await t.db.prepare("SELECT id, model_access FROM work_card WHERE title LIKE 'Taken over:%'").first<{ id: string; model_access: string }>())!;
    expect(await carriesAlertWords(env, turn.id)).toBe(true);
    expect(turn.model_access).toBe("PRIVATE_MODEL_ONLY");
  });

  it("goes with a hand-off to the other chief", async () => {
    const id = await alert();
    await open(id);
    const got = await handToChief(env, "aie_wren", { to: "aie_walker", words: "Please look at this alert." }, id);
    expect(got.ok).toBe(true);
    const child = (got as { card: string }).card;
    expect(await holdsAlert(env, child)).toBe(true);
    expect((await card(child)).model_access).toBe("PRIVATE_MODEL_ONLY");
  });

  it("goes with a card a chief takes over", async () => {
    const id = await alert();
    const percys = await percyHolds(id);
    await open(percys);
    const got = await scheduleWork(env, "aie_wren", { op: "take_over", card_id: percys, reason: "Percy has not started it." }, NIGHT);
    expect(got).toMatchObject({ ok: true });
    const turn = (await t.db.prepare("SELECT id, model_access FROM work_card WHERE title LIKE 'Taken over:%'").first<{ id: string; model_access: string }>())!;
    expect(await holdsAlert(env, turn.id)).toBe(true);
    expect(turn.model_access).toBe("PRIVATE_MODEL_ONLY");
  });

  it("is never built automatically", async () => {
    const got = await handBuildToPorter(env, await alert());
    expect(got).toEqual({ ok: false, detail: "words from an alert are never built automatically", cardId: null });
  });

  it("does not turn a sender's words into an artifact job", async () => {
    const id = await alert();
    await t.db.prepare("UPDATE work_card SET title = 'Build me a deck of the numbers' WHERE id = ?1").bind(id).run();
    const handed = await assignCard(env, (await card(id)) as never, { id: "aie_wren", name: "Wren" }, "Percy", "Build me a deck of the numbers");
    expect(handed.ok).toBe(true);
    const [child] = await childrenOf(id);
    expect(child!.kind).not.toBe("ARTIFACT");
  });
});

describe("what the Mac is told when it claims the job", () => {
  const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
  const claim = async (on: Env = env) => {
    const res = await handleRequest(new Request("https://fixture.example/api/subscription-seats/claim", {
      method: "POST", headers: { "x-wpos-dev-user": owner.email, "content-type": "application/json" },
      body: JSON.stringify({ device_id: MAC, seats: ["claude_code"], kinds: ["LOCAL_JOB"] }),
    }), on);
    return ((await res.json()) as { run: { job: { alert_turn?: unknown } } }).run.job;
  };

  it("marks an alert card's turn, so the Mac offers it reading tools only", async () => {
    await chiefTurn();
    expect((await claim()).alert_turn).toBe(true);
  });

  it("leaves an ordinary card's job unmarked", async () => {
    await parkRun(env, { seat: "claude_code", purpose: "Fixture job", prompt: "Fixture", modelAccess: "PUBLIC_MODEL_APPROVED", runKind: "LOCAL_JOB", workCardId: "wc_plain", jobJson: JSON.stringify({ phase: "SESSION" }) });
    expect((await claim()).alert_turn).toBeUndefined();
  });

  it("marks it when the alert read fails: fewer tools on a guess, never more", async () => {
    await parkRun(env, { seat: "claude_code", purpose: "Fixture job", prompt: "Fixture", modelAccess: "PUBLIC_MODEL_APPROVED", runKind: "LOCAL_JOB", workCardId: "wc_plain", jobJson: JSON.stringify({ phase: "SESSION" }) });
    const db = env.WP_OS_DB;
    const blind = { ...env, WP_OS_DB: new Proxy(db, { get(target, prop) {
      if (prop === "prepare") return (sql: string) => {
        if (sql.startsWith("SELECT 1 AS n FROM event_record WHERE object_type = 'work_card'")) throw new Error("D1 is down");
        return target.prepare(sql);
      };
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    } }) } as Env;
    expect((await claim(blind)).alert_turn).toBe(true);
  });
});
