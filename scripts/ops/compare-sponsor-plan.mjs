#!/usr/bin/env node
/**
 * IS WHAT IS STORED WHAT THE PLAN SAYS, WORD FOR WORD? Reads each brand's stored email 1 and sets it beside the private
 * plan file, finding the brand's block line by line (not with the loader's own reader, so one mistake cannot pass both).
 *
 *   node scripts/ops/compare-sponsor-plan.mjs --event <evening id> --plan <plan.md> --contacts <contacts.json> [--local]
 *   node scripts/ops/compare-sponsor-plan.mjs --event <evening id> --list <list.md> [--local]
 *
 * With --list, everyone on the long list who is stored for that evening is compared; the rest are counted.
 *
 * Reads only. Exit 0 everything compared matches, 2 anything differs, is missing, could not be read, or nothing was
 * compared. It never prints the words or an address.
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
  return { subject: (s) => lines[at].endsWith(`Subject: ${s}`), words: rest.slice(0, end < 0 ? rest.length : end).join("\n").trim() };
}

/** The lines between the next two ``` fences at or after `from`. */
function fenced(lines, from) {
  const open = lines.findIndex((l, i) => i >= from && l.startsWith("```"));
  const close = open < 0 ? -1 : lines.findIndex((l, i) => i > open && l.startsWith("```"));
  return close < 0 ? null : lines.slice(open + 1, close).join("\n").trim();
}

/** The long list: who each "To:" line is for, with that block's subject and body. */
function listPeople(lines) {
  const found = [];
  let brand = null, subject = null, email = null;
  lines.forEach((line, i) => {
    if (line.startsWith("### ")) { brand = line.slice(4).split(":")[0].trim(); subject = null; email = null; }
    else if (brand && line.startsWith("To:")) email = line.slice(3).trim().split(/\s+/)[0];
    else if (brand && line.startsWith("Subject:")) subject = line.slice("Subject:".length).trim();
    else if (brand && email && subject && line.startsWith("```")) {
      found.push({ brand, email, subject, words: fenced(lines, i) });
      brand = null;
    }
  });
  return found;
}

export async function compareSponsorPlan({ run, event, doc, list, contacts }) {
  const fromList = list !== undefined;
  const lines = (fromList ? list : doc).split("\n");
  const sign = lines.findIndex((l) => l.startsWith("Every email ends with this:"));
  const ends = fromList
    ? sign < 0 ? null : fenced(lines, sign)
    : lines.find((l) => l.startsWith("Every email ends:"))?.slice("Every email ends:".length).split(" / ").join(" ");
  const out = [];
  let same = 0, bad = 0, unstored = 0;
  try {
    for (const person of fromList ? listPeople(lines) : contacts.contacts) {
      const { brand, email } = person;
      const want = fromList ? { subject: (s) => person.subject === s, words: person.words } : block(lines, brand);
      const rows = await run(`SELECT w.slot, w.subject, w.body FROM tlc_words w JOIN tlc_deal d ON d.id = w.deal_id WHERE d.event_id = ${q(event)} AND lower(d.contact_email) = ${q(email.trim().toLowerCase())}`);
      const row = rows.find((r) => r.slot === "E1");
      if (fromList && !rows.length) { unstored++; continue; }
      const wrong = [];
      if (!want?.words || !ends) wrong.push("the file has no block or no closing line for it");
      else if (!row) wrong.push("no email 1 is stored");
      else {
        if (!want.subject(row.subject)) wrong.push("the subject differs");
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
  out.push(`${same} match, ${bad} do not${fromList ? `, ${unstored} listed addresses are not stored for this evening` : ""}.`);
  if (!same && !bad) out.push(`NAMED STOP [NOTHING_COMPARED] ${fromList ? "nobody on the list is stored for this evening" : "the contacts file lists nobody"}`);
  return { code: bad || !same ? 2 : 0, lines: out };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const a = args(process.argv.slice(2));
  let result;
  try {
    if (!a.event || (!a.list && (!a.plan || !a.contacts))) throw new Error("need --event <evening id> and --list <list.md>, or --plan <plan.md> --contacts <contacts.json>");
    const input = a.list ? { list: readFileSync(a.list, "utf8") } : { doc: readFileSync(a.plan, "utf8"), contacts: readContacts(a.contacts) };
    result = await compareSponsorPlan({ run: wranglerSql({ local: a.local === true }), event: a.event, ...input });
  } catch (err) {
    result = { code: 2, lines: [`NAMED STOP [SPONSOR_PLAN_NOT_READ] ${String(err?.message ?? err).slice(0, 200)}`] };
  }
  console.log(result.lines.join("\n"));
  process.exit(result.code);
}
