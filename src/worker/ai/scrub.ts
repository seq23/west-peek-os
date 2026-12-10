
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
const STAND_IN = /\[Investor [A-Z]+\]/g;

/**
 * MASKING IS NAMES ONLY (her rulings: "maksing is not complicated - just mask names only", 10 Dec 2026; owner, 4 Dec
 * 2026: "the names and initials are enough"). Every name, contact word and initials the caller passes is replaced by a
 * stand-in ("[Investor A]") and put back in what the model wrote; nothing else is masked (no figure, deal term or
 * company). Built on `redactInputs`, so a credential is still cut out one way. Text that still reads as private once
 * its names are masked is the fence's question, never the mask's: callers skip the free lane for it. Pure.
 */
export function maskPrivateInputs(inputs: string[], names: readonly string[]): MaskResult {
  const back = new Map<string, string>();
  let count = 0;
  // Text masked once already (a masked pass, maskedFreeRead) keeps its stand-ins: new ones are lettered after them, so
  // each restore puts back only its own.
  const seen = inputs.join("\n");
  const investorOffset = Math.max(-1, ...[...seen.matchAll(/\[Investor ([A-Z]+)\]/g)].map((m) => [...m[1]!].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1)) + 1;
  // Two letters is enough for a contact's surname ("Wu", "Ng"): over-masking costs nothing here, a missed name would leave.
  const sorted = [...new Set(names.map((n) => n.trim().replace(/\s+/g, " ")).filter((n) => n.length >= 2))].sort((a, b) => b.length - a.length);
  const investor = new Map<string, string>();
  const out = redactInputs(inputs).inputs.map((input) => {
    let text = input;
    for (const name of sorted) {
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
    return text;
  });
  return { inputs: out, count, restore: (text: string) => text.replace(STAND_IN, (tag) => back.get(tag) ?? tag) };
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
