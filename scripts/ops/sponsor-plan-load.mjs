/**
 * LOAD THE SPONSOR PLAN'S FIRST EMAILS (24 Dec 2026). Puts each brand that has a named person's address into one
 * evening, with email 1 word for word from the private input file. It loads email 1 and nothing else: follow-ups and
 * answers are Wren's, and the app holds them. It sends nothing; every email 1 still waits for a partner's yes.
 * The command is load-sponsor-plan.mjs.
 *
 * --list is the long sponsor list. One run loads one of its four evenings into one evening in the app; the price still
 * comes from --contacts. With --plan or --list, a brand is loaded only when a stored NeverBounce "valid" answer exists
 * for its address; on the list it also needs a published source. Whoever is not loaded for either reason is counted.
 * This script runs no address check of its own (each one costs a credit); check-sponsor-addresses.mjs buys and stores
 * those answers first.
 *
 * It refuses, before writing anything: an evening that is cancelled, done or past (Central time); no pairs-to-keep-apart
 * file; and a load that would put two brands of one kept-apart group on the same evening.
 *
 * Without --apply it only reads and says what it would do. Run it again any time: it adds nothing twice, and it never
 * overwrites words or a price already stored. Each deal is added held, given its words, then released, so the send pass
 * never sees a plan brand without the plan's words. Check the result with compare-sponsor-plan.mjs.
 * Code 0 done (or the dry run read everything), 2 something was refused, could not be read or written, or no brand was
 * loaded and none already was.
 */
import { randomUUID } from "node:crypto";
import { centralDay } from "../../src/shared/centralDay.ts";
import { isRoleInbox } from "../../src/shared/tlc/roleInbox.ts";
import { sqlText as q } from "./sponsor-plan-source.mjs";

const LOADING = "PLAN_LOADING";
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const LIST_WHY = "named on the sponsor list for this evening";

/** A brand's name as it is compared: case and extra spaces do not make a second brand. */
const same = (brand) => brand.trim().replace(/\s+/g, " ").toLowerCase();

function oneEach(emails, file) {
  const names = emails.map((e) => same(e.brand));
  const twice = emails.find((e, i) => names.indexOf(names[i]) !== i);
  if (twice) throw new Error(`the ${file} has two emails for ${twice.brand}; one brand gets one email 1`);
}

/** Every brand's email 1 in the plan file, each ending with the file's own "Every email ends" lines. */
export function planEmails(doc) {
  const section = /^## Email 1\b.*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(doc)?.[1];
  const ends = /^Every email ends:\s*(.+)$/m.exec(section ?? "")?.[1];
  if (!ends) throw new Error('the plan file has no "## Email 1" section with an "Every email ends:" line');
  const parts = ends.split(" / ").map((p) => p.trim()).filter(Boolean);
  const out = [...section.matchAll(/^### ([^,\n]+), ([^\n]+?)\. Subject: (.+)$([\s\S]*?)(?=^### |(?![\s\S]))/gm)].map((m) => {
    const words = m[4].trim();
    const optOut = parts.findIndex((p) => p.startsWith("Not for you?"));
    const sign = optOut < 0 ? [parts.join("\n")] : [parts.slice(0, optOut).join("\n"), ...parts.slice(optOut)];
    return { brand: m[1].trim(), person: m[2].trim(), subject: m[3].trim(), words, body: [words, ...sign].join("\n\n") };
  });
  if (!out.length || out.some((e) => !e.words)) throw new Error("the plan file has no brand emails, or an empty one");
  oneEach(out, "plan");
  return out;
}

/**
 * Every email on the long list: its "## Emails" blocks, each body ending with the list's own sign-off block, joined to
 * its table row by address. The row gives the published source, the list's evening and the seat (stored as the
 * category, so the app never has two brands after one seat at once).
 */
