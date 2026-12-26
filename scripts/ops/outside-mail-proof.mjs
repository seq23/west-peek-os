#!/usr/bin/env node
/**
 * PROVE THE OUTSIDE-MAIL FOOTER AND THE GATE ALARM ON PRODUCTION (26 Dec 2026). Calls, as the Mac's own identity,
 * the two developer doors in src/worker/services/developerDirection.ts. Neither takes a recipient.
 *
 *   npm run -s vault:run -- node scripts/ops/outside-mail-proof.mjs email    one TEST email through the outside-mail path, to the developer
 *   npm run -s vault:run -- node scripts/ops/outside-mail-proof.mjs alarm    trip the TEST gate; the STUCK email comes once a day at most
 *
 * After "email", open the received message's original source: the DKIM-Signature h= list must name both
 * List-Unsubscribe and List-Unsubscribe-Post (RFC 8058, section 4), or Gmail shows no one-click button.
 *
 * Exit 0 with a one-line JSON result; exit 1 with the refusal.
 */
const BASE_URL = process.env.WP_OS_BASE_URL ?? "https://os.joinwestpeek.com";
const DOORS = { email: "outside-email-test", alarm: "gate-alarm-test" };
function stop(msg) {
  console.error(msg);
  process.exit(1);
}

const door = DOORS[process.argv[2]];
if (!door) stop("usage: node scripts/ops/outside-mail-proof.mjs <email|alarm>");
const id = process.env.WP_OS_MAC_ACCESS_CLIENT_ID;
const secret = process.env.WP_OS_MAC_ACCESS_CLIENT_SECRET;
if (!id || !secret) stop("WP_OS_MAC_ACCESS_CLIENT_ID / WP_OS_MAC_ACCESS_CLIENT_SECRET are not in the environment — run through `npm run -s vault:run -- node …`");
const res = await fetch(`${BASE_URL}/api/developer/${door}`, {
  method: "POST",
  headers: { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret },
  redirect: "manual",
  signal: AbortSignal.timeout(120_000),
});
const text = (await res.text()).replace(/\s+/g, " ").slice(0, 600);
// An Access login page or a redirect is not an answer from the Worker: only its JSON with ok: true passes.
let body = null;
try {
  body = JSON.parse(text);
} catch {
  body = null;
}
if (!res.ok || body?.ok !== true) stop(`REFUSED ${res.status}: ${text}`);
console.log(JSON.stringify(body));
