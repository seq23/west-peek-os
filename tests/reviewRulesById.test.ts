import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readReview, unmetBlock, unmetChecks } from "../scripts/duties/web-property-change.mjs";
import { buildProblems } from "../src/shared/work/everyAsk";

/*
 * Partner tail, 5 Dec 2026, wc_e1d13d5c: the 22:31 rebuild was finished and green; the review held every post-launch
 * check but wrote the site's item 3 and item 11 in an earlier round's words (item AND check), so the bar refused it.
 * The script now numbers the unmet checks and the review rules by id; the builder's exact text goes onto the ruling.
 */
const result = {
  items: [
    { item: "1. Line above the form", state: "done", done_when: [{ check: "verbatim", met: true }] },
    { item: "3. Homepage Join button reads 'Join the other X community members' from Network OS's real live member count", state: "partial", done_when: [{ check: "Live member count displays on the preview from Network OS GET /api/intake/member-count", met: false }] },
    { item: "11. Give & Take stays closed until live end-to-end TEST run, privacy words approval, and clearing test entries", state: "partial", done_when: [{ check: "Give & Take stays Opening soon", met: true }, { check: "Scooter approves the drafted privacy paragraph before Give & Take opens", met: false }, { check: "Live end-to-end TEST run and clearing Saturday/Sunday test entries", met: false }] },
    { item: "12. Podcast drafts approved", state: "partial", done_when: [{ check: "drafted", met: true }] },
  ],
};
// What the real reviewer wrote: an earlier round's wording, now with the ids the script gave it.
const review = { findings: [], holds: [
  { id: "U1", item: "3. Join button 'Join the other X community members' with the live real count", check: "The preview button shows the real count from Network OS", held: true, by: "other_part", part: "west-peek-network-os", why: "The Network OS preview has no shared key yet." },
  { id: "U2", item: "11. Give & Take open after…", check: "Privacy words approved by him before Give & Take opens", held: true, by: "partner", why: "You approve the words first." },
  { id: "u3", held: true, by: "landing", why: "It runs on the live systems right after the publish." },
  { id: "U4", held: true, by: "partner", why: "You approve the episode lines." },
] };

describe("the review rules on the script's numbered checks, never on retyped text (5 Dec 2026)", () => {
  it("numbers every unmet check, and an item not done whose checks are all met as `state`", () => {
    const u = unmetChecks(result);
    expect(u.map((x) => x.id)).toEqual(["U1", "U2", "U3", "U4"]);
    expect(u[3]).toMatchObject({ item: "12. Podcast drafts approved", check: "state" });
    expect(unmetBlock(u)).toContain("U2 · item: 11. Give & Take stays closed");
    expect(unmetBlock([])).toBe("");
  });

  it("the real refusal: rulings by id carry the builder's exact text and the bar passes", () => {
    const unmet = unmetChecks(result);
    const v = readReview(JSON.stringify(review), { otherParts: ["west-peek-network-os"], unmet })!;
    expect(v.holds.map((h) => [h.item, h.check])).toEqual(unmet.map((u) => [u.item, u.check]));
    expect(buildProblems({ items: result.items as never, reviewHolds: v.holds })).toEqual([]);
    // Without the ids, the same rulings leave the build refused, as on 5 Dec.
    const old = readReview(JSON.stringify({ findings: [], holds: review.holds.filter((h) => h.item).map(({ id: _id, ...h }) => h) }), { otherParts: ["west-peek-network-os"] })!;
    expect(buildProblems({ items: result.items as never, reviewHolds: old.holds }).length).toBeGreaterThan(0);
  });

  it("an id the script never gave is not invented into a ruling; NOT held stays NOT held", () => {
    const unmet = unmetChecks(result);
    const v = readReview(JSON.stringify({ findings: [], holds: [{ id: "U9", held: true, by: "landing", why: "x" }, { id: "U1", held: false, why: "the build can do it" }] }), { unmet })!;
    expect(v.holds).toHaveLength(1);
    expect(v.holds[0]).toMatchObject({ item: unmet[0]!.item, held: false });
    expect(buildProblems({ items: result.items as never, reviewHolds: v.holds }).length).toBeGreaterThan(0);
  });

  it("the reviewer's prompt asks for the id, not retyped text", () => {
    const p = readFileSync("scripts/duties/web-property-change-prompt.md", "utf8");
    expect(p).toContain('"holds": [{ "id": "U1"');
    expect(p).toContain("THE CHECKS TO RULE ON");
  });
});
