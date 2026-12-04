/**
 * THE ONE LP-DATA FENCE (owner, 4 Dec 2026, model plan draft 3: "private data is not a real constraint only when we
 * have real LPs and stuff and that is westpeek OS ONLY").
 *
 * Every model call in West Peek OS, in the Worker (`classifyContent` in contentClass.ts → runAi) and on the Mac
 * (`routeFor` in scripts/lib/model-roles.mjs), asks THIS function one question: is this real LP data? Yes → the LP row
 * (Claude → Codex → Gemini 4 Neon → free models on MASKED text only → capped Claude API). No → the kinds of work 1–4,
 * with no masking. Plain JavaScript so the Worker bundle and the Mac's node scripts run the same code.
 *
 * Real LP data is decided by the existing logic, and DOUBT COUNTS AS LP DATA:
 *   1. the caller said so (`declaredLpData`: the legacy `confidential` flag, a job the Worker marked
 *      `private_model_only`, a file beside a Mac job that could not be read);
 *   2. the run's label is anything other than PUBLIC or INTERNAL (CONFIDENTIAL, RESTRICTED, LP_PRIVATE, …);
 *   3. the committed-LP records could not be read (nothing can be shown to name no committed LP);
 *   4. the text names an LP who has COMMITTED to a West Peek fund (owner ruling 4 Nov 2026: a prospect is not LP data);
 *   5. the text carries a commitment, deal-term or fund-figure marker below.
 * Anything else is not LP data: partner mail about a Room, TLC, Productions, community, hire searches.
 * Pure. Never logs or returns an LP's name: `revokedBy` names the KIND of marker only.
 */

/** Commitment, deal-term and fund-figure markers: one list for the Worker and the Mac (it was two until 4 Dec 2026). */
export const LP_DATA_MARKERS = Object.freeze([
  // The commitment itself.
  /\bcapital call\b/i,
  /\bsubscription agreement\b/i,
  /\bside letter\b/i,
  /\bcommitment amount\b/i,
  /\bcommitted capital\b/i,
  /\bwire instructions\b/i,
  // Deal terms.
  /\bterm sheet\b/i,
  /\bcap table\b/i,
  /\bpre-?money\b/i,
  /\bpost-?money\b/i,
  /\bliquidation preference\b/i,
  /\bpro ?rata rights?\b/i,
  /\bSAFE (?:note|agreement)\b/,
  /\bconvertible note\b/i,
  // Fund figures.
  /\bfund size\b/i,
  /\bmanagement fee\b/i,
  /\bcarried interest\b/i,
  /\b\d{1,2}(?:\.\d+)?\s?%\s+carry\b/i,
  /\bcarry of \d{1,2}(?:\.\d+)?\s?%/i,
  /\b(?:net )?(?:IRR|TVPI|DPI|MOIC)\b/,
  /\bdata ?room\b/i,
  /\bdue diligence (?:questionnaire|request)\b/i,
  /<!-- confidential -->/i,
]);

