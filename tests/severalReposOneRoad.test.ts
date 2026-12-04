import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { joinedFields, joinPartReport, partJobFor, partOf, severalChanged, isSeveral } from "../scripts/duties/web-property-change.mjs";

/**
 * ONE BUILD FOR 1..N REPOS (#638, 4 Dec 2026, wc_e1d13d5c). Scooter's thirteen changes were built in both repos and
 * reported ok twice; the several-repo report carried no `changed`, so the Worker read each as "BUILD moved nothing"
 * and spent the job's attempts. Each repo now runs the one-repo road as a part; these pin the joining.
 */
const PARTS = [
  { repo: "join-west-peek-main", property_host: "joinwestpeek.com", sites: ["sites/community"], pages_hosts: ["west-peek-community.pages.dev"], ask: "the community site", github_repo: "seq23/join-west-peek-main", pr: { url: "u1", number: 46, check_state: "GREEN" } },
  { repo: "west-peek-network-os", property_host: "network.joinwestpeek.com", sites: ["."], ask: "Network OS", pr: null },
];
const JOB = { phase: "BUILD", request: "Hey Porter!", parts: PARTS, target_repo: "join-west-peek-main + west-peek-network-os", rebuild: { intent: "CHANGES", changes: "12." }, card: { id: "wc_e1d13d5c" } };

describe("a part is a one-repo job", () => {
  it("cuts the job to one repo: its host, sites, PR and the other repos named", () => {
    const j = partJobFor(JOB, PARTS[0], PARTS);
    expect(isSeveral(j), "a part never re-enters the several-repo road").toBe(false);
    expect(j.parts).toBeUndefined();
    expect(j).toMatchObject({ target_repo: "join-west-peek-main", property_host: "joinwestpeek.com", sites: ["sites/community"], pages_hosts: ["west-peek-community.pages.dev"], github_repo: "seq23/join-west-peek-main", pr: { number: 46 }, new_repo: false, rebuild: JOB.rebuild });
    expect(j.request).toBe("Hey Porter!\n\n(join-west-peek-main's part: the community site)");
    expect(j.rebuild_repos).toEqual(["join-west-peek-main", "west-peek-network-os"]);
    expect(partOf(j)).toEqual({ repo: "join-west-peek-main", others: ["west-peek-network-os"] });
    expect(partJobFor(JOB, PARTS[1], PARTS)).toMatchObject({ pr: null, pages_hosts: [] });
  });
  it("a one-repo job is no part", () => {
    expect(partOf({ phase: "BUILD", target_repo: "x" })).toBeNull();
    expect(partOf({ part: { repo: "" } })).toBeNull();
  });
});

describe("the several-repo report says whether anything moved", () => {
  it("any repo's head moved → changed; none, or an unreadable head, → not", () => {
    expect(severalChanged([{ before: "a", after: "a" }, { before: "b", after: "c" }])).toBe(true);
    expect(severalChanged([{ before: "a", after: "a" }, { before: "b", after: "b" }])).toBe(false);
    expect(severalChanged([{ before: null, after: "c" }, { before: "b", after: null }])).toBe(false);
    expect(severalChanged([])).toBe(false);
  });
  it("the BUILD report carries it whenever a repo was built", () => {
    const src = readFileSync(new URL("../scripts/duties/web-property-change.mjs", import.meta.url), "utf8");
    const several = src.slice(src.indexOf("async function runSeveral("), src.indexOf("// LAND. The recorded gate passed in run()"));
    expect(several).toMatch(/\.\.\.\(anyRebuilt \? \{ changed: severalChanged\(heads\) \} : \{\}\)/);
    const single = src.slice(src.indexOf("export async function run(job, ctx)"), src.indexOf("async function runSeveral("));
    expect(single, "the part's report gives the head it started from").toMatch(/head_before: headBefore \?\? undefined/);
    expect(single, "a part whose repo his words never touched is not failed alone").toMatch(/if \(!part && inertRebuild\(job, headBefore, headAfter\)\)/);
  });
});

describe("the parts' reports are joined, each item named by its repo", () => {
  it("items and holds get the repo prefix; lists are joined; carried jobs once", () => {
    const joined = { items: [], answers: [], review_holds: [], missing_materials: [], filled_materials: [], visible_placeholders: [], carried_jobs: [], missing_secrets: [], runs: [], deliverables: [] };
    joinPartReport(joined, "join-west-peek-main", { items: [{ item: "12. order", state: "done", done_when: [] }], review_holds: [{ item: "3. count", check: "live", held: true, by: "landing", why: "w" }], answers: [{ q: 1 }], carried_jobs: ["wc_a"], visible_placeholders: ["TBD"] });
    joinPartReport(joined, "west-peek-network-os", { items: [{ item: "3. count", state: "done", done_when: [] }], carried_jobs: ["wc_a", "wc_b"], missing_secrets: [{ name: "K" }] });
    const f = joinedFields(joined);
    expect(f.items.map((i: { item: string }) => i.item)).toEqual(["join-west-peek-main: 12. order", "west-peek-network-os: 3. count"]);
    expect(f.review_holds[0].item).toBe("join-west-peek-main: 3. count");
    expect(f.answers).toEqual([{ q: 1 }]);
    expect(f.carried_jobs).toEqual(["wc_a", "wc_b"]);
    expect(f.missing_secrets).toEqual([{ name: "K" }]);
    expect(f.visible_placeholders).toEqual(["TBD"]);
    expect(f.runs).toBeUndefined();
  });
});
