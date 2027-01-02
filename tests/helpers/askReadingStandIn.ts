/**
 * A STAND-IN for the chief's reading of a partner's request (`askReading.ts`, 15 Dec 2026), in tests. Production waits for
 * the chief's model when a card's words have no reading yet; tests have no model, so this answers that one prompt the way a
 * careful model reads a plain fixture. Every other prompt returns null and goes to the real call. Test-only: nothing in src/
 * imports it. Imports only types from src/, so a `vi.mock` of `askReading` can load it without a cycle.
 */
export const ASK_READING_MARK = "Read what he MEANT. Answer two things.";

export function askReadingAnswer(prompt: string): string | null {
  if (!prompt.includes(ASK_READING_MARK)) return null;
  const words = prompt.split("His words:\n")[1] ?? "";
  const sentences = words.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const privacy = sentences.find((s) => /\b(?:private|confidential|not (?:to )?be (?:shared|forwarded|copied|quoted)|(?:don'?t|do not) (?:share|forward|copy|quote))\b/i.test(s)) ?? null;
  const live = /\b(?:(?:don'?t|do not) (?:publish|go live|put it live)|preview first|see it first|not live yet)\b/i.test(words)
    ? "preview_only"
    : /\b(?:go live|publish (?:it )?now|approved to production)\b/i.test(words) ? "go_live" : "unstated";
  return JSON.stringify({ privacy, live });
}

type AskReadingModule = typeof import("../../src/worker/services/askReading");
type SeatRead = NonNullable<Parameters<AskReadingModule["cardReading"]>[3]>;

/** The chief's seat, as a test stand-in: answers the reading prompt only. */
export const standInRead: SeatRead = async (_env, input) => {
  const answer = askReadingAnswer(input.prompt);
  return answer === null
    ? { ok: false, text: "", detail: "the stand-in reads only the request-reading prompt" }
    : { ok: true, text: answer, detail: "", reader: "STAND_IN" };
};

/** Wraps `cardReading` so a caller that names no reader gets the stand-in; a test that passes its own reader keeps it. */
export function withAskReading(actual: AskReadingModule): AskReadingModule {
  return { ...actual, cardReading: ((env, card, texts, read, options) => actual.cardReading(env, card, texts, read ?? standInRead, options)) as AskReadingModule["cardReading"] };
}
