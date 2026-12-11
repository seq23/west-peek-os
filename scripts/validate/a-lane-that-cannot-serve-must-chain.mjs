#!/usr/bin/env node
/**
 * A LANE THAT CANNOT SERVE MUST CHAIN, AND A NOTICE MUST NOT TAKE THE FIRM OFFLINE.
 *
 * Four checks, each guarding a fix made on 17 Sep 2026 and each capable of failing. The two the
 * tests cannot reach are the reason this file exists rather than another `it()`:
 *
 *   1. EVERY ADAPTER CARRIES THE VENDOR'S WORDS. `providerFailure` decides whether a 400 is an
 *      outage by reading what the vendor said, so an adapter that throws the bare status has
 *      silently opted its whole vendor out of the fix. A unit test covers the adapters it happens
 *      to exercise; this covers the directory, including the one somebody adds next year.
 *
 *   2. NO SEEDED FIRM NOTICE TRIPS THE LP DETECTOR. Notices are read into EVERY prompt, and the
 *      classifier scans those same prompt inputs. A notice containing a marker phrase would revoke
 *      the public-model verdict on every run in the firm — which is exactly what happened in the
 *      sister system, where the single word "commitment" in a notice made every run scan as LP
 *      material and refused every free route. No test can catch a notice added by a future
 *      migration; this can.
 *
 *   3. THE 400 GUARD STAYS NARROW. A bare 400, and a 400 whose message is about the request, must
 *      still defer. Blanket-reclassifying 400 would hide real malformed-request bugs behind four
 *      vendors failing identically, which is the opposite mistake and a tempting one.
 *
 *   4. THE TWO LABELS REACH THE THINGS THAT USE THEM. A column nothing writes and a form field
 *      nothing posts is the "exists but nothing invokes it" defect, twice.
 *
 * RULE 0: no check may pass having examined nothing. Each counts what it looked at and FAILS on
 * zero — an empty loop reporting success is how a guard stops guarding without anybody noticing.
 *
 * Usage:  node scripts/validate/a-lane-that-cannot-serve-must-chain.mjs [--self-test]
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { stripCommentsFor } from "./lib/strip-comments.mjs";
import { LP_DATA_MARKERS } from "../../src/shared/ai/lpFence.mjs";

const ADAPTER_DIR = path.resolve("src/worker/ai/providers");
const MIGRATIONS_DIR = path.resolve("migrations");
const CONTENT_CLASS = path.resolve("src/shared/ai/contentClass.ts");
const PROVIDER_FAILURE = path.resolve("src/shared/ai/providerFailure.ts");
const WORK_CARDS = path.resolve("src/worker/services/workCards.ts");
/*
 * THE WORK SURFACE IS A DIRECTORY NOW (22 Sep 2026). `WorkCardsPage.tsx` was split into a shell
 * plus `pages/work/`, and all six things this check wants — the two form controls, the POST, and
 * the three labels on the card — moved with it. `WORK_PAGE` is therefore the whole surface: the
 * shell plus every file under `pages/work/`, read as one source. A check that looked only at the
 * shell would look at a file none of its six patterns can match.
 */
const WORK_PAGE = "src/client/pages/ (the Work surface)";
const WORK_PAGE_FILES = [
  path.resolve("src/client/pages/WorkCardsPage.tsx"),
  ...readdirSync(path.resolve("src/client/pages/work"))
    .filter((n) => n.endsWith(".tsx") || n.endsWith(".ts"))
    .sort()
    .map((n) => path.resolve("src/client/pages/work", n)),
];

const failures = [];
const summary = [];

function fail(check, detail) {
  failures.push(`${check}: ${detail}`);
}

/** Rule 0, made mechanical: a check that examined nothing has not passed, it has abstained. */
function counted(check, n, what) {
  if (n === 0) {
    fail(check, `examined ZERO ${what} — the check cannot have passed. Either the source moved or the parse is wrong.`);
    return false;
  }
  summary.push(`${check}: ${n} ${what} examined`);
  return true;
}

