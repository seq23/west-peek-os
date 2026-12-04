import type { Env } from "../env";

/**
 * WHAT IS CONFIDENTIAL ABOUT AN LP (owner ruling, 4 Nov 2026).
 *
 * Private-model-only means ONLY (a) the names of LPs who have COMMITTED to a West Peek fund and (b) deal
 * terms and fund figures. An LP PROSPECT is not confidential: outreach, intro emails, replies before a
 * commitment, meeting prep and research on a prospect may use the free models and Codex.
 *
 * A COMMITMENT IS READ FROM THE RECORDS THAT HOLD ONE, never guessed from words. Any of these makes an LP
 * committed, and every one of them is checked because they are written by different doors:
 *   · `lp_commitment` in state SOFT or SIGNED (0101; a verbal yes counts — it is still her LP's name);
 *   · `lp_record.status = 'COMMITTED'`;
 *   · `lp_engagement.state = 'COMMITTED'`;
 *   · `lp_opportunity.stage = 'COMMITTED'`.
 * A WITHDRAWN commitment alone does not.
 *
 * FAILS CLOSED. If the records cannot be read, every LP counts as committed and the caller is told so —
 * a false positive costs one seat run, a false negative would put a committed LP's name on a lane that trains.
 */

const COMMITTED_WHERE = `r.firm_scope = ?1
     AND (
           r.status = 'COMMITTED'
        OR EXISTS (SELECT 1 FROM lp_commitment c WHERE c.lp_record_id = r.id AND c.state IN ('SOFT','SIGNED'))
        OR EXISTS (SELECT 1 FROM lp_engagement e WHERE e.lp_record_id = r.id AND e.state = 'COMMITTED')
        OR EXISTS (SELECT 1 FROM lp_opportunity o WHERE o.lp_record_id = r.id AND o.stage = 'COMMITTED')
     )`;
const COMMITTED_LP_SQL = `SELECT r.id, r.legal_name, r.lp_type FROM lp_record r WHERE ${COMMITTED_WHERE}`;
/** The people on a committed LP's record (lp_contact_link, 0010). */
const CONTACT_SQL = `SELECT l.contact_label AS label FROM lp_contact_link l JOIN lp_record r ON r.id = l.lp_record_id WHERE ${COMMITTED_WHERE}`;
/** Their addresses: the same join calendarSync uses (person.email by contact name, or by the LP as organisation). */
const EMAIL_SQL = `SELECT DISTINCT LOWER(p.email) AS email FROM person p
   WHERE p.email IS NOT NULL AND EXISTS (SELECT 1 FROM lp_record r WHERE ${COMMITTED_WHERE}
     AND (LOWER(r.legal_name) = LOWER(p.organization)
          OR EXISTS (SELECT 1 FROM lp_contact_link l WHERE l.lp_record_id = r.id AND LOWER(l.contact_label) = LOWER(p.full_name))))`;
/** Portfolio companies (a position held, or an update received) and their aliases: masked on the LP row, never a fence trigger. */
const PORTFOLIO_SQL = `SELECT c.canonical_name AS name, c.legal_name AS legal FROM canonical_company c
   WHERE c.firm_scope = ?1 AND (EXISTS (SELECT 1 FROM position p WHERE p.company_id = c.id)
                             OR EXISTS (SELECT 1 FROM portfolio_update u WHERE u.company_id = c.id))`;
const ALIAS_SQL = `SELECT a.alias AS alias FROM company_alias a JOIN canonical_company c ON c.id = a.company_id
   WHERE c.firm_scope = ?1 AND (EXISTS (SELECT 1 FROM position p WHERE p.company_id = c.id)
                             OR EXISTS (SELECT 1 FROM portfolio_update u WHERE u.company_id = c.id))`;

export interface CommittedLpList {
  /**
   * Every way a text can name a committed LP: legal names, the short name people say ("Quillfeather" for "Quillfeather
   * Harbor Trust"), the people on its record, their addresses and their own email domains. THE FENCE reads these.
   * Never logged, never put in a run's explanation.
   */
  names: string[];
  /**
   * What the LP row's masked step replaces with investor stand-ins: `names`, plus every distinctive word of an LP's or a
   * contact's name ("Dana", "Reyes"). Over-masking costs nothing there; a missed variant would leave.
   */
  maskNames?: string[];
  /** Portfolio companies and their aliases: the LP row's masked step replaces them with company stand-ins. */
  companyNames?: string[];
  /**
   * The surnames of the people on a committed LP's record ("Reyes" for "Dana Reyes"; "Garcia-Lopez" and each part).
   * The fence counts one only in a person's form ("Ms. Reyes", "Reyes, J.", "Reyes from …") or an LP sentence
   * (`surnameMatcher` in shared/ai/lpFence.mjs); the masked step masks it everywhere.
   */
  surnames?: string[];
  /** False when ANY of the records could not be read; the caller must then treat the content as private. */
  readable: boolean;
}

