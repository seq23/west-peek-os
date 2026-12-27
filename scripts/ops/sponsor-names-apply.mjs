// Puts a researched, named contact on sponsor deals held for want of one (NEEDS_NAME), and corrects a contact this
// run wrote earlier where the source page prints a different address. The run is
// scripts/ops/apply-sponsor-names.mjs. Every gate is the Worker's own, imported: personOnPage, personCleared
// (tlc_person_check), pickAddress (the guess rules), addressResult (NeverBounce, stored results never re-bought) and
// takeBack (an unsent draft loses its yes). Nothing here sends mail, and no hold, NeverBounce or approval rule is
// changed.
//
// The one thing that differs from the weekly name search: the app asks a model whether the name is a person,
// which cannot run outside the Worker. A name listed in the input file is that read (a human listed it).
import { NEEDS_NAME, personCleared, personOnPage } from "../../src/worker/services/tlcNamedPerson";
import { brandDomain, DEFAULT_CATCHALL_PATTERN, domainPattern, guessesFor, pickAddress } from "../../src/worker/services/tlcAddressGuess";
import { isRoleInbox } from "../../src/shared/tlc/roleInbox";
import { addressResult } from "../../src/worker/services/tlcVolume";
import { pageTextOf } from "../../src/worker/effects/urlLiveness";
import { takeBack } from "../../src/worker/services/tlcWords";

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

/**
 * The address the page prints for this person, or null: the researched one first, then the name patterns. A shared
 * inbox never counts. The domain is not asked to match: what the person's own page prints is their address.
 */
const printedAmong = (text, emails) =>
  emails.find((e) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e) && !isRoleInbox(e) && printedOn(text, e)) ?? null;

/** A deal the name can go on: the same conditions the app's own name search works from. */
const isHeld = (d) => d.hold_reason === NEEDS_NAME && d.stage === "PROSPECT" && d.stop_reason === null && d.first_sent_at === null;

/**
 * A contact this run wrote itself and nothing has gone to yet: exactly the input's name and source page, on one of
 * the app's name patterns. A contact typed by hand, or answered by a partner, does not carry all three.
 */
function wroteEarlier(d, r) {
  if (d.stage !== "PROSPECT" || d.hold_reason !== null || d.stop_reason !== null || d.first_sent_at !== null) return false;
  const name = r.name.trim();
  const source = r.source_url.trim();
  if (d.contact_name !== name || d.contact_source_url !== source) return false;
  const domain = brandDomain(r.domain, source, d.brand);
  return Boolean(domain) && guessesFor(name, domain).some((g) => g.email === d.contact_email);
}

/**
 * One row at a time. Outcomes: written | would-write | corrected | would-correct | held (a definite no) | unsure
 * (something could not be read, asked or confirmed) | nothing-to-do (nothing held, nothing of ours to correct) |
 * no-such-brand.
 */
export async function applySponsorNames({ env, rows, apply = false, now = new Date(), page = (url) => pageTextOf(url), fetchImpl = fetch }) {
  const db = env.WP_OS_DB;
  const deals = (await db.prepare("SELECT id, brand, stage, hold_reason, stop_reason, first_sent_at, contact_name, contact_email, contact_source_url FROM tlc_deal").bind().all()).results;
  const results = [];
  for (const r of rows) {
    const brand = r.brand.trim();
    const mine = deals.filter((d) => brandKey(d.brand) === brandKey(brand));
    const work = [...mine.filter(isHeld).map((deal) => [one, deal]), ...mine.filter((d) => wroteEarlier(d, r)).map((deal) => [correct, deal])];
    if (mine.length === 0) { results.push({ brand, outcome: "no-such-brand", why: "no deal has this brand name" }); continue; }
    if (work.length === 0) { results.push({ brand, ...NOTHING }); continue; }
    for (const [step, deal] of work) {
      try {
        results.push({ brand, ...(await step({ env, deal, r, apply, now, page, fetchImpl })) });
      } catch (error) {
        results.push({ brand, outcome: "unsure", why: `it failed part way: ${String(error?.message ?? error).slice(0, 200)}` });
      }
    }
  }
  return results;
}

const NOTHING = { outcome: "nothing-to-do", why: "no deal of this brand is held for a name, and no address this run wrote needs correcting" };
const REFUSED_PRINTED = "the page prints this address and NeverBounce refuses it; no guess is written in its place";
/** An answer that lets a printed address through without it having to read valid. */
const notRefused = (result) => result === "valid" || result === "catchall" || result === "unknown";

