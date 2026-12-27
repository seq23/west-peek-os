#!/usr/bin/env node
/**
 * CLOSE A WEBSITE JOB WHOSE PR WAS MERGED BY HAND (27 Dec 2026). Read the live page first; say which page and what is
 * there. Calls `POST /api/work-cards/<id>/developer-close` as the Mac's own identity. The Worker checks on GitHub that
 * every PR is merged, records no approval and emails nobody (`closeMergedOutside`).
 *
 *   npm run -s vault:run -- node scripts/ops/developer-close.mjs wc_... --verified "which page, what was seen"
 *
 * Exit 0 with a one-line JSON result; exit 1 with the route's refusal.
 */
const BASE_URL = process.env.WP_OS_BASE_URL ?? "https://os.joinwestpeek.com";
const args = process.argv.slice(2);
function stop(msg) {
  console.error(msg);
  console.error('usage: node scripts/ops/developer-close.mjs <wc_...> --verified "which page, what was seen"');
  process.exit(1);
}
const cardId = args[0];
if (!cardId || !/^wc_[\w-]+$/.test(cardId)) stop("the first argument must be the work card id (wc_...)");
const at = args.indexOf("--verified");
const verified = at >= 0 ? (args[at + 1] ?? "").trim() : "";
if (!verified) stop("--verified is required");
// NEVER CF_ACCESS_CLIENT_ID: that token is the browser agent and is refused on this route.
const id = process.env.WP_OS_MAC_ACCESS_CLIENT_ID;
const secret = process.env.WP_OS_MAC_ACCESS_CLIENT_SECRET;
if (!id || !secret) stop("WP_OS_MAC_ACCESS_CLIENT_ID / WP_OS_MAC_ACCESS_CLIENT_SECRET are not in the environment: run through `npm run -s vault:run -- node ...`");
const res = await fetch(`${BASE_URL}/api/work-cards/${cardId}/developer-close`, {
  method: "POST",
  headers: { "content-type": "application/json", "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret },
  body: JSON.stringify({ verified }),
});
const body = await res.text();
console.log(body.slice(0, 600));
process.exit(res.ok ? 0 : 1);
