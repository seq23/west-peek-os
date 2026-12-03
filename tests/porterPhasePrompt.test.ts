import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { porterPhasePrompt } from "../scripts/duties/web-property-change.mjs";

const full = readFileSync(new URL("../scripts/duties/web-property-change-prompt.md", import.meta.url), "utf8");
const headings = [...full.matchAll(/^## Phase (\S+)\s*$/gm)];
const first = headings[0];
if (!first) throw new Error("Missing Porter phase sections");
const common = full.slice(0, first.index);

describe("Porter's phase prompt", () => {
  it.each(["PLAN", "BUILD", "REVIEW", "LAND"])("keeps every shared rule and the entire %s contract", (phase) => {
    const i = headings.findIndex((h) => h[1] === phase);
    const heading = headings[i];
    if (!heading) throw new Error("Missing Porter phase " + phase);
    const compact = porterPhasePrompt(full, phase);
    expect(compact).toBe(common + full.slice(heading.index, headings[i + 1]?.index));
    expect(compact.length).toBeLessThan(full.length * 0.85);
  });

  it("keeps the full contract if a phase is unknown or the source structure changes", () => {
    expect(porterPhasePrompt(full, "UNRECOGNIZED")).toBe(full);
    const changed = full.replace("## Phase REVIEW", "## Phase NEW");
    expect(porterPhasePrompt(changed, "BUILD")).toBe(changed);
  });
});