export function listEmails(doc) {
  const section = /^## Emails[ \t]*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(doc)?.[1];
  const sign = /^Every email ends with this:\s*^```[^\n]*\n([\s\S]*?)^```/m.exec(section ?? "")?.[1]?.trim();
  if (!sign) throw new Error('the list has no "## Emails" section with an "Every email ends with this:" block');

  const rows = new Map();
  for (const line of doc.split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 11 || !/^\d+$/.test(cells[1])) continue;
    const seat = /^([1-4]),\s*(.+)$/.exec(cells[9]);
    if (seat) rows.set(cells[5].toLowerCase(), { source: cells[6], evening: Number(seat[1]), seat: seat[2].trim() });
  }

  const out = [];
  for (const block of section.split(/^### /m).slice(1)) {
    const subject = /^Subject:[ \t]*(.+)$/m.exec(block)?.[1]?.trim();
    if (!subject) continue;
    const heading = block.slice(0, block.indexOf("\n"));
    const at = heading.indexOf(": ");
    const words = /^```[^\n]*\n([\s\S]*?)^```/m.exec(block)?.[1]?.trim();
    if (at < 1 || !words) throw new Error(`the list's email "${heading}" has no "Company: Person" heading or no body`);
    const brand = heading.slice(0, at).trim();
    const person = heading.slice(at + 2).trim();
    const address = /^To:[ \t]*(\S+@\S+)/m.exec(block)?.[1]?.toLowerCase() ?? null;
    const row = address ? rows.get(address) : undefined;
    const contact = row && /^https:\/\/\S+$/.test(row.source) ? { brand, email: address, name: person, source: row.source, category: row.seat, why: LIST_WHY } : null;
    const check = /^Check:[ \t]*(.+)$/m.exec(block)?.[1]?.trim() ?? null;
    out.push({ brand, person, subject, words, body: `${words}\n\n${sign}`, address, contact, evening: row?.evening ?? null, check });
  }
  if (!out.length) throw new Error("the list has no emails");
  oneEach(out, "list");
  return out;
}

/**
 * The list's own "Pairs to keep apart:" line against --apart, so a pair she wrote cannot be left out of the file. Clauses
 * end at ";" and brackets are side notes. A brand named in a clause must share a group with another brand of that clause.
 * Names only: what a clause means stays hers ("any two of three" is not told apart from a chain). `unread` holds the
 * clauses naming fewer than two brands we know.
 */
