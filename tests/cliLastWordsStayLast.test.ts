import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cliResult, codexSpentUsage } from "../scripts/duties/web-property-change.mjs";

/**
 * THE CLI'S OWN LAST WORDS STAY LAST (4 Dec 2026, wc_e1d13d5c). Codex echoed the ~89 KB prompt, ended with
 * "ERROR: You've hit your usage limit … try again at Dec 10th", and the spawner appended a ~5 KB line of withheld
 * vault names after it. The detector reads the head and the last 2,000 characters, so it saw only names: the spent
 * Codex read as "BUILD … wrote no result file" and the row never went on to the next lane.
 */
const NAMES = Array.from({ length: 260 }, (_, i) => `WEST_PEEK_SOME_LONG_VAULT_NAME_NUMBER_${i}_KEY`);
const ECHO = `OpenAI Codex v0.173.0\n--------\nuser\n# Porter\n${"x".repeat(90_000)}\n`;
const SPENT = "ERROR: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 10th, 2026 2:15 AM.";

describe("a spent CLI is read as spent, however many names were withheld", () => {
  it("the CLI's stderr is returned untouched; the withheld names travel apart", () => {
    const r = cliResult(1, "", `${ECHO}${SPENT}\n`, NAMES);
    expect(r.err.endsWith(`${SPENT}\n`)).toBe(true);
    expect(r.err).not.toContain("withheld from the model's environment");
    expect(r.withheld).toContain(NAMES[259]);
    expect(codexSpentUsage(r)).toContain("hit your usage limit");
  });

  it("the old shape (names appended after the CLI's words) is the one the detector cannot read", () => {
    const old = { out: "", err: `${ECHO}${SPENT}\n${r0().withheld}` };
    expect(old.err.length - old.err.lastIndexOf(SPENT)).toBeGreaterThan(2000);
    expect(codexSpentUsage(old)).toBeNull();
  });

  it("neither spawner appends anything to the CLI's stderr", () => {
    const src = readFileSync(new URL("../scripts/duties/web-property-change.mjs", import.meta.url), "utf8");
    for (const fn of ["async function spawnCodex(", "function spawnClaude("]) {
      const at = src.indexOf(fn);
      expect(at, fn).toBeGreaterThan(0);
      const body = src.slice(at, src.indexOf("\n}\n", at));
      expect(body, fn).not.toMatch(/err:\s*`\$\{err\}[^`]*strippedNote/);
      // Two ends of a child (error, close); spawnClaude has a third, before any child: the named stop WP_SEAT_TOKEN_MISSING (9 Dec 2026).
      expect((body.match(/resolve\(cliResult\(/g) ?? []).length, fn).toBe(fn === "function spawnClaude(" ? 3 : 2);
    }
  });
});

function r0() {
  return cliResult(1, "", "", NAMES);
}