/** Labels whose content the fence reads; any other label is declared private by its caller (doubt). */
const CONTENT_DECIDES = new Set(["PUBLIC", "INTERNAL"]);

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * SHORT NAMES THAT ARE COMMON WORDS (coordinator's decision, 4 Dec 2026, PR #657). A committed LP's one-word short name
 * that is also an everyday word or a place ("Example", "Texas") counts as naming the LP only when the text puts it next
 * to an entity word ("Example Trust's commitment", "the Texas family office", "Foundation of Texas") or in a sentence
 * about an LP relationship ("Example wired its commitment"). Alone in a sentence about something else ("Example
 * Ventures research") it does not. A short name NOT on this list matches alone, and so does every name of two words or
 * more: when a word is not known to be common, it is the LP (fail closed). The list is closed and lower case.
 */
export const COMMON_SHORT_NAMES = Object.freeze(new Set(
  ("example sample test demo new first united american national general central global international world " +
    "north south east west northern southern eastern western pacific atlantic midwest mountain coastal " +
    "summit peak star sun blue green red black white golden silver liberty heritage legacy pioneer eagle " +
    "oak pine cedar maple river lake park bay harbor bridge gate stone rock hill valley horizon frontier " +
    "apex alpha beta delta omega prime premier vision future home community public state county city " +
    "school church health hope grace faith trinity saint union mutual " +
    "alabama alaska arizona arkansas california colorado connecticut delaware florida georgia hawaii idaho " +
    "illinois indiana iowa kansas kentucky louisiana maine maryland massachusetts michigan minnesota " +
    "mississippi missouri montana nebraska nevada hampshire jersey mexico york carolina dakota ohio oklahoma " +
    "oregon pennsylvania rhode tennessee texas utah vermont virginia washington wisconsin wyoming " +
    "america canada europe asia africa london paris tokyo singapore dubai chicago boston houston dallas " +
    "austin atlanta miami denver seattle phoenix memphis nashville detroit portland charlotte").split(" "),
));
/** Words that make a common short name an entity's name when they stand next to it (any case, possessive allowed). */
const ENTITY_WORDS =
  "trusts?|funds?|foundations?|capital|lps?|llps?|lllp|llc|inc|ltd|family|families|office|endowments?|pensions?|" +
  "retirement|holdings?|partners|partnership|estate|revocable|irrevocable|wealth|investments?|investors?|group|" +
  "management|advisors|advisers|associates|university|college|plc|gmbh|corp|corporation|company|co";
/** Words that put a sentence about an LP relationship: a common short name in it counts (doubt counts as LP data). */
const LP_RELATION = /\b(?:commit\w*|LPs?|limited partners?|wire[ds]?|wiring|capital calls?|subscri\w*|allocat\w*|K-?1s?|distributions?|invest\w*|funds?|(?:first|second|final) close|closing)\b/i;
const SEP = "[^\\p{L}\\p{N}]";
const POSS = "(?:['’]s?)?";

/** One name's matcher. Exported for its test. */
export function nameMatcher(raw) {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 3) return null;
  const body = escapeRegExp(name).replace(/ /g, "\\s+");
  const alone = new RegExp(`(^|${SEP})${body}(?=$|${SEP})`, "iu");
  if (name.includes(" ") || !COMMON_SHORT_NAMES.has(name.toLowerCase())) return (t) => alone.test(t);
  // A common word: next to an entity word (after it, or before it with "of"/"for"/"the" between), or in an LP sentence.
  const after = new RegExp(`(^|${SEP})${body}${POSS}\\s+(?:[\\p{L}\\p{N}]+\\s+)?(?:${ENTITY_WORDS})(?=$|${SEP})`, "iu");
  const before = new RegExp(`(^|${SEP})(?:${ENTITY_WORDS})${POSS}\\s+(?:(?:of|for|the|at)\\s+){0,2}${body}(?=$|${SEP})`, "iu");
  const titled = new RegExp(`(^|${SEP})(?:${HONORIFICS})\\.?\\s+${body}(?=$|${SEP})`, "iu");
  return (t) => {
    if (after.test(t) || before.test(t) || titled.test(t)) return true;
    // Each sentence that names the word alone: is it about an LP relationship?
    return t.split(/(?<=[.!?;\n])/).some((sentence) => alone.test(sentence) && LP_RELATION.test(sentence));
  };
}

/**
 * HONORIFICS AND TITLES, in English and the languages her LPs write in (third review of PR #657: "Ms. Reyes" went out
 * raw). Before a name, with or without a full stop, any case. Closed list; a title not on it falls to the LP-sentence
 * rule below.
 */
const HONORIFICS =
  "mr|mrs|ms|mx|miss|mister|missus|dr|doctor|prof|professor|sir|dame|lord|lady|rev|reverend|fr|father|hon|honorable|" +
  "honourable|judge|justice|sen|senator|rep|gov|governor|mayor|amb|ambassador|capt|captain|col|colonel|maj|major|lt|" +
  "cmdr|sgt|gen|sr|sra|srta|señor|senor|señora|senora|señorita|senorita|don|doña|dona|dom|herr|frau|fräulein|" +
  "fraulein|mme|mlle|monsieur|madame|mademoiselle|m|dott\\.ssa|sig\\.ra|sig\\.na|dott|dottor|dottore|dottoressa|ing|avv|sig|signor|signore|signora|" +
  "signorina|sheikh|sheikha|shri|sri|smt|pan|pani|dhr|mevr|mevrouw|meneer|heer|ceo|cio|cfo|coo|cto|chair|chairman|" +
  "chairwoman|chairperson|president|trustee|treasurer|director|partner|principal|founder|vp";
/** Surname particles that may sit between a title and the surname ("Ms. de la Cruz", "Herr von Berg"). */
const PARTICLES = "(?:(?:de|del|della|der|den|des|di|da|das|do|dos|du|la|le|van|von|ter|ten|bin|ibn|al|el|st\\.?|mac|mc|o)\\s+){0,3}";
/** Words after a surname that make it a person's name: Japanese and Indian honorifics, post-nominals. */
const AFTER_SURNAME = "san|sama|kun|chan|sensei|ji|sahib|esq|jr|sr|ii|iii|iv|phd|cfa|cpa|caia|md|mba|jd";

/**
 * A COMMITTED LP CONTACT'S SURNAME (third review of PR #657). A surname alone is ordinary prose ("Lee", "Patel"), so it
 * counts as naming the contact only in a person's form or an LP sentence: after an honorific or title ("Ms. Reyes",
 * "Prof. Patel", "Sra. Reyes", "CIO Reyes"), after initials ("D. Reyes"), before an initial ("Reyes, J."), before a
 * Japanese honorific or a post-nominal ("Reyes-san", "Reyes CFA"), before "from"/"at"/"of" ("Reyes from the trust"),
 * next to an entity word ("the Reyes family office"), or alone in a sentence about an LP relationship. Exported for
 * its test.
 */
export function surnameMatcher(raw) {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 2) return null;
  const body = escapeRegExp(name).replace(/ /g, "\\s+");
  const alone = new RegExp(`(^|${SEP})${body}(?=$|${SEP})`, "iu");
  const forms = [
    new RegExp(`(^|${SEP})(?:${HONORIFICS})\\.?\\s+(?:\\p{L}\\.\\s*){0,2}${PARTICLES}${body}(?=$|${SEP})`, "iu"),
    new RegExp(`(^|${SEP})(?:\\p{L}\\.\\s*){1,2}${PARTICLES}${body}(?=$|${SEP})`, "iu"),
    new RegExp(`(^|${SEP})${body},\\s*\\p{L}(?:\\.|(?=$|${SEP}))`, "iu"),
    new RegExp(`(^|${SEP})${body}(?:[\\s,-]+(?:${AFTER_SURNAME}))\\.?(?=$|${SEP})`, "iu"),
    new RegExp(`(^|${SEP})${body}\\s+(?:from|at|of)\\s+\\S`, "iu"),
    new RegExp(`(^|${SEP})${body}${POSS}\\s+(?:[\\p{L}\\p{N}]+\\s+)?(?:${ENTITY_WORDS})(?=$|${SEP})`, "iu"),
    new RegExp(`(^|${SEP})(?:${ENTITY_WORDS})${POSS}\\s+(?:(?:of|for|the|at)\\s+){0,2}${body}(?=$|${SEP})`, "iu"),
  ];
  return (t) => {
    if (forms.some((f) => f.test(t))) return true;
    return t.split(/(?<=[.!?;\n])/).some((sentence) => alone.test(sentence) && LP_RELATION.test(sentence));
  };
}

