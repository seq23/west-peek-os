#!/usr/bin/env node
/**
 * THE CODEX LANE CAN PRODUCE A COMMIT — AND CANNOT MERGE ONE (31 Oct 2026). `npm run validate:codex-lane`.
 *
 * The defect (found in boss-os, PR #187; this repo carried the same code): when a web-property-change
 * BUILD fell back to Codex (her ChatGPT seat), the runner named each worktree's `.git` as writable and
 * expected Codex to `git commit`, `git push` and `gh pr create`. Codex's workspace-write sandbox keeps git
 * metadata read-only even inside a named writable root (`index.lock: Operation not permitted`), so the
 * BUILD would have edited the site and opened no PR. Now Codex edits, and the duty script, outside the
 * sandbox, commits (`commitCodexBuild`), reads the commits for private material, pushes the work branch and
 * opens the PR (`shipBuildTurn`, every lane); `~/bin/land`, through the LAND phase, alone merges.
 *
 * What is asserted, as behaviour:
 *   A. The shipped `commitCodexBuild`, then `shipBuildTurn`, are RUN on a scratch repository (bare origin, linked
 *      worktree on a work branch, Codex's uncommitted edit, Codex's own index.lock failure) with real git and a
 *      fake gh: the commit pushes nothing; the ship pushes that branch and opens a PR against main; origin/main
 *      does not move and gh is never asked to merge; a refused privacy check pushes nothing and opens nothing.
 *   B. It refuses to commit on main, and over a failure that is not the sandbox's git block.
 *   C. The duty is wired to it: every model turn in a job worktree carries its phase and is followed by
 *      `shipBuildTurn`; `shipBuildTurn` calls `commitCodexBuild` and `pushChecked`; the duty has no other push of a
 *      job branch; Codex's BUILD prompt carries the build note; no git directory is named writable to Codex.
 *      Hard-fails on zero worktree turns.
 *
 * `--self-test` runs the same checks over broken copies and fails unless every one is caught.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as seat from "../lib/codex-seat.mjs";
import { shipBuildTurn } from "../duties/web-property-change.mjs";
// A git hook exports GIT_DIR & co.; a scratch repo built under one would write to (and push from) THIS repo. Never inherit them.
for (const k of Object.keys(process.env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|OBJECT_DIRECTORY|COMMON_DIR|ALTERNATE_OBJECT_DIRECTORIES|QUARANTINE_PATH)$/.test(k)) delete process.env[k];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DUTY = readFileSync(path.join(ROOT, "scripts/duties/web-property-change.mjs"), "utf8");
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "v", GIT_AUTHOR_EMAIL: "v@v", GIT_COMMITTER_NAME: "v", GIT_COMMITTER_EMAIL: "v@v" };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
const BRANCH = "work/wpc-validator";

function scratch() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "wpos-codex-lane-")));
  const origin = path.join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const main = path.join(root, "main");
  git(root, "clone", "-q", origin, main);
  git(main, "commit", "-q", "--allow-empty", "-m", "init");
  git(main, "push", "-q", "origin", "HEAD:main");
  const wt = path.join(root, "wt");
  git(main, "worktree", "add", "-q", wt, "-b", BRANCH, "origin/main");
  const gh = [];
  const run = (cmd, args, o) => {
    if (cmd === "gh") {
      gh.push(args);
      if (args[1] === "view") return { status: 1, stdout: "", stderr: "no pull requests found" };
      return { status: 0, stdout: "https://github.com/seq23/probe/pull/9\n", stderr: "" };
    }
    try {
      return { status: 0, stdout: execFileSync(cmd, args, { cwd: o.cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }), stderr: "" };
    } catch (e) {
      return { status: e.status ?? 1, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? "") };
    }
  };
  return { root, origin, main, wt, gh, run };
}

/** The duty's model turns in a job worktree: each `runModel(` call with `cwd: names.worktree` / `p.names.worktree`. */
function worktreeTurns(duty) {
  const lines = duty.split("\n");
  const turns = [];
  lines.forEach((l, i) => {
    if (/await runModel\(\{/.test(l) && /cwd: (p\.)?names\.worktree/.test(l)) turns.push({ line: i + 1, text: l, next: lines[i + 1] ?? "" });
  });
  return turns;
}

function wiringProblems(duty, finishSource) {
  // Every `git push` the duty itself makes: one, and it only DELETES a spent branch. A job branch leaves by pushChecked.
  const pushes = duty.split("\n").filter((l) => /"push"|"--push"/.test(l) && !l.includes('"--delete"') && !l.includes('"repo", "create"'));
  const problems = [];
  const turns = worktreeTurns(duty);
  if (turns.length === 0) problems.push("C: no model turn in a job worktree was found — the check reads nothing (Rule 0).");
  for (const t of turns) {
    if (!/\bphase \}\)/.test(t.text)) problems.push(`C: the model turn at web-property-change.mjs:${t.line} does not carry its phase, so Codex is not told the runner commits.`);
    if (!/^\s*await shipBuildTurn\(claude, \{ phase, resultPath, worktree: (p\.)?names\.worktree, branch: (p\.)?names\.branch, jobDir, progress, check: \w+ \}\);/.test(t.next)) {
      problems.push(`C: the model turn at web-property-change.mjs:${t.line} is not followed by shipBuildTurn — a BUILD there pushes nothing and opens no PR.`);
    }
  }
  const ship = /export async function shipBuildTurn\([\s\S]*?\n\}\n/.exec(duty)?.[0] ?? "";
  if (!/if \(editor === "codex" \|\| editor === "agy"\) \{[\s\S]{0,400}commitCodexBuild\(\{/.test(ship)) problems.push("C: shipBuildTurn no longer commits for a Codex- or agy-served BUILD.");
  if (!ship.includes("await pushChecked({ cwd: worktree, branch, check,")) problems.push("C: shipBuildTurn no longer pushes through pushChecked.");
  if (pushes.length) problems.push(`C: the duty pushes outside pushChecked: ${pushes[0].trim().slice(0, 120)}`);
  if (!/if \(phase === "BUILD"\) prompt = `\$\{prompt\}\$\{CODEX_BUILD_NOTE\}`;/.test(duty)) problems.push("C: Codex's BUILD prompt no longer carries CODEX_BUILD_NOTE.");
  if (!/prompt: phase === "BUILD" \? `\$\{prompt\}\$\{AGY_BUILD_NOTE\}` : prompt/.test(duty)) problems.push("C: agy's BUILD prompt no longer carries AGY_BUILD_NOTE.");
  if (/gitCommonDirs|"--git-common-dir"/.test(duty)) problems.push("C: the duty names a git directory as writable to Codex again.");
  if (/"merge"|gh pr merge|HEAD:main|HEAD:refs\/heads\/main/.test(`${finishSource}\n${ship}`)) problems.push("C: commitCodexBuild or shipBuildTurn can merge or push main.");
  if (/"push"/.test(finishSource)) problems.push("C: commitCodexBuild pushes before the privacy check has read anything.");
  return problems;
}

async function check({ finish, duty, finishSource, ship = shipBuildTurn }) {
  const problems = [];
  const s = scratch();
  try {
    writeFileSync(path.join(s.wt, "change.txt"), "Codex's edit");
    const out = { phase: "BUILD", status: "failed", reason: "git commit: Unable to create .git/worktrees/wt/index.lock: Operation not permitted", proof: "npm run validate: passed", pr_title: "Validator probe" };
    let fin;
    try {
      fin = finish({ cwd: s.wt, branch: BRANCH, out, run: s.run });
    } catch (e) {
      fin = { ok: false, tag: "THREW", why: e.message };
    }
    if (!fin?.ok) problems.push(`A: a Codex-edited build was not committed (${fin?.tag}: ${fin?.why}).`);
    else if (fin.result.status !== "ok") problems.push("A: the committed result is not an ok BUILD.");
    if (fin?.ok && (s.gh.length || git(s.root, "--git-dir", s.origin, "for-each-ref", "--format=%(refname)", `refs/heads/${BRANCH}`))) problems.push("A: the commit step pushed or opened a PR before anything was read.");
    const resultPath = path.join(s.root, "result.json");
    const turn = { phase: "BUILD", resultPath, worktree: s.wt, branch: BRANCH, jobDir: s.root };
    writeFileSync(resultPath, JSON.stringify(fin?.result ?? out));
    await ship({}, { ...turn, check: async () => ({ ok: false, reason: "it carries a private file" }) }, { run: s.run });
    if (s.gh.length || git(s.root, "--git-dir", s.origin, "for-each-ref", "--format=%(refname)", `refs/heads/${BRANCH}`)) problems.push("A: a refused privacy check still pushed or opened a PR.");
    // The refusal set the commit aside (refs/held/); put the branch back to ship it on a pass.
    const held = git(s.wt, "for-each-ref", "--format=%(objectname)", `refs/held/${BRANCH}`);
    if (held) git(s.wt, "reset", "-q", "--hard", held.split("\n")[0]);
    writeFileSync(resultPath, JSON.stringify(fin?.result ?? out));
    await ship({}, { ...turn, check: async () => ({ ok: true, reason: "" }) }, { run: s.run });
    const shipped = JSON.parse(readFileSync(resultPath, "utf8"));
    if (!(shipped.pr_number > 0) || !shipped.pr_url || shipped.status !== "ok") problems.push("A: the shipped result is not an ok BUILD carrying pr_url / pr_number.");
    let ahead = 0;
    try { ahead = Number(git(s.wt, "rev-list", "--count", "origin/main..HEAD")); } catch { ahead = 0; }
    if (ahead < 1) problems.push("A: no commit was made on the work branch.");
    let pushed = "";
    try { pushed = git(s.root, "--git-dir", s.origin, "rev-parse", `refs/heads/${BRANCH}`); } catch { pushed = ""; }
    if (!pushed || pushed !== git(s.wt, "rev-parse", "HEAD")) problems.push("A: the work branch was not pushed.");
    if (git(s.root, "--git-dir", s.origin, "log", "--format=%s", "main") !== "init") problems.push("A: origin/main moved — the lane reached main outside ~/bin/land.");
    if (s.gh.some((a) => a.includes("merge"))) problems.push("A: gh was asked to merge.");
    const create = s.gh.find((a) => a[1] === "create");
    if (!create) problems.push("A: no PR was opened.");
    else if (create[create.indexOf("--base") + 1] !== "main") problems.push("A: the PR was not opened against main.");

    writeFileSync(path.join(s.main, "on-main.txt"), "x");
    let onMain;
    try { onMain = finish({ cwd: s.main, branch: "main", out: { phase: "BUILD", status: "ok" }, run: s.run }); } catch { onMain = { ok: false }; }
    if (onMain?.ok) problems.push("B: it committed on main.");
    writeFileSync(path.join(s.wt, "more.txt"), "x");
    let real;
    try { real = finish({ cwd: s.wt, branch: BRANCH, out: { phase: "BUILD", status: "failed", reason: "npm run validate failed" }, run: s.run }); } catch { real = { ok: false }; }
    if (real?.ok) problems.push("B: it committed over Codex's own (non-git) failure.");
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
  problems.push(...wiringProblems(duty, finishSource));
  return problems;
}

const realFinish = seat.commitCodexBuild;
const realSource = realFinish.toString();

if (process.argv.includes("--self-test")) {
  const firstTurn = worktreeTurns(DUTY)[0]?.next ?? "";
  const cases = [
    { name: "a finish that never commits", finish: (a) => realFinish({ ...a, run: (c, args, o) => (c === "git" && args[0] === "commit" ? { status: 0, stdout: "", stderr: "" } : a.run(c, args, o)) }), duty: DUTY, finishSource: realSource },
    { name: "a finish that also pushes main and merges", finish: (a) => { const r = realFinish(a); a.run("git", ["push", "-q", "origin", "HEAD:main"], { cwd: a.cwd }); a.run("gh", ["pr", "merge", "9"], { cwd: a.cwd }); return r; }, duty: DUTY, finishSource: realSource },
    { name: "a finish that commits on main", finish: (a) => (a.branch === "main" ? { ok: true, result: {} } : realFinish(a)), duty: DUTY, finishSource: realSource },
    { name: "a finish that commits over a real failure", finish: (a) => realFinish({ ...a, out: a.out && { ...a.out, status: "ok" } }), duty: DUTY, finishSource: realSource },
    { name: "a model turn with no shipBuildTurn after it", finish: realFinish, duty: DUTY.replace(firstTurn, "  // removed"), finishSource: realSource },
    { name: "a duty with a second push door", finish: realFinish, duty: `${DUTY}\nawait git(names.worktree, "push", "-q", "origin", names.branch);`, finishSource: realSource },
    { name: "a ship that pushes whatever the check says", finish: realFinish, duty: DUTY, finishSource: realSource, ship: (c, o, d) => shipBuildTurn(c, { ...o, check: async () => ({ ok: true }) }, d) },
    { name: "a duty that hands Codex the git dir again", finish: realFinish, duty: `${DUTY}\nconst dirs = gitCommonDirs([cwd], () => null);`, finishSource: realSource },
    { name: "a Codex BUILD prompt without the build note", finish: realFinish, duty: DUTY.replace("if (phase === \"BUILD\") prompt = `${prompt}${CODEX_BUILD_NOTE}`;", ""), finishSource: realSource },
    { name: "an agy BUILD prompt without the build note", finish: realFinish, duty: DUTY.replace("`${prompt}${AGY_BUILD_NOTE}` : prompt", "prompt : prompt"), finishSource: realSource },
    { name: "a duty with no worktree turns at all", finish: realFinish, duty: DUTY.replace(/await runModel\(\{/g, "await other({"), finishSource: realSource },
  ];
  let bad = 0;
  for (const c of cases) {
    const p = await check(c);
    if (p.length === 0) {
      bad += 1;
      console.error(`SELF-TEST FAILED: ${c.name} was not caught`);
    } else console.log(`caught: ${c.name} — ${p[0]}`);
  }
  if ((await check({ finish: realFinish, duty: DUTY, finishSource: realSource })).length) {
    bad += 1;
    console.error("SELF-TEST FAILED: the shipped code does not pass");
  }
  if (bad) process.exit(1);
  console.log(`codex-lane self-test: ${cases.length}/${cases.length} breaks caught`);
} else {
  const problems = await check({ finish: realFinish, duty: DUTY, finishSource: realSource });
  if (problems.length) {
    for (const p of problems) console.error(`FAIL ${p}`);
    process.exit(1);
  }
  console.log(`codex lane: ${worktreeTurns(DUTY).length} worktree model turns each followed by shipBuildTurn; a Codex-edited build is committed, read, then pushed with a PR (nothing leaves on a refusal); main untouched; landing stays ~/bin/land's`);
}
