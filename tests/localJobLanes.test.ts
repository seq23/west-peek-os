import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { claimRun, parkRun } from "../src/worker/ai/subscriptionSeats";
import { GITHUB_FALLBACK_SECONDS, LOCAL_JOB_KINDS, LOCAL_JOB_LANES, laneCondition } from "../src/shared/work/localJobs";

/*
 * WHICH MACHINE RUNS A JOB IS DECIDED BY ITS KIND, NEVER BY A RACE (owner, 14 Dec 2026: "we need to decide what
 * exactly will get a github runner in westpeek OS — it should be more deterministic than just scooter's site
 * changes"). The GitHub runner takes only `github` kinds; the Mac takes `mac` kinds, and a `github` kind only once it
 * has waited GITHUB_FALLBACK_SECONDS (GitHub down). A claimer that names no lane is unfiltered.
 */
let t: TestDb;
const env = (): Env => makeTestEnv(t.db, {});
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await disposeTestDb(t); });
beforeEach(async () => { await t.db.prepare("DELETE FROM subscription_seat_run").run(); });

const park = async (kind: string, minutesAgo = 0) => {
  const id = await parkRun(env(), { seat: "claude_code", purpose: "p", prompt: "x", modelAccess: "PUBLIC_MODEL_APPROVED", runKind: "LOCAL_JOB", jobJson: JSON.stringify({ card_kind: kind }) });
  if (minutesAgo) await t.db.prepare("UPDATE subscription_seat_run SET created_at = ? WHERE id = ?").bind(new Date(Date.now() - minutesAgo * 60_000).toISOString(), id).run();
  return id;
};
const claim = (device: string, lane: "github" | "mac" | null) => claimRun(env(), device, ["claude_code"], new Date(), ["LOCAL_JOB"], false, lane);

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
    const id = await park("PARTNER_SESSION", GITHUB_FALLBACK_SECONDS / 60 + 1);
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
