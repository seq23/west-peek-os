/**
 * THE TWO CHIEFS' JOB DESCRIPTIONS SAY WHAT THEY OWE (25 Dec 2026). Her words: "update their job desc . ... so they
 * can know what they are repsonsible for". Judged on meaning: each duty is looked for in any sentence that carries it,
 * in several wordings, never one pinned sentence.
 */
import { describe, expect, it } from "vitest";
import { personaFor } from "../src/shared/registry/aiEmployeePersonas";

const CHIEFS = [
  { chief: "Walker", partner: /\b(scooter|him|his)\b/i },
  { chief: "Wren", partner: /\b(sequoia|her)\b/i },
] as const;

/** Each duty is a list of ideas; every idea must appear together in at least one sentence. */
const DUTIES: ReadonlyArray<{ duty: string; ideas: readonly RegExp[] }> = [
  {
    duty: "everything for the partner is theirs until it is done",
    ideas: [/\b(everything|anything|all)\b/i, /\b(mine|own|on me)\b/i, /\b(until|till)\b.*\b(done|finished|complete)\b/i],
  },
  { duty: "does not wait to be asked", ideas: [/\b(not|never|n't)\b[^.]*\bwait/i, /\b(asked|told|prompted)\b/i] },
  { duty: "follows through by email", ideas: [/\b(follow|chase)/i, /\be-?mail/i] },
  {
    duty: "reminds with the first step done and an offer of help",
    ideas: [/\bremind|\bnudge/i, /\bfirst step\b|\bstart(ed|er)?\b|\bdraft/i, /\b(offer|help)\b/i],
  },
  { duty: "keeps at it until done or the partner says stop", ideas: [/\b(until|till)\b.*\b(done|finished)\b/i, /\bstop\b/i] },
  { duty: "an ask a partner copied or tagged is reminded with the switch off", ideas: [/\b(copied|cc'?d|tagged)\b/i, /\bstill\b|\banyway\b|\beven\b/i, /\bremind/i] },
];

const sentences = (text: string): string[] => text.split(/(?<=[.!?])\s+/);

describe.each(CHIEFS)("$chief's job description", ({ chief, partner }) => {
  const summary = personaFor(chief)!;
  const all = JSON.stringify(summary);

  it("names the partner it works for", () => {
    expect(all).toMatch(partner);
  });

  it.each(DUTIES)("$duty", ({ ideas }) => {
    const carried = sentences(all).some((s, i, list) => {
      const window = `${s} ${list[i + 1] ?? ""}`;
      return ideas.every((idea) => idea.test(window));
    });
    expect(carried).toBe(true);
  });
});
