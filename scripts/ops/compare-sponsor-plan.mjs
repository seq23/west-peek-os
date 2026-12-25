#!/usr/bin/env node
/**
 * IS WHAT IS STORED WHAT THE PLAN SAYS, WORD FOR WORD? What it reads and compares: sponsor-plan-compare.mjs.
 *
 *   npx vite-node scripts/ops/compare-sponsor-plan.mjs --event <evening id> --plan <plan.md> --contacts <contacts.json> [--local]
 *   npx vite-node scripts/ops/compare-sponsor-plan.mjs --event <evening id> --list <list.md> [--local]
 *
 * `node` works too. This file is only the command, and it always runs (see load-sponsor-plan.mjs). Exit 0 everything
 * compared matches, 2 anything differs, is missing, could not be read, or nothing was compared.
 */
import { readFileSync } from "node:fs";
import { compareSponsorPlan } from "./sponsor-plan-compare.mjs";
import { args, readContacts, wranglerSql } from "./sponsor-plan-source.mjs";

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
process.exitCode = result.code;
