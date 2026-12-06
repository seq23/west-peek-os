import { describe, expect, it } from "vitest";
import { boundHolds, buildProblems, checkedHolds } from "../src/shared/work/everyAsk";

/*
 * Partner tail, 5 Dec 2026, wc_e1d13d5c: the review held all three post-launch checks of Network OS item 11 but named
 * the item in its own words. Matched on item text, the bar refused the finished build three times and blocked the card.
 */
const BUILT = "west-peek-network-os: 11. Open Give & Take after the end-to-end TEST run on the live systems (review queue, saving, 6-digit code with a real email, export, consent box, 24- and 12-month deletions), th";
const REWORDED = "west-peek-network-os: 11. Give & Take opens only after the live end-to-end TEST run (review queue, saving, 6-digit code, export, consent box, 24-month and 12-month deletions), results sent to him, and";
const CHECKS = ["the 24-month and 12-month deletions proven on the live sheet", "the end-to-end TEST run on the live systems, with results sent to him", "privacy words approved by him before Give & Take opens"];
const items = () => [
  { item: BUILT, state: "partial" as const, done_when: [{ check: "every part of the TEST run he named has a script", met: true }, ...CHECKS.map((check) => ({ check, met: false }))] },
  { item: "join-west-peek-main: 11. Open Give & Take after the end-to-end TEST run and his approval", state: "partial" as const, done_when: [{ check: "Privacy words approved and Give & Take opened", met: false }] },
];
const holds = (item: string) => [
  ...CHECKS.map((check, n) => ({ item, check, held: true, by: n === 2 ? "partner" : "landing", why: "Runs on the live systems after the publish." })),
  { item: "join-west-peek-main: 11. Open Give & Take after the end-to-end TEST run and his approval", check: "Privacy words approved and Give & Take opened", held: true, by: "partner", why: "He approves the words first." },
];
const PARTS = ["join-west-peek-main", "west-peek-network-os"];

describe("a ruling the review worded differently still holds its check (5 Dec 2026)", () => {
  it("the real refusal: reworded item, same checks → refused before, passes once bound", () => {
    const raw = checkedHolds(holds(REWORDED), PARTS);
    expect(buildProblems({ items: items(), reviewHolds: raw })).toHaveLength(1);
    const bound = boundHolds(raw, items());
    expect(bound.slice(0, 3).every((h) => h.item === BUILT)).toBe(true);
    expect(buildProblems({ items: items(), reviewHolds: bound })).toEqual([]);
  });

  it("never passes what nobody ruled: a NOT-held ruling stays not held, and an unknown check binds nowhere", () => {
    const notHeld = boundHolds(holds(REWORDED).map((h, n) => (n === 0 ? { ...h, held: false } : h)), items());
    expect(buildProblems({ items: items(), reviewHolds: notHeld })).toHaveLength(1);
    const stray = boundHolds([{ item: "something else", check: "a check no item carries", held: true, by: "landing", why: "x" }], items());
    expect(stray[0]!.item).toBe("something else");
  });

  it("a check two items in the same part both carry is ambiguous and binds nowhere", () => {
    const twin = [...items(), { item: "west-peek-network-os: 12. Another item", state: "partial" as const, done_when: [{ check: CHECKS[0]!, met: false }] }];
    const b = boundHolds([{ item: REWORDED, check: CHECKS[0]!, held: true, by: "landing", why: "x" }], twin);
    expect(b[0]!.item).toBe(REWORDED);
  });

  it("the 5 Dec evening refusal: item AND check reworded → bound by part + number, then the one unruled check", () => {
    const site = [
      { item: "join-west-peek-main: 3. Homepage Join button reads 'Join the other X community members' from Network OS's real live member count", state: "partial", done_when: [{ check: "joinwestpeek.com reads /api/member-count from Network OS", met: true }, { check: "Live member count displays on the preview from Network OS GET /api/intake/member-count", met: false }] },
      { item: "join-west-peek-main: 4. About tile", state: "done", done_when: [{ check: "About text", met: true }] },
    ];
    const rule = [{ item: "join-west-peek-main: 3. Join button 'Join the other X community members' with the live real count", check: "The preview button shows the real count from Network OS", held: true, by: "other_part", why: "The Network OS key is the other part.", part: "west-peek-network-os" }];
    const raw = checkedHolds(rule, PARTS);
    expect(buildProblems({ items: site, reviewHolds: raw })).toHaveLength(1);
    expect(buildProblems({ items: site, reviewHolds: boundHolds(raw, site) })).toEqual([]);
    // a NOT-held ruling bound the same way still refuses
    expect(buildProblems({ items: site, reviewHolds: boundHolds(raw.map((h) => ({ ...h, held: false })), site) })).toHaveLength(1);
    // two unmet checks with no ruling: ambiguous, the check is not bound
    const two = [{ ...site[0]!, done_when: [...site[0]!.done_when, { check: "a second unmet check", met: false }] }];
    expect(boundHolds(raw, two)[0]!.check).toBe(rule[0]!.check);
    // a number two items share in the same part binds nowhere
    const dup = [...site, { ...site[0]!, item: "join-west-peek-main: 3. Another three" }];
    expect(boundHolds(raw, dup)[0]!.item).toBe(rule[0]!.item);
  });

  it("a ruling that already names its item exactly is left untouched", () => {
    const h = holds(BUILT);
    expect(boundHolds(h, items())).toEqual(h);
  });
});