/**
 * The committed LP a text names, or null. Word-bounded, any case, any run of spaces; common short names per the rule
 * above; a contact's surname (`surnames`) only in a person's form or an LP sentence (`surnameMatcher`).
 */
export function committedLpNamedIn(texts, names, surnames = []) {
  for (const raw of names ?? []) {
    const matches = nameMatcher(raw);
    if (!matches) continue;
    if ((texts ?? []).some((t) => matches(String(t ?? "")))) return raw;
  }
  for (const raw of surnames ?? []) {
    const matches = surnameMatcher(raw);
    if (!matches) continue;
    if ((texts ?? []).some((t) => matches(String(t ?? "")))) return raw;
  }
  return null;
}

/*
 * ── FIGURES, WRITTEN AND SPOKEN (third review of PR #657, F3 and F4) ─────────────────────────────────────────────────
 * One number phrase is one figure: "twelve point five million", "two and a half million", "half a million",
 * "1 point 2 million", "1.2bn", "$12M", "4,200,000", "twenty percent", "fifty basis points". The masker (scrub.ts)
 * replaces each phrase whole; the fence below reads them next to fund economics.
 */
const DIGITS = "\\d(?:[\\d,]*\\d)?(?:\\.\\d+)?(?:\\s?(?:[kmb]n?|mm)(?![\\p{L}]))?";
const NUM_STRONG =
  "(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|" +
  "nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|trillions?|" +
  "mils?|grand|dozens?)(?![\\p{L}])";
