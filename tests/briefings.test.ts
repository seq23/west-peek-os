import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { handleRequest } from "../src/worker/index";
import type { Env } from "../src/worker/env";
import { PARTNERS } from "../src/shared/registry/partners";
import { CHIEF_MCP_TOOLS } from "../scripts/duties/partner-session.mjs";
import { parkRun, reportRun } from "../src/worker/ai/subscriptionSeats";
import { startBriefing, sweepBriefings, BRIEFINGS_PER_DAY } from "../src/worker/services/briefings";
import { BRIEFING_DEADLINE_MINUTES, INTERNAL_FOOTER, NOT_COVERED_LINE } from "../src/shared/briefings/briefingRules.mjs";
import { readFileSync } from "node:fs";
import { drainBriefings, settleBriefings } from "../scripts/chiefs/briefing.mjs";
import { sweepOnce } from "../src/worker/services/workSweep";

/**
 * ON-DEMAND BRIEFINGS, the Worker's side: the row is the promise. A request is started only by a partner's own ask, one at a time,
 * never on a barred or private topic; it ends READY (one short email, one button) or FAILED (a named reason), and a request that
 * is past its deadline is closed by the sweep and the partner told. Barred or offer text is never stored.
 */
const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!;
const device = "mac-briefings";
let db: TestDb;
let env: Env;
const mails: Array<{ to: string; subject: string; text: string; html?: string }> = [];
let mailDown = false;