/** The printed address or nothing: a name pattern never takes its place. Answers in pickAddress's own shape. */
async function printedPick({ env, printed, person, guesses, check, now }) {
  const result = await check(printed);
  if (result === null) return { ok: false, wait: "NeverBounce could not be asked yet" };
  if (!notRefused(result)) return { ok: false, nb: result, why: REFUSED_PRINTED };
  if (result === "valid") return { ok: true, email: printed, nb: result };
  if (result === "catchall" && person.domain) {
    // Where the printed address is also the domain's usual pattern, the app keeps a row that lets it send.
    const pattern = (await domainPattern(env, person.domain)) ?? DEFAULT_CATCHALL_PATTERN;
    if (guesses.find((g) => g.pattern === pattern)?.email === printed) {
      const kept = await pickAddress(env, person, now, async (e) => (e === printed ? result : "invalid"));
      return kept.ok ? { ...kept, nb: result } : kept;
    }
  }
  return { ok: true, email: printed, nb: result, unconfirmed: "the send gate stops the deal at send unless this address reads valid" };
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
  const researched = String(r.guess_email ?? "").trim().toLowerCase();
  // The app's own rule (applyNames): an address the page prints is the address. A guess never takes its place.
  const printed = printedAmong(text, [researched, ...guesses.map((g) => g.email)]);
  if (!printed && guesses.length === 0) return { outcome: "held", page: "pass", why: "no full name and brand domain to work an address out from" };
  // guessesFor never holds a shared inbox, so a researched address is only ever guessed at if it is a personal pattern.
  const fits = guesses.some((g) => g.email === researched);
  const note = printed
    ? `the page prints this address${researched && researched !== printed ? ", used instead of the researched one" : ""}`
    : researched && !fits ? "the researched address fits none of the app's patterns, so it was not tried" : "";

  if (!apply) {
    const address = printed ?? (fits ? researched : guesses[0].email);
    const stored = await db.prepare("SELECT result FROM tlc_address_check WHERE email = ?1").bind(address).first();
    if (printed && stored && !notRefused(stored.result)) return { outcome: "held", page: "pass", address, nb: stored.result, why: REFUSED_PRINTED, note };
    const passedOver = !printed && stored && stored.result !== "valid" && stored.result !== "catchall";
    return { outcome: "would-write", page: "pass", address, nb: stored?.result ?? "not checked", note: [note, passedOver ? "that address is refused already, the next pattern is tried on --apply" : ""].filter(Boolean).join("; ") };
  }

  const check = (email) => addressResult(env, email, now, fetchImpl);
  const person = { name, domain };
  let pick = null;
  if (printed) pick = await printedPick({ env, printed, person, guesses, check, now });
  else {
    // The researched address first: every other pattern is passed over (unasked, nothing stored) on this first round.
    if (fits) pick = await pickAddress(env, person, now, async (email) => (email === researched ? check(email) : "invalid"));
    if (!pick || (!pick.ok && !("wait" in pick))) pick = await pickAddress(env, person, now, check);
  }
  if (!pick.ok) {
    if ("wait" in pick) return { outcome: "unsure", page: "pass", why: pick.wait, note };
    return { outcome: "held", page: "pass", ...(pick.nb ? { address: printed, nb: pick.nb } : {}), why: pick.why, note };
  }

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
  await db.prepare("UPDATE OR IGNORE tlc_deal SET contact_name = ?2, contact_email = ?3, contact_source_url = ?4, hold_reason = NULL, next_send_at = ?5, updated_at = ?5 WHERE id = ?1 AND hold_reason = 'NEEDS_NAME' AND stop_reason IS NULL AND first_sent_at IS NULL")
    .bind(deal.id, name, pick.email, source, at).run();
  const back = await db.prepare("SELECT contact_email, hold_reason FROM tlc_deal WHERE id = ?1").bind(deal.id).first();
  const differs = !printed && researched && pick.email !== researched
    ? `chosen address differs from the researched one${pick.kind === "CATCHALL" ? " (the domain accepts every address, so NeverBounce cannot tell them apart)" : ""}`
    : "";
  const found = { page: "pass", address: pick.email, nb: pick.nb ?? (pick.kind === "CATCHALL" ? "catchall" : "valid"), note: [note, differs, pick.unconfirmed].filter(Boolean).join("; ") };
  if (back?.contact_email !== pick.email || back?.hold_reason !== null) {
    return { ...found, outcome: "held", why: "not written: read back unchanged, most likely the address is already another brand's in that club" };
  }
  return { ...found, outcome: "written" };
}

