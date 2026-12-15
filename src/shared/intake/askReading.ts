import { z } from "zod/v4";

/**
 * THE CHIEF'S READING OF A PARTNER'S ASK: WHAT HE MEANT, NEVER A WORD LIST (her ruling 15 Dec 2026, after wc_540eb071).
 *
 * Scooter wrote "Don't publish anything yet." A pattern that looked for "don't ... " read it as a request to keep a
 * document private, and every BUILD failed its private-document proof. A model reads meaning; code handles structure
 * and safety stops. So the model that reads the partner's email (the chief's first read, `partnerUnderstood.ts`) says,
 * in the same answer:
 *   - privacy: the partner's OWN sentence in which he asks for material to be kept private, or null;
 *   - live: whether he asks for the work to go live, or to stay a preview.
 * This file is the shape of that answer and the one safe rule applied to it. It holds no word list. A missing reading
 * is never "no privacy": the job waits for the chief (`src/worker/services/askReading.ts`).
 */
export const LIVE_READINGS = ["go_live", "preview_only", "unstated"] as const;
export type LiveReading = (typeof LIVE_READINGS)[number];

/** The two fields, in the shape the chief answers with. Optional so a door read made before they existed still parses; a missing one is "not read". */
export const READING_FIELDS = {
  privacy: z.string().nullable().optional().describe("his OWN sentence, in his exact words, in which he asks for some material to be kept private (a document he says is for certain people only, not to be copied, forwarded, shared or quoted, or is confidential); null when he asks for no privacy. Wanting something not published or not live yet is NOT privacy."),
  live: z.enum(LIVE_READINGS).optional().describe("go_live = he asks for the work to go live or be published now; preview_only = he says it must not go live or be published yet, or asks to see it first; unstated = he says neither"),
};

/** The line the first read's prompt carries for the two fields. */
export const READING_PROMPT =
  "privacy and live: privacy is the sentence of his, in his exact words, in which he asks for some material (a document, a number, a plan) to be kept private: for certain people only, not to be copied, forwarded, shared or quoted, or confidential; null when he asks for none. \"Don't publish anything yet\" is not privacy: it means the work stays a preview, so live is preview_only. live is go_live when he asks for it to go live now, preview_only when he says it must not go live yet or wants to see it first, otherwise unstated.";

export interface AskReading {
  privacy: string | null;
  live: LiveReading;
}

/**
 * The checked reading, or null when the reader gave none (a missing privacy field is "not read", never "none").
 * A privacy sentence the reader saw is kept (shortened), never dropped: the only wrong answer here is to lose one.
 */
export function readingOf(raw: { privacy?: unknown; live?: unknown } | null | undefined): AskReading | null {
  if (!raw || raw.privacy === undefined) return null;
  if (raw.privacy !== null && typeof raw.privacy !== "string") return null;
  const said = raw.privacy === null ? "" : raw.privacy.trim();
  const privacy = said ? said.slice(0, 300) : null;
  const live = (LIVE_READINGS as readonly unknown[]).includes(raw.live) ? (raw.live as LiveReading) : "unstated";
  return { privacy, live };
}

/** Several readings of one card (one per email, oldest first): any privacy sentence is kept (the first); the newest stated live wins. */
export function mergeReadings(readings: readonly AskReading[]): AskReading {
  const privacy = readings.find((r) => r.privacy)?.privacy ?? null;
  const live = [...readings].reverse().find((r) => r.live !== "unstated")?.live ?? "unstated";
  return { privacy, live };
}

/** The standing constraint a job carries when the reading says the partner asked for privacy. */
export function privateMaterialConstraint(sentence: string): string {
  return (
    `PRIVATE MATERIAL — the partner wrote: "${sentence}". Use that material only to decide; never quote, copy or ` +
    `summarise its text into the repo, a commit, a PR, a preview page, a plan or any email.`
  );
}