beforeAll(async () => {
  db = await createTestDb();
  await db.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')").run();
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      if (mailDown) throw new Error("mail is down");
      const b = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string; html?: string };
      mails.push({ to: b.to[0]!, subject: b.subject, text: b.text, html: b.html });
      return new Response(JSON.stringify({ id: `re_${mails.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch: ${String(url)}`);
  });
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(db); });
beforeEach(async () => {
  await db.db.prepare("DELETE FROM briefing_request").run();
  mails.length = 0; mailDown = false;
  env = makeTestEnv(db.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
});

async function openSession(chief: "aie_wren" | "aie_walker", source: "EMAIL" | "PAGE" | "SCHEDULE") {
  const partner = chief === "aie_wren" ? owner : scooter;
  const cardId = `wc_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  await env.WP_OS_DB.prepare(`INSERT INTO work_card (id, firm_scope, title, kind, state, owner_id, created_by, requested_by_email, created_at, updated_at)
     VALUES (?1, 'west-peek', ?2, 'PARTNER_SESSION', 'IN_PROGRESS', ?3, ?4, ?4, ?5, ?5)`).bind(cardId, `${chief} briefing test`, chief, partner.email, now).run();
  const runId = await parkRun(env, { seat: "claude_code", purpose: "partner-session test", prompt: "test", modelAccess: "PRIVATE_MODEL_ONLY",
    workCardId: cardId, aiEmployeeId: chief, taskClass: "partner-session", firmScope: "west-peek", runKind: "LOCAL_JOB", maxSeconds: 3600 });
  const claimedAt = new Date().toISOString();
  await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3, attempt_count = 1 WHERE id = ?1").bind(runId, device, claimedAt).run();
  await env.WP_OS_DB.prepare(`INSERT INTO partner_session (work_card_id, firm_scope, requested_by, request_text, current_run_id, source, created_at, updated_at)
     VALUES (?1, 'west-peek', ?2, 'TEST briefing please', ?3, ?4, ?5, ?5)`).bind(cardId, partner.email, runId, source, now).run();
  if (source === "EMAIL") {
    await env.WP_OS_DB.prepare(`INSERT INTO inbound_message (id, firm_scope, from_address, to_address, subject, message_id, r2_key, work_card_id, received_at)
       VALUES (?1, 'west-peek', ?2, 'os@joinwestpeek.com', 'TEST briefing please', ?3, ?4, ?5, ?6)`).bind(`inb_${crypto.randomUUID().slice(0, 10)}`, partner.email,
      `<msg-${crypto.randomUUID().slice(0, 8)}@westpeek.ventures>`, `inbound/fx-${crypto.randomUUID().slice(0, 8)}.eml`, cardId, new Date(Date.parse(claimedAt) - 1000).toISOString()).run();
  }
  return { run_id: runId, device_id: device, attempt_count: 1 };
}
async function callTool(run: { run_id: string; device_id: string; attempt_count: number }, tool: string, args: Record<string, unknown>) {
  const res = await handleRequest(new Request("https://os.joinwestpeek.com/api/subscription-seats/chief-tool", {
    method: "POST", headers: { "content-type": "application/json", "x-wpos-dev-user": SUBSCRIPTION_CLAIMER_EMAIL },
    body: JSON.stringify({ run_id: run.run_id, device_id: run.device_id, attempt_count: run.attempt_count, tool, args }),
  }), env);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const allRows = async () => (await env.WP_OS_DB.prepare("SELECT * FROM briefing_request").all<Record<string, any>>()).results ?? [];
async function startWeekly(chief: "aie_wren" | "aie_walker" = "aie_wren") {
  const run = await openSession(chief, "EMAIL");
  const res = await callTool(run, "briefing", { kind: "weekly" });
  return { run, res, id: res.body.id as string };
}
const GOOD_BODY = "## What happened\nA fund closed on 3 Dec 2026 (source opened 21 Dec 2026).\n\n## What this means for West Peek\nWatch how the community frames first-time funds.";
const deliver = (run: any, id: string, extra: Record<string, unknown> = {}) =>
  callTool(run, "briefing_pipeline", { op: "deliver", id, headline: "First-time funds are closing slower", one_thing: "Slower closes favour emerging managers with a community.", body_md: GOOD_BODY, ...extra });
const getPage = async (id: string, email: string) => {
  const res = await handleRequest(new Request(`https://os.joinwestpeek.com/api/briefing-requests/${id}`, { headers: { "x-wpos-dev-user": email } }), env);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

describe("starting a briefing", () => {
  it("a partner's emailed ask opens ONE row, says started with the rough minutes, and writes nothing yet", async () => {
    const { res } = await startWeekly();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, status: "started", kind: "weekly" });
    const rows = await allRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "RESEARCHING", chief_id: "aie_wren", firm_user_id: owner.firmUserId, body_md: null });
    expect(Date.parse(rows[0]!.deadline_at) - Date.parse(rows[0]!.created_at)).toBe(BRIEFING_DEADLINE_MINUTES * 60_000);
  });
  it("Walker's briefing belongs to Scooter, never to the other partner", async () => {
    await startWeekly("aie_walker");
    expect((await allRows())[0]).toMatchObject({ chief_id: "aie_walker", firm_user_id: scooter.firmUserId });
  });
  it("a scheduled wake never starts one (never scheduled, only on a partner's request)", async () => {
    const run = await openSession("aie_wren", "SCHEDULE");
    const res = await callTool(run, "briefing", { kind: "weekly" });
    expect(res.status).toBe(403);
    expect(await allRows()).toHaveLength(0);
  });
  it("an astrology or spiritual topic gets the one plain line and no row", async () => {
    for (const topic of ["what the full moon means for fundraising", "my horoscope for the week", "spiritual practices for founders"]) {
      const run = await openSession("aie_wren", "EMAIL");
      const res = await callTool(run, "briefing", { kind: "topic", topic });
      expect(res.body).toMatchObject({ ok: false, status: "refused", code: "NOT_COVERED", line: NOT_COVERED_LINE });
    }
    expect(await allRows()).toHaveLength(0);
  });
  it("a topic that names a committed LP is refused before any row exists; an unreadable LP list is refused too", async () => {
    await env.WP_OS_DB.prepare("INSERT OR REPLACE INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lpr_brf', 'Quillfeather Harbor Trust', 'INSTITUTION', 'COMMITTED', 'test')").run();
    const run = await openSession("aie_wren", "EMAIL");
    const res = await callTool(run, "briefing", { kind: "topic", topic: "how Quillfeather Harbor Trust invests in funds" });
    expect(res.body).toMatchObject({ ok: false, status: "refused", code: "TOPIC_NAMES_A_PRIVATE_PARTY" });
    expect(await allRows()).toHaveLength(0);
    const broken = { ...env, WP_OS_DB: { prepare: () => { throw new Error("db down"); } } } as unknown as Env;
    const out = await startBriefing(broken, "aie_wren", { kind: "topic", topic: "emerging manager first funds" });
    expect(out.ok).toBe(false);
  });
  it("one at a time: a second ask while one is open says already_running and adds no row", async () => {
    await startWeekly();
    const run = await openSession("aie_wren", "EMAIL");
    const res = await callTool(run, "briefing", { kind: "topic", topic: "emerging managers raising first funds" });
    expect(res.body).toMatchObject({ ok: true, status: "already_running" });
    expect(await allRows()).toHaveLength(1);
  });
  it(`at most ${BRIEFINGS_PER_DAY} a partner a day`, async () => {
    for (let i = 0; i < BRIEFINGS_PER_DAY; i += 1) {
      const { id } = await startWeekly();
      await env.WP_OS_DB.prepare("UPDATE briefing_request SET status = 'FAILED', fail_reason = 'x' WHERE id = ?1").bind(id).run();
      // a failed one does not use the day up, so make these READY
      await env.WP_OS_DB.prepare("UPDATE briefing_request SET status = 'READY', fail_reason = NULL, headline = 'h', body_md = 'b' WHERE id = ?1").bind(id).run();
    }
    const run = await openSession("aie_wren", "EMAIL");
    const res = await callTool(run, "briefing", { kind: "weekly" });
    expect(res.body).toMatchObject({ ok: false, status: "refused", code: "DAILY_LIMIT" });
  });
  it("the store down means 'nothing was started', never 'started'", async () => {
    const broken = { ...env, WP_OS_DB: { prepare: () => { throw new Error("db down"); } } } as unknown as Env;
    const out = await startBriefing(broken, "aie_wren", { kind: "weekly" });
    expect(out).toMatchObject({ ok: false });
    expect((out as { status: string }).status).not.toBe("started");
  });
});