/**
 * A contact this run wrote, where the source page prints a different address: the printed one replaces it, and an
 * unsent email to the old one loses its yes.
 */
async function correct({ env, deal, r, apply, now, page, fetchImpl }) {
  const db = env.WP_OS_DB;
  const name = r.name.trim();
  const source = r.source_url.trim();
  const text = /^https?:\/\//.test(source) ? await page(source).catch(() => null) : null;
  if (!text) return { outcome: "unsure", page: "unreadable", why: "the source page could not be read, so the address is left as it is" };
  if (!personOnPage(text, name)) return { outcome: "held", page: "fail", why: "the page no longer shows this name with a partnership, brand or events role, so the address is left as it is" };
  const domain = brandDomain(r.domain, source, deal.brand);
  const guesses = guessesFor(name, domain);
  const printed = printedAmong(text, [String(r.guess_email ?? "").trim().toLowerCase(), ...guesses.map((g) => g.email)]);
  const was = deal.contact_email;
  // An address the page prints is never replaced, whichever one it is.
  if (!printed || printedOn(text, was)) return { ...NOTHING };
  const note = `the page prints this address; it replaces ${was}, which this run wrote`;
  const keeps = `the deal still carries ${was}`;

  if (!apply) {
    const stored = await db.prepare("SELECT result FROM tlc_address_check WHERE email = ?1").bind(printed).first();
    if (stored && !notRefused(stored.result)) return { outcome: "held", page: "pass", address: printed, nb: stored.result, why: `${REFUSED_PRINTED}; ${keeps}` };
    return { outcome: "would-correct", page: "pass", address: printed, nb: stored?.result ?? "not checked", note };
  }

  const check = (email) => addressResult(env, email, now, fetchImpl);
  const pick = await printedPick({ env, printed, person: { name, domain }, guesses, check, now });
  if (!pick.ok) {
    if ("wait" in pick) return { outcome: "unsure", page: "pass", why: `${pick.wait}; ${keeps}` };
    return { outcome: "held", page: "pass", ...(pick.nb ? { address: printed, nb: pick.nb } : {}), why: `${pick.why}; ${keeps}` };
  }

  // Checked before any draft is withdrawn: a correction that cannot be written must not cost the draft its yes.
  const taken = await db.prepare("SELECT 1 AS x FROM tlc_deal o JOIN tlc_deal d ON d.event_id = o.event_id WHERE d.id = ?1 AND o.id <> ?1 AND o.contact_email = ?2 LIMIT 1").bind(deal.id, printed).first();
  if (taken) return { outcome: "held", page: "pass", address: printed, nb: pick.nb, why: `not written: the address is already another brand's in that club; ${keeps}` };

  // Before the contact changes: stopped part way, the rerun still sees the old address and does both again.
  const drafts = (await db.prepare(
    "SELECT m.id, m.effect_request_id, m.approval_card_id, m.held_reason FROM tlc_drip_message m JOIN external_effect_request r ON r.id = m.effect_request_id WHERE m.deal_id = ?1 AND m.state <> 'SENT' AND r.executed_at IS NULL AND lower(trim(r.destination)) <> ?2",
  ).bind(deal.id, printed).all()).results.filter((m) => !/^(WITHDRAWN|KILLED)/.test(m.held_reason ?? ""));
  for (const m of drafts) await takeBack(env, { drip: m.id }, m, "the contact address was corrected to the one the source page prints", now);

  // OR IGNORE: another brand may have taken the address since it was checked above.
  await db.prepare("UPDATE OR IGNORE tlc_deal SET contact_email = ?2, updated_at = ?3 WHERE id = ?1 AND contact_email = ?4 AND first_sent_at IS NULL")
    .bind(deal.id, printed, now.toISOString(), was).run();
  const back = await db.prepare("SELECT contact_email FROM tlc_deal WHERE id = ?1").bind(deal.id).first();
  const withdrawn = drafts.length ? `${drafts.length} unsent draft to the old address withdrawn` : "";
  const found = { page: "pass", address: printed, nb: pick.nb, note: [note, withdrawn, pick.unconfirmed].filter(Boolean).join("; ") };
  if (back?.contact_email !== printed) return { ...found, outcome: "held", why: `not written: read back unchanged, most likely the address is already another brand's in that club; ${keeps}` };
  return { ...found, outcome: "corrected" };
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
