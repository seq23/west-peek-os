import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { POV_CARDS, povCardProblems, povCardsForMachines } from "@shared/skills/povCards";
import { SKILL_LIBRARY } from "@shared/skills/library";
import { MACHINE_REGISTRY } from "@shared/registry/machines";

/**
 * The two buyer cards and the two sales methods they back (16 Dec 2026): a brand's partnerships
 * manager deciding whether to pay for a Learning Club room, and an LP reading the fund update.
 */
describe("POV cards", () => {
  it.each(POV_CARDS.map((c) => [c.key, c] as const))("%s has all five parts", (_k, card) => {
    expect(povCardProblems(card.markdown)).toEqual([]);
  });

  it("names a card missing a part, the way seq-bin's pov --check does", () => {
    const whole = POV_CARDS[0]!.markdown;
    expect(povCardProblems(whole.replace(/^10\. .*$/m, ""))).toContain("Top 10 checks needs exactly 10 (has 9)");
    expect(povCardProblems(whole.replace("### Hers (ask first)", "### Hers"))).toContain("no Hers (ask first)");
  });

  it("points every card at a machine that exists", () => {
    const keys = new Set(MACHINE_REGISTRY.map((m) => m.key));
    expect(POV_CARDS.flatMap((c) => c.forMachines.filter((m) => !keys.has(m)))).toEqual([]);
  });

  it("gives Wynn's and Wesley's machines their card", () => {
    expect(povCardsForMachines(["brand_sponsorship_revenue"]).map((c) => c.key)).toEqual(["sponsor_partnerships_manager"]);
    expect(povCardsForMachines(["lp_fundraising"]).map((c) => c.key)).toEqual(["lp_reading_fund_update"]);
  });
});

describe("the sponsor and LP sales methods", () => {
  const skill = (machine: string, key: string) =>
    SKILL_LIBRARY.find((d) => d.machineKey === machine)?.skills.find((s) => s.key === key);

  it("teaches Wynn to name the person who decides before the first pitch", () => {
    const s = skill("brand_sponsorship_revenue", "name_the_person_before_the_pitch");
    expect(s).toBeDefined();
    const text = s!.guidance.join(" ");
    expect(text).toMatch(/live page/);
    expect(text).toMatch(/shared inbox is not a contact/);
    expect(text).toMatch(/Sequoia approves email 1/);
  });

  it("teaches Wesley to map who decides inside an LP", () => {
    const s = skill("lp_fundraising", "map_who_decides");
    expect(s).toBeDefined();
    const text = s!.guidance.join(" ");
    expect(text).toMatch(/who signs, who screens/);
    expect(text).toMatch(/LP_PRIVATE/);
    expect(text).toMatch(/A partner makes every contact/);
  });

  // One scored test set per method, in seq-bin's agent-test format (run with pov-gates.mjs score).
  it.each(["wynn", "wesley"])("keeps a well-formed scored test set for %s", (agent) => {
    const set = JSON.parse(readFileSync(`tests/agent-scores/${agent}.json`, "utf8"));
    expect(set.agent).toBe(agent);
    expect(set.offers.length).toBeGreaterThan(0);
    for (const o of set.offers) expect(o.price).toMatch(/\$\d/);
    const expects = set.cases.map((c: { expect: string }) => c.expect);
    expect(expects).toContain("run");
    expect(expects).toContain("refuse");
    for (const c of set.cases) {
      expect(["run", "refuse"]).toContain(c.expect);
      if (c.expect === "refuse") expect(c.because).toBeTruthy();
    }
  });
});