/** Words that name a kind of entity, never the entity: never a short name on their own. */
const GENERIC = new Set(
  ("the of and for a an trust trusts llc lp llp lllp inc incorporated ltd limited co company corp corporation foundation family office offices " +
    "capital partners partnership holdings holding fund funds ventures venture management group endowment investments investment investors " +
    "investor advisors advisers advisory associates retirement pension plan university estate revocable irrevocable living wealth asset assets " +
    "enterprises global international private equity sa ag gmbh plc mr mrs ms dr amount deal term").split(" "),
);
/** Legal-form words at the END of a name, stripped to get the name people say. Narrower than GENERIC: "Ventures" stays. */
const SUFFIX = new Set(
  "the of and trust trusts llc lp llp lllp inc incorporated ltd limited co company corp corporation foundation family office offices fund funds endowment pension plan revocable irrevocable living sa ag gmbh plc".split(" "),
);
/** Shared mailbox domains: a person's address there names nobody's organisation. */
const WEBMAIL = new Set(["gmail.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com"]);
const words = (name: string): string[] => name.split(/[^\p{L}\p{N}'’]+/u).filter((w) => w.length > 0);
const distinctive = (name: string, min: number): string[] => words(name).filter((w) => w.length >= min && !GENERIC.has(w.toLowerCase()));

/** Words after a surname that are not the surname ("Jr", "PhD"). */
const NAME_SUFFIX = new Set("jr sr ii iii iv phd md cfa cpa caia mba jd esq".split(" "));
/**
 * A contact's surname, as people write it with a title: the last word of the label that is not a suffix, kept whole
 * when hyphenated ("Garcia-Lopez") and each hyphen part too. None for a one-word label (that word is the whole name,
 * already matched alone). Pure; exported for its test.
 */
export function contactSurnames(label: string): string[] {
  const tokens = label.trim().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter((w) => w.length > 0);
  while (tokens.length > 1 && NAME_SUFFIX.has(tokens[tokens.length - 1]!.toLowerCase().replace(/\./g, ""))) tokens.pop();
  if (tokens.length < 2) return [];
  const last = tokens[tokens.length - 1]!;
  if (GENERIC.has(last.toLowerCase())) return [];
  const parts = last.split(/[-‐–]/).filter((p) => p.length >= 2 && !GENERIC.has(p.toLowerCase()));
  return [...new Set([last, ...parts])];
}

/**
 * The names a committed LP goes by. An individual is called by the surname; anything else by its first distinctive word
 * ("Quillfeather"), by its name without the entity words ("Quillfeather Harbor") and by its name without its legal suffix
 * ("Texas Ventures"). A one-word short name that is an everyday word or a place ("Texas") is matched by the fence only
 * next to an entity word or in an LP sentence (`COMMON_SHORT_NAMES` in shared/ai/lpFence.mjs). Pure; exported for its test.
 */
export function lpAliases(legalName: string, lpType: string | null): string[] {
  const out = new Set<string>([legalName]);
  const kept = distinctive(legalName, 1);
  if (kept.length > 0) out.add(kept.join(" "));
  // The name without its legal suffix ("Texas Ventures" for "Texas Ventures Fund"): a two-word name matches alone.
  const ws = words(legalName);
  while (ws.length > 1 && SUFFIX.has(ws[ws.length - 1]!.toLowerCase())) ws.pop();
  if (ws.length > 1) out.add(ws.join(" "));
  const longEnough = distinctive(legalName, 4);
  const short = lpType === "INDIVIDUAL" ? longEnough.at(-1) : longEnough[0];
  if (short) out.add(short);
  return [...out];
}

/**
 * THE INITIALS A NAME GOES BY ("QHT" for "Quillfeather Harbor Trust", "MOB" for "Marisol Okonkwo-Brandt"): the first
 * letter of each word (hyphen parts count), with and without the legal suffix, in capitals. Three letters or more only:
 * two letters ("DR") are honorifics and ordinary abbreviations. Masked before every free-lane call. Pure; exported for
 * its test.
 */
export function nameInitials(name: string): string[] {
  const ws = name.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0 && !/^(?:the|of|and|for)$/i.test(w));
  const out = new Set<string>();
  const take = (list: string[]) => {
    const init = list.map((w) => w[0]!.toUpperCase()).join("");
    if (init.length >= 3) out.add(init);
  };
  take(ws);
  const trimmed = [...ws];
  while (trimmed.length > 1 && SUFFIX.has(trimmed[trimmed.length - 1]!.toLowerCase())) trimmed.pop();
  take(trimmed);
  return [...out];
}

export async function committedLps(env: Env, firmScope: string): Promise<CommittedLpList> {
  try {
    const all = async <T>(sql: string): Promise<T[]> => (await env.WP_OS_DB.prepare(sql).bind(firmScope).all<T>()).results ?? [];
    const lps = await all<{ id: string; legal_name: string; lp_type: string | null }>(COMMITTED_LP_SQL);
    const contacts = await all<{ label: string }>(CONTACT_SQL);
    const emails = await all<{ email: string }>(EMAIL_SQL);
    const companies = await all<{ name: string; legal: string | null }>(PORTFOLIO_SQL);
    const aliases = await all<{ alias: string }>(ALIAS_SQL);
    const ok = (n: unknown): n is string => typeof n === "string" && n.trim().length > 0;
    const names = new Set<string>();
    const mask = new Set<string>();
    for (const lp of lps) {
      if (!ok(lp.legal_name)) continue;
      for (const a of lpAliases(lp.legal_name, lp.lp_type)) names.add(a);
      for (const w of distinctive(lp.legal_name, 3)) mask.add(w);
      for (const i of nameInitials(lp.legal_name)) mask.add(i);
    }
    const surnames = new Set<string>();
    for (const c of contacts) {
      if (!ok(c.label)) continue;
      names.add(c.label);
      for (const w of distinctive(c.label, 3)) mask.add(w);
      for (const i of nameInitials(c.label)) mask.add(i);
      for (const sn of contactSurnames(c.label)) {
        surnames.add(sn);
        mask.add(sn);
      }
      // "Reyes, Dana": the reversed form a list or a signature uses.
      const ws = c.label.trim().split(/\s+/);
      if (ws.length >= 2) names.add(`${ws[ws.length - 1]}, ${ws.slice(0, -1).join(" ")}`);
    }
    for (const e of emails) {
      if (!ok(e.email)) continue;
      names.add(e.email);
      const domain = e.email.split("@")[1]?.trim();
      if (domain && domain.includes(".") && !WEBMAIL.has(domain)) names.add(domain);
    }
    const company = new Set<string>();
    for (const c of companies) for (const n of [c.name, c.legal]) if (ok(n)) company.add(n);
    for (const a of aliases) if (ok(a.alias)) company.add(a.alias);
    return { names: [...names], maskNames: [...new Set([...names, ...mask])], companyNames: [...company], surnames: [...surnames], readable: true };
  } catch {
    return { names: [], maskNames: [], companyNames: [], surnames: [], readable: false };
  }
}

/** Is this LP record committed? Unknown record or unreadable tables → true (fail closed). */
export async function isCommittedLp(env: Env, lpRecordId: string | null | undefined): Promise<boolean> {
  if (!lpRecordId) return false;
  try {
    const row = await env.WP_OS_DB.prepare(
      `SELECT r.id FROM lp_record r WHERE r.id = ?1 AND (
           r.status = 'COMMITTED'
        OR EXISTS (SELECT 1 FROM lp_commitment c WHERE c.lp_record_id = r.id AND c.state IN ('SOFT','SIGNED'))
        OR EXISTS (SELECT 1 FROM lp_engagement e WHERE e.lp_record_id = r.id AND e.state = 'COMMITTED')
        OR EXISTS (SELECT 1 FROM lp_opportunity o WHERE o.lp_record_id = r.id AND o.stage = 'COMMITTED'))`,
    )
      .bind(lpRecordId)
      .first<{ id: string }>();
    if (row) return true;
    const exists = await env.WP_OS_DB.prepare("SELECT id FROM lp_record WHERE id = ?1").bind(lpRecordId).first<{ id: string }>();
    // A link to an LP the records do not hold cannot be shown to be a prospect.
    return !exists;
  } catch {
    return true;
  }
}

/**
 * Is this meeting confidential for model routing? Only when it is about a COMMITTED LP. An LP-type meeting
 * with a prospect, or with nobody on record, is not — and any committed LP's name in the text still revokes
 * it at the router (`classifyContent`).
 */
export async function meetingIsConfidential(env: Env, meeting: { lp_record_id: string | null }): Promise<boolean> {
  return isCommittedLp(env, meeting.lp_record_id);
}

export { committedLpNamedIn } from "../../shared/ai/contentClass";
