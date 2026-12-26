import { describe, expect, it } from "vitest";
import { PINNED, centralToday, loadList, problems, readRepo, rosterChiefs, selfTest } from "../scripts/validate/every-chief-has-every-capability.mjs";

/*
 * WREN AND WALKER ARE FULL AGENTS (her ask 10 Dec 2026). The one list, src/shared/chiefs/full-agents.json, accounts for
 * every capability of every chief of staff on the roster; CI runs the gate itself (npm run validate:full-agents), and
 * this file holds the same gate for `npm test`.
 */
describe("every chief of staff has every capability", () => {
  it("the roster names Wren and Walker as its chiefs of staff, and the list has no gap", () => {
    const chiefs = rosterChiefs();
    expect([...chiefs].sort()).toEqual(["Walker", "Wren"]);
    expect(problems(loadList(), { today: centralToday(), read: readRepo, chiefs, pinned: PINNED })).toEqual([]);
  });

  it("judges each planted gap right (the validator's own self-test)", () => {
    const { cases, bad } = selfTest();
    expect(cases).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });
});
