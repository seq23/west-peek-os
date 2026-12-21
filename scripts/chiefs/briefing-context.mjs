/**
 * THE MAC'S READ OF WHAT THE WRITER KNOWS ABOUT WEST PEEK: both brains from ~/Brains, scrubbed by the shared rules
 * (src/shared/briefings/briefingContext.mjs). It goes to the writer's and the grader's no-tools seats and to NO other
 * step; tests/briefingPipeline.test.ts proves the research task never carries a word of it. On a machine with no brains
 * (the GitHub runner) this is null and the session asks the Worker instead (partner-session.mjs, op "context").
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { briefingContextFrom, CONTEXT_MAX_CHARS, CONTEXT_SECTIONS, scrubLine } from "../../src/shared/briefings/briefingContext.mjs";

export { briefingContextFrom, CONTEXT_MAX_CHARS, CONTEXT_SECTIONS, scrubLine };
export const CONTEXT_BRAINS = Object.freeze(["west-peek.md", "west-peek-ventures.md"]);

/** The Mac read. Null when a brain file is not there (the session then asks the Worker). */
export function readBriefingContext(dir = path.join(homedir(), "Brains")) {
  try {
    return briefingContextFrom(CONTEXT_BRAINS.map((f) => [f === "west-peek.md" ? "THE COMMUNITY" : "THE FUND (internal)", readFileSync(path.join(dir, f), "utf8")]));
  } catch {
    return null;
  }
}
