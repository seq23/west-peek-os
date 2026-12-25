#!/usr/bin/env node
/**
 * LOAD THE SPONSOR PLAN'S FIRST EMAILS (24 Dec 2026). What it does and what it refuses: sponsor-plan-load.mjs.
 *
 *   npx vite-node scripts/ops/load-sponsor-plan.mjs --event <evening id> --plan <plan.md> --contacts <contacts.json> --apart <apart.json> [--apply] [--local]
 *   npx vite-node scripts/ops/load-sponsor-plan.mjs --event <evening id> --list <list.md> --evening <1-4> --contacts <contacts.json> --apart <apart.json> [--apply] [--local]
 *
 * `node` works too. --apart names the pairs to keep apart: {"keep_apart": [["Brand A", "Brand B"], ["C", "D", "E"]]}, no
 * two brands of one group on the same evening. It is required; an empty list says there are none. "elsewhere" in the
 * same file names real brands that are not on the list or any evening yet, so a list load does not take them for typos.
 *
 * This file is only the command, and it always runs: a "was I called directly?" guard answered no under vite-node, so the
 * loader printed nothing and exited 0 having done nothing (25 Dec 2026). Exit 0 done (or the dry run read everything),
 * 2 something was refused, could not be read or written, or nothing was there to load.
 */
import { readFileSync } from "node:fs";
import { loadSponsorPlan } from "./sponsor-plan-load.mjs";
import { args, readContacts, readKeepApart, wranglerSql } from "./sponsor-plan-source.mjs";

const a = args(process.argv.slice(2));
let result;
try {
  if (!a.event || !a.contacts || (!a.plan && !a.list)) {
    result = { code: 2, lines: ["NAMED STOP [ARGUMENTS] need --event <evening id> --contacts <contacts.json> --apart <apart.json> and --plan <plan.md>, or --list <list.md> --evening <1-4>"] };
  } else {
    const input = a.list ? { list: readFileSync(a.list, "utf8"), evening: Number(a.evening) } : { doc: readFileSync(a.plan, "utf8") };
    const kept = a.apart === undefined ? {} : readKeepApart(a.apart);
    result = await loadSponsorPlan({ run: wranglerSql({ local: a.local === true }), event: a.event, ...input, ...kept, contacts: readContacts(a.contacts), apply: a.apply === true });
  }
} catch (err) {
  result = { code: 2, lines: [`NAMED STOP [SPONSOR_PLAN_NOT_READ] ${String(err?.message ?? err).slice(0, 200)}`] };
}
console.log(result.lines.join("\n"));
process.exitCode = result.code;