export function listPairs(doc, apart, names) {
  const line = /^Pairs to keep apart:[ \t]*(.+)$/im.exec(doc)?.[1]?.trim();
  if (!line) return null;
  const out = { missing: [], unread: [] };
  if (/^none\.?$/i.test(line)) return out;
  const longestFirst = [...new Map(names.map((b) => [same(b), b.trim()])).values()].sort((a, b) => b.length - a.length);
  const clauses = line.replace(/\([^()]*\)/g, " ").split(";").map((c) => c.trim()).filter(Boolean);
  for (const [i, clause] of clauses.entries()) {
    let left = clause;
    const named = [];
    for (const brand of longestFirst) {
      const whole = new RegExp(`(?<![\\p{L}\\p{N}])${brand.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu");
      if (!whole.test(left)) continue;
      named.push(brand);
      left = left.replace(whole, " | ");
    }
    if (named.length < 2) { out.unread.push(i + 1); continue; }
    const paired = (b) => apart.some((g) => g.map(same).includes(same(b)) && named.some((o) => same(o) !== same(b) && g.map(same).includes(same(o))));
    const alone = named.filter((b) => !paired(b));
    if (alone.length) out.missing.push(named.join(" and "));
  }
  return out;
}

export async function loadSponsorPlan({ run, event, doc, list, evening, contacts, apart, elsewhere = [], apply = false, now = new Date(), newId = () => `tld_${randomUUID()}` }) {
  const lines = [];
  const stop = (name, why) => ({ code: 2, lines: [...lines, `NAMED STOP [${name}] ${why}`] });
  try {
    const fromList = list !== undefined;
    if (fromList && ![1, 2, 3, 4].includes(evening)) return stop("WHICH_EVENING", "the list has four evenings; say which one (1 to 4); nothing was written");
    const groups = Array.isArray(apart) && apart.every((g) => Array.isArray(g) && g.length > 1 && g.every((b) => typeof b === "string" && b.trim()));
    if (!groups) return stop("KEEP_APART_MISSING", 'say which brands to keep apart (--apart, a file with "keep_apart": groups of two or more brand names; an empty list if none); nothing was written');
    const emails = fromList ? listEmails(list) : planEmails(doc);
    const [ev] = await run(`SELECT status, stage, event_date, confirmed_date, dropped_at FROM tlc_event WHERE id = ${q(event)}`);
    if (!ev) return stop("NO_SUCH_EVENING", `no evening has the id ${event}; nothing was written`);
    if (ev.status === "CANCELLED" || ev.stage === "CANCELLED" || ev.dropped_at) return stop("EVENING_CANCELLED", `${event} is cancelled; nothing was written`);
    const day = String(ev.confirmed_date ?? ev.event_date).slice(0, 10);
    const today = centralDay(now);
    if (ev.status === "DONE" || ev.stage === "DONE" || day < today) return stop("EVENING_PAST", `${event} (${day}) is over, today is ${today}; nothing was written`);

    const price = JSON.stringify({ price_usd: contacts.priceUsd, keep_usd: contacts.keepUsd });
    const [stored] = await run("SELECT value FROM tlc_setting WHERE key = 'sponsor_plan'");
    if (stored && stored.value !== price) return stop("PRICE_DIFFERS", "a different plan price is already stored; change it on purpose, not by loading; nothing was written");

    const unknown = fromList ? [] : contacts.contacts.filter((c) => !emails.some((e) => e.brand === c.brand));
    if (unknown.length) return stop("CONTACT_WITHOUT_EMAIL", `the plan has no email 1 for ${unknown.map((c) => c.brand).join(", ")}; nothing was written`);

    const noAddress = [], noSource = [], unverified = [], adding = [], notes = [];
    let loaded = 0, there = 0, problems = 0, otherEvening = 0;
    const inPlay = `event_id = ${q(event)} AND stage NOT IN ('DECLINED','STOPPED') AND stop_reason IS NULL`;
    const [{ n }] = await run(`SELECT COUNT(*) AS n FROM tlc_deal WHERE ${inPlay} AND hold_reason IS NULL`);
    for (const email of emails) {
      const contact = fromList ? email.contact : contacts.contacts.find((c) => c.brand === email.brand);
      if (!contact) { (fromList && email.address ? noSource : noAddress).push(email.brand); continue; }
      if (fromList && email.evening !== evening) { otherEvening++; continue; }
      const address = contact.email.trim().toLowerCase();
      const skip = (why) => { problems++; notes.push(`${email.brand}: NOT loaded, ${why}`); };
      if (isRoleInbox(address)) { skip("the address is a shared inbox, not a named person"); continue; }

      const [out] = await run(`SELECT 1 AS x FROM tlc_deal WHERE stop_reason = 'UNSUBSCRIBED' AND (lower(contact_email) = ${q(address)} OR lower(trim(brand)) = ${q(email.brand.toLowerCase())}) LIMIT 1`);
      if (out) { skip("this brand or address asked us to stop"); continue; }

      const deals = await run(`SELECT id, contact_email, drip_step, first_sent_at, stop_reason, hold_reason FROM tlc_deal WHERE event_id = ${q(event)} AND lower(trim(brand)) = ${q(email.brand.toLowerCase())}`);
      const deal = deals.find((d) => d.contact_email.toLowerCase() === address);
      if (!deal && deals.length) { skip("the evening already has this brand under another address"); continue; }
      if (deal && (deal.first_sent_at || deal.drip_step > 0 || deal.stop_reason)) { skip("it has already been emailed or stopped"); continue; }
      if (deal?.hold_reason && deal.hold_reason !== LOADING) { skip(`it is held: ${deal.hold_reason}`); continue; }

      const [words] = deal ? await run(`SELECT subject, body FROM tlc_words WHERE deal_id = ${q(deal.id)} AND slot = 'E1'`) : [];
      if (words && (words.subject !== email.subject || words.body !== email.body)) { skip("different words are already stored for it"); continue; }
      if (words && !deal.hold_reason) { there++; notes.push(`${email.brand}: already loaded`); continue; }

      const [checked] = await run(`SELECT result FROM tlc_address_check WHERE email = ${q(address)}`);
      if (checked?.result !== "valid") { unverified.push(email.brand); continue; }
      // A brand already released into the evening is in the count; a new or half-loaded one adds to it.
      if (!deal && n + adding.filter((a) => !a.deal || a.deal.hold_reason).length >= 10) { skip("the evening already has 10 brands in play"); continue; }
      if (email.check) notes.push(`${email.brand}: check before approving: ${email.check}`);
      adding.push({ email, contact, address, deal });
    }

    const seated = (await run(`SELECT brand FROM tlc_deal WHERE ${inPlay}`)).map((d) => d.brand);
    const onEvening = new Set([...seated, ...adding.map((a) => a.email.brand)].map(same));
    const together = apart.map((group) => group.filter((b) => onEvening.has(same(b)))).filter((g) => new Set(g.map(same)).size > 1);
    if (together.length) {
      return stop("KEPT_APART", `${together.map((g) => g.join(" and ")).join("; ")} must not be on the same evening (${event}, counting who is already on it); nothing was written`);
    }
    // A brand seated on another evening is a real name too: one keep-apart file serves all four evenings.
    const anywhere = (await run("SELECT DISTINCT brand FROM tlc_deal")).map((d) => d.brand);
    // `elsewhere` is the file's own statement that a name is real though neither here nor seated yet.
    const known = new Set([...anywhere, ...elsewhere, ...emails.map((e) => e.brand)].map(same));
    const unknownNames = [...new Set(apart.flat().filter((b) => !known.has(same(b))))];
    if (fromList && unknownNames.length) return stop("KEEP_APART_UNKNOWN_BRAND", `not on the list, on any evening or in the file's "elsewhere", so the rule would never apply: ${unknownNames.join(", ")}; nothing was written`);
    if (unknownNames.length) notes.push(`kept-apart names this plan does not have: ${unknownNames.join(", ")}`);
    if (fromList) {
      const pairs = listPairs(list, apart, [...anywhere, ...elsewhere, ...emails.map((e) => e.brand), ...apart.flat()]);
      if (!pairs) return stop("PAIRS_LINE_MISSING", 'the list has no "Pairs to keep apart:" line (write "Pairs to keep apart: none" if there are none); nothing was written');
      if (pairs.unread.length) return stop("PAIR_NOT_READ", `clause ${pairs.unread.join(", ")} of the list's "Pairs to keep apart:" line does not name two brands we know; nothing was written`);
      if (pairs.missing.length) return stop("KEEP_APART_INCOMPLETE", `the list keeps these apart and --apart does not: ${pairs.missing.join("; ")}; nothing was written`);
    }

    if (!stored) {
      lines.push(apply ? "price: stored" : "price: would store");
      if (apply) await run(`INSERT OR IGNORE INTO tlc_setting (key, value, set_by, set_at) VALUES ('sponsor_plan', ${q(price)}, 'load-sponsor-plan', ${NOW})`);
    } else lines.push("price: already stored");
    lines.push(...notes);

    for (const { email, contact, address, deal: found } of adding) {
      if (!apply) { loaded++; lines.push(`${email.brand}: would load email 1`); continue; }
      let deal = found;
      if (!deal) {
        deal = { id: newId() };
        await run(`INSERT INTO tlc_deal (id, event_id, brand, category, contact_name, contact_email, contact_source_url, why_fit, hold_reason) VALUES (${[deal.id, event, email.brand, contact.category ?? null, contact.name, address, contact.source, contact.why ?? null, LOADING].map(q).join(", ")})`);
      }
      await run(`INSERT OR IGNORE INTO tlc_words (deal_id, slot, subject, body) VALUES (${q(deal.id)}, 'E1', ${q(email.subject)}, ${q(email.body)})`);
      const [back] = await run(`SELECT subject, body FROM tlc_words WHERE deal_id = ${q(deal.id)} AND slot = 'E1'`);
      if (back?.subject !== email.subject || back?.body !== email.body) return stop("WORDS_NOT_CONFIRMED", `${email.brand}'s words did not read back; it stays held`);
      await run(`UPDATE tlc_deal SET hold_reason = NULL, next_send_at = COALESCE(next_send_at, ${NOW}), updated_at = ${NOW} WHERE id = ${q(deal.id)}`);
      loaded++;
      lines.push(`${email.brand}: loaded email 1`);
    }
    const named = (rows) => (rows.length ? ` (${rows.join(", ")})` : "");
    const counts = [`${loaded} ${apply ? "loaded" : "to load"}`, `${there} already loaded`, `${problems} refused`, `${noAddress.length} with no address${named(noAddress)}`];
    if (fromList) counts.push(`${noSource.length} with no published source${named(noSource)}`);
    counts.push(`${unverified.length} with an address not verified${named(unverified)}`);
    if (fromList) counts.push(`${otherEvening} for another evening`);
    lines.push(`${emails.length} brands in the ${fromList ? "list" : "plan"}: ${counts.join(", ")}.`);
    if (!apply) lines.push("Dry run: nothing was written. Add --apply to load.");
    lines.push("Nothing was sent. No address check was run; only an address already stored as valid is loaded.");
    const nothing = loaded + there === 0;
    if (nothing) lines.push(`NAMED STOP [NOTHING_LOADED] no brand was ${apply ? "loaded" : "found to load"} and none is already loaded`);
    return { code: problems || nothing ? 2 : 0, lines };
  } catch (err) {
    return stop("SPONSOR_PLAN_NOT_LOADED", `${String(err?.message ?? err).slice(0, 200)}; run the dry run again to see what is stored`);
  }
}
