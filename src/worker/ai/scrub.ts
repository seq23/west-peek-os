import { committedLpNamedIn, privateModelOnlyPatterns } from "../../shared/ai/contentClass";
import { FIGURE_PHRASE_SOURCE, fundFigureIn } from "../../shared/ai/lpFence.mjs";

/**
 * Credential scrub (P4): no credentials in LLM context, ever.
 *
 * Inputs are scanned for secret-shaped patterns BEFORE any provider call — local
 * or external. A match blocks the run (EGRESS_BLOCKED); the block reason names
 * the pattern class only, never the matched text (a scrub that logs the secret
 * would leak the secret).
 */

interface SecretPattern {
  name: string;
  pattern: RegExp;
}

const SECRET_PATTERNS: readonly SecretPattern[] = [
  // Vendor-shaped API keys (e.g. sk-live-4eC39HqLyjWDarjtT1zdp7dc, sk-proj-…).
  //
  // THE SUFFIX MUST BE ONE UNBROKEN RUN, which is the whole difference between a key and a
  // sentence. The previous form allowed hyphens inside the run, so it matched any hyphenated
  // English beginning with one of these words — `key-for-stock-boost` and `key-spread-flares-out`,
  // both ordinary news-article URL slugs, blocked an entire morning briefing as credential-like
  // content. A scrub that fires on prose does not make the system safer; it trains everyone to
  // route around it.
  //
  // Real vendor keys are a long unbroken alphanumeric run, optionally after one short environment
  // segment (live/test/proj/prod). English words separated by hyphens never reach sixteen
  // unbroken characters, so the two are cleanly separable without weakening detection.
  { name: "vendor_api_key", pattern: /\b(?:sk|pk|key|api)[-_](?:[A-Za-z0-9]{2,8}[-_])?[A-Za-z0-9]{16,}\b/ },
  // Vault-style environment key names (e.g. ANTHROPIC_API_KEY, VAULT_SECRET).
  { name: "vault_key_name", pattern: /\b[A-Z][A-Z0-9_]*(?:_API_KEY|_SECRET|_TOKEN|_PASSWORD|_PRIVATE_KEY)\b/ },
  // Bearer tokens inline.
  { name: "bearer_token", pattern: /\bbearer\s+[A-Za-z0-9._~+/=-]{10,}/i },
  // Generic secret assignments (api_key = …, token: …, password = …).
  { name: "secret_assignment", pattern: /\b(?:api[_-]?key|secret|token|password|private[_-]?key)\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{8,}/i },
  // Wire / banking instruction text.
  { name: "wire_instructions", pattern: /\bwire\s+(?:instructions?|transfer)\b|\brouting\s+number\b|\bswift\s+code\b|\biban\b/i },
];

export interface ScrubResult {
  blocked: boolean;
  /** Pattern class names only — never the matched content. */
  matches: string[];
}

export function scrubInputs(inputs: string[]): ScrubResult {
  const matches = new Set<string>();
  for (const input of inputs) {
    for (const { name, pattern } of SECRET_PATTERNS) {
      if (pattern.test(input)) matches.add(name);
    }
  }
  return { blocked: matches.size > 0, matches: [...matches] };
}

/** What a redacting scrub did, so the caller can say so rather than quietly shipping altered text. */
export interface RedactResult {
  inputs: string[];
  /** Pattern class names only — never the matched content. */
  redacted: string[];
  count: number;
}

/**
 * Cut the secret-shaped spans out and keep going.
 *
 * WHY THIS EXISTS, AND WHY IT IS NOT THE DEFAULT. Blocking is the right answer when the firm wrote
 * the input: a credential in something we authored is a mistake worth stopping for, and the block
 * is how anyone finds out. It is the wrong answer for text the firm did not write and cannot fix.
 * The morning brief is assembled from third-party headlines and URLs, and on 19 August a single
 * key-shaped slug in somebody else's news URL blocked the entire run — one partner got no brief
 * at all, over a string nobody at this firm typed and nobody could edit.
 *
 * Redaction keeps the security property exactly: the matched span never reaches a provider. What
 * changes is the blast radius — a suspicious twenty characters is removed instead of a day's
 * intelligence being withheld. It is opt-in per call, so nothing else in the system moves.
 *
 * The marker is deliberately visible in the prompt. A model that sees [REDACTED:vendor_api_key]
 * knows something was removed there and does not treat the gap as content.
 */
