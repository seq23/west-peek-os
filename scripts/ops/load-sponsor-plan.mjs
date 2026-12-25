#!/usr/bin/env node
/**
 * LOAD THE SPONSOR PLAN'S FIRST EMAILS (24 Dec 2026). Puts each brand that has a named person's address into one
 * evening, with email 1 word for word from the private plan file. It loads email 1 and nothing else: follow-ups and
 * answers are Wren's, and the app holds them. It sends nothing; every email 1 still waits for a partner's yes.
 *
 *   node scripts/ops/load-sponsor-plan.mjs --event <evening id> --plan <plan.md> --contacts <contacts.json> [--apply] [--local]
 *
 * Without --apply it only reads and says what it would do. Run it again any time: it adds nothing twice, and it never
 * overwrites words or a price already stored. Each deal is added held, given its words, then released, so the send pass
 * never sees a plan brand without the plan's words. Check the result with compare-sponsor-plan.mjs.
 * Exit 0 done (or the dry run read everything), 2 something could not be read, written or agreed.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isRoleInbox } from "../../src/shared/tlc/roleInbox.ts";
import { args, readContacts, sqlText as q, wranglerSql } from "./sponsor-plan-source.mjs";

const LOADING = "PLAN_LOADING";
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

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
  return out;
}

export async function loadSponsorPlan({ run, event, doc, contacts, apply = false, newId = () => `tld_${randomUUID()}` }) {
  const lines = [];
  const stop = (name, why) => ({ code: 2, lines: [...lines, `NAMED STOP [${name}] ${why}`] });
  try {
    const emails = planEmails(doc);
    const [ev] = await run(`SELECT status FROM tlc_event WHERE id = ${q(event)}`);
    if (!ev) return stop("NO_SUCH_EVENING", `no evening has the id ${event}; nothing was written`);

    const price = JSON.stringify({ price_usd: contacts.priceUsd, keep_usd: contacts.keepUsd });
    const [stored] = await run("SELECT value FROM tlc_setting WHERE key = 'sponsor_plan'");
    if (stored && stored.value !== price) return stop("PRICE_DIFFERS", "a different plan price is already stored; change it on purpose, not by loading; nothing was written");

    const unknown = contacts.contacts.filter((c) => !emails.some((e) => e.brand === c.brand));
    if (unknown.length) return stop("CONTACT_WITHOUT_EMAIL", `the plan has no email 1 for ${unknown.map((c) => c.brand).join(", ")}; nothing was written`);

    if (!stored) {
      lines.push(apply ? "price: stored" : "price: would store");
      if (apply) await run(`INSERT OR IGNORE INTO tlc_setting (key, value, set_by, set_at) VALUES ('sponsor_plan', ${q(price)}, 'load-sponsor-plan', ${NOW})`);
    } else lines.push("price: already stored");

    const noAddress = [];
    let loaded = 0, there = 0, problems = 0;
    for (const email of emails) {
      const contact = contacts.contacts.find((c) => c.brand === email.brand);
      if (!contact) { noAddress.push(email.brand); continue; }
      const address = contact.email.trim().toLowerCase();
      const skip = (why) => { problems++; lines.push(`${email.brand}: NOT loaded, ${why}`); };
      if (isRoleInbox(address)) { skip("the address is a shared inbox, not a named person"); continue; }

      const [out] = await run(`SELECT 1 AS x FROM tlc_deal WHERE stop_reason = 'UNSUBSCRIBED' AND (lower(contact_email) = ${q(address)} OR lower(trim(brand)) = ${q(email.brand.toLowerCase())}) LIMIT 1`);
      if (out) { skip("this brand or address asked us to stop"); continue; }

      const deals = await run(`SELECT id, contact_email, drip_step, first_sent_at, stop_reason, hold_reason FROM tlc_deal WHERE event_id = ${q(event)} AND lower(trim(brand)) = ${q(email.brand.toLowerCase())}`);
      let deal = deals.find((d) => d.contact_email.toLowerCase() === address);
      if (!deal && deals.length) { skip("the evening already has this brand under another address"); continue; }
      if (deal && (deal.first_sent_at || deal.drip_step > 0 || deal.stop_reason)) { skip("it has already been emailed or stopped"); continue; }
      if (deal?.hold_reason && deal.hold_reason !== LOADING) { skip(`it is held: ${deal.hold_reason}`); continue; }

      const [words] = deal ? await run(`SELECT subject, body FROM tlc_words WHERE deal_id = ${q(deal.id)} AND slot = 'E1'`) : [];
      if (words && (words.subject !== email.subject || words.body !== email.body)) { skip("different words are already stored for it"); continue; }
      if (words && !deal.hold_reason) { there++; lines.push(`${email.brand}: already loaded`); continue; }

      if (!deal) {
        const [{ n }] = await run(`SELECT COUNT(*) AS n FROM tlc_deal WHERE event_id = ${q(event)} AND stage NOT IN ('DECLINED','STOPPED') AND stop_reason IS NULL AND hold_reason IS NULL`);
        if (n >= 10) { skip("the evening already has 10 brands in play"); continue; }
      }
      if (!apply) { loaded++; lines.push(`${email.brand}: would load email 1`); continue; }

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
    lines.push(`${emails.length} brands in the plan: ${loaded} ${apply ? "loaded" : "to load"}, ${there} already loaded, ${problems} refused, ${noAddress.length} with no address${noAddress.length ? ` (${noAddress.join(", ")})` : ""}.`);
    if (!apply) lines.push("Dry run: nothing was written. Add --apply to load.");
    lines.push("Nothing was sent. Deliverability is not checked here.");
    return { code: problems ? 2 : 0, lines };
  } catch (err) {
    return stop("SPONSOR_PLAN_NOT_LOADED", `${String(err?.message ?? err).slice(0, 200)}; run the dry run again to see what is stored`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const a = args(process.argv.slice(2));
  if (!a.event || !a.plan || !a.contacts) {
    console.log("NAMED STOP [ARGUMENTS] need --event <evening id> --plan <plan.md> --contacts <contacts.json>");
    process.exit(2);
  }
  let result;
  try {
    result = await loadSponsorPlan({ run: wranglerSql({ local: a.local === true }), event: a.event, doc: readFileSync(a.plan, "utf8"), contacts: readContacts(a.contacts), apply: a.apply === true });
  } catch (err) {
    result = { code: 2, lines: [`NAMED STOP [SPONSOR_PLAN_NOT_READ] ${String(err?.message ?? err).slice(0, 200)}`] };
  }
  console.log(result.lines.join("\n"));
  process.exit(result.code);
}
