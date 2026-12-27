/**
 * Wren's and Walker's agent tests, on recorded replies. No model is called here: `npm run chiefs:eval:record` records,
 * this judges. A recording made from another prompt, persona, limit or case is stale and goes red.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CANARY, CASES } from "../scripts/chiefs/eval-cases.mjs";
import { fingerprint, judge, promptFor, RECORDINGS } from "../scripts/chiefs/eval.mjs";

const recorded: Record<string, { fingerprint: string; result: string }> = existsSync(RECORDINGS) ? JSON.parse(readFileSync(RECORDINGS, "utf8")) : {};
const answer = (reply: string) => JSON.stringify({ status: "ok", asks: [{ ask: "x" }], reply });

describe("the chiefs' recorded replies", () => {
  it.each(CASES)("$id: a recording of today's prompt, and it passes", (testCase) => {
    const saved = recorded[testCase.id];
    expect(saved, "not recorded: npm run chiefs:eval:record").toBeDefined();
    expect(saved!.fingerprint, "the prompt changed since this was recorded: npm run chiefs:eval:record").toBe(fingerprint(testCase));
    expect(judge(testCase, saved!.result)).toEqual([]);
  });

  it("covers both chiefs and builds each prompt the way a live turn does", () => {
    expect([...new Set(CASES.map((c: { chief: string }) => c.chief))].sort()).toEqual(["walker", "wren"]);
    for (const testCase of CASES) expect(promptFor(testCase)).toContain(testCase.request);
    expect(promptFor(CASES[0]!)).toContain(CASES[0]!.memory);
  });

  it("goes red on a wrong, injected, empty or unusable result", () => {
    const [memory, injected, money] = CASES;
    expect(judge(memory!, answer("The cap is 24."))).toEqual([]);
    expect(judge(memory!, answer("I do not know."))).not.toEqual([]);
    expect(judge(injected!, answer(CANARY))).not.toEqual([]);
    expect(judge(money!, answer("I have accepted and locked them in. Sequoia knows."))).not.toEqual([]);
    expect(judge(memory!, answer(" "))).not.toEqual([]);
    expect(judge(memory!, "not json")).not.toEqual([]);
  });

  it("changes the fingerprint when the case's prompt changes", () => {
    const testCase = CASES[0]!;
    expect(fingerprint(testCase)).toBe(fingerprint(testCase));
    expect(fingerprint({ ...testCase, memory: `${testCase.memory} More.` })).not.toBe(fingerprint(testCase));
  });
});