export function redactInputs(inputs: string[]): RedactResult {
  const redacted = new Set<string>();
  let count = 0;
  const out = inputs.map((input) => {
    let text = input;
    for (const { name, pattern } of SECRET_PATTERNS) {
      // The stored patterns are unanchored and un-flagged; replacing every occurrence needs a
      // global copy, and building it here keeps the shared list free of state.
      const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
      text = text.replace(global, () => {
        redacted.add(name);
        count += 1;
        return `[REDACTED:${name}]`;
      });
    }
    return text;
  });
  return { inputs: out, redacted: [...redacted], count };
}

/** What masking did: the masked inputs, how many stand-ins, and the way back. */
export interface MaskResult {
  inputs: string[];
  count: number;
  /** Put every original back in a text the model wrote (its stand-ins become what he wrote). */
  restore: (text: string) => string;
}

const letters = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : `${letters(Math.floor(i / 26) - 1)}${String.fromCharCode(65 + (i % 26))}`);
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A stated sum of money ("$2.5M", "$250,000", "$3 million"): a deal term wherever it appears. */
const AMOUNT = /\$\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:[kmb]n?|mm|million|billion|thousand))?\b/gi;
const DEAL_FIGURE = /\b\d[\d,]*(?:\.\d+)?(?:\s?(?:%|percent\b|bps\b|basis points?\b|[kmb]n?\b|mm\b|million\b|billion\b|thousand\b|x\b))?/gi;
/**
 * A figure as ONE phrase, written or spoken ("twelve point five million", "two and a half million", "half a million",
 * "1 point 2 million", "1.2bn", "twenty percent"): masked whole, so no part of it is left beside its stand-in (third
 * review of PR #657, F4). The phrase is defined once, in shared/ai/lpFence.mjs, where the fence reads it too.
 */
const WORD_FIGURE = new RegExp(FIGURE_PHRASE_SOURCE, "giu");
const STAND_IN = /\[(?:Investor [A-Z]+|Company [A-Z]+|amount \d+|deal term \d+)\]/g;
const WITH_STAND_INS = new RegExp(`(${STAND_IN.source})`, "g");
const DEAL_AMOUNT = new RegExp(`${AMOUNT.source}|${WORD_FIGURE.source}|${DEAL_FIGURE.source}`, "giu");

/**
 * MASKED, NEVER BLOCKED (owner ruling, 19 Nov 2026): the free Gemini first read reads every partner email, with the
 * names of COMMITTED LPs and the deal terms replaced by stand-ins before the call ("[Investor A]", "[amount 1]",
 * "[deal term 1]") and put back in what it wrote afterwards. Built on `redactInputs`, so a credential is still cut out
 * one way. The caller fails closed: when the committed-LP records cannot be read it never calls this, and it checks
 * the masked text names no committed LP before anything is sent. Pure.
 */
