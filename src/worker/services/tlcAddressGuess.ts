import type { Env } from "../env";
import { addressResult } from "./tlcVolume";
import { isRoleInbox } from "./tlcOutreach";
import type { AddressResult } from "../../shared/tlc/volume";

/**
 * WORKING OUT A NAMED PERSON'S ADDRESS (owner, 15 Dec 2026: "Build it that way").
 *
 * When research names the person (shown with their role on a live page) but finds no address printed anywhere, Wynn
 * builds the likely addresses from their name and the brand's email domain, and NeverBounce checks them one at a time:
 *   · the FIRST one NeverBounce calls valid is the one address used, and no other guess is checked or kept;
 *   · a catch-all domain (NeverBounce cannot tell): the single most common pattern for that domain, read from addresses
 *     already proven there (a reply, or valid), else first.last; no further guesses are checked;
 *   · never several guesses at once, never a shared inbox (press@, hello@ …), at most GUESS_LIMIT checks per person;
 *   · a guessed address that bounced is never followed by the next guess: that person at that domain is not guessed again.
 * The address then goes through every existing stop: NeverBounce before email 1 (a catch-all guess passes only because it
 * is recorded here as the one chosen), the brand-send gate and her approval of each email. Nothing here sends anything.
 */

export const GUESS_PATTERNS = ["first.last", "first", "flast", "firstlast", "f.last", "first_last"] as const;
export type GuessPattern = (typeof GUESS_PATTERNS)[number];
/** The pattern used on a catch-all domain when no address there tells us better. */
export const DEFAULT_CATCHALL_PATTERN: GuessPattern = "first.last";
/** NeverBounce checks for one person, at most. */
export const GUESS_LIMIT = GUESS_PATTERNS.length;

/** Hosts that are never a brand's own email domain: social sites, press wires, free mail. */
const NOT_A_BRAND_DOMAIN = new Set([
  "linkedin.com", "twitter.com", "x.com", "facebook.com", "instagram.com", "youtube.com", "tiktok.com", "threads.net",
  "medium.com", "substack.com", "crunchbase.com", "github.com", "wikipedia.org", "prnewswire.com", "businesswire.com",
  "globenewswire.com", "eventbrite.com", "lu.ma", "gmail.com", "googlemail.com", "yahoo.com", "outlook.com",
  "hotmail.com", "live.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com",
]);

const letters = (s: string): string => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");

/** First and last name as plain letters, or null when the name is not a full name. */
export function nameParts(name: string): { first: string; last: string } | null {
  const parts = name.trim().split(/\s+/).map(letters).filter(Boolean);
  return parts.length >= 2 ? { first: parts[0]!, last: parts[parts.length - 1]! } : null;
}

export function localPart(pattern: GuessPattern, p: { first: string; last: string }): string {
  switch (pattern) {
    case "first.last": return `${p.first}.${p.last}`;
    case "first": return p.first;
    case "flast": return `${p.first[0]}${p.last}`;
    case "firstlast": return `${p.first}${p.last}`;
    case "f.last": return `${p.first[0]}.${p.last}`;
    case "first_last": return `${p.first}_${p.last}`;
  }
}

/** The likely addresses for one person at one domain, most common first; shared inboxes left out. */
export function guessesFor(name: string, domain: string): Array<{ pattern: GuessPattern; email: string }> {
  const p = nameParts(name);
  if (!p) return [];
  const seen = new Set<string>();
  const out: Array<{ pattern: GuessPattern; email: string }> = [];
  for (const pattern of GUESS_PATTERNS) {
    const email = `${localPart(pattern, p)}@${domain}`;
    if (seen.has(email) || isRoleInbox(email)) continue;
    seen.add(email);
    out.push({ pattern, email });
  }
  return out.slice(0, GUESS_LIMIT);
}

/**
 * The brand's email domain: the one research gave, else the host of the page the person is on, but only when that
 * host is visibly the brand's own (its name is the brand's name). A publisher's, directory's or event site's page
 * that merely names the person is never a domain to guess on: no evidence, no guess.
 */
export function brandDomain(given: string | null | undefined, source: string | null | undefined, brand?: string | null): string | null {
  const clean = (d: string): string | null => {
    const host = d.trim().toLowerCase().replace(/^@/, "").replace(/^www\./, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) && !NOT_A_BRAND_DOMAIN.has(host) ? host : null;
  };
  if (given && clean(given)) return clean(given);
  let host: string | null = null;
  try {
    host = source ? clean(new URL(source).hostname) : null;
  } catch {
    return null;
  }
  return host && hostIsBrands(host, brand) ? host : null;
}

/** The host's name (the label before the public suffix) is the brand's name, letters and digits only. */
function hostIsBrands(host: string, brand: string | null | undefined): boolean {
  const squash = (t: string): string => t.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
  const name = squash(brand ?? "");
  if (name.length < 3) return false;
  const labels = host.split(".");
  const second = labels[labels.length - 2] ?? "";
  const core = squash((labels.length > 2 && second.length <= 3 ? labels[labels.length - 3] : second) ?? "");
  return core === name || (core.length >= 4 && (name.startsWith(core) || core.startsWith(name)));
}

