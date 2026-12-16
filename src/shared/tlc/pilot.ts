import { TLC_SIGNATURE, monthWords } from "./learningClub";

/**
 * A FREE PILOT CLUB (owner, 13 Dec 2026: "run February as a small free event so there's something real to sell"). One
 * field on the club (tlc_event.pilot, migration 0331). It has no sponsor target: no topic switch, no go/no-go, no swap,
 * no pace or money check. Wynn pitches brands for it since 16 Dec 2026 (PILOT_TAKES_SPONSORS below). It costs $0: a free or donated room, no paid host, no
 * tickets, about 25 guests. Anyone who reads about it is told plainly that it is our first one and free.
 */
export const PILOT_WORDS = "our first one, free";
export const PILOT_GUESTS = 25;
export const isPilot = (ev: { pilot?: number | null } | null | undefined): boolean => ev?.pilot === 1;

/**
 * WYNN PITCHES THE PILOT LIKE ANY CLUB (16 Dec 2026: "it should find sponors"; rooms wait for a sponsor, the pilot's
 * too: "Pilot waits too"). Until then a pilot was never pitched, so with its room waiting for a yes it could never get
 * one. With this on, a pilot is pitched (still said plainly to be our first one and free, with no partner prices in its
 * pitch), opens for sponsors when its topic is ready like any club, and is held to every send check. It keeps what makes
 * it a pilot: no pace, go-ahead, switch or go/no-go drop, and its room is a free one. ONE LINE TO REVERSE: set false
 * and every pilot rule below reads exactly as it did on 15 Dec 2026.
 */
export const PILOT_TAKES_SPONSORS = true;
/** A pilot that Wynn must not pitch: only while PILOT_TAKES_SPONSORS is off. */
export const pilotHeldBack = (ev: { pilot?: number | null } | null | undefined): boolean => isPilot(ev) && !PILOT_TAKES_SPONSORS;

/** The sentence a brand reads in any email about a pilot club. */
export const pilotSentence = (month: string): string => `One thing to know: the ${monthWords(month).split(" ")[0]} evening is ${PILOT_WORDS}, for about ${PILOT_GUESTS} guests.`;

/** A brand email about a pilot club says so, above the signature; any other club's email is returned unchanged. */
export function withPilotLine(text: string, ev: { month: string; pilot?: number | null }): string {
  if (!isPilot(ev) || text.includes(PILOT_WORDS)) return text;
  const at = text.lastIndexOf(`\n${TLC_SIGNATURE[0]}\n`);
  return at < 0 ? `${text.trimEnd()}\n\n${pilotSentence(ev.month)}` : `${text.slice(0, at).trimEnd()}\n\n${pilotSentence(ev.month)}\n${text.slice(at)}`;
}

/**
 * THE ONE REPLY TO A BRAND THAT ASKED THE PRICE AND WENT QUIET (13 Dec 2026, Pinecone): come and see the free one, and is
 * the series still interesting. No price, no call ask, nothing about past events (there are none). Sequoia approves it.
 */
export function pilotInvite(i: { hi: string; brand: string; topic: string; day: string }): string {
  return [
    i.hi,
    "",
    `Thank you again for taking the time to look at this with me. A quick update: on ${i.day} we are running The Learning Club in New York for the first time. It is ${PILOT_WORDS}, for about ${PILOT_GUESTS} guests, and the evening is ${i.topic}.`,
    "",
    `Would you, or someone from the ${i.brand} team, like to come and see it? You would be our guests, with nothing to prepare.`,
    "",
    "And is the quarterly series still interesting to you? A one-line reply is plenty.",
  ].join("\n");
}
