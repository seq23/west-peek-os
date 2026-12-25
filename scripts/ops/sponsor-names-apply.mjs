// Puts a researched, named contact on sponsor deals held for want of one (NEEDS_NAME). The run is
// scripts/ops/apply-sponsor-names.mjs. Every gate is the Worker's own, imported: personOnPage, personCleared
// (tlc_person_check), pickAddress (the guess rules) and addressResult (NeverBounce, stored results never re-bought).
// Nothing here sends mail, and no hold, NeverBounce or approval rule is changed.
//
// The one thing that differs from the weekly name search: the app asks a model whether the name is a person,
// which cannot run outside the Worker. A name listed in the input file is that read (a human listed it).
import { NEEDS_NAME, personCleared, personOnPage } from "../../src/worker/services/tlcNamedPerson";
import { brandDomain, DEFAULT_CATCHALL_PATTERN, domainPattern, guessesFor, pickAddress } from "../../src/worker/services/tlcAddressGuess";
import { isRoleInbox } from "../../src/shared/tlc/roleInbox";
import { addressResult } from "../../src/worker/services/tlcVolume";
import { pageTextOf } from "../../src/worker/effects/urlLiveness";

const brandKey = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/** The input rows, or why they cannot be used. Never quotes a row: the file is private. */
export function readRows(text) {
  let rows;
  try { rows = JSON.parse(text); } catch { return { ok: false, why: "the input file is not JSON" }; }
  if (!Array.isArray(rows) || rows.length === 0) return { ok: false, why: "the input file holds no list of contacts" };
  const seen = new Set();
  for (const [i, r] of rows.entries()) {
    if (![r?.brand, r?.name, r?.source_url].every((v) => typeof v === "string" && v.trim())) return { ok: false, why: `entry ${i + 1} is missing brand, name or source_url` };
    if (seen.has(brandKey(r.brand))) return { ok: false, why: `entry ${i + 1} repeats a brand` };
    seen.add(brandKey(r.brand));
  }
  return { ok: true, rows };
}

/** Is this exact address written on the page? (Not as the tail of a longer one.) */
const printedOn = (text, email) =>
  new RegExp(`(?<![a-z0-9._%+-])${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\.?[a-z0-9-])`, "i").test(text);

/** A deal the name can go on: the same conditions the app's own name search works from. */
const isHeld = (d) => d.hold_reason === NEEDS_NAME && d.stage === "PROSPECT" && d.stop_reason === null && d.first_sent_at === null;

/**
 * One row at a time. Outcomes: written | would-write | held (a definite no) | unsure (something could not be read,
 * asked or confirmed) | nothing-to-do (no deal of that brand is held) | no-such-brand.
 */
export async function applySponsorNames({ env, rows, apply = false, now = new Date(), page = (url) => pageTextOf(url), fetchImpl = fetch }) {
  const db = env.WP_OS_DB;
  const deals = (await db.prepare("SELECT id, brand, stage, hold_reason, stop_reason, first_sent_at FROM tlc_deal").bind().all()).results;
  const results = [];
  for (const r of rows) {
    const brand = r.brand.trim();
    const mine = deals.filter((d) => brandKey(d.brand) === brandKey(brand));
    const held = mine.filter(isHeld);
    if (mine.length === 0) { results.push({ brand, outcome: "no-such-brand", why: "no deal has this brand name" }); continue; }
    if (held.length === 0) { results.push({ brand, outcome: "nothing-to-do", why: "no deal of this brand is held for a name" }); continue; }
    for (const deal of held) {
      try {
        results.push({ brand, ...(await one({ env, deal, r, apply, now, page, fetchImpl })) });
      } catch (error) {
        results.push({ brand, outcome: "unsure", why: `it failed part way: ${String(error?.message ?? error).slice(0, 200)}` });
      }
    }
  }
  return results;
}

