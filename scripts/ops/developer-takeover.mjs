#!/usr/bin/env node
/**
 * TAKE A CARD OVER, OR HAND IT BACK, AS THE DEVELOPER'S PARTNER TAIL (15 Nov 2026; developerDirection.ts).
 *
 *   npm run -s vault:run -- node scripts/ops/developer-takeover.mjs take wc_… --why "what you are doing by hand"
 *   npm run -s vault:run -- node scripts/ops/developer-takeover.mjs hand-back wc_… --note "what was done" [--all-done] [--finished-at <ISO>] [--covers inm_…,inm_…]
 *     --covers: his emails from during the takeover that the developer's work already answers; they do not reopen the card *     --pr <url> --merge-sha <sha> --check-green-at <ISO> --approved-by "<whose word>" [--live-proof "…"]: a website job built
 *       by hand and landed; recorded on the card (trigger 0219) so an --all-done hand-back closes it DONE. Read the green from
 *       `gh pr checks`, never from memory; approved-by names the one partner whose word took it live. The partner who
 *       asked is emailed that it is live; `partner_email` in the JSON says whether it went, and why when it did not.
 *     --already-told "how they know": with --pr, no email is sent, and the card records why.
 *
 * Taken over: the card is held, says "A developer is doing this by hand", and nothing runs it; a partner's reply is
 * filed on it and acted on by nothing. Handed back: the note ("done by a developer on <day>, finished at <time>;
 * <employee>, take it from here") goes on the card; --all-done closes it when no reply came in meanwhile, otherwise
 * the employee carries on from the note. Calls the Worker as the Mac's own identity (vault). Exit 0 with the
 * route's JSON; exit 1 with its refusal.
 */
const BASE_URL = process.env.WP_OS_BASE_URL ?? "https://os.joinwestpeek.com";
const [which, cardId, ...rest] = process.argv.slice(2);
// A job over several repos: one `--also "<pr_url> <merge_sha> <check_green_at>"` per repo after the first.
const alsoParts = () => rest.flatMap((a, i) => (a === "--also" ? [rest[i + 1] ?? ""] : [])).map((v) => {
  const [pr_url, merge_sha, check_green_at] = v.trim().split(/\s+/);
  if (!pr_url || !merge_sha || !check_green_at) stop('--also takes "<pr_url> <merge_sha> <check_green_at>"');
  return { pr_url, merge_sha, check_green_at };
});
const opt = (name) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] ?? null : null;
};
function stop(msg) {
  console.error(msg);
  console.error('usage: developer-takeover.mjs take <wc_…> --why "…" | hand-back <wc_…> --note "…" [--all-done] [--finished-at <ISO>] [--covers inm_…,…] [--pr <url> --merge-sha <sha> --check-green-at <ISO> --approved-by "…" [--live-proof "…"] [--already-told "how they know"] [--also "<pr_url> <merge_sha> <check_green_at>" …]]');
  process.exit(1);
}
if (!["take", "hand-back"].includes(which ?? "")) stop("the first argument is take or hand-back");
if (!cardId || !/^wc_[\w-]+$/.test(cardId)) stop("the second argument must be the work card id (wc_…)");
const id = process.env.WP_OS_MAC_ACCESS_CLIENT_ID;
const secret = process.env.WP_OS_MAC_ACCESS_CLIENT_SECRET;
if (!id || !secret) stop("WP_OS_MAC_ACCESS_CLIENT_ID / WP_OS_MAC_ACCESS_CLIENT_SECRET are not in the environment — run through `npm run -s vault:run -- node …`");
// Asked for but left empty, or without the landed proof, it stops here: it never falls back to sending the email.
const alreadyTold = rest.includes("--already-told") ? opt("--already-told") ?? "" : null;
if (alreadyTold !== null && (!alreadyTold.trim() || alreadyTold.startsWith("--"))) stop("--already-told needs how the partner who asked already knows");
if (alreadyTold !== null && !opt("--pr")) stop("--already-told goes with --pr: only a landed hand-back emails the partner");
const body = which === "take"
  ? { why: opt("--why") ?? stop("--why is required") }
  : { note: opt("--note") ?? stop("--note is required"), all_done: rest.includes("--all-done"), finished_at: opt("--finished-at"), covers: (opt("--covers") ?? "").split(",").map((c) => c.trim()).filter(Boolean),
      ...(opt("--pr") ? { landed: { pr_url: opt("--pr"), merge_sha: opt("--merge-sha") ?? stop("--merge-sha is required with --pr"), check_green_at: opt("--check-green-at") ?? stop("--check-green-at is required with --pr"), approved_by: opt("--approved-by") ?? stop("--approved-by is required with --pr: whose word took it live"), live_proof: opt("--live-proof"), already_told: alreadyTold, parts: alsoParts() } } : {}) };
const res = await fetch(`${BASE_URL}/api/work-cards/${cardId}/${which === "take" ? "developer-takeover" : "developer-hand-back"}`, {
  method: "POST",
  headers: { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret, "content-type": "application/json" },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(60_000),
});
const text = await res.text();
if (!res.ok) {
  console.error(`REFUSED (${res.status}): ${text.slice(0, 600)}`);
  process.exit(1);
}
console.log(text.slice(0, 600));