describe("what the chief is told", () => {
  const prompt = readFileSync("scripts/duties/partner-session-prompt.md", "utf8");
  it("the prompt says when to call briefing, to end the turn and never write it, and keeps Boss OS out of partner-facing text", () => {
    expect(prompt).toMatch(/call `briefing` once/);
    expect(prompt).toMatch(/never write the briefing yourself/);
    expect(prompt).toMatch(/never schedule one/i);
    expect(prompt).toMatch(/Wren: the fund and the market; Walker: marketing, brand, culture and sponsors/);
    expect(prompt).not.toMatch(/Boss OS/i);
  });
});

describe("the pipeline's own door", () => {
  it("is not a tool the chief's model can name", () => {
    expect(CHIEF_MCP_TOOLS).toContain("briefing");
    expect(CHIEF_MCP_TOOLS).not.toContain("briefing_pipeline");
    expect(readFileSync("scripts/chiefs/workspace-mcp.mjs", "utf8")).not.toContain('"briefing_pipeline"');
  });
  it("params is the code-built research task from topic, window and sources: no brain or LP text can be in it", async () => {
    const run = await openSession("aie_wren", "EMAIL");
    const started = await callTool(run, "briefing", { kind: "topic", topic: "how emerging managers are raising first funds right now" });
    const res = await callTool(run, "briefing_pipeline", { op: "params", id: started.body.id });
    expect(res.status).toBe(200);
    expect(res.body.task).toContain("how emerging managers are raising first funds right now");
    expect(res.body.lens).toBe("wren");
    expect(JSON.stringify(res.body)).not.toMatch(/Quillfeather|brain|Settled decisions/i);
  });
  it("context serves the community brain scrubbed, asks for no other brain, and fails by name without it", async () => {
    const asked: string[] = [];
    const body = ["## Company", "- **What we sell:** Rooms, small dinners where founders and operators meet each other and leave with real introductions they can use.", "- **Raise:** a $40M target [private] from three families.", "## Priorities", "- Fill the January Learning Club with founders who are building with AI and want honest feedback from their peers.", "- Keep every Room small enough that each guest speaks with every other guest before the night ends.", "## Voice", "- Warm, plain and specific; never hype, never a promise that cannot be kept.", "## Settled decisions", "- QUIET-LINE"].join("\n");
    const e = env as unknown as { WP_OS_BOSS_BRAINS?: unknown }; const before = e.WP_OS_BOSS_BRAINS;
    try {
      e.WP_OS_BOSS_BRAINS = { brain: async (s: string) => { asked.push(s); return { slug: s, body_md: body, updated_at: null }; } };
      const { run, id } = await startWeekly("aie_wren");
      const res = await callTool(run, "briefing_pipeline", { op: "context", id });
      expect(res.status).toBe(200);
      expect(res.body.context).toContain("small dinners");
      expect(res.body.context).not.toMatch(/40M|private|QUIET-LINE/);
      expect(asked).toEqual(["west-peek"]);
      e.WP_OS_BOSS_BRAINS = { brain: async () => null };
      expect((await callTool(run, "briefing_pipeline", { op: "context", id })).body.code).toBe("FACTS_UNREADABLE");
    } finally { e.WP_OS_BOSS_BRAINS = before; }
  });
  it("params hands the writer the partner's own last READY briefing of the same kind, never the other partner's, and the deadline", async () => {
    const { run: wrenRun, id: first } = await startWeekly("aie_wren");
    await deliver(wrenRun, first, { headline: "OWNER-LAST-ISSUE-HEADLINE" });
    const { run: walkerRun, id: theirs } = await startWeekly("aie_walker");
    await deliver(walkerRun, theirs, { headline: "OTHER-PARTNER-HEADLINE" });
    const next = await callTool(await openSession("aie_wren", "EMAIL"), "briefing", { kind: "weekly" });
    const run = await openSession("aie_wren", "EMAIL");
    const res = await callTool(run, "briefing_pipeline", { op: "params", id: next.body.id });
    expect(res.body.last_issue).toContain("OWNER-LAST-ISSUE-HEADLINE");
    expect(res.body.last_issue).not.toContain("OTHER-PARTNER-HEADLINE");
    expect(Date.parse(res.body.deadline_at)).toBeGreaterThan(Date.now());
    expect(res.body.task).not.toContain("OWNER-LAST-ISSUE-HEADLINE");
  });
  it("another chief cannot touch this chief's row", async () => {
    const { id } = await startWeekly("aie_wren");
    const run = await openSession("aie_walker", "EMAIL");
    const res = await callTool(run, "briefing_pipeline", { op: "fail", id, reason: "x" });
    expect(res.body).toMatchObject({ ok: false, code: "UNKNOWN_BRIEFING" });
    expect((await allRows())[0]!.status).toBe("RESEARCHING");
  });
});

