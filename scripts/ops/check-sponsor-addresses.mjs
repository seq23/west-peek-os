/**
 * CHECK THE SPONSOR ADDRESSES WITH NEVERBOUNCE (25 Dec 2026). What it does: sponsor-address-check.mjs.
 *
 * From the repository root (vite-node, because it runs the Worker's own TypeScript; vault:run supplies the key):
 *
 *   npm run vault:run -- npx vite-node scripts/ops/check-sponsor-addresses.mjs --contacts <contacts.json> --list <list.md>
 *
 * Without --apply it asks NeverBounce nothing and says how many it would ask about. --apply buys the answers and stores
 * them. --local reads the local database (count only: it refuses --apply). It prints counts only. Exit 0 done, 2 stopped.
 */
import { checkSponsorAddresses } from "./sponsor-address-check.mjs";
import { args, wranglerSql } from "./sponsor-plan-source.mjs";

const a = args(process.argv.slice(2));
const path = (v) => (typeof v === "string" ? v : undefined);
const { code, lines } = await checkSponsorAddresses({
  run: wranglerSql({ local: Boolean(a.local) }),
  contacts: path(a.contacts),
  list: path(a.list),
  apply: Boolean(a.apply),
  local: Boolean(a.local),
  apiKey: process.env.WP_OS_NEVERBOUNCE_API_KEY,
});
console.log(lines.join("\n"));
process.exitCode = code;
