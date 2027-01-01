import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { claimRun, parkRun } from "../src/worker/ai/subscriptionSeats";
// @ts-expect-error the claimer is plain JavaScript with no type file
import { withLandingLane as lane } from "../scripts/claimer/local-job-claimer.mjs";
import { CLAIM_LANES, GITHUB_FALLBACK_SECONDS, LOCAL_JOB_KINDS, LOCAL_JOB_LANES, MAC_FALLBACK_SECONDS, jobLane, laneCondition, type ClaimLane } from "../src/shared/work/localJobs";

/*
 * WHICH MACHINE RUNS A JOB IS DECIDED BY ITS KIND, NEVER BY A RACE (owner, 14 Dec 2026: "we need to decide what
 * exactly will get a github runner in westpeek OS — it should be more deterministic than just scooter's site
 * changes"). The GitHub runner takes `github` kinds; the Mac takes `mac` kinds, and a `github` kind only once it
 * has waited GITHUB_FALLBACK_SECONDS (GitHub down). A `mac` kind that names `githubAfterSeconds` goes the other way
 * too. A claimer that names no lane is unfiltered.
 */
type Run = { id: string };
const withLandingLane = lane as <T>(job: Promise<T>, o: { claimLanding: () => Promise<Run | null>; work: (run: Run) => Promise<void>; everyMs: number; log?: (line: string) => void }) => Promise<T>;
let t: TestDb;
const env = (): Env => makeTestEnv(t.db, {});
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await disposeTestDb(t); });
beforeEach(async () => { await t.db.prepare("DELETE FROM subscription_seat_run").run(); });

const park = async (kind: string, minutesAgo = 0, phase: string | undefined = kind === "WEB_PROPERTY_CHANGE" ? "PLAN" : undefined) => {
  const id = await parkRun(env(), { seat: "claude_code", purpose: "p", prompt: "x", modelAccess: "PUBLIC_MODEL_APPROVED", runKind: "LOCAL_JOB", jobJson: JSON.stringify({ card_kind: kind, phase }) });
  if (minutesAgo) await t.db.prepare("UPDATE subscription_seat_run SET created_at = ? WHERE id = ?").bind(new Date(Date.now() - minutesAgo * 60_000).toISOString(), id).run();
  return id;
};
const claim = (device: string, lane: ClaimLane | null) => claimRun(env(), device, ["claude_code"], new Date(), ["LOCAL_JOB"], false, lane);

describe("every job kind names where it runs", () => {
  it("each kind has a lane from the two lanes", () => {
    expect(LOCAL_JOB_KINDS.length).toBeGreaterThan(0);
    for (const k of LOCAL_JOB_KINDS) expect(LOCAL_JOB_LANES, k.kind).toContain(k.runsOn);
  });
  it("no lane, no filter: an older claimer is unchanged", () => {
    expect(laneCondition(null, new Date().toISOString())).toBe("");
  });
});

describe("the claim follows the lane", () => {
  it("the GitHub runner takes a github kind at once", async () => {
    const id = await park("WEB_PROPERTY_CHANGE");
    expect((await claim("gh-runner-jobs", "github"))?.id).toBe(id);
  });
  it("the Mac leaves a fresh github kind for GitHub", async () => {
    await park("WEB_PROPERTY_CHANGE", 5);
    expect(await claim("mac-jobs", "mac")).toBeNull();
  });
  it("the Mac takes a github kind that waited past the fallback", async () => {
    const id = await park("WEB_PROPERTY_CHANGE", GITHUB_FALLBACK_SECONDS / 60 + 1);
    expect((await claim("mac-jobs", "mac"))?.id).toBe(id);
  });
  it("the GitHub runner is never handed a kind that is not a github kind", async () => {
    await park("SOME_MAC_ONLY_KIND", 600);
    expect(await claim("gh-runner-jobs", "github")).toBeNull();
    expect(await claim("mac-jobs", "mac"), "an unknown kind is not a mac kind either").toBeNull();
  });
  it("a claimer with no lane still takes any job", async () => {
    const id = await park("WEB_PROPERTY_CHANGE");
    expect((await claim("mac-old", null))?.id).toBe(id);
  });
});

/*
 * A CHIEF'S SESSION RUNS ON THE MAC, WITH GITHUB AS THE FALLBACK (owner, 25 Dec 2026: "simone and noelle should also
 * work on maca nd github with failover", and Wren and Walker with them). The chief's helpers run inside the session, so
 * they go where it goes. GitHub takes it only once the Mac has left it waiting MAC_FALLBACK_SECONDS.
 */
describe("a chief session is Mac first, GitHub as the fallback", () => {
  it("the Mac takes a fresh session at once", async () => {
    const id = await park("PARTNER_SESSION");
    expect((await claim("mac-jobs", "mac"))?.id).toBe(id);
  });
  it("GitHub leaves a session for the Mac until the fallback time", async () => {
    await park("PARTNER_SESSION", MAC_FALLBACK_SECONDS / 60 - 1);
    expect(await claim("gh-runner-jobs", "github")).toBeNull();
  });
  it("GitHub takes a session the Mac left waiting past the fallback", async () => {
    const id = await park("PARTNER_SESSION", MAC_FALLBACK_SECONDS / 60 + 1);
    expect((await claim("gh-runner-jobs", "github"))?.id).toBe(id);
  });
});

