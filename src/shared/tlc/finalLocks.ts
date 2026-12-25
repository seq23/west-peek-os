/**
 * The code locks on the FINAL words of an email to a brand of the 2027 plan (panel decisions 7, 15, 19, 26).
 * These are safety stops on OUR OWN outgoing text: they read for things that must never be in it and never
 * decide what a brand meant. A refused draft is held with the reason, so it can be written again.
 */
import { dollarFigures, namesIt } from "./sponsorSheet";

export interface FinalFacts {
  /** The plan's price per evening, from the private database. Null: no figure may be written at all. */
  priceUsd: number | null;
  /** Every other brand the plan writes to: a brand is never told who else is being asked. */
  otherBrands: readonly string[];
  /** The brand this email goes to. */
  brand: string;
}

const MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December";

/** Each rule: what it must never find, and the reason shown. */
const NEVER: ReadonlyArray<readonly [RegExp, string]> = [
  [/\binsur/i, "it makes an insurance claim"],
  [
    /buy\.stripe\.com|checkout\.stripe|paypal\.(me|com)|venmo|cash\.app|\bzelle\b|\b(payment|checkout) link\b|\bpay (here|now)\b|\b(routing|account) number\b|\bwire (it|the|your|funds|payment)\b|\bsend (the |your )?payment\b|\b(attached|here is|here's) (is )?(the |your |an )?invoice\b|\binvoice (is )?attached\b/i,
    "it asks for or explains a payment before a signed agreement",
  ],
  [
    /calendly\.com|cal\.com\/|\b(hop|jump|get) on (a |the )?(quick |short |brief )?(call|zoom|phone)\b|\b(schedule|book|set up|arrange|grab|find time for|open to|up for|worth) (a |an )?(quick |short |brief )?(call|chat|meeting|zoom|coffee)\b|\bquick (call|chat)\b|\b\d{2}[- ]minute (call|chat|meeting)\b|\bgive (me|us) a (call|ring)\b/i,
    "it asks for a call or a meeting",
  ],
  [
    // "before the date is confirmed" is a condition in the approved refund words, not a claim that it is.
    /(?<!\b(?:before|until|once|when|if|unless|after)\s(?:(?:the|a|your|our)\s)?)\b(date|room|venue|space) (is|has been|was) (now )?(confirmed|booked|locked( in)?|reserved|set)\b|\bwe(['’]ve| have) (confirmed|booked|locked in|reserved) (the |a |our )?(date|room|venue|space)\b|\byou(['’]re| are) confirmed\b/i,
    "it says a date or a room is confirmed; the month is tentative, March or later",
  ],
  [new RegExp(`\\b(${MONTHS})\\.? \\d{1,2}(st|nd|rd|th)?\\b`), "it names a day; only the month is ever said, and it is tentative"],
  [
    /\b(signed on|on board|committed|confirmed) as (a |our )?sponsors?\b|\b(sole|exclusive) sponsor(ship)?\b/i,
    "it says a sponsor is confirmed or offers to be the only one",
  ],
  [
    /\b(last|past|previous|recent) (TLC |Learning Club )?(evening|event|dinner|night|sponsor)s?\b|\bour sponsors (have|had|loved|saw)\b|\blast time we\b/i,
    "it implies an evening or a sponsor that has already happened",
  ],
  [/\b(guests?|members?) (have been|are already|were) invited\b|\bwe(['’]ve| have) (already )?invited\b/i, "it says guests were invited; none are before a signed sponsor, a date and a room"],
  [/(^|\n)[ \t]*(-- ?)?Wren[ \t]*(\n|$)/, "it is signed as Wren, who never signs as a person"],
  [
    /\b(this|it) (is not|isn['’]t) (automated|a bot|AI)\b|\bnot an? (bot|AI)\b|\bno AI\b|\bI(['’]m| am) a (real )?(person|human)\b|\bwritten by a (real )?(person|human)\b/i,
    "it denies that an assistant helped write it",
  ],
];

/** Why these words may not go to this brand, or null. */
export function finalLockRefusal(text: string, facts: FinalFacts): string | null {
  for (const [never, reason] of NEVER) if (never.test(text)) return reason;
  const named = facts.otherBrands.find((b) => b.trim() && b !== facts.brand && !namesIt(facts.brand, b) && namesIt(text, b));
  if (named) return `it names ${named}, another brand`;
  if (dollarFigures(text).some((f) => f !== facts.priceUsd)) return "it shows a dollar figure that is not the plan price";
  for (const m of text.matchAll(/(\babout )?\b(\d[\d,]*(?:\.\d+)?)\s?([kK]\b)?(\+)?[- ](?:members?|women|followers|subscribers|person community)\b|\bcommunity of (about )?(\d[\d,]*)([kK])?(\+)?/gi)) {
    const about = Boolean(m[1] ?? m[5]);
    const count = (m[2] ?? m[6] ?? "").replace(/,/g, "");
    const thousands = Boolean(m[3] ?? m[7]);
    if (!about || (m[4] ?? m[8]) || Number(count) * (thousands ? 1000 : 1) !== 5000) return "the community is only ever \"about 5,000\"";
  }
  for (const m of text.matchAll(/(\d[\d,]*)(\+)?[ -]rooms\b/gi)) {
    if (m[1] !== "25" || !m[2]) return "the rooms are only ever \"25+\"";
  }
  for (const m of text.matchAll(/\b(?:up to|a maximum of|max(?:imum)?|no more than) (one|two|four|five|six|seven|eight|\d+) (?:non-competing )?sponsors\b/gi)) {
    if (m[1] !== "3") return "an evening takes at most three non-competing sponsors";
  }
  // Handing it over is the breach; "we take care of the guest list" is the approved logistics line.
  const guestData = text.split(/(?<=[.!?])\s+/).find((s) => /\b(guest|attendee) (list|emails?|data|details|contacts?)\b/i.test(s)
    && /\b(share|send|give|get|receive|hand|provide|pass|export|access|keep|take home|yours)/i.test(s) && !/\b(choose|chooses|chose|opt)/i.test(s));
  if (guestData) return "guest details are only shared for guests who choose to";
  return null;
}
