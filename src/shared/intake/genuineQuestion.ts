/**
 * A sentence-ish chunk starts a genuine question when it opens with one of these, case-insensitive.
 *
 * `'?s?` AFTER THE BASE WORD, not a plain `\b` — because "whats her email" (no apostrophe, typed on
 * a phone in a hurry — the exact shape a real reply arrives in) must read as a question exactly like
 * "what's her email" does. A bare `\bwhat\b` does not match "whats" at all: the trailing "s" is a
 * word character, so there is no boundary between them and the alternative simply fails.
 */
const QUESTION_OPENERS =
  /^(?:so\s+|and\s+|but\s+)?(what|who|whom|whose|where|when|why|how|which|is|isn't|are|aren't|am|was|wasn't|were|weren't|do|don't|does|doesn't|did|didn't|can|can't|could|couldn't|would|wouldn't|will|won't|shall|should|shouldn't|may|might|have|haven't|has|hasn't)'?s?\b/i;

/** Split written text into sentence-ish chunks on `.`, `!`, `?`, and paragraph breaks — good enough for a heuristic scan. */
function chunksOf(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\r?\n[^\S\r\n]*\r?\n/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
}

const NEGATIVE_COMMAND = /^(?:(?:so|and|but)\s+)?do(?:\s+not|n[’']t)\s+/i;

/**
 * Fallback for replies the model could not read.
 * True when the written text (the person's own words, never the quoted original — see
 * `replyBody.ts`) contains something that reads as a genuine question needing an answer.
 *
 * Biased toward yes: a literal "?" anywhere is sufficient by itself. Failing that, any chunk that
 * OPENS with an interrogative word — a real leading word, not one merely present anywhere in the
 * text, so "I know what you mean" is not mis-read as a question — counts.
 */
export function containsGenuineQuestion(written: string): boolean {
  const text = (written ?? "").trim();
  if (!text) return false;
  if (text.includes("?")) return true;
  return chunksOf(text).some((chunk) => !NEGATIVE_COMMAND.test(chunk) && QUESTION_OPENERS.test(chunk));
}
