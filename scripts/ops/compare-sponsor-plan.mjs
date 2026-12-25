#!/usr/bin/env node
/**
 * IS WHAT IS STORED WHAT THE PLAN SAYS, WORD FOR WORD? Reads each brand's stored email 1 and sets it beside the private
 * plan file, finding the brand's block line by line (not with the loader's own reader, so one mistake cannot pass both).
 *
 *   node scripts/ops/compare-sponsor-plan.mjs --event <evening id> --plan <plan.md> --contacts <contacts.json> [--local]
 *
 * Reads only. Exit 0 every brand with an address matches, 2 anything differs, is missing, could not be read, or nothing
 * was compared. It never prints the words or an address.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { args, readContacts, sqlText as q, wranglerSql } from "./sponsor-plan-source.mjs";

const tokens = (s) => s.split(/\s+/).filter(Boolean);

function block(lines, brand) {
  const at = lines.findIndex((l) => l.startsWith(`### ${brand}, `));
  if (at < 0) return null;
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => /^##/.test(l));
  return { heading: lines[at], words: rest.slice(0, end < 0 ? rest.length : end).join("\n").trim() };
}

export async function compareSponsorPlan({ run, event, doc, contacts }) {
  const lines = doc.split("\n");
  const ends = lines.find((l) => l.startsWith("Every email ends:"))?.slice("Every email ends:".length).split(" / ").join(" ");
  const out = [];
  let same = 0, bad = 0;
  try {
    for (const { brand, email } of contacts.contacts) {
      const want = block(lines, brand);
      const rows = await run(`SELECT w.slot, w.subject, w.body FROM tlc_words w JOIN tlc_deal d ON d.id = w.deal_id WHERE d.event_id = ${q(event)} AND lower(d.contact_email) = ${q(email.trim().toLowerCase())}`);
      const row = rows.find((r) => r.slot === "E1");
      const wrong = [];
      if (!want || !ends) wrong.push("the plan file has no block or no closing line for it");
      else if (!row) wrong.push("no email 1 is stored");
      else {
        if (!want.heading.endsWith(`Subject: ${row.subject}`)) wrong.push("the subject differs");
        if (!row.body.startsWith(want.words)) wrong.push("the words differ");
        else if (tokens(row.body.slice(want.words.length)).join(" ") !== tokens(ends).join(" ")) wrong.push("the closing lines differ");
        if (rows.length > 1) wrong.push("something besides email 1 is stored for it");
      }
      if (wrong.length) bad++; else same++;
      out.push(`${brand}: ${wrong.length ? wrong.join("; ") : "matches word for word"}`);
    }
  } catch (err) {
    return { code: 2, lines: [...out, `NAMED STOP [COMPARE_NOT_READ] ${String(err?.message ?? err).slice(0, 200)}`] };
  }
  out.push(`${same} match, ${bad} do not.`);
  if (!same && !bad) out.push("NAMED STOP [NOTHING_COMPARED] the contacts file lists nobody");
  return { code: bad || !same ? 2 : 0, lines: out };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const a = args(process.argv.slice(2));
  let result;
  try {
    if (!a.event || !a.plan || !a.contacts) throw new Error("need --event <evening id> --plan <plan.md> --contacts <contacts.json>");
    result = await compareSponsorPlan({ run: wranglerSql({ local: a.local === true }), event: a.event, doc: readFileSync(a.plan, "utf8"), contacts: readContacts(a.contacts) });
  } catch (err) {
    result = { code: 2, lines: [`NAMED STOP [SPONSOR_PLAN_NOT_READ] ${String(err?.message ?? err).slice(0, 200)}`] };
  }
  console.log(result.lines.join("\n"));
  process.exit(result.code);
}
