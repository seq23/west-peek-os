import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { claimRun, parkRun, reapSeatRuns, progressRun, reportRun, JOB_SILENCE_MS } from "../src/worker/ai/subscriptionSeats";
import { tellPartner } from "../src/worker/services/chiefWork";
import { appendEvent } from "../src/worker/events";
import { macIsAway, ringForSession } from "../src/worker/services/runnerKick";
import { sweepGithubDoorbell } from "../src/worker/services/githubDoorbell";
import { GITHUB_DEVICE } from "../src/shared/work/agentWake";
import { emailDeveloperStuck } from "../src/worker/services/workSweep";
import { answeredReport, parkSession } from "../src/worker/services/partnerSession";
import { readPartnerSessionReport } from "../src/shared/work/localJobs";
import { PARTNERS } from "../src/shared/registry/partners";
import { chiefToolCall } from "../scripts/duties/partner-session.mjs";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { publicLine, readyLine, runBehindWall } from "../scripts/claimer/runner-env.mjs";

vi.mock("../src/worker/services/workSweep", async (real) => ({
  ...(await real<typeof import("../src/worker/services/workSweep")>()),
  emailDeveloperStuck: vi.fn(async () => true),
}));

/*
 * THE GITHUB LANE FOR THE CHIEFS (26 Dec 2026). When the Mac is closed, a partner's mail to a chief is worked by one
 * run on GitHub: the Worker rings once, one lease per card, what only the Mac may do stays for the Mac, and the public
 * log carries ids and stop codes only.
 */
let t: TestDb;
let github: ReturnType<typeof answer>;
let seq = 0;
const answer = (status: number) => vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status }));
const env = (over: Partial<Env> = {}): Env => makeTestEnv(t.db, { WP_OS_WAKE_DISPATCH_TOKEN: "wake", ...over } as Partial<Env>);
const run = (sql: string, ...binds: unknown[]) => t.db.prepare(sql).bind(...binds).run();
const ago = (seconds: number, from = Date.now()) => new Date(from - seconds * 1000).toISOString();
const column = (id: string, name: string) => t.db.prepare(`SELECT ${name} FROM subscription_seat_run WHERE id = ?`).bind(id).first<string>(name);
const rowsFor = async (cardId: string) => Number(await t.db.prepare("SELECT COUNT(*) AS n FROM subscription_seat_run WHERE work_card_id = ?").bind(cardId).first<number>("n"));
const partner = PARTNERS[0]!;

async function card(): Promise<string> {
  const id = `wc_door_${++seq}`;
  await run(
    `INSERT INTO work_card (id, firm_scope, title, state, owner_type, owner_id, kind, created_by, requested_by_email, created_at, updated_at)
     VALUES (?1, 'west-peek', 'Fixture', 'IN_PROGRESS', 'AI', 'aie_wren', 'PARTNER_SESSION', 'test', ?2, ?3, ?3)`,
    id, partner.email, ago(0),
  );
  return id;
}
/** Queue one session run for a card. */
const queue = (e: Env, cardId: string, job: Record<string, unknown> = {}) =>
  parkRun(e, {
    seat: "claude_code", purpose: "p", prompt: "x", modelAccess: "PUBLIC_MODEL_APPROVED", workCardId: cardId, runKind: "LOCAL_JOB", maxSeconds: 3600,
    jobJson: JSON.stringify({ card_kind: "PARTNER_SESSION", phase: "SESSION", ...job }),
  });
/** The same, then the ring parking itself made is forgotten, so a test can watch the ring on its own. */
const park = async (cardId: string, job: Record<string, unknown> = {}) => {
  const id = await queue(env({ WP_OS_WAKE_DISPATCH_TOKEN: undefined }), cardId, job);
  await run("UPDATE subscription_seat_run SET github_rung_at = NULL, github_ring_error = NULL WHERE id = ?1", id);
  return id;
};
const macSeen = (secondsAgo: number) =>
  run("INSERT OR REPLACE INTO subscription_seat_device (seat, device_id, last_seen_at) VALUES ('claude_code', 'mac-fixture-jobs', ?1)", ago(secondsAgo));
const claim = (lane: "mac" | "github") =>
  claimRun(env(), lane === "mac" ? "mac-fixture-jobs" : GITHUB_DEVICE, ["claude_code"], new Date(), ["LOCAL_JOB"], false, lane);
const rings = () => github.mock.calls.length;

beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await disposeTestDb(t); });
beforeEach(async () => {
  github = answer(204);
  vi.stubGlobal("fetch", github);
  vi.mocked(emailDeveloperStuck).mockClear();
  await run("DELETE FROM subscription_seat_run");
  await run("DELETE FROM subscription_seat_device");
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("is the Mac away", () => {
  it("only a heartbeat that has stopped says so; never seen and unreadable are unknown, not away", async () => {
    expect(await macIsAway(env(), new Date())).toBe(false);
    await macSeen(30);
    expect(await macIsAway(env(), new Date())).toBe(false);
    await macSeen(600);
    expect(await macIsAway(env(), new Date())).toBe(true);
    const broken = { WP_OS_DB: { prepare: () => { throw new Error("D1 is down"); } } } as unknown as Env;
    expect(await macIsAway(broken, new Date())).toBe(false);
  });
  it("a Mac busy with a long job is not away", async () => {
    await macSeen(600);
    const id = await park(await card());
    await run("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = 'mac-fixture-jobs', claimed_at = ?2, progressed_at = ?2 WHERE id = ?1", id, ago(20));
    expect(await macIsAway(env(), new Date())).toBe(false);
  });
});

describe("one lease per card", () => {
  it("GitHub takes a fresh card only when the Mac is away", async () => {
    await macSeen(30);
    const id = await park(await card());
    expect(await claim("github")).toBeNull();
    await macSeen(600);
    expect((await claim("github"))?.id).toBe(id);
  });
  /** The other lane claims between this lane's read and its write: the worst moment there is. */
  const claimsInBetween = (other: "mac" | "github") => {
    const won: unknown[] = [];
    const real = t.db;
    let raced = false;
    const db = {
      prepare: (sql: string) => {
        const statement = real.prepare(sql);
        if (raced || !/SET status = 'CLAIMED'/.test(sql)) return statement;
        raced = true;
        return { bind: (...args: unknown[]) => ({ run: async () => { won.push(await claim(other)); return statement.bind(...args).run(); } }) };
      },
      batch: real.batch.bind(real),
    } as unknown as Env["WP_OS_DB"];
    return { e: env({ WP_OS_DB: db }), won };
  };
  it.each([
    ["mac", "github", "mac-fixture-jobs", GITHUB_DEVICE],
    ["github", "mac", GITHUB_DEVICE, "mac-fixture-jobs"],
  ] as const)("%s takes it while %s is mid-claim: one holder, one attempt", async (first, second, holder, loser) => {
    const id = await park(await card());
    await macSeen(600);
    const race = claimsInBetween(first);
    const late = await claimRun(race.e, loser, ["claude_code"], new Date(), ["LOCAL_JOB"], false, second);
    expect(race.won).toHaveLength(1);
    expect(late).toBeNull();
    expect(await column(id, "claimed_by")).toBe(holder);
    expect(Number(await column(id, "attempt_count"))).toBe(1);
  });
  it("a card with a live run takes no second one, whichever lane holds it", async () => {
    const c = await card();
    await park(c);
    await expect(park(c)).rejects.toThrow(/UNIQUE/);
    await claim("mac");
    await expect(park(c)).rejects.toThrow(/UNIQUE/);
  });
  it("the Mac waking after GitHub took its run over can neither report nor ping it", async () => {
    const id = await park(await card());
    await claim("mac");
    await reapSeatRuns(env(), new Date(Date.now() + JOB_SILENCE_MS + 60_000)); // gone quiet, still inside its own ceiling
    await macSeen(600);
    expect((await claim("github"))?.id).toBe(id);
    expect((await progressRun(env(), { runId: id, deviceId: "mac-fixture-jobs" })).accepted).toBe(false);
    expect((await reportRun(env(), { runId: id, deviceId: "mac-fixture-jobs", outputText: "late" })).accepted).toBe(false);
    expect(await column(id, "status")).toBe("CLAIMED");
    expect(await rowsFor(String(await column(id, "work_card_id")))).toBe(1);
  });
});

describe("the doorbell", () => {
  it("queuing a session while the Mac is away rings the runner there and then", async () => {
    await macSeen(600);
    await queue(env(), await card());
    expect(rings()).toBe(1);
  });
  it("rings once for one card however many ticks arrive, with the wake token", async () => {
    await macSeen(600);
    const id = await park(await card());
    const both = await Promise.all([ringForSession(env(), id), ringForSession(env(), id)]);
    expect([...both].sort()).toEqual(["not now", "rung"]);
    await sweepGithubDoorbell(env());
    expect(rings()).toBe(1);
    expect((github.mock.calls[0]![1]!.headers as Record<string, string>).authorization).toBe("Bearer wake");
    expect(JSON.parse(String(github.mock.calls[0]![1]!.body))).toEqual({ ref: "main" });
  });
  it("does not ring while the Mac is here, then rings after the fallback wait", async () => {
    await macSeen(30);
    const id = await park(await card());
    expect(await ringForSession(env(), id)).toBe("not now");
    expect(await ringForSession(env(), id, new Date(Date.now() + 3600_000))).toBe("rung");
  });
  it("a refused start leaves the card queued, is tried again, and the developer is told", async () => {
    await macSeen(600);
    const id = await park(await card());
    github = answer(403);
    const now = new Date();
    expect(await ringForSession(env(), id, now, github)).toBe("refused 403");
    await sweepGithubDoorbell(env(), now, github);
    expect(rings()).toBe(1);
    expect(vi.mocked(emailDeveloperStuck).mock.calls[0]![2].detail).toContain("refused 403");
    await sweepGithubDoorbell(env(), new Date(now.getTime() + 301_000), github);
    expect(rings()).toBe(2);
    expect(await column(id, "status")).toBe("QUEUED");
  });
  it("no token: nothing is sent and the developer is told", async () => {
    await macSeen(600);
    const id = await park(await card());
    const bare = env({ WP_OS_WAKE_DISPATCH_TOKEN: undefined });
    expect(await ringForSession(bare, id)).toBe("no token");
    await sweepGithubDoorbell(bare);
    expect(rings()).toBe(0);
    expect(vi.mocked(emailDeveloperStuck).mock.calls[0]![2].detail).toContain("no token");
  });
  it("a started run nothing is heard from is a silent lane; one that checked in is not", async () => {
    await macSeen(3600);
    await park(await card());
    const start = new Date();
    expect(await sweepGithubDoorbell(env(), start)).toEqual({ rung: 1, alarmed: 0 });
    const later = new Date(start.getTime() + 21 * 60_000);
    await run("INSERT OR REPLACE INTO subscription_seat_device (seat, device_id, last_seen_at) VALUES ('claude_code', ?1, ?2)", GITHUB_DEVICE, later.toISOString());
    expect((await sweepGithubDoorbell(env(), later)).alarmed).toBe(0);
    await run("DELETE FROM subscription_seat_device WHERE device_id = ?1", GITHUB_DEVICE);
    // Nothing ever checked in, so it is started once more (1 Jan 2027) and the silent lane is still told.
    expect(await sweepGithubDoorbell(env(), later)).toEqual({ rung: 1, alarmed: 1 });
    expect(vi.mocked(emailDeveloperStuck).mock.calls[0]![2].detail).toContain("silent");
    expect(rings()).toBe(2);
  });
});

describe("a run that dies", () => {
  it("goes back to the queue and is rung again", async () => {
    await macSeen(3600);
    const id = await park(await card());
    expect(await ringForSession(env(), id)).toBe("rung");
    await claim("github");
    await reapSeatRuns(env(), new Date(Date.now() + JOB_SILENCE_MS + 60_000)); // gone quiet, still inside its own ceiling
    expect(await column(id, "status")).toBe("QUEUED");
    expect(await ringForSession(env(), id)).toBe("rung");
  });
  it("after sending a partner a note, the next attempt does not send it again", async () => {
    await macSeen(3600);
    const c = await card();
    const id = await park(c);
    await claim("github");
    await appendEvent(env(), {
      eventType: "chief.told_partner", actorType: "ai_employee", actorId: "aie_wren", objectType: "work_card", objectId: c,
      firmScope: "west-peek", payload: { to: partner.email, subject: "Fixture" },
    } as never);
    const note = { to: [partner.email], what: "Fixture note", summary: "One line.", points: ["One point."] };
    expect((await tellPartner(env(), "aie_wren", c, note) as { code?: string }).code).not.toBe("ALREADY_TOLD");
    await run("UPDATE subscription_seat_run SET attempt_count = 2 WHERE id = ?1", id);
    expect(await tellPartner(env(), "aie_wren", c, note)).toMatchObject({ ok: false, code: "ALREADY_TOLD" });
  });
});

describe("what only the Mac may do stays for the Mac", () => {
  it("a Mac-only run is never claimed or rung by GitHub", async () => {
    await macSeen(3600);
    const id = await park(await card(), { mac_only: true });
    await run("UPDATE subscription_seat_run SET created_at = ?1", ago(7200));
    expect(await claim("github")).toBeNull();
    expect(await ringForSession(env(), id)).toBe("not now");
    expect(rings()).toBe(0);
    expect((await claim("mac"))?.id).toBe(id);
  });
  it("a GitHub run refuses landing before asking the Worker, and marks its result", async () => {
    const asked: string[] = [];
    const seat = { lane: "claude_code", saved: 0, needsMac: false };
    const call = chiefToolCall(async (tool: string) => { asked.push(tool); return { ok: true }; }, { card: { id: "wc_1" }, employee: { name: "Wren" } },
      { WP_OS_JOBS_LANE: "github" }, new AbortController().signal, undefined, undefined, seat);
    expect(await call("land_pr", { repo: "x/y", pr: 1 })).toMatchObject({ ok: false, code: "LAND_MAC_ONLY" });
    expect(seat.needsMac).toBe(true);
    expect(asked).toEqual([]);
  });
  it("the Worker keeps the mark and queues what is left for the Mac only", async () => {
    const said = { phase: "SESSION", status: "ok", reply: "x", asks: [{ words: "land it", status: "IN_PROGRESS", why: "waits for the Mac" }], needs_mac: true };
    expect(readPartnerSessionReport(JSON.stringify(said)).report?.needs_mac).toBe(true);
    const c = await card();
    await run(
      `INSERT INTO partner_session (work_card_id, firm_scope, requested_by, request_text, source, report_json, created_at, updated_at)
       VALUES (?1, 'west-peek', ?2, 'Fixture request', 'EMAIL', ?3, ?4, ?4)`,
      c, partner.email, JSON.stringify(said), ago(0),
    );
    const row = (await t.db.prepare("SELECT * FROM partner_session WHERE work_card_id = ?").bind(c).first())!;
    const parked = await parkSession(env(), { id: c, title: "Fixture", firm_scope: "west-peek", owner_id: "aie_wren" }, row as never, "continuing");
    expect(parked).toMatchObject({ parked: true });
    const runId = (parked as { runId: string }).runId;
    expect(JSON.parse((await column(runId, "job_json"))!).mac_only).toBe(true);
    expect(answeredReport({ report_json: JSON.stringify(said), asked_json: "[]" })).not.toContain("needs_mac");
    // The real queueing path asked again while that run is live: it says so and writes no second row.
    expect(await parkSession(env(), { id: c, title: "Fixture", firm_scope: "west-peek", owner_id: "aie_wren" }, { ...row, current_run_id: runId } as never, "again")).toMatchObject({ parked: false, reason: `a session run is already live (${runId})` });
    expect(await rowsFor(c)).toBe(1);
  });
});

describe("the public log", () => {
  it("prints ids, codes and tool names, and nothing a person wrote", () => {
    expect(publicLine("claimed ssr_0a1b")).toBe(true);
    expect(publicLine("reported ssr_0a1b: FAILED SEAT_STOPPED (200)")).toBe(true);
    expect(publicLine("claimed ssr_0a1b: Wren session: email from Jane Doe")).toBe(false);
    expect(publicLine('SyntaxError: Unexpected token in JSON: "Dear Wren, about the Q3 deal"')).toBe(false);
  });
  it("a child's other lines are counted and never shown, on stdout and stderr, and its exit code is kept", async () => {
    const lines: string[] = [];
    const script = "console.log('claimed ssr_1'); console.log('Dear Jane, the deal'); console.error('jane@example.com wrote'); process.exitCode = 3";
    expect(await runBehindWall(process.execPath, ["-e", script], process.env, (l: string) => lines.push(l))).toBe(3);
    expect(lines).toEqual(["claimed ssr_1", "runner-env: 2 other lines withheld from this public log"]);
  });
  it("the dry run is ready only when everything checked answered", () => {
    expect(readyLine({ claude: true, gh: true })).toMatch(/^LANE_READY/);
    expect(readyLine({ claude: true, gh: false })).toBe("LANE_NOT_READY: gh");
    expect(readyLine({})).toMatch(/^LANE_NOT_READY/);
  });
});

describe("the workflow", () => {
  const text = readFileSync(new URL("../.github/workflows/local-jobs-runner.yml", import.meta.url), "utf8");
  const [claimJob, dryRun] = text.slice(text.indexOf("\njobs:")).split("\n  dry_run:\n") as [string, string];
  it("the dry run reads no secret and no environment; the real job is main only", () => {
    expect(dryRun).toContain("runner-env.mjs --ready");
    expect(dryRun).not.toMatch(/secrets\.|environment:/);
    expect(claimJob).toContain("if: github.ref == 'refs/heads/main' && !inputs.dry_run");
    expect(claimJob).toContain("environment: local-jobs");
    expect(text).not.toMatch(/pull_request|\n  push:/);
  });
});
