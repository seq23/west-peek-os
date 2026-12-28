#!/usr/bin/env node
/**
 * proof.mjs — what a test run really ran, and what `main` may therefore skip.
 *
 *   node scripts/ci/proof.mjs compact <vitest.json|-> <out.json> --lane pr|full --shard i/n
 *        one shard's vitest JSON report, cut to file → status and test counts ("-" = the shard had nothing left)
 *   node scripts/ci/proof.mjs verify --lane pr|full --of n --results <dir> [--proven <f>] [--changed-from ref] [--out proof.json]
 *        the gate: every shard 1..n reported, every file the lane owes passed on this tree (here or in the proof)
 *   node scripts/ci/proof.mjs plan --max 10
 *        main only: is there a green PR run of this repo that passed on EXACTLY this git tree? Writes the
 *        GitHub outputs `proof`, `shards`, `n`. Anything unsure means no proof, so every file runs.
 *
 * WHY (28 Dec 2026). A push to main re-ran all 481 files a PR run had just passed, on the same tree in
 * 20 of the last 25 merges: 8 to 15 minutes before the deploy could start. A git tree hash names the
 * exact bytes of every file, so a green PR run on that tree has already answered for them. Main now runs
 * what the PR lane did not (tests/lanes.json `after_merge`), and the gate proves the two add up to the
 * whole suite. The nightly run and an on-demand run still run everything.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { changedFrom, prLane, readLanes, readTimings, testFiles } from "./shard-tests.mjs";

const ROOT = process.cwd();
/** A test can break by the calendar, so a proof goes stale; the nightly run covers what is younger. */
const MAX_AGE_MS = 72 * 3600 * 1000;
/** Serial test time one full-lane shard should hold; only used to pick fewer shards when little is left. */
const SHARD_MS = 8 * 60 * 1000;

/** vitest's JSON report → { "tests/x.test.ts": { ok, passed, skipped, failed } }. */
export function compact(report, root) {
  const files = {};
  for (const r of report.testResults) {
    const rel = path.relative(root, r.name).split(path.sep).join("/");
    const of = (...s) => r.assertionResults.filter((a) => s.includes(a.status)).length;
    files[rel] = { ok: r.status === "passed", passed: of("passed"), skipped: of("skipped", "pending", "todo", "disabled"), failed: of("failed") };
  }
  return files;
}

/** What is wrong with these shard results, and the totals. `proven` is a proof's `files` map or {}. */
export function verify({ expected, results, proven, lane, of }) {
  const bad = [];
  const ran = new Map();
  const mine = results.filter((r) => r.lane === lane && r.of === of);
  for (let i = 1; i <= of; i++) if (!mine.some((r) => r.shard === i)) bad.push(`shard ${i} of ${of} (${lane} lane) reported nothing — it never ran, or ran and lost its results`);
  for (const r of mine) {
    for (const [f, v] of Object.entries(r.files)) {
      if (!v.ok || v.failed > 0) bad.push(`${f} did not pass in shard ${r.shard}`);
      ran.set(f, v);
    }
  }
  let passed = 0;
  let skipped = 0;
  let fromProof = 0;
  for (const f of expected) {
    const v = ran.get(f) ?? proven[f];
    if (!v) { bad.push(`${f} was run by no shard and no proof covers it`); continue; }
    if (!ran.has(f)) fromProof++;
    passed += v.passed;
    skipped += v.skipped;
  }
  if (expected.length === 0) bad.push("the lane owes no test file — Rule 0");
  return { bad, passed, skipped, fromProof, ran: expected.length - fromProof };
}

/** Artifacts that could be a proof: this repo's own run (never a fork's), still there, recent; newest first. */
export function candidates(artifacts, now) {
  return artifacts
    .filter((a) => !a.expired && a.workflow_run && a.workflow_run.head_repository_id === a.workflow_run.repository_id && now - Date.parse(a.created_at) <= MAX_AGE_MS)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

/** The run behind an artifact must be a finished, green pull-request run of CI. */
export function greenPrRun(run) {
  return run.event === "pull_request" && run.status === "completed" && run.conclusion === "success" && String(run.path).split("@")[0] === ".github/workflows/ci.yml";
}

/** A proof counts only for the tree it names. */
export function proofFor(proof, tree) {
  return Boolean(proof && proof.tree === tree && proof.files && Object.keys(proof.files).length > 0);
}

/** How many shards the files left over need: by measured time, at least 1, never more than `max` or than the files. */
export function shardsFor(left, timings, max) {
  const known = Object.values(timings).filter(Number.isFinite).sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)] : 1000;
  const ms = left.reduce((a, f) => a + (Number.isFinite(timings[f]) ? timings[f] : median), 0);
  return Math.max(1, Math.min(max, left.length, Math.ceil(ms / SHARD_MS)));
}

export function readProof(file) {
  const text = file ? readFileSync(file, "utf8").trim() : "";
  return text ? JSON.parse(text) : null;
}

