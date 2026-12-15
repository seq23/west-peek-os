import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { porterPhasePrompt } from "../scripts/duties/web-property-change.mjs";

const full = readFileSync(new URL("../scripts/duties/web-property-change-prompt.md", import.meta.url), "utf8");
const headings = [...full.matchAll(/^## Phase (\S+)\s*$/gm)];
const first = headings[0];
if (!first) throw new Error("Missing Porter phase sections");
const common = full.slice(0, first.index);

describe("Porter's phase prompt", () => {
  const section = (phase: string) => {
    const i = headings.findIndex((h) => h[1] === phase);
    const heading = headings[i];
    if (!heading) throw new Error("Missing Porter phase " + phase);
    return full.slice(heading.index, headings[i + 1]?.index);
  };

  it.each(["PLAN", "REVIEW", "LAND"])("keeps every shared rule and the entire %s contract", (phase) => {
    const compact = porterPhasePrompt(full, phase);
    expect(compact).toBe(common + section(phase));
    expect(compact.length).toBeLessThan(full.length * 0.85);
  });

  // The fresh-eyes review runs on the BUILD prompt and is told to follow "## Phase REVIEW"; without it the
  // reviewer guesses the file's shape and a good build is charged as REVIEW_UNREADABLE (wc_add618eb, 14 Dec 2026).
  it("gives BUILD the REVIEW contract too, because the review runs on the BUILD prompt", () => {
    const compact = porterPhasePrompt(full, "BUILD");
    expect(compact).toBe(common + section("BUILD") + section("REVIEW"));
    expect(compact).toContain("## Phase REVIEW");
    expect(compact).not.toContain("## Phase LAND");
  });

  it("keeps the full contract if a phase is unknown or the source structure changes", () => {
    expect(porterPhasePrompt(full, "UNRECOGNIZED")).toBe(full);
    const changed = full.replace("## Phase REVIEW", "## Phase NEW");
    expect(porterPhasePrompt(changed, "BUILD")).toBe(changed);
  });
});
