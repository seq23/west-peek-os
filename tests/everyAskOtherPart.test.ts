import { describe, expect, it } from "vitest";
import { buildProblems, checkedHolds, heldLabel, splitOffItems } from "../src/shared/work/everyAsk";
import { readReview, reviewHoldsOf } from "../scripts/duties/web-property-change.mjs";
import { buildAnswersText } from "../src/worker/services/webPropertyChange";
import { readLocalJobReport } from "../src/shared/work/localJobs";

/*
 * Partner tail, 28 Nov 2026, wc_e1d13d5c: Scooter's Give and Take job spans join-west-peek-main and west-peek-network-os.
 * The site's review said four items were "built in the Network OS half of this same job" and could only rule them
 * `another_job`, so the Worker filed five stray "deferred" site jobs (wc_5a9473ca and siblings), each planned against
 * "join-west-peek-main + west-peek-network-os" and failed. An item another repo of the SAME job builds is in this job.
 */
const ITEM = "join-west-peek-main: Export the gives and the asks at any time; retention deletions (24 and 12 months)";
const CHECK = "export and timed deletions run";
const WHY = "Export and the timed deletions run where the records are kept, in Network OS, the other half of this same job.";
const items = () => [{ item: ITEM, state: "partial" as const, done_when: [{ check: CHECK, met: false }] }];
const PARTS = ["join-west-peek-main", "west-peek-network-os"];

describe("an item another repo of the same job builds is never a new card (28 Nov 2026)", () => {
  it("the reviewer's other_part ruling is held only when it names one of the job's OTHER repos", () => {
    const file = (part: string) => JSON.stringify({ findings: [], holds: [{ item: "Export", check: CHECK, held: true, by: "other_part", why: WHY, part }] });
    const ok = readReview(file("west-peek-network-os"), { otherParts: ["west-peek-network-os"] })!;
    expect(ok.holds[0]).toMatchObject({ held: true, by: "other_part", part: "west-peek-network-os" });
    expect(reviewHoldsOf({ review_holds: ok.holds })[0]!.part).toBe("west-peek-network-os");
    // A repo not in the job, the repo itself, or a single-repo job (no other parts): NOT held, back to the builder.
    expect(readReview(file("some-other-repo"), { otherParts: ["west-peek-network-os"] })!.holds[0]!.held).toBe(false);
    expect(readReview(file("west-peek-network-os"))!.holds[0]!.held).toBe(false);
  });

  it("the real report passes the bar, files NO card, and the preview names the part that builds it", () => {
    const holds = checkedHolds([{ item: ITEM, check: CHECK, held: true, by: "other_part", why: WHY, part: "west-peek-network-os" }], PARTS);
    expect(buildProblems({ items: items(), reviewHolds: holds })).toEqual([]);
    expect(splitOffItems(items(), holds)).toEqual([]);
    const text = buildAnswersText({ items: items(), review_holds: holds, answers: [], notes: "" } as never)!;
    expect(text).toContain(`Built in the west-peek-network-os part of this job: ${ITEM}`);
    expect(text).toContain(WHY);
    expect(text).not.toContain("Its own job");
    expect(text).not.toContain("limit was not stated");
  });

  it("the Worker's report reader keeps the part, so the ruling is not lost between the Mac and the Worker", () => {
    const raw = JSON.stringify({ phase: "BUILD", status: "ok", items: items(), parts: PARTS.map((repo, n) => ({ repo, pr_url: `https://github.com/x/${repo}/pull/${n + 1}`, pr_number: n + 1, branch: "b", check_state: "GREEN" })), review_holds: [{ item: ITEM, check: CHECK, held: true, by: "other_part", why: WHY, part: "west-peek-network-os" }] });
    const { report } = readLocalJobReport(raw);
    const holds = checkedHolds(report!.review_holds, (report!.parts ?? []).map((p) => p.repo));
    expect(holds[0]).toMatchObject({ held: true, by: "other_part", part: "west-peek-network-os" });
    expect(splitOffItems(report!.items, holds)).toEqual([]);
    expect(buildProblems({ items: report!.items, reviewHolds: holds })).toEqual([]);
  });

  it("the Worker refuses other_part naming a repo the report does not carry (a single-repo job included)", () => {
    const bad = checkedHolds([{ item: ITEM, check: CHECK, held: true, by: "other_part", why: WHY, part: "west-peek-network-os" }], []);
    expect(bad[0]!.held).toBe(false);
    expect(buildProblems({ items: items(), reviewHolds: bad })).toHaveLength(1);
    expect(splitOffItems(items(), bad)).toEqual([]);
    expect(heldLabel(bad[0]!)).toBeNull();
  });

  it("another_job still files its own card (unchanged)", () => {
    const holds = [{ item: ITEM, check: CHECK, held: true, by: "another_job", why: WHY }];
    expect(splitOffItems(items(), holds)).toHaveLength(1);
  });
});
