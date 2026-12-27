import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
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

  it("judges by the real day, whatever day the environment claims", () => {
    const gate = (env: Record<string, string>) => spawnSync(process.execPath, ["scripts/validate/every-chief-has-every-capability.mjs"], { env: { ...process.env, ...env }, encoding: "utf8" });
    // Far past every due day: a gate that believed this would report what is still owed as overdue.
    const claimed = gate({ FULL_AGENTS_TODAY: "2999-01-01" });
    const real = gate({});
    expect(real.stdout + real.stderr).toContain("OUTPUT ");
    expect({ status: claimed.status, stderr: claimed.stderr }).toEqual({ status: real.status, stderr: real.stderr });
  });
});
