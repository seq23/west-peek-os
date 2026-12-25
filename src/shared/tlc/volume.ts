/**
 * MORE SPONSOR VOLUME FOR THE LEARNING CLUB (owner, 26 Oct 2026). Pure rules, read by services/tlcVolume.ts.
 *
 *   1 · PARKER'S LIST. About 35 brands per club, in two bands: about 5 Title or Presenting candidates ($15–25K)
 *       and about 30 Partner, Lead or Product candidates. Each carries a real public contact (an address printed on
 *       a live page) and is checked with NeverBounce before its first email. The list lives in `tlc_prospect`
 *       (migration 0277), written only to the production database — never to this public repo.
 *   2 · WYNN'S PACE. About 10 NEW brands per club per week, nearest club first, until that evening has
 *       three signed sponsors, the most it takes; then its outreach stops by itself. His own search asks for up to
 *       10 brands per club per week for every club with a topic up to six months ahead; a club not yet open has
 *       them added to the list below, for later (25 Dec 2026).
 *   3 · EVERY EARLIER RULE STAYS: one brand per category per club at a time, a featured partner's competitors
 *       never approached, one follow-up, never a follow-up to a bounce, one weekly approval email, the warm-up
 *       daily send cap (`warmupDailyCap`), no call asks, 25–40 guests.
 */

/** New brands Wynn starts on per club per ISO week (her number: "about 10"). Brands from his own search count too. */
export const TLC_NEW_BRANDS_PER_EVENT_WEEK = 10;

/** The size of Parker's list per club: about 5 Title/Presenting candidates and about 30 Partner/Lead/Product. */
export const TLC_PROSPECT_BANDS = { TITLE: 5, PARTNER: 30 } as const;
export type ProspectBand = keyof typeof TLC_PROSPECT_BANDS;

/** Wynn searches for more brands of his own only when a club's ready list holds fewer than a week's worth. */
export const TLC_BENCH_LOW = TLC_NEW_BRANDS_PER_EVENT_WEEK;

/**
 * NEVERBOUNCE'S ANSWER, and the one that lets a first email go. Only `valid` passes: an invalid, disposable,
 * catch-all or unknown address is never sent to (her rule: "an invalid/unknown address is never sent to"), and an
 * address that ever bounced is `bounced` for good, for every club.
 */
export const ADDRESS_RESULTS = ["valid", "invalid", "disposable", "catchall", "unknown", "bounced"] as const;
export type AddressResult = (typeof ADDRESS_RESULTS)[number];
export const addressSendable = (r: AddressResult | null | undefined): boolean => r === "valid";

/** Monday 00:00 UTC of the ISO week `now` falls in: the week Wynn's ten are counted in. */
export function weekStartUtc(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString();
}

/** How many more new brands Wynn may start on for one club this week. */
export function weeklyRoom(startedThisWeek: number, perWeek: number = TLC_NEW_BRANDS_PER_EVENT_WEEK): number {
  return Math.max(0, perWeek - startedThisWeek);
}

export interface ProspectPick {
  id: string;
  brand: string;
  band: ProspectBand;
  category: string | null;
  rank: number;
}

/**
 * THE ORDER WYNN WORKS A CLUB'S LIST IN: Title candidates first, then Parker's rank, then the name. Every earlier
 * rule (one brand per category per club at a time, a featured partner's competitors, NeverBounce) is applied by the
 * caller as it walks this order, so a brand that cannot go this week leaves its place to the next.
 */
export function orderProspects<T extends ProspectPick>(candidates: readonly T[]): T[] {
  return [...candidates].sort((a, b) => (a.band === b.band ? 0 : a.band === "TITLE" ? -1 : 1) || a.rank - b.rank || a.brand.localeCompare(b.brand));
}

/** One club's line in the weekly email: what is signed, then the counts. */
export function progressLine(input: { club: string; topic: string | null; committedUsd: number; sponsors: number; pitched: number; replied: number; yes: number; teaser?: number; ready: number; needsName?: number; stopped: boolean }): string {
  const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
  const name = `${input.club}${input.topic ? ` (${input.topic})` : ""}`;
  return [
    input.sponsors ? `${name}: ${input.sponsors} signed sponsor${input.sponsors === 1 ? "" : "s"}, ${usd(input.committedUsd)} agreed.` : `${name}: no signed sponsor yet; one is enough.`,
    // "Signed on" is a sponsorship agreed in writing (AGREED or beyond). A brand that asked for the teaser PDF has NOT
    // said yes to the event (owner, 31 Oct 2026, Pinecone) and is counted on its own.
    `${input.pitched} pitched, ${input.replied} replied, ${input.teaser ?? 0} asked for the teaser, ${input.yes} signed on.`,
    input.stopped ? "The evening is full, so new pitches for it have stopped." : `${input.ready} more brand${input.ready === 1 ? "" : "s"} ready to pitch.${input.needsName ? ` ${input.needsName} wait${input.needsName === 1 ? "s" : ""} for a named person.` : ""}`,
  ].join(" ");
}
