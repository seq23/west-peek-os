import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { inertSeveralRebuild, partsToBuild, rebuildBlock } from "../scripts/duties/web-property-change.mjs";

/**
 * A REBUILD OVER SEVERAL REPOS BUILDS (1 Dec 2026, wc_e1d13d5c). Scooter sent thirteen changes after the preview of a
 * job over join-west-peek-main and west-peek-network-os. Both PRs were GREEN; the several-repo BUILD re-observed a
 * GREEN repo and never built it, so the CHANGES rebuild reported ok in 20 seconds having built nothing, and the old
 * preview was about to go to him as his changes. The one-repo path always builds a rebuild and fails one with no commit.
 */
const GREEN = (repo: string) => ({ repo, pr: { url: `https://github.com/seq23/${repo}/pull/1`, check_state: "GREEN" } });
const PARTS = [GREEN("join-west-peek-main"), GREEN("west-peek-network-os")];
const CHANGES = { phase: "BUILD", rebuild: { intent: "CHANGES", changes: "12. Podcast page order: most recent episode at the top." } };

describe("which repos a several-repo BUILD builds", () => {
  it("a rebuild after the preview builds every repo, GREEN or not", () => {
    expect(partsToBuild(CHANGES, PARTS).map((p: { repo: string }) => p.repo)).toEqual(["join-west-peek-main", "west-peek-network-os"]);
    expect(partsToBuild({ phase: "BUILD", rebuild: { intent: "PREVIEW" } }, PARTS)).toHaveLength(2);
  });

  it("a first build still only re-observes a repo already GREEN", () => {
    const parts = [GREEN("join-west-peek-main"), { repo: "west-peek-network-os", pr: null }];
    expect(partsToBuild({ phase: "BUILD", rebuild: null }, parts).map((p: { repo: string }) => p.repo)).toEqual(["west-peek-network-os"]);
  });
});

describe("a CHANGES rebuild that moved nothing fails", () => {
  it("no repo's head moved: inert", () => {
    expect(inertSeveralRebuild(CHANGES, [{ before: "aaa", after: "aaa" }, { before: "bbb", after: "bbb" }])).toBe(true);
  });
  it("one repo moved: built (his changes may belong to one site only)", () => {
    expect(inertSeveralRebuild(CHANGES, [{ before: "aaa", after: "ccc" }, { before: "bbb", after: "bbb" }])).toBe(false);
  });
  it("no repo built at all is not read as inert here, and a non-CHANGES build is never inert", () => {
    expect(inertSeveralRebuild(CHANGES, [])).toBe(false);
    expect(inertSeveralRebuild({ phase: "BUILD", rebuild: null }, [{ before: "aaa", after: "aaa" }])).toBe(false);
  });

  it("the several-repo BUILD uses both, and fails before it reports ok", () => {
    const src = readFileSync(new URL("../scripts/duties/web-property-change.mjs", import.meta.url), "utf8");
    const several = src.slice(src.indexOf("async function runSeveral("), src.indexOf("// LAND. The recorded gate passed in run()"));
    expect(several).toMatch(/partsToBuild\(job, parts\)/);
    const inert = several.indexOf("inertSeveralRebuild(job, heads)");
    expect(inert).toBeGreaterThan(0);
    expect(inert, "checked before the ok report").toBeLessThan(several.indexOf('status: "ok",\n      pr_url: reports'));
  });
});

describe("each repo's turn is told the job spans several repos", () => {
  it("a repo none of his words concern may commit nothing; the run fails only when no repo does", () => {
    const text = rebuildBlock({ ...CHANGES, target_repo: "west-peek-network-os", rebuild_repos: ["join-west-peek-main", "west-peek-network-os"] }).join("\n");
    expect(text).toContain("12. Podcast page order");
    expect(text).toMatch(/no repo gets a new commit FAILS/);
    expect(rebuildBlock({ ...CHANGES, target_repo: "join-west-peek-main" }).join("\n")).toMatch(/a run that ends with no new commit FAILS/);
  });
});
