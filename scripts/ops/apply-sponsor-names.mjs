/**
 * PUT THE RESEARCHED CONTACTS ON THE HELD SPONSOR DEALS (25 Dec 2026). What it does: sponsor-names-apply.mjs.
 *
 * From the repository root (vite-node, because it runs the Worker's own TypeScript; vault:run supplies the key):
 *
 *   npm run vault:run -- npx vite-node scripts/ops/apply-sponsor-names.mjs [<input.json>] [--apply]
 *
 * The input is a private file kept outside this repository: a list of {brand, name, source_url, domain, guess_email}.
 * Default: ~/Work/tasks/sponsor-named-contacts-10held.json. Without --apply it reads the live deals and each source
 * page, writes nothing and asks NeverBounce nothing. --apply asks NeverBounce one address at a time, writes the
 * contact and reads it back; a contact an earlier run wrote is corrected where the page prints another address.
 * It sends nothing. --local reads the local database. Exit 0 done, 2 stopped or unsure.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { runSponsorNames } from "./sponsor-names-run.mjs";
import { wranglerSql } from "./sponsor-plan-source.mjs";

const argv = process.argv.slice(2);
const unknown = argv.filter((x) => x.startsWith("--") && x !== "--apply" && x !== "--local");
if (unknown.length) {
  // A mistyped flag must not be read as a dry run or as a file.
  console.log(`NAMED STOP [UNKNOWN_FLAG] ${unknown.join(" ")}; only --apply and --local are read`);
  process.exitCode = 2;
} else {
  const local = argv.includes("--local");
  const { code, lines } = await runSponsorNames({
    run: wranglerSql({ local }),
    inputPath: argv.find((x) => !x.startsWith("--")) ?? join(homedir(), "Work/tasks/sponsor-named-contacts-10held.json"),
    apply: argv.includes("--apply"),
    local,
    apiKey: process.env.WP_OS_NEVERBOUNCE_API_KEY,
  });
  console.log(lines.join("\n"));
  process.exitCode = code;
}
