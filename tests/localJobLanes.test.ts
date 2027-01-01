import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { PARTNERS } from "../src/shared/registry/partners";
import { claimRun, parkRun } from "../src/worker/ai/subscriptionSeats";
import { GITHUB_FALLBACK_SECONDS, LOCAL_JOB_KINDS, LOCAL_JOB_LANES, MAC_FALLBACK_SECONDS, jobLane, laneCondition, type ClaimLane } from "../src/shared/work/localJobs";

/*
 * WHICH MACHINE RUNS A JOB IS DECIDED BY ITS KIND, NEVER BY A RACE (owner, 14 Dec 2026: "we need to decide what
 * exactly will get a github runner in westpeek OS — it should be more deterministic than just scooter's site
 * changes"). The GitHub runner takes `github` kinds; the Mac takes `mac` kinds, and a `github` kind only once it
 * has waited GITHUB_FALLBACK_SECONDS (GitHub down). A `mac` kind that names `githubAfterSeconds` goes the other way
 * too. A claimer that names no lane is unfiltered.
 */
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
 * A LANDING RUNS BESIDE A CHIEF'S SESSION (31 Dec 2026). The Mac runs one job at a time, so a session waiting for a pull
 * request to merge held the slot that pull request's LAND needed. While it runs a session the Mac asks by `mac-land`.
 */
describe("while the Mac runs a chief's session it can take a LAND and nothing else", () => {
  it("the LAND is claimed beside the session that is still claimed", async () => {
    const session = await park("PARTNER_SESSION");
    expect((await claim("mac-jobs", "mac"))?.id).toBe(session);
    const land = await park("WEB_PROPERTY_CHANGE", 0, "LAND");
    expect((await claim("mac-jobs", "mac-land"))?.id).toBe(land);
    const { results } = await t.db.prepare("SELECT status FROM subscription_seat_run").all<{ status: string }>();
    expect(results.map((r) => r.status)).toEqual(["CLAIMED", "CLAIMED"]);
  });
  it("a second session, a BUILD, a long-waiting PLAN and a question stay queued", async () => {
    await park("PARTNER_SESSION", 600, "SESSION");
    await park("WEB_PROPERTY_CHANGE", 600, "BUILD");
    await park("WEB_PROPERTY_CHANGE", 600, "PLAN");
    await parkRun(env(), { seat: "claude_code", purpose: "p", prompt: "x", modelAccess: "PUBLIC_MODEL_APPROVED" });
    expect(await claimRun(env(), "mac-jobs", ["claude_code"], new Date(), ["LOCAL_JOB", "ANSWER"], false, "mac-land")).toBeNull();
  });
  // Approved by a partner, short, and what it waits behind can hold the Mac for hours (1 Jan 2027).
  it("on the ordinary claim a LAND goes ahead of an older session and an older build", async () => {
    await park("PARTNER_SESSION", 20);
    await park("WEB_PROPERTY_CHANGE", 15, "BUILD");
    const land = await park("WEB_PROPERTY_CHANGE", 0, "LAND");
    expect((await claim("mac-jobs", "mac"))?.id).toBe(land);
  });
  it("the claim route takes the lane by name and refuses one it does not know", async () => {
    const ask = (lane: string) => handleRequest(new Request("https://fixture.example/api/subscription-seats/claim", {
      method: "POST", headers: { "x-wpos-dev-user": PARTNERS[0]!.email, "content-type": "application/json" },
      body: JSON.stringify({ device_id: "mac-jobs", seats: ["claude_code"], kinds: ["LOCAL_JOB"], lane }),
    }), env());
    const land = await park("WEB_PROPERTY_CHANGE", 0, "LAND");
    expect((await ask("mac-anything")).status).toBe(400);
    const res = await ask("mac-land");
    expect(res.status).toBe(200);
    expect((await res.json() as { run: { id: string } | null }).run?.id).toBe(land);
  });
});
