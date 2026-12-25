/**
 * What the sponsor plan loader and its compare script share: reading the private plan file, the private contacts file,
 * and the database. The words and the addresses live outside this public repository; only their shape is here.
 *
 * The plan file: a "## Email 1..." section holding one "Every email ends: a / b / c" line, then one block per brand,
 * "### Brand, Person. Subject: words" followed by the email exactly as it goes, up to the next heading.
 * The contacts file (JSON): { price_usd, keep_usd, contacts: [{ brand, name, email, source, category?, why? }] }.
 *
 * The long list (--list): a "## Emails" section holding one "Every email ends with this:" fenced block, then per person
 * "### Company: Person", "To: address", "Subject: words", an optional "Check: ..." note and the body in a fenced block.
 * Its table rows ("| # | Company | Person | Title | Address | Address source | Reason source | Topic | Evening and
 * seat |", the last written "2, the terms") give each address its published source, evening (1 to 4) and seat.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export function readContacts(path) {
  const o = JSON.parse(readFileSync(path, "utf8"));
  const contacts = Array.isArray(o.contacts) ? o.contacts : null;
  if (!contacts) throw new Error("the contacts file has no contacts list");
  for (const c of contacts) {
    const ok = c.brand?.trim() && c.name?.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email ?? "") && /^https:\/\//.test(c.source ?? "");
    if (!ok) throw new Error(`the contact for ${c.brand || "(no brand)"} needs a brand, a name, an email and an https source page`);
  }
  if (![o.price_usd, o.keep_usd].every((n) => Number.isInteger(n) && n > 0)) throw new Error("the contacts file needs price_usd and keep_usd, whole dollars");
  return { priceUsd: o.price_usd, keepUsd: o.keep_usd, contacts };
}

/** The pairs to keep apart: {"keep_apart": [["Brand A", "Brand B"], ...]}. The loader refuses anything else. */
export function readKeepApart(path) {
  const file = JSON.parse(readFileSync(path, "utf8"));
  return { apart: file.keep_apart, elsewhere: file.elsewhere ?? [] };
}

export const sqlText = (s) => (s === null || s === undefined ? "NULL" : `'${String(s).replace(/'/g, "''")}'`);

/** The live West Peek database, or the local one with { local: true }. Returns the rows of one statement. */
export function wranglerSql({ local = false } = {}) {
  const where = local ? ["--local"] : ["--env", "production", "--remote"];
  return (sql) => {
    const out = execFileSync("npx", ["wrangler", "d1", "execute", "west-peek-os-db", ...where, "--json", "--command", sql],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
    return JSON.parse(out)[0].results;
  };
}

/** `--name value` pairs and bare `--flag`s. */
export function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) { o[argv[i].slice(2)] = next; i++; } else o[argv[i].slice(2)] = true;
  }
  return o;
}