/** Which pattern a known person's known address follows, or null. */
export function patternOf(name: string, email: string): GuessPattern | null {
  const p = nameParts(name);
  const local = email.trim().toLowerCase().split("@")[0] ?? "";
  return p ? (GUESS_PATTERNS.find((g) => localPart(g, p) === local) ?? null) : null;
}

/** The most common pattern among addresses proven at this domain (a brand replied from it, NeverBounce said valid, or a valid guess). */
export async function domainPattern(env: Env, domain: string): Promise<GuessPattern | null> {
  const rows = (await env.WP_OS_DB.prepare(
    `SELECT d.contact_name AS name, lower(d.contact_email) AS email FROM tlc_deal d
      WHERE lower(d.contact_email) LIKE ?1 AND COALESCE(trim(d.contact_name), '') != ''
        AND (d.replied_at IS NOT NULL OR EXISTS (SELECT 1 FROM tlc_address_check c WHERE c.email = lower(d.contact_email) AND c.result = 'valid'))`,
  ).bind(`%@${domain}`).all<{ name: string; email: string }>()).results ?? [];
  const tally = new Map<GuessPattern, number>();
  for (const r of rows) {
    const p = patternOf(r.name, r.email);
    if (p) tally.set(p, (tally.get(p) ?? 0) + 1);
  }
  // Addresses worked out here that NeverBounce called valid say the domain's pattern too.
  const known = (await env.WP_OS_DB.prepare("SELECT pattern FROM tlc_address_guess WHERE domain = ?1 AND kind = 'VALID'").bind(domain).all<{ pattern: string }>()).results ?? [];
  for (const k of known) {
    const p = GUESS_PATTERNS.find((g) => g === k.pattern);
    if (p) tally.set(p, (tally.get(p) ?? 0) + 1);
  }
  let best: GuessPattern | null = null;
  for (const p of GUESS_PATTERNS) if ((tally.get(p) ?? 0) > (best ? tally.get(best)! : 0)) best = p;
  return best;
}

export type AddressPick =
  | { ok: true; email: string; kind: "VALID" | "CATCHALL"; pattern: GuessPattern }
  | { ok: false; why: string }
  | { ok: false; wait: string };

export type AddressGuesser = (input: { name: string; domain: string | null }) => Promise<AddressPick>;

const nameKey = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * ONE ADDRESS FOR THIS PERSON, OR WHY NOT. `check` is NeverBounce through the stored answers (null: it cannot be asked
 * now, so nothing is decided and the person is looked at again later).
 */
export async function pickAddress(
  env: Env, input: { name: string; domain: string | null }, now: Date,
  check: (email: string) => Promise<AddressResult | null> = (e) => addressResult(env, e, now),
): Promise<AddressPick> {
  const domain = input.domain;
  const guesses = domain ? guessesFor(input.name, domain) : [];
  if (!domain || guesses.length === 0) return { ok: false, why: "no full name and brand email domain to work an address out from" };
  const bounced = await env.WP_OS_DB.prepare(
    "SELECT 1 FROM tlc_address_guess g JOIN tlc_address_check c ON c.email = g.email WHERE g.name_key = ?1 AND g.domain = ?2 AND c.result = 'bounced'",
  ).bind(nameKey(input.name), domain).first();
  if (bounced) return { ok: false, why: `an address worked out for ${input.name.trim()} at ${domain} bounced, so no other is tried` };
  const keep = async (email: string, pattern: GuessPattern, kind: "VALID" | "CATCHALL"): Promise<AddressPick> => {
    await env.WP_OS_DB.prepare(
      "INSERT INTO tlc_address_guess (email, name_key, domain, pattern, kind, chosen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (email) DO NOTHING",
    ).bind(email, nameKey(input.name), domain, pattern, kind, now.toISOString()).run();
    return { ok: true, email, kind, pattern };
  };
  for (const g of guesses) {
    const result = await check(g.email);
    if (result === null) return { ok: false, wait: "NeverBounce could not be asked yet" };
    if (result === "valid") return keep(g.email, g.pattern, "VALID");
    if (result === "catchall") {
      // The domain takes every address, so NeverBounce cannot tell: one address, the domain's usual pattern.
      const pattern = (await domainPattern(env, domain)) ?? DEFAULT_CATCHALL_PATTERN;
      const email = guesses.find((x) => x.pattern === pattern)?.email ?? g.email;
      if (await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_address_check WHERE email = ?1 AND result = 'bounced'").bind(email).first()) {
        return { ok: false, why: `${email} bounced before, so no other address is tried` };
      }
      return keep(email, (guesses.find((x) => x.email === email)?.pattern ?? g.pattern), "CATCHALL");
    }
  }
  return { ok: false, why: `no address worked out for ${input.name.trim()} at ${domain} came back valid` };
}