const STRONG = `(?:${DIGITS}|${NUM_STRONG})`;
const TOK = `(?:${STRONG}|(?:one|half|quarter|zero)(?![\\p{L}]))`;
const JOIN = "(?:[\\s-]+(?:(?:point|dot|and(?:\\s+an?)?|an?)[\\s-]+)?)";
const PCT = "(?:[\\s-]*(?:%|percent(?![\\p{L}])|per\\s+cent(?![\\p{L}])|basis\\s+points?(?![\\p{L}])|bps(?![\\p{L}])|x(?![\\p{L}])))";
/** One number phrase (source, for `new RegExp(…, "giu")`). Shared with the masker so the two can never disagree. */
export const FIGURE_PHRASE_SOURCE =
  `(?<![\\p{L}\\p{N}])(?:(?:${TOK}${JOIN}){0,8}${STRONG}(?:${JOIN}${TOK}){0,8}|${TOK}[\\s-]+(?:point|dot)[\\s-]+${TOK}(?:${JOIN}${TOK}){0,8}|(?:${TOK}${JOIN}){0,8}${TOK}(?=${PCT}))${PCT}?`;
const FIGURE_PHRASE = new RegExp(FIGURE_PHRASE_SOURCE, "iu");

/**
 * FUND ECONOMICS NEXT TO A FIGURE IS LP DATA (third review of PR #657, F3). Doubt counts as LP data. Two strengths:
 *   · words that only ever describe fund money (committed, a commitment, NAV, a capital call, distributions, DPI, a
 *     drawdown, "Fund II", …) count next to ANY figure: "Fund II closed at 40", "they took 15% of their commitment";
 *   · everyday words that also describe fund money (called, commit, distributed, contributed, a close, a target, a
 *     raise, a wire, carry, a valuation, LPs) count
 *     next to a MONEY figure only (a currency sign, k/m/bn, million, a percentage, a multiple, or 1,000 and up):
 *     "a $25M target", "LPs put in 12 million" count; "close at 9", "invite 3 LPs to the dinner" do not (LP prospects
 *     are not LP data, owner ruling 4 Nov 2026).
 */
const FUND_ONLY = [
  /\b(?:capital calls?|commit(?:ted|ting|ments?)|distributions?|draw ?downs?|paid[- ]in|unfunded|fund size|carried interest|management fees?|hurdle|preferred return|net asset value|fund (?:one|two|three|four|five))\b/i,
  /\b(?:NAV|DPI|TVPI|RVPI|IRR|MOIC|AUM|Fund\s+(?:[IVX]+|\d+)|FUND\s+(?:[IVX]+|\d+))\b/,
];
const FUND_TOO = [
  /\b(?:called|commits?|distribut(?:ed|es|ing)|contribut(?:ed|es|ing|ions?)|targets?|targeting|clos(?:e|ed|es|ing)|rais(?:e|ed|es|ing)|wir(?:e|ed|es|ing)|carry|valuations?|limited partners?)\b/i,
  /\bLPs?\b/,
];
/** A figure is MONEY when it carries a currency, a scale, a percentage or a multiple, or is 1,000 and up. */
const MONEY = /[kmb]n?$|mm$|thousand|million|billion|trillion|\bmils?\b|grand|%|percent|per\s+cent|bps|basis\s+points?|x$|\d{4,}|\d{1,3}(?:,\d{3})+/i;
function moneyFigureIn(bare) {
  for (const m of bare.matchAll(new RegExp(FIGURE_PHRASE_SOURCE, "giu"))) {
    const before = bare.slice(Math.max(0, m.index - 2), m.index);
    if (/[$€£¥]/.test(before) || MONEY.test(m[0].trim())) return true;
  }
  return false;
}
/** What is not a fund figure: a stand-in, a year in a date phrase, a clock time, a day of a month, an ordinal, a fund's own number. */
const NOT_A_FIGURE = [
  /\[(?:Investor|Company) [A-Z]+\]|\[(?:amount|deal term) \d+\]|\[REDACTED:[^\]]*\]/g,
  /\b(?:in|since|by|until|till|from|through|thru|during|early|late|mid|fy|of|before|after)\s+(?:19|20)\d{2}\b(?![\d,%]|\.\d)/gi,
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?\b(?:,?\s+(?:19|20)\d{2}\b)?/gi,
  /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?:,?\s+(?:19|20)\d{2}\b)?/gi,
  /\b\d{1,2}(?::\d{2})?\s?(?:am|pm|a\.m\.|p\.m\.)(?![a-z])|\b\d{1,2}:\d{2}\b/gi,
  /\b\d+(?:st|nd|rd|th)\b/gi,
  /\b(?:Fund|FUND)\s+(?:[IVX]+|\d+)\b/g,
];
/** Sentences, with a table (lines without a full stop, or a CSV block) kept whole so its header reads with its rows. */
const units = (text) => String(text ?? "").split(/(?<=[.!?;])\s+|\n\s*\n/);

