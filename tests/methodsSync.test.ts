/**
 * The shared methods copied in from seq-bin's methods/ library (scripts/skills/methods-sync.mjs) still match the
 * library and this repo's add-on (skills/addons/). A hand edit to a copied skill, an add-on changed without
 * `--update`, a copied method nobody listed, or nothing copied at all (Rule 0) fails here.
 * Offline: --check reads only this repo; --self-test builds its own fixtures.
 */
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const run = (flag: string) =>
  spawnSync(process.execPath, ["scripts/skills/methods-sync.mjs", flag], { encoding: "utf8", env: { ...process.env, METHODS_SOURCE: "" } });

describe("shared methods copied from seq-bin", () => {
  it("every copied method matches the library and the add-on", () => {
    const r = run("--check");
    expect(r.stdout + r.stderr).toMatch(/methods-sync --check: [1-9]\d* copied method\(s\), \d+ waiting, 0 problem\(s\)\./);
    expect(r.status).toBe(0);
  });

  it("the check catches what it exists to catch (self-test)", () => {
    const r = run("--self-test");
    expect(r.stdout).toMatch(/methods-sync --self-test: (\d+)\/\1 ok/);
    expect(r.status).toBe(0);
  });
});
