import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { parkRun } from "../src/worker/ai/subscriptionSeats";
import { RUNNER_WORKFLOW_URL, kickGithubRunner, runsOnGithub } from "../src/worker/services/runnerKick";

/*
 * A GITHUB JOB STARTS WHEN IT IS QUEUED (owner, 14 Dec 2026: "ok do the start-on-queue fix"). Parking a job whose kind
 * runs on GitHub asks GitHub to start the runner at once, so the card never waits on the five-minute schedule. A failed
 * start never stops the park: the schedule is the backstop.
 */
const job = (kind: string) => JSON.stringify({ card_kind: kind });
const answer = (status: number) => vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status }));

describe("kickGithubRunner", () => {
  it("starts the runner workflow on main for a github kind, with the token", async () => {
    const f = answer(204);
    expect(await kickGithubRunner({ WP_OS_RUNNER_DISPATCH_TOKEN: "t" }, job("WEB_PROPERTY_CHANGE"), f)).toBe("started");
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe(RUNNER_WORKFLOW_URL);
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).authorization).toBe("Bearer t");
    expect(JSON.parse(String(init?.body))).toEqual({ ref: "main" });
  });
  it("sends nothing for a kind that is not on the github lane, or a job it cannot read", async () => {
    const f = answer(204);
    expect(await kickGithubRunner({ WP_OS_RUNNER_DISPATCH_TOKEN: "t" }, job("NOT_A_KIND"), f)).toBe("not a github job");
    expect(await kickGithubRunner({ WP_OS_RUNNER_DISPATCH_TOKEN: "t" }, "{broken", f)).toBe("not a github job");
    expect(await kickGithubRunner({ WP_OS_RUNNER_DISPATCH_TOKEN: "t" }, null, f)).toBe("not a github job");
    expect(f).not.toHaveBeenCalled();
  });
  it("sends nothing without the token", async () => {
    const f = answer(204);
    expect(await kickGithubRunner({}, job("WEB_PROPERTY_CHANGE"), f)).toBe("no token");
    expect(f).not.toHaveBeenCalled();
  });
  it("a refusal or a dead network is reported, never thrown", async () => {
    expect(await kickGithubRunner({ WP_OS_RUNNER_DISPATCH_TOKEN: "t" }, job("WEB_PROPERTY_CHANGE"), answer(403))).toBe("refused 403");
    const dead = vi.fn(async () => { throw new TypeError("fetch failed"); });
    expect(await kickGithubRunner({ WP_OS_RUNNER_DISPATCH_TOKEN: "t" }, job("WEB_PROPERTY_CHANGE"), dead)).toBe("unreachable");
  });
  it("a chief session is Mac first, so queueing one starts no GitHub runner", () => {
    expect(runsOnGithub(job("WEB_PROPERTY_CHANGE"))).toBe(true);
    expect(runsOnGithub(job("PARTNER_SESSION"))).toBe(false);
  });
  it("a BUILD or LAND runs on the Mac, so it never starts the GitHub runner (wc_540eb071)", () => {
    const phased = (phase: string) => JSON.stringify({ card_kind: "WEB_PROPERTY_CHANGE", phase });
    expect(runsOnGithub(phased("PLAN"))).toBe(true);
    expect(runsOnGithub(phased("BUILD"))).toBe(false);
    expect(runsOnGithub(phased("LAND"))).toBe(false);
  });
});

describe("parking a job starts the runner", () => {
  let t: TestDb;
  let f: ReturnType<typeof answer>;
  const env = (token: string | undefined = "t"): Env => makeTestEnv(t.db, { WP_OS_RUNNER_DISPATCH_TOKEN: token } as Partial<Env>);
  beforeAll(async () => { t = await createTestDb(); });
  afterAll(async () => { await disposeTestDb(t); });
  beforeEach(() => { f = answer(204); vi.stubGlobal("fetch", f); });
  afterEach(() => { vi.unstubAllGlobals(); });
  const park = (e: Env, runKind: "LOCAL_JOB" | "ANSWER", kind = "WEB_PROPERTY_CHANGE") =>
    parkRun(e, { seat: "claude_code", purpose: "p", prompt: "x", modelAccess: "PUBLIC_MODEL_APPROVED", runKind, jobJson: runKind === "LOCAL_JOB" ? job(kind) : null });

  it("a github job is queued and the runner is started once", async () => {
    const id = await park(env(), "LOCAL_JOB");
    expect(await t.db.prepare("SELECT status FROM subscription_seat_run WHERE id = ?").bind(id).first("status")).toBe("QUEUED");
    expect(f.mock.calls.filter(([u]) => u === RUNNER_WORKFLOW_URL)).toHaveLength(1);
  });
  it("an answer run starts nothing", async () => {
    await park(env(), "ANSWER");
    expect(f.mock.calls.filter(([u]) => u === RUNNER_WORKFLOW_URL)).toHaveLength(0);
  });
  it("GitHub down: the job is still queued for the schedule", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    const id = await park(env(), "LOCAL_JOB");
    expect(await t.db.prepare("SELECT status FROM subscription_seat_run WHERE id = ?").bind(id).first("status")).toBe("QUEUED");
  });
});