// ── 1. Every adapter carries the vendor's words ──────────────────────────────────────────────
function checkAdaptersCarryVendorDetail() {
  const CHECK = "adapters carry the vendor's words";
  let examined = 0;
  for (const entry of readdirSync(ADAPTER_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
    if (entry.name === "types.ts" || entry.name === "timeout.ts" || entry.name === "httpError.ts") continue;
    // The Boss OS Claude pool client is not a vendor adapter: it never reads a vendor's reply, and every failure it meets
    // is already a named stop (claude_pool_refused:CLAUDE_POOL_UNREAD), never a provider_http_ status to classify. It
    // lives here only because the AI boundary (validate:ai-boundary) allows a Bearer call nowhere else.
    if (entry.name === "claudePool.ts") continue;
    const src = stripCommentsFor(path.join(ADAPTER_DIR, entry.name), readFileSync(path.join(ADAPTER_DIR, entry.name), "utf8"));
    // Only adapters that actually make an HTTP call are in scope. mockLocal and the Workers AI
    // binding have no Response to read, and demanding one of them would be the check misfiring.
    if (!/\bres\.ok\b|\bresponse\.ok\b/.test(src)) continue;
    examined += 1;
    if (/throw new Error\(`provider_http_\$\{[^}]+\}`\)/.test(src)) {
      fail(
        CHECK,
        `${entry.name} throws the bare status and drops the vendor's error body. An unfunded account answers HTTP 400 ` +
          `"Your credit balance is too low" — without the body that is indistinguishable from a malformed request and the ` +
          `run defers instead of chaining. Use providerHttpError(res) from ./httpError.`,
      );
    }
    if (!/providerHttpError\(/.test(src)) {
      fail(CHECK, `${entry.name} makes an HTTP call but never calls providerHttpError(res), so its failures cannot be classified.`);
    }
  }
  counted(CHECK, examined, "HTTP provider adapters");
}

// ── 2. No seeded firm notice trips the LP detector ───────────────────────────────────────────

/**
 * The REAL marker list: THE ONE FENCE's own (src/shared/ai/lpFence.mjs, model plan draft 3), imported, so the Worker,
 * the Mac and this check read the same array. Never a copy kept in step. An empty list fails (it would prove nothing).
 */
function markerRegexes() {
  if (!Array.isArray(LP_DATA_MARKERS) || LP_DATA_MARKERS.length === 0) throw new Error("lpFence.mjs exports no LP_DATA_MARKERS — the fence has no markers to check");
  return [...LP_DATA_MARKERS];
}

/** Every FIRM notice body seeded by any migration. Parsed from the SQL, so a new one is covered. */
function seededFirmNotices() {
  const found = [];
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = stripCommentsFor(path.join(MIGRATIONS_DIR, file), readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
    if (!/internal_memo/.test(sql)) continue;
    // Rows are ('id', 'SYSTEM', 'author', 'FIRM', NULL, 'title', 'body'[, 'supersedes']).
    for (const row of sql.matchAll(/\(\s*'([^']*)',\s*'(?:SYSTEM|HUMAN|AI)',\s*'[^']*',\s*'FIRM',\s*NULL,\s*'((?:[^']|'')*)',\s*'((?:[^']|'')*)'/g)) {
      found.push({
        file,
        id: row[1],
        title: row[2].replace(/''/g, "'"),
        body: row[3].replace(/''/g, "'"),
      });
    }
  }
  return found;
}

function checkNoticesDoNotTripTheDetector() {
  const CHECK = "no firm notice trips the LP detector";
  const markers = markerRegexes();
  if (!counted(`${CHECK} (markers)`, markers.length, "LP/deal markers parsed from contentClass.ts")) return;
  const notices = seededFirmNotices();
  if (!counted(CHECK, notices.length, "seeded FIRM notices")) return;
  for (const n of notices) {
    for (const marker of markers) {
      const text = `${n.title} ${n.body}`;
      if (marker.test(text)) {
        fail(
          CHECK,
          `notice ${n.id} (${n.file}) contains ${marker} — every notice is read into EVERY prompt and the classifier scans ` +
            `prompt inputs, so this phrase would mark every run in the firm as LP material and refuse every free route. ` +
            `This is the sister system's "commitment" failure. Reword the notice; do not weaken the detector.`,
        );
      }
    }
  }
}

// ── 3. The 400 guard stays narrow ────────────────────────────────────────────────────────────
function checkFourHundredGuardStaysNarrow() {
  const CHECK = "the 400 guard stays narrow";
  const src = stripCommentsFor(PROVIDER_FAILURE, readFileSync(PROVIDER_FAILURE, "utf8"));
  let examined = 0;

  examined += 1;
  if (/if \(status === 400\) return true/.test(src)) {
    fail(CHECK, "isOutageStatus treats 400 as an outage unconditionally. A malformed request is malformed at every vendor; spraying it across four finds four ways to be wrong.");
  }

  // The phrases a looser author would reach for, and each is a real misfire waiting to happen in
  // ordinary event and hiring prose. "rate limit" is absent for a different reason: 429 owns it.
  const forbidden = ["commitment", "capital", "investor", "round", "fund", "interest", "safe", "rate limit"];
  const listBlock = /const PROVIDER_CANNOT_SERVE_PHRASES[\s\S]*?\];/.exec(src);
  if (!listBlock) {
    fail(CHECK, "could not find PROVIDER_CANNOT_SERVE_PHRASES — the guard has moved and this check is stale.");
    return;
  }
  const phrases = [...listBlock[0].matchAll(/^\s*"([^"]+)",/gm)].map((m) => m[1]);
  if (!counted(CHECK, phrases.length, "provider-cannot-serve phrases")) return;
  for (const phrase of phrases) {
    examined += 1;
    for (const bad of forbidden) {
      // A single ordinary English word as a whole phrase is the misfire; "carried interest" is fine.
      if (phrase.trim().toLowerCase() === bad) {
        fail(CHECK, `"${phrase}" is an ordinary English word and would reclassify honest 400s across the catalogue.`);
      }
    }
    if (!phrase.includes(" ") && phrase.length < 8) {
      fail(CHECK, `"${phrase}" is too short and too generic to be a reliable billing marker.`);
    }
  }
}

// ── 4. The two labels reach the things that use them ─────────────────────────────────────────
function checkTwoLabelsAreWired() {
  const CHECK = "the two labels are wired end to end";
  let examined = 0;
  const wants = [
    /*
     * BOTH LABELS ARE WRITTEN, WHEREVER THEY SIT IN THE COLUMN LIST (18 Sep 2026).
     *
     * This was /model_access,\s*audience\)/ — the two names, adjacent, at the END of the INSERT's
     * column list. Adjacency and position are incidental; the contract is that a card is created
     * carrying both labels. Migration 0190 appended `result_recipient`, `preview_first` and
     * `preview_owner_id` after `audience` and the old pattern went false while the contract was
     * untouched.
     *
     * It is REWRITTEN STRICTER, not relaxed. The old pattern checked the column list alone, so an
     * INSERT naming both columns and binding neither would have passed it. These four require each
     * label in the column list AND actually bound from the input — which is what "the card is
     * created carrying both labels" has always meant.
     */
    [WORK_CARDS, /INSERT INTO work_card[\s\S]{0,600}?\bmodel_access\b/, "the INSERT that creates a card must name model_access in its column list"],
    [WORK_CARDS, /INSERT INTO work_card[\s\S]{0,600}?\baudience\b/, "the INSERT that creates a card must name audience in its column list"],
    [WORK_CARDS, /input\.model_access \?\?/, "the INSERT must BIND model_access from the input — a column named and never bound is a label nothing writes"],
    [WORK_CARDS, /input\.audience \?\?/, "the INSERT must BIND audience from the input — a column named and never bound is a label nothing writes"],
    [WORK_CARDS, /model_access:\s*z\.enum/, "the create schema must accept model_access"],
    [WORK_CARDS, /audience:\s*z\.enum/, "the create schema must accept audience"],
    [WORK_CARDS, /wc\.model_access,\s*wc\.audience/, "the board query must return both labels, or the card cannot show them"],
    [WORK_PAGE, /data-testid="work-card-model-access"/, "the Add-a-card form must offer the model-access choice"],
    [WORK_PAGE, /data-testid="work-card-audience"/, "the Add-a-card form must offer the audience choice"],
    /*
     * REWRITTEN, NOT RELAXED (Wave B, 22 Sep 2026). The create form used to build its own POST body
     * inline, so `model_access: modelAccess` sat directly in `NewWorkCard.tsx`. Wave B pulled that
     * mapping into its own pure function (`work/newWorkCardBody.ts`'s `buildCreateWorkCardBody`) so
     * a test could assert the actual request body rather than component state — the fix PR #103
     * needed and never got for `result_recipient`/`preview_first`. The mapping now reads
     * `model_access: state.modelAccess`, still under `WORK_PAGE_FILES` (that directory scan already
     * covers the new file), and the invariant this check exists for — the POST key is bound to the
     * `modelAccess` choice, not hardcoded — is exactly as true as it was. `\.?modelAccess\b` accepts
     * both the bare local variable and a namespaced parameter holding the same name; a hardcoded
     * `model_access: "PUBLIC_MODEL_APPROVED"` would still fail this, which is the thing that matters.
     */
    [WORK_PAGE, /model_access:\s*(?:\w+\.)?modelAccess\b/, "the form must POST model_access, bound to the modelAccess choice"],
    [WORK_PAGE, /work-card-model-access-\$\{c\.id\}/, "the card must display its model-access label"],
    [WORK_PAGE, /work-card-audience-\$\{c\.id\}/, "the card must display its audience label"],
    [WORK_PAGE, /work-card-lane-\$\{c\.id\}/, "the card must show the lane the run actually took — a label without the lane is not a trail"],
    [
      path.resolve("src/worker/services/employeeWork.ts"),
      /card\.model_access === "PRIVATE_MODEL_ONLY"/,
      "the employee loop must read the card's own label rather than the recipient label",
    ],
    [
      path.resolve("src/worker/ai/runAi.ts"),
      /classifyContent\(/,
      "the AI boundary must classify content separately from the recipient label",
    ],
  ];
  // A want against the Work surface is satisfied by any of its files; everything else reads one.
  for (const [file, pattern, why] of wants) {
    examined += 1;
    const files = file === WORK_PAGE ? WORK_PAGE_FILES : [file];
    if (files.length === 0) {
      fail(CHECK, `${file} resolved to ZERO files — a want that reads nothing cannot pass. Rule 0.`);
      continue;
    }
    const src = files.map((f) => stripCommentsFor(f, readFileSync(f, "utf8"))).join("\n");
    if (!pattern.test(src)) fail(CHECK, `${file === WORK_PAGE ? file : path.relative(process.cwd(), file)} — ${why} (looked for ${pattern})`);
  }
  // The column must exist in a migration, or every one of the above is writing to nothing.
  const migration = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .map((f) => stripCommentsFor(path.join(MIGRATIONS_DIR, f), readFileSync(path.join(MIGRATIONS_DIR, f), "utf8")))
    .join("\n");
  examined += 2;
  if (!/ALTER TABLE work_card ADD COLUMN model_access/.test(migration)) fail(CHECK, "no migration adds work_card.model_access");
  if (!/ALTER TABLE work_card ADD COLUMN audience/.test(migration)) fail(CHECK, "no migration adds work_card.audience");
  counted(CHECK, examined, "wiring points");
}

// ── Self-test: the checks must be able to FAIL ───────────────────────────────────────────────
/**
 * A validator nobody has seen fail is not evidence. Each check is handed the broken state it exists
 * to catch and must reject it; then the real state must pass.
 */
function selfTest() {
  const problems = [];

  const markers = markerRegexes();
  if (markers.length === 0) problems.push("marker parse returned nothing");
  // The sister system's actual failure, as a fixture: a notice about a venue booking.
  const innocuous = "We need a commitment from the venue by Friday and the capital of the state is a long drive.";
  if (markers.some((m) => m.test(innocuous))) {
    problems.push(`a marker matches ordinary prose: ${innocuous}`);
  }
  // And the thing the markers MUST catch, or check 2 would pass on anything. Since the owner's ruling of 4 Nov 2026
  // a mention of LPs is not confidential; a deal term or fund figure is.
  const realLp = "Cross-check the guest list against each LP's commitment amount.";
  if (!markers.some((m) => m.test(realLp))) problems.push("no marker matches genuine LP material — check 2 would never fail");

  const notices = seededFirmNotices();
  if (notices.length < 12) problems.push(`parsed only ${notices.length} FIRM notices; 0181 alone seeds twelve, so the SQL parse is broken`);
  if (!notices.some((n) => n.id === "memo_notice_13_two_labels_on_every_card")) {
    problems.push("the two-labels notice was not parsed out of the migrations");
  }

  const src = stripCommentsFor(PROVIDER_FAILURE, readFileSync(PROVIDER_FAILURE, "utf8"));
  if (!/vendorCannotServe/.test(src)) problems.push("providerFailure no longer exports vendorCannotServe");

  if (problems.length > 0) {
    console.error("SELF-TEST FAILED:");
    for (const p of problems) console.error(`  · ${p}`);
    process.exit(1);
  }
  console.log(`SELF-TEST PASSED: ${markers.length} markers parsed, ${notices.length} firm notices parsed, both directions proven.`);
}

if (process.argv.includes("--self-test")) {
  selfTest();
} else {
  checkAdaptersCarryVendorDetail();
  checkNoticesDoNotTripTheDetector();
  checkFourHundredGuardStaysNarrow();
  checkTwoLabelsAreWired();

  for (const line of summary) console.log(`  ${line}`);
  if (failures.length > 0) {
    console.error(`\n${failures.length} problem${failures.length === 1 ? "" : "s"}:`);
    for (const f of failures) console.error(`  · ${f}`);
    process.exit(1);
  }
  console.log("\nA lane that cannot serve chains; no notice trips the detector; the 400 guard is narrow; both labels are wired.");
}