/*
 * A PHASE THAT WRITES TO A REPO RUNS WHERE A KEY CAN WRITE (15 Dec 2026, wc_540eb071). The GitHub runner's keys read
 * every repo and push to none: Scooter's Top Voted build was built and proven on GitHub, then refused at `git push`
 * (403) three times and blocked on him as "tried and could not finish". BUILD (push, open the PR) and LAND (merge)
 * go to the Mac at once, with no 30-minute fallback wait; PLAN only reads and stays on GitHub.
 */
describe("a phase that pushes runs on the Mac", () => {
  it("the web property change's BUILD and LAND are mac, PLAN is github", () => {
    expect(jobLane("WEB_PROPERTY_CHANGE", "PLAN")).toBe("github");
    expect(jobLane("WEB_PROPERTY_CHANGE", "BUILD")).toBe("mac");
    expect(jobLane("WEB_PROPERTY_CHANGE", "LAND")).toBe("mac");
    expect(jobLane("WEB_PROPERTY_CHANGE", null), "no phase: the kind's lane").toBe("github");
    expect(jobLane("NOT_A_KIND", "BUILD")).toBeNull();
  });
  it("the GitHub runner never claims a BUILD or a LAND", async () => {
    await park("WEB_PROPERTY_CHANGE", 0, "BUILD");
    await park("WEB_PROPERTY_CHANGE", 600, "LAND");
    expect(await claim("gh-runner-jobs", "github")).toBeNull();
  });
  it("the Mac claims a fresh BUILD at once, with no fallback wait", async () => {
    const id = await park("WEB_PROPERTY_CHANGE", 0, "BUILD");
    expect((await claim("mac-jobs", "mac"))?.id).toBe(id);
  });
  it("a job with no phase follows its kind's lane", async () => {
    const id = await park("WEB_PROPERTY_CHANGE", 0, undefined);
    expect(await claim("mac-jobs", "mac")).toBeNull();
    expect((await claim("gh-runner-jobs", "github"))?.id).toBe(id);
  });
});

/*
 * AN APPROVED PUBLISH NEVER WAITS BEHIND A SESSION (1 Jan 2027). A landing sat queued while the Mac's one slot was held by
 * a chief's session that was only asking whether it had landed.
 */
describe("a landing has its own lane on the Mac", () => {
  it("asked for while another job runs, it is the landing that is given, and never anything else", async () => {
    await park("PARTNER_SESSION", 20);
    await park("WEB_PROPERTY_CHANGE", 15, "BUILD");
    expect(await claim("mac-jobs", "mac_landing"), "no landing is queued").toBeNull();
    const landing = await park("WEB_PROPERTY_CHANGE", 0, "LAND");
    expect((await claim("mac-jobs", "mac_landing"))?.id).toBe(landing);
    expect(await claim("mac-jobs", "mac_landing")).toBeNull();
  });
  it("on the ordinary claim it goes ahead of an older session and an older build", async () => {
    await park("PARTNER_SESSION", 20);
    await park("WEB_PROPERTY_CHANGE", 15, "BUILD");
    const landing = await park("WEB_PROPERTY_CHANGE", 0, "LAND");
    expect((await claim("mac-jobs", "mac"))?.id).toBe(landing);
  });
  it("the claim route takes the word the claimer sends, and refuses one it does not know", () => {
    expect([...CLAIM_LANES]).toEqual(["github", "mac", "mac_landing"]);
    expect(laneCondition("mac_landing", new Date().toISOString())).toContain("'WEB_PROPERTY_CHANGE:LAND'");
  });
  it("the claimer runs a landing beside the job that is running, and ends only when both have", async () => {
    const order: string[] = [];
    let endSession = () => {};
    const session = new Promise<void>((r) => { endSession = r; }).then(() => { order.push("session ended"); });
    const queue = [{ id: "landing" }];
    await withLandingLane(session, {
      everyMs: 5,
      claimLanding: async () => queue.shift() ?? null,
      work: async (run) => { order.push(`${run.id} started`); endSession(); await new Promise((r) => setTimeout(r, 20)); order.push(`${run.id} ended`); },
    });
    expect(order).toEqual(["landing started", "session ended", "landing ended"]);
  });
  it("a claim that fails is said and asked again; the running job is not disturbed", async () => {
    const said: string[] = [];
    let asked = 0;
    let end = () => {};
    const job = new Promise<string>((r) => { end = () => r("its own result"); });
    const out = await withLandingLane(job, { everyMs: 5, log: (l) => said.push(l), work: async () => {}, claimLanding: async () => { asked += 1; if (asked === 1) throw new Error("offline"); end(); return null; } });
    expect(out).toBe("its own result");
    expect(asked).toBe(2);
    expect(said).toEqual(["landing lane: offline"]);
  });
});
