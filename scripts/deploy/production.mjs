#!/usr/bin/env node
/**
 * Deploy to production, in the only safe order (P50).
 *
 * THE SHARP EDGE THIS REMOVES. `wrangler deploy` succeeding says nothing about whether migrations
 * applied. That shipped code against absent tables TWICE in one day — both times the deploy output
 * looked perfect and the feature 500'd in production.
 *
 * The fix is not discipline, it is a script. Five steps, and it stops at the first one that fails:
 *
 *   1 · apply migrations
 *   2 · VERIFY none are pending — the step a human skips
 *   3 * build and deploy
 *   4 · the seat-files expiry rule on the bucket (seatLifecycle.mjs; UNVERIFIED is said, never "ok", and does not stop)
 *   5 · verify the worker answers
 *
 * Migrations before code, because the reverse ships code against tables that do not exist.
 */

import { appendFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { applySeatLifecycle } from "./seatLifecycle.mjs";

const run = (cmd, opts = {}) => execSync(cmd, { stdio: "pipe", encoding: "utf8", ...opts });
const say = (s) => process.stdout.write(`${s}\n`);
const die = (s, code = 1) => { process.stderr.write(`\n✗ ${s}\n`); process.exit(code); };

/**
 * A failed command says WHY, every time: its stdout, its stderr, the message and the exit code,
 * and the script exits non-zero with that code. Two steps once printed one stream only and stopped
 * on a blank reason (14 Sep and 13 Nov 2026); one step was not guarded at all, and the health check
 * swallowed its error and then claimed "deployed and verified". Every step goes through here.
 */
const fail = (what, err) => {
  const code = Number.isInteger(err?.status) && err.status > 0 ? err.status : 1;
  const parts = [err?.stdout, err?.stderr, err?.message].filter((s) => s && String(s).trim()).map((s) => String(s).trim());
  die(`${what} (exit code ${err?.status ?? "none"}):\n${parts.join("\n") || "(the command printed nothing)"}`, code);
};

/**
 * The 7403 trap, and why this is defaulted rather than demanded.
 *
 * Without `CLOUDFLARE_ACCOUNT_ID`, the very first wrangler call fails with "The given account is
 * not valid or is not authorized to access this service [code: 7403]" — which reads like a revoked
 * token and is nothing of the kind. Boss OS's identical script has carried this guard for weeks;
 * this one never did, so the failure only appeared in shells that happen not to export it: a
 * background job, a fresh login, CI, launchd. It cost a deploy on 18 Sep 2026 — `main` was green,
 * the merge was done, and production silently stayed on the previous build while the owner was
 * looking at it.
 *
 * A different account id is SAID, never corrected. Deploying West Peek OS somewhere else is a
 * decision; it should not happen by accident, and it should not be silently undone either.
 */
const ACCOUNT = "8d147e242033699dd37c6f5a451f48d2";
if (!process.env.CLOUDFLARE_ACCOUNT_ID) {
  process.env.CLOUDFLARE_ACCOUNT_ID = ACCOUNT;
  say(`0/5  CLOUDFLARE_ACCOUNT_ID was not set; using ${ACCOUNT}.`);
  say("     Without it wrangler returns a 7403 that reads like a permissions error and is not one.");
} else if (process.env.CLOUDFLARE_ACCOUNT_ID !== ACCOUNT) {
  say(`0/5  CLOUDFLARE_ACCOUNT_ID is set to ${process.env.CLOUDFLARE_ACCOUNT_ID}, which is not West Peek OS's usual account.`);
}

say("1/5  applying migrations…");
try {
  const out = run("npx wrangler d1 migrations apply WP_OS_DB --env production --remote");
  const applied = [...out.matchAll(/│ (\d{4}_[a-z_]+\.sql)\s+│ ✅/g)].map((m) => m[1]);
  say(applied.length ? `     applied: ${applied.join(", ")}` : "     nothing to apply");
} catch (err) {
  fail("migration apply failed", err);
}

say("2/5  verifying no migrations are pending…");
let list;
try {
  list = run("npx wrangler d1 migrations list WP_OS_DB --env production --remote");
} catch (err) {
  fail("could not list migrations", err);
}
if (!/No migrations to apply/i.test(list)) {
  // The whole reason this script exists. A pending migration here means the next step would ship
  // code against a schema that does not have what it needs.
  die(`migrations are STILL pending after apply — refusing to deploy code against a stale schema:\n${list}`);
}
say("     clean");

say("3/5  building and deploying…");
try {
  run("npm run build");
  // What this deploy carries on each side, so a card stopped by a fault is retried only when that side changed
  // (retryFaultBlocksAfterDeploy). Git's own hashes: the same code hashes the same, whatever commit it came in.
  const macCode = run("git rev-parse HEAD:scripts").trim();
  const workerCode = createHash("sha1").update(run("git rev-parse HEAD:src HEAD:migrations HEAD:wrangler.toml HEAD:package-lock.json")).digest("hex");
  // Sponsor email stays held unless the six made-up brands pass on exactly this code (owner, 24 Dec 2026). A failure
  // holds sponsor email only: the rest of the deploy still goes.
  let sixBrands = "";
  // wrangler ships the files on disk, the stamp names the commit: they are the same code only on a clean tree at an
  // unmoved HEAD. Anything else (a laptop with an edit not committed) is deployed without the stamp.
  const commit = run("git rev-parse HEAD").trim();
  const unproven = () => run("git status --porcelain --untracked-files=all").trim() !== "" || run("git rev-parse HEAD").trim() !== commit;
  const held = (why) => {
    say(`     ${why}`);
    if (process.env.GITHUB_ACTIONS) say(`::error title=Six-brand test::${why}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${why}\n`);
  };
  const UNCOMMITTED = "this checkout has changes that are not committed, so the deploy cannot be stamped and SPONSOR EMAIL STAYS HELD on it";
  try {
    if (unproven()) throw new Error("uncommitted");
    run("npx vitest run tests/tlcSixBrands.test.ts");
    sixBrands = ` --var WP_OS_SIX_BRANDS_PASSED:${workerCode}`;
    say("     six-brand recorded-reply test passed on this code");
  } catch (err) {
    if (err?.message === "uncommitted") held(UNCOMMITTED);
    else {
      held(`the six-brand recorded-reply test did not pass, so SPONSOR EMAIL STAYS HELD on this deploy (exit code ${err?.status ?? "none"})`);
      say(String(err?.stdout ?? err?.message ?? "").slice(-3000));
    }
  }
  // An edit made while the test ran would ship untested.
  if (sixBrands && unproven()) {
    sixBrands = "";
    held(UNCOMMITTED);
  }
  const out = run(`npx wrangler deploy --env production --var WP_OS_MAC_CODE:${macCode} --var WP_OS_WORKER_CODE:${workerCode}${sixBrands}`);
  const version = out.match(/Current Version ID:\s*([0-9a-f-]+)/)?.[1];
  say(`     deployed ${version ?? "(version id not reported)"}`);
  // Said on the run itself, not only in its log: a green run alone does not show that the stamp went out.
  if (sixBrands) {
    const stamped = `the six-brand recorded-reply test passed and this deploy is stamped for sponsor email (code ${workerCode})`;
    if (process.env.GITHUB_ACTIONS) say(`::notice title=Six-brand test::${stamped}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${stamped}\n`);
  }
} catch (err) {
  fail("deploy failed", err);
}

say("4/5  the seat-files expiry rule…");
{
  const lifecycle = await applySeatLifecycle({ account: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN });
  say(`     ${lifecycle.line}`);
  if (lifecycle.state !== "ok") {
    if (process.env.GITHUB_ACTIONS) say(`::warning title=Seat files expiry rule::${lifecycle.line}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${lifecycle.line}\n`);
  }
}

say("5/5  verifying the worker answers…");
let health;
try {
  health = run(`curl -s -o /dev/null -w "%{http_code}" --max-time 20 https://os.joinwestpeek.com/api/health`).trim();
} catch (err) {
  // Not "check manually" and then "✓ deployed and verified": an unreached worker is unverified.
  fail("the deployed worker could not be reached", err);
}
// 302 is correct and expected: Cloudflare Access redirects an unauthenticated probe to its login.
// A 5xx would mean the worker is up but broken, which is the case worth catching here.
if (health === "302" || health === "200") say(`     ok (HTTP ${health} — Access redirect is expected)`);
else die(`health check returned HTTP ${health}`);

say("\n✓ deployed and verified");