/** Does any sentence (or table) put a figure next to fund economics? Exported for its test. */
export function fundFigureIn(texts) {
  for (const text of texts ?? []) {
    for (const unit of units(text)) {
      const only = FUND_ONLY.some((w) => w.test(unit));
      if (!only && !FUND_TOO.some((w) => w.test(unit))) continue;
      const bare = NOT_A_FIGURE.reduce((s, re) => s.replace(re, " "), unit);
      if (only ? FIGURE_PHRASE.test(bare) : moneyFigureIn(bare)) return true;
    }
  }
  return false;
}

/** The first LP-data marker in the texts, as its pattern source, or null. */
export function lpMarkerIn(texts) {
  for (const marker of LP_DATA_MARKERS) {
    for (const text of texts ?? []) if (marker.test(String(text ?? ""))) return marker.source;
  }
  return null;
}

/**
 * THE FENCE. `{ lpData, revokedBy, reason }`. `committedLpListReadable` undefined means the caller did not read the
 * list (the Mac: the Worker already read it and sent its verdict as `declaredLpData`); false means it failed.
 */
export function lpFence({ inputs = [], committedLpNames = [], committedLpSurnames = [], committedLpListReadable, declaredLpData = false, sensitivity = "INTERNAL" } = {}) {
  if (declaredLpData === true) {
    return { lpData: true, revokedBy: "declared", reason: "the caller marked this work as real LP data, so it takes the LP row" };
  }
  if (sensitivity != null && !CONTENT_DECIDES.has(String(sensitivity))) {
    return { lpData: true, revokedBy: "label", reason: `this run is labelled ${sensitivity}, so it is treated as real LP data (doubt counts as LP data)` };
  }
  if (committedLpListReadable === false) {
    return {
      lpData: true,
      revokedBy: "committed_lp_records_unreadable",
      reason: "the records of which LPs have committed could not be read, so this text cannot be shown to name no committed LP; it takes the LP row",
    };
  }
  if (committedLpNamedIn(inputs, committedLpNames, committedLpSurnames)) {
    return { lpData: true, revokedBy: "committed_lp_name", reason: "the text names an LP who has committed to a West Peek fund, so it takes the LP row" };
  }
  const marker = lpMarkerIn(inputs);
  if (marker) {
    return { lpData: true, revokedBy: marker, reason: `the text contains ${marker}, a commitment, deal-term or fund-figure marker, so it takes the LP row` };
  }
  if (fundFigureIn(inputs)) {
    return {
      lpData: true,
      revokedBy: "fund_figure",
      reason: "the text puts a figure next to fund economics (a call, a commitment, NAV, a distribution, a fund's close or target, its LPs), so it takes the LP row",
    };
  }
  return { lpData: false, revokedBy: null, reason: "the text names no committed LP, carries no commitment, deal-term or fund-figure marker, and puts no figure next to fund economics, so it is not LP data" };
}