describe("delivering", () => {
  it("stores the text with the internal footer, emails ONE short note with ONE link to the private page, and marks READY", async () => {
    const { run, id } = await startWeekly();
    const res = await deliver(run, id, { faults: [{ q: 3, fault: "One figure has only one source." }], repairs: 3 });
    expect(res.body).toMatchObject({ ok: true, emailed: true });
    const [row] = await allRows();
    expect(row).toMatchObject({ status: "READY", repairs: 3 });
    expect(row!.body_md).toContain(INTERNAL_FOOTER);
    expect(row!.body_md).toMatch(/^\S[\s\S]*One figure has only one source/);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe(owner.email);
    expect(mails[0]!.text).toContain(`https://os.joinwestpeek.com/#/briefing/${id}`);
    expect(mails[0]!.text.split(/\s+/).length).toBeLessThan(160);
    expect(mails[0]!.text).not.toContain("Boss OS");
    expect(row!.notified_at).not.toBeNull();
  });
  it("barred or offer language is refused and never stored, whatever the grader said", async () => {
    const { run, id } = await startWeekly();
    for (const body of [GOOD_BODY + "\nThe full moon favours founders.", GOOD_BODY + "\nWe are now raising Fund I with a 2% management fee."]) {
      const res = await deliver(run, id, { body_md: body });
      expect(res.status).toBe(409);
      expect(["BARRED_TOPIC", "OFFER_LANGUAGE"]).toContain(res.body.code);
    }
    expect((await allRows())[0]).toMatchObject({ status: "RESEARCHING", body_md: null });
    expect(mails).toHaveLength(0);
  });
  it("an empty briefing is not delivered", async () => {
    const { run, id } = await startWeekly();
    expect((await deliver(run, id, { body_md: "tiny" })).body.code).toBe("EMPTY_BRIEFING");
  });
  it("mail down: the briefing is still READY and on the page, the notice is retried by the sweep", async () => {
    const { run, id } = await startWeekly();
    mailDown = true;
    const res = await deliver(run, id);
    expect(res.body).toMatchObject({ ok: true, emailed: false });
    expect((await allRows())[0]).toMatchObject({ status: "READY", notified_at: null });
    mailDown = false;
    expect(await sweepBriefings(env, new Date())).toMatchObject({ resent: 1 });
    expect(mails).toHaveLength(1);
    expect((await allRows())[0]!.notified_at).not.toBeNull();
  });
  it("a closed briefing cannot be delivered or failed again", async () => {
    const { run, id } = await startWeekly();
    await deliver(run, id);
    expect((await deliver(run, id)).body.code).toBe("BRIEFING_CLOSED");
    expect((await callTool(run, "briefing_pipeline", { op: "fail", id, reason: "late" })).body.code).toBe("BRIEFING_CLOSED");
  });
});