const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8" }).trim();
const gh = (...a) => execFileSync("gh", a, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** The newest proof for this tree, or null. Every failure to look is said out loud and is null. */
export function findProof(tree, repo, { api = (p) => JSON.parse(gh("api", p)), download = downloadProof, now = Date.now(), say = console.log } = {}) {
  const name = `proved-tree-${tree}`;
  try {
    for (const a of candidates(api(`repos/${repo}/actions/artifacts?name=${name}&per_page=20`).artifacts, now)) {
      const run = api(`repos/${repo}/actions/runs/${a.workflow_run.id}`);
      if (!greenPrRun(run)) continue;
      const proof = download(repo, a.workflow_run.id, name);
      if (proofFor(proof, tree)) return { ...proof, run: a.workflow_run.id };
    }
    say(`no green pull-request run has proved tree ${tree}: every file runs`);
  } catch (e) {
    say(`::warning::the proof for tree ${tree} could not be read (${String(e.message).split("\n")[0]}): every file runs`);
  }
  return null;
}

function downloadProof(repo, run, name) {
  const dir = mkdtempSync(path.join(tmpdir(), "proof-"));
  gh("run", "download", String(run), "-R", repo, "-n", name, "-D", dir);
  return JSON.parse(readFileSync(path.join(dir, "proof.json"), "utf8"));
}

function selfTest() {
  const fails = [];
  const ok = (cond, what) => { if (!cond) fails.push(what); };
  const F = ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts"];
  const file = (n) => ({ ok: true, passed: n, skipped: 0, failed: 0 });
  const shard = (i, of, files, lane = "full") => ({ lane, shard: i, of, files });
  const two = [shard(1, 2, { [F[0]]: file(1), [F[1]]: file(2) }), shard(2, 2, { [F[2]]: file(3) })];
  const all = (results, proven = {}, of = 2) => verify({ expected: F, results, proven, lane: "full", of });
  ok(all(two).bad.length === 0 && all(two).passed === 6, "a whole run was not accepted with 6 tests");
  ok(all([two[0]]).bad.some((b) => b.includes("shard 2 of 2")), "a missing shard was not refused");
  ok(all([two[0]]).bad.some((b) => b.includes(F[2])), "the missing shard's file was not named");
  ok(all([two[0], shard(2, 2, {})]).bad.some((b) => b.includes(F[2])), "a file no shard ran was not refused");
  ok(all([two[0], shard(2, 2, { [F[2]]: { ok: false, passed: 0, skipped: 0, failed: 1 } })]).bad.some((b) => b.includes("did not pass")), "a failed file was not refused");
  ok(all([two[0], shard(2, 3, { [F[2]]: file(3) })]).bad.length > 0, "results from another split were counted");
  ok(all([two[0], shard(2, 2, { [F[2]]: file(3) }, "pr")]).bad.length > 0, "results from the other lane were counted");
  const mixed = all([shard(1, 1, { [F[2]]: file(3) })], { [F[0]]: { passed: 1, skipped: 0 }, [F[1]]: { passed: 2, skipped: 1 } }, 1);
  ok(mixed.bad.length === 0 && mixed.passed === 6 && mixed.skipped === 1 && mixed.fromProof === 2 && mixed.ran === 1, `proof plus run does not add up: ${JSON.stringify(mixed)}`);
  ok(all([shard(1, 1, {})], { [F[0]]: file(1) }, 1).bad.length === 2, "two files missing from both proof and run were not both refused");
  ok(verify({ expected: [], results: [], proven: {}, lane: "full", of: 0 }).bad.length > 0, "a lane that owes nothing passed");

  const now = Date.parse("2026-12-28T12:00:00Z");
  const art = (over) => ({ expired: false, created_at: "2026-12-28T11:00:00Z", workflow_run: { id: 1, repository_id: 7, head_repository_id: 7 }, ...over });
  ok(candidates([art({})], now).length === 1, "a fresh own-repo proof was not a candidate");
  ok(candidates([art({ expired: true })], now).length === 0, "an expired artifact was a candidate");
  ok(candidates([art({ created_at: "2026-12-25T11:00:00Z" })], now).length === 0, "a proof older than 72 h was a candidate");
  ok(candidates([art({ workflow_run: { id: 1, repository_id: 7, head_repository_id: 8 } })], now).length === 0, "a fork's artifact was a candidate");
  const green = { event: "pull_request", status: "completed", conclusion: "success", path: ".github/workflows/ci.yml" };
  ok(greenPrRun(green), "a green PR run of CI was refused");
  for (const over of [{ event: "push" }, { conclusion: "failure" }, { status: "in_progress" }, { path: ".github/workflows/other.yml" }]) {
    ok(!greenPrRun({ ...green, ...over }), `a run with ${JSON.stringify(over)} was accepted as proof`);
  }
  const proof = { tree: "abc", files: { [F[0]]: file(1) } };
  const look = (over) => findProof("abc", "o/r", { api: (p) => (p.includes("artifacts") ? { artifacts: [art({})] } : green), download: () => proof, now, say: () => {}, ...over });
  ok(look({})?.run === 1, "a good proof was not found");
  ok(look({ download: () => ({ ...proof, tree: "def" }) }) === null, "a proof for another tree was accepted");
  ok(look({ download: () => ({ tree: "abc", files: {} }) }) === null, "an empty proof was accepted");
  ok(look({ api: () => { throw new Error("502"); } }) === null, "an unreadable API did not mean run everything");
  ok(look({ download: () => { throw new Error("gone"); } }) === null, "an unreadable artifact did not mean run everything");

  const t = { [F[0]]: 400_000, [F[1]]: 400_000, [F[2]]: 400_000 };
  ok(shardsFor(F, t, 10) === 3, "1200s of tests did not make 3 shards");
  ok(shardsFor(F, t, 2) === 2, "the shard ceiling was passed");
  ok(shardsFor([], t, 10) === 1, "nothing left must still be one shard that says so");
  const c = compact({ testResults: [{ name: "/r/tests/a.test.ts", status: "passed", assertionResults: [{ status: "passed" }, { status: "skipped" }, { status: "todo" }] }] }, "/r");
  ok(c["tests/a.test.ts"]?.ok && c["tests/a.test.ts"].passed === 1 && c["tests/a.test.ts"].skipped === 2, `the report was cut wrong: ${JSON.stringify(c)}`);

  if (fails.length) { console.error("PROOF SELF-TEST FAILED:\n  ✗ " + fails.join("\n  ✗ ")); process.exit(1); }
  console.log("PROOF SELF-TEST PASSED: a missing shard, an unrun file, a failed file, another tree, a fork, a stale or unreadable proof are all refused.");
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--self-test")) return selfTest();
  const at = (flag) => { const i = argv.indexOf(flag); return i === -1 ? null : argv[i + 1]; };
  const lane = at("--lane");
  if (argv[0] === "compact") {
    const [, report, out] = argv;
    const m = /^(\d+)\/(\d+)$/.exec(at("--shard") ?? "");
    if (!m || !out || (lane !== "pr" && lane !== "full")) { console.error("compact <report|-> <out> --lane pr|full --shard i/n"); process.exit(2); }
    const files = report === "-" ? {} : compact(JSON.parse(readFileSync(report, "utf8")), ROOT);
    writeFileSync(out, JSON.stringify({ lane, shard: Number(m[1]), of: Number(m[2]), files }));
    console.log(`shard ${m[1]}/${m[2]}: ${Object.keys(files).length} file result(s) written`);
    return;
  }
  if (argv[0] === "verify") {
    const of = Number(at("--of"));
    const dir = at("--results");
    if (!dir || !Number.isInteger(of) || of < 1 || (lane !== "pr" && lane !== "full")) { console.error("verify --lane pr|full --of n --results <dir>"); process.exit(2); }
    const files = testFiles();
    const expected = lane === "full" ? files : prLane(files, readLanes(), changedFrom(at("--changed-from") ?? "HEAD^1"), (f) => readFileSync(path.join(ROOT, f), "utf8")).run;
    const results = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")));
    const tree = git("rev-parse", "HEAD^{tree}");
    const proof = readProof(at("--proven"));
    if (proof && !proofFor(proof, tree)) { console.error(`PROOF REFUSED: it names tree ${proof.tree}, this checkout is ${tree}`); process.exit(1); }
    const v = verify({ expected, results, proven: proof?.files ?? {}, lane, of });
    if (v.bad.length) { console.error("PROOF REFUSED:\n  ✗ " + v.bad.join("\n  ✗ ")); process.exit(1); }
    console.log(`OUTPUT ${expected.length} of ${files.length} test files passed on tree ${tree} (${lane} lane): ${v.ran} run here in ${of} shard(s), ${v.fromProof} proved by pull-request run ${proof?.run ?? "none"}; ${v.passed} tests passed, ${v.skipped} skipped`);
    const out = at("--out");
    if (out) {
      const ran = Object.assign({}, ...results.filter((r) => r.lane === lane && r.of === of).map((r) => r.files));
      writeFileSync(out, JSON.stringify({ tree, files: Object.fromEntries(expected.map((f) => [f, { passed: ran[f].passed, skipped: ran[f].skipped }])) }));
    }
    return;
  }
  if (argv[0] === "plan") {
    const max = Number(at("--max"));
    if (!Number.isInteger(max) || max < 1) { console.error("plan --max N"); process.exit(2); }
    const files = testFiles();
    const tree = git("rev-parse", "HEAD^{tree}");
    const proof = process.env.REUSE === "true" ? findProof(tree, process.env.GITHUB_REPOSITORY) : null;
    const left = files.filter((f) => !proof?.files[f]);
    const n = proof ? shardsFor(left, readTimings(), max) : max;
    console.log(proof ? `OUTPUT ${files.length - left.length} of ${files.length} test files already passed on tree ${tree} in pull-request run ${proof.run}; ${left.length} to run in ${n} shard(s)` : `OUTPUT all ${files.length} test files to run in ${n} shard(s)`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `proof=${proof ? JSON.stringify(proof) : ""}\nn=${n}\nshards=${JSON.stringify(Array.from({ length: n }, (_, i) => i + 1))}\n`);
    return;
  }
  console.error("usage: compact | verify | plan | --self-test");
  process.exit(2);
}

if (process.argv[1] && process.argv[1].endsWith("proof.mjs")) main();