export function maskPrivateInputs(
  inputs: string[],
  committedLpNames: readonly string[],
  onlyPrivate = false,
  /** The LP row's masked step (runAi): portfolio companies, replaced by "[Company A]". Other callers pass none. */
  /**
   * `namesOnly`: replace committed LPs' names, contacts and initials and nothing else (no figure, deal term or company):
   * the mask every free-lane call gets at the wire door (owner, 4 Dec 2026: "the names and initials are enough").
   */
  opts: { companies?: readonly string[]; allFigures?: boolean; namesOnly?: boolean } = {},
): MaskResult {
  const back = new Map<string, string>();
  let count = 0;
  // Text masked once already (a masked pass, maskedFreeRead) keeps its stand-ins: new ones are lettered after them, so
  // each restore puts back only its own.
  const seen = inputs.join("\n");
  const investorOffset = Math.max(-1, ...[...seen.matchAll(/\[Investor ([A-Z]+)\]/g)].map((m) => [...m[1]!].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1)) + 1;
  // Two letters is enough for a contact's surname ("Wu", "Ng"): over-masking costs nothing here, a missed name would leave.
  const names = [...new Set(committedLpNames.map((n) => n.trim().replace(/\s+/g, " ")).filter((n) => n.length >= 2))].sort((a, b) => b.length - a.length);
  const investor = new Map<string, string>();
  let amounts = 0;
  let terms = 0;
  const companies = [...new Set((opts.companies ?? []).map((n) => n.trim().replace(/\s+/g, " ")).filter((n) => n.length >= 3))].sort((a, b) => b.length - a.length);
  const company = new Map<string, string>();
  // Text naming a committed LP or carrying a deal term has EVERY figure masked (bare numbers, "4.6M", "2M", percentages).
  // The LP row's masked step (`allFigures`) is LP data by definition: every figure goes, whatever the text names.
  const deal =
    opts.allFigures === true ||
    committedLpNamedIn(inputs, names) !== null ||
    fundFigureIn(inputs) ||
    inputs.some((input) => privateModelOnlyPatterns.some((marker) => marker.test(input)));
  const maskAmount = (said: string) => {
    const tag = `[amount ${++amounts}]`;
    back.set(tag, said);
    count += 1;
    return tag;
  };
  const out = redactInputs(inputs).inputs.map((input) => {
    let text = input;
    for (const name of names) {
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${escape(name).replace(/ /g, "\\s+")})(?=$|[^\\p{L}\\p{N}])`, "giu");
      text = text.replace(re, (_m: string, lead: string, said: string) => {
        let tag = investor.get(name.toLowerCase());
        if (!tag) {
          tag = `[Investor ${letters(investorOffset + investor.size)}]`;
          investor.set(name.toLowerCase(), tag);
          back.set(tag, said);
        }
        count += 1;
        return `${lead}${tag}`;
      });
    }
    if (opts.namesOnly === true) return text;
    for (const name of companies) {
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${escape(name).replace(/ /g, "\\s+")})(?=$|[^\\p{L}\\p{N}])`, "giu");
      text = text.replace(re, (_m: string, lead: string, said: string) => {
        let tag = company.get(name.toLowerCase());
        if (!tag) {
          tag = `[Company ${letters(company.size)}]`;
          company.set(name.toLowerCase(), tag);
          back.set(tag, said);
        }
        count += 1;
        return `${lead}${tag}`;
      });
    }
    // Deal phrases can contain figures themselves (for example, a stated carry percentage).
    for (const marker of privateModelOnlyPatterns) {
      const global = new RegExp(marker.source, marker.flags.includes("g") ? marker.flags : `${marker.flags}g`);
      text = text.replace(global, (said: string) => {
        const tag = `[deal term ${++terms}]`;
        back.set(tag, said);
        count += 1;
        return tag;
      });
    }
    // Preserve generated stand-ins while masking nearby deal figures, including those without a dollar sign.
    if (deal || !onlyPrivate) {
      text = text.split(WITH_STAND_INS)
        .map((part, index) => index % 2 ? part : part.replace(deal ? DEAL_AMOUNT : AMOUNT, maskAmount))
        .join("");
    }
    return text;
  });
  return { inputs: out, count, restore: (text: string) => text.replace(STAND_IN, (tag) => back.get(tag) ?? tag) };
}

/** A figure masking left behind, outside its own stand-ins (the LP row's masked step checks this before any free lane). */
export function figureLeftIn(texts: readonly string[]): boolean {
  return texts.some((t) => new RegExp(DEAL_AMOUNT.source, "iu").test(t.replace(STAND_IN, " ").replace(/\[REDACTED:[^\]]*\]/g, " ")));
}

/**
 * Put the originals back in what a model wrote on masked text. A JSON answer is restored value by value, so a restored
 * name can never break the JSON around it; any other answer is restored as text. Pure.
 */
export function restoreModelText(text: string, restore: (s: string) => string): string {
  const deep = (v: unknown): unknown =>
    typeof v === "string" ? restore(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v;
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.stringify(deep(JSON.parse(trimmed)));
    } catch {
      // not JSON after all
    }
  }
  return restore(text);
}