describe("failing by name", () => {
  it("a named failure from the Mac marks FAILED and emails the partner what stopped, with nothing delivered", async () => {
    const { run, id } = await startWeekly();
    const res = await callTool(run, "briefing_pipeline", { op: "fail", id, reason: "the research step returned nothing usable" });
    expect(res.body.ok).toBe(true);
    expect((await allRows())[0]).toMatchObject({ status: "FAILED", fail_reason: "the research step returned nothing usable", body_md: null });
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain("the research step returned nothing usable");
  });
  it("the sweep closes a request past its deadline by name and emails once; a fresh one is left alone", async () => {
    const { id } = await startWeekly();
    const fresh = await sweepBriefings(env, new Date());
    expect(fresh.failed).toBe(0);
    const late = new Date(Date.now() + (BRIEFING_DEADLINE_MINUTES + 1) * 60_000);
    expect((await sweepBriefings(env, late)).failed).toBe(1);
    expect((await sweepBriefings(env, late)).failed).toBe(0);
    expect((await allRows())[0]).toMatchObject({ id, status: "FAILED" });
    expect((await allRows())[0]!.fail_reason).toMatch(/did not finish/);
    expect(mails).toHaveLength(1);
  });
  it("a Mac step arriving after the deadline closes it as FAILED, never as delivered", async () => {
    const { run, id } = await startWeekly();
    await env.WP_OS_DB.prepare("UPDATE briefing_request SET deadline_at = '2020-01-01T00:00:00.000Z' WHERE id = ?1").bind(id).run();
    const res = await deliver(run, id);
    expect(res.body.code).toBe("BRIEFING_CLOSED");
    expect((await allRows())[0]!.status).toBe("FAILED");
  });
});

describe("the private page", () => {
  it("only the partner it belongs to can read it; the other partner and a stranger get nothing", async () => {
    const { run, id } = await startWeekly();
    await deliver(run, id);
    const mine = await getPage(id, owner.email);
    expect(mine.status).toBe(200);
    expect(mine.body.body_md).toContain("What this means for West Peek");
    expect((await getPage(id, scooter.email)).status).toBe(404);
    expect((await getPage("brf_00000000-0000-0000-0000-000000000000", owner.email)).status).toBe(404);
  });
  it("a request still being written shows its status and no body", async () => {
    const { id } = await startWeekly();
    const page = await getPage(id, owner.email);
    expect(page.body).toMatchObject({ status: "RESEARCHING", body_md: null });
  });
  it("text sitting on a row that is not READY is never served", async () => {
    const { id } = await startWeekly();
    await env.WP_OS_DB.prepare("UPDATE briefing_request SET body_md = 'DRAFT TEXT NOT SENT' WHERE id = ?1").bind(id).run();
    const page = await getPage(id, owner.email);
    expect(page.status).toBe(200);
    expect(page.body.body_md).toBeNull();
  });
});