async function one({ env, deal, r, apply, now, page, fetchImpl }) {
  const db = env.WP_OS_DB;
  const name = r.name.trim();
  const source = r.source_url.trim();
  const text = /^https?:\/\//.test(source) ? await page(source).catch(() => null) : null;
  if (!text) return { outcome: "unsure", page: "unreadable", why: "the source page could not be read" };
  // Before any NeverBounce credit is spent.
  if (!personOnPage(text, name)) return { outcome: "held", page: "fail", why: "the page does not show this name with a partnership, brand or events role" };

  const domain = brandDomain(r.domain, source, deal.brand);
  const guesses = domain ? guessesFor(name, domain) : [];
  if (guesses.length === 0) return { outcome: "held", page: "pass", why: "no full name and brand domain to work an address out from" };
  const researched = String(r.guess_email ?? "").trim().toLowerCase();
  // guessesFor never holds a shared inbox, so a researched address is only ever tried if it is a personal pattern.
  const fits = guesses.some((g) => g.email === researched);
  // The app's own rule (applyNames): an address the page prints is the address. A guess never takes its place.
  const printed = researched.endsWith(`@${domain}`) && !isRoleInbox(researched) && printedOn(text, researched);
  const note = printed ? "the page prints this address" : researched && !fits ? "the researched address fits none of the app's patterns, so it was not tried" : "";

  if (!apply) {
    const address = fits || printed ? researched : guesses[0].email;
    const stored = await db.prepare("SELECT result FROM tlc_address_check WHERE email = ?1").bind(address).first();
    if (stored && stored.result !== "valid" && stored.result !== "catchall") {
      return { outcome: "would-write", page: "pass", address, nb: stored.result, note: [note, "that address is refused already, the next pattern is tried on --apply"].filter(Boolean).join("; ") };
    }
    return { outcome: "would-write", page: "pass", address, nb: stored?.result ?? "not checked", note };
  }

  const check = (email) => addressResult(env, email, now, fetchImpl);
  const person = { name, domain };
  let pick = null;
  if (printed) {
    const result = await check(researched);
    if (result === null) return { outcome: "unsure", page: "pass", why: "NeverBounce could not be asked yet", note };
    if (result === "valid") pick = { ok: true, email: researched, kind: "VALID" };
    else if (result !== "invalid" && result !== "disposable") {
      // On a domain that accepts everything the app sends a first email only to the address it works out itself.
      const pattern = (await domainPattern(env, domain)) ?? DEFAULT_CATCHALL_PATTERN;
      const usual = guesses.find((g) => g.pattern === pattern);
      if (result !== "catchall" || usual?.email !== researched) {
        return { outcome: "held", page: "pass", address: researched, nb: result, why: "not written: the page prints this address, NeverBounce cannot confirm it and the app would only send to a different one", note };
      }
    }
  }
  // The researched address first: every other pattern is passed over (unasked, nothing stored) on this first round.
  if (!pick && fits) pick = await pickAddress(env, person, now, async (email) => (email === researched ? check(email) : "invalid"));
  if (!pick || (!pick.ok && !("wait" in pick))) pick = await pickAddress(env, person, now, check);
  if (!pick.ok) return "wait" in pick ? { outcome: "unsure", page: "pass", why: pick.wait, note } : { outcome: "held", page: "pass", why: pick.why, note };

  const cleared = await personCleared(
    env,
    { contact_name: name, contact_email: pick.email, contact_source_url: source, brand: deal.brand },
    true,
    now,
    { person: async () => true, page: async () => text },
  );
  if (!cleared.ok) return "wait" in cleared ? { outcome: "unsure", page: "pass", why: cleared.wait, note } : { outcome: "held", page: "pass", why: cleared.needsName, note };

  const at = now.toISOString();
  await db.prepare("UPDATE tlc_deal SET name_checked_at = ?2 WHERE id = ?1").bind(deal.id, at).run();
  // The app's own write (applyNames). OR IGNORE: the address may already be another brand's in this club.
  await db.prepare("UPDATE OR IGNORE tlc_deal SET contact_name = ?2, contact_email = ?3, contact_source_url = ?4, hold_reason = NULL, next_send_at = ?5, updated_at = ?5 WHERE id = ?1")
    .bind(deal.id, name, pick.email, source, at).run();
  const back = await db.prepare("SELECT contact_email, hold_reason FROM tlc_deal WHERE id = ?1").bind(deal.id).first();
  const differs = researched && pick.email !== researched
    ? [note, `chosen address differs from the researched one${pick.kind === "CATCHALL" ? " (the domain accepts every address, so NeverBounce cannot tell them apart)" : ""}`].filter(Boolean).join("; ")
    : note;
  const found = { page: "pass", address: pick.email, nb: pick.kind === "CATCHALL" ? "catchall" : "valid", note: differs };
  if (back?.contact_email !== pick.email || back?.hold_reason !== null) {
    return { ...found, outcome: "held", why: "not written: read back unchanged, most likely the address is already another brand's in that club" };
  }
  return { ...found, outcome: "written" };
}

/** One line a brand, for the person running it. */
export const lineFor = (r) =>
  [
    r.brand,
    r.page ? `page check ${r.page}` : "",
    r.address ? `${r.address} (NeverBounce: ${r.nb})` : "",
    r.outcome,
    r.why ?? "",
    r.note ?? "",
  ].filter(Boolean).join(" | ");