describe("one failed briefing, one failure email", () => {
  const WORDS = "TEST briefing please";
  /** The Mac's side of one run, with the real pipeline door: the briefing starts, fails, and its real ending goes into the report. */
  async function failedTurn(run: { run_id: string; device_id: string; attempt_count: number }, others: Array<Record<string, unknown>> = []) {
    const { body } = await callTool(run, "briefing", { kind: "weekly" });
    expect(body.status).toBe("started");
    const outcomes = await drainBriefings([body.id], () => ({ step: async (op: string, extra: object) => (await callTool(run, "briefing_pipeline", { op, id: body.id, ...extra })).body,
      context: async () => null, signal: new AbortController().signal }) as never);
    const result = settleBriefings({ phase: "SESSION", status: "ok", reply: "Started.", asks: [{ words: WORDS, status: "DONE", briefing: true }, ...others] }, outcomes);
    expect((await reportRun(env, { runId: run.run_id, deviceId: run.device_id, outputText: JSON.stringify(result) })).accepted).toBe(true);
  }
  const cardOf = async (runId: string) => (await env.WP_OS_DB.prepare("SELECT c.id, c.state FROM work_card c JOIN subscription_seat_run r ON r.work_card_id = c.id WHERE r.id = ?1").bind(runId).first<{ id: string; state: string }>())!;
  const runsOf = async (cardId: string) => (await env.WP_OS_DB.prepare("SELECT id, status FROM subscription_seat_run WHERE work_card_id = ?1 ORDER BY created_at, rowid").bind(cardId).all<{ id: string; status: string }>()).results;
  async function emailedCard() {
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED'").run();
    const run = await openSession("aie_wren", "EMAIL");
    const { id } = await cardOf(run.run_id);
    await env.WP_OS_DB.prepare("UPDATE work_card SET owner_type = 'AI' WHERE id = ?1").bind(id).run();
    await env.WP_OS_DB.prepare("UPDATE partner_session SET run_count = 1 WHERE work_card_id = ?1").bind(id).run();
    return { run, id };
  }
  /** Sweep; when a rerun was parked, the Mac takes it and its briefing fails the same way; sweep again. */
  async function sweepThrough(cardId: string, others: Array<Record<string, unknown>> = []) {
    let now = Date.now();
    await sweepOnce(env, new Date(now), {}, { housekeeping: false });
    const next = (await runsOf(cardId)).find((r) => r.status === "QUEUED");
    if (!next) return;
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3, attempt_count = 1 WHERE id = ?1").bind(next.id, device, new Date().toISOString()).run();
    await failedTurn({ run_id: next.id, device_id: device, attempt_count: 1 }, others);
    now += 60 * 60_000;
    await sweepOnce(env, new Date(now), {}, { housekeeping: false });
  }

  it("a lasting cause emails the partner once in total: no automatic rerun, no second 'stuck' email, and the card is stopped, not done", async () => {
    const { run, id } = await emailedCard();
    await failedTurn(run);
    expect(mails).toHaveLength(1);
    await sweepThrough(id);
    expect(mails.map((m) => m.subject)).toEqual(["Wren: the briefing did not finish"]);
    expect(await runsOf(id)).toHaveLength(1);
    expect((await cardOf(run.run_id)).state).toBe("BLOCKED");
    expect(await allRows()).toHaveLength(1);
  });

  it("another ask that was not done is still answered: the failure is not rerun, and the stop is emailed", async () => {
    const { run, id } = await emailedCard();
    const other = [{ words: "Renew the parking pass", status: "NOT_DONE", why: "the parking site is not on my list" }];
    await failedTurn(run, other);
    await sweepThrough(id, other);
    expect(mails.filter((m) => m.subject === "Wren: the briefing did not finish")).toHaveLength(1);
    expect(mails).toHaveLength(2);
    expect(mails[1]!.text).toContain("Renew the parking pass");
  });

  it("mail down: the failure email never went, so he was told nothing and the one retry still runs", async () => {
    const { run, id } = await emailedCard();
    mailDown = true;
    await failedTurn(run);
    mailDown = false;
    await sweepOnce(env, new Date(), {}, { housekeeping: false });
    expect(mails).toHaveLength(0);
    expect(await runsOf(id)).toHaveLength(2);
  });
});
