#!/usr/bin/env node
/**
 * THE LOCAL-JOB CLAIMER — the pair of hands that runs a DUTY on the owner's own Mac (20 Sep 2026, Plan A).
 *
 *   node scripts/claimer/local-job-claimer.mjs            run until killed
 *   node scripts/claimer/local-job-claimer.mjs --once     one cycle, then exit
 *   node scripts/claimer/local-job-claimer.mjs --doctor   check the machine, run nothing
 *   node scripts/claimer/local-job-claimer.mjs --self-test no network, no jobs, pure logic
 *
 * ── WHAT IT IS, AND WHAT IT IS NOT ───────────────────────────────────────────────────────────
 *
 * The subscription-seat claimer beside this file answers QUESTIONS: `claude -p <prompt>`, no
 * tools, a paragraph back. This one runs JOBS: a duty script from `scripts/duties/`, with a git
 * worktree, the repo's validators, `gh`, `curl`, screenshots and `~/bin/land` — the things a
 * Claude Code session did by hand on 20 Sep for the westpeek.ventures package, done by Porter.
 *
 * IT IS THE SAME CLAIM MECHANISM, not a second one. Same heartbeat, same claim, same report
 * routes (0187), same Access service token, same reaper. What is different is one word on the
 * claim — `kinds: ["LOCAL_JOB"]` — so this process is never handed a question and the question
 * claimer is never handed a job (0219). Two launchd labels, two logs, so a hung build can never
 * stall an answer and `launchctl unload` on one never touches the other.
 *
 * ── WHAT THIS PROCESS MAY AND MAY NOT DO ─────────────────────────────────────────────────────
 *
 * It may: say it is awake, take a job the Worker parked, run THE DUTY SCRIPT THIS FILE NAMES for
 * that card kind, keep the Mac awake while it runs, say "still here" every minute, stop the job
 * at its ceiling, and report what the script returned. It may NOT create work, choose a model, a
 * phase or a repo (all on the job the Worker parked), run a script the job names that this file
 * does not (the allowlist below), or decide to land anything — the LAND gate is the Worker's and
 * the duty script's, and both refuse without a recorded approval and a recorded green check.
 *
 * ── THE ALLOWLIST IS THE OTHER HALF OF A REGISTRY ────────────────────────────────────────────
 *
 * `src/shared/work/localJobs.ts` says which card kinds run on the Mac and which script each
 * runs. This file says the same thing from the Mac's side. `validate:duty-executor` holds the
 * two to each other, so a kind added on one side without the other fails the build rather than
 * sitting in a queue nobody claims.
 */

import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { hostname, homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { JOB_CLASSES, loadRoles } from "../lib/model-roles.mjs";
import { openSignInWindow } from "../chiefs/browser.mjs";
import { chiefToolMs } from "../chiefs/workspace-client.mjs";
import { PACKAGES_STUCK, packagesReady } from "./packages.mjs";
import chiefRunnerFailures from "../../src/shared/ai/chiefRunnerFailures.json" with { type: "json" };

/**
 * THE DUTY MODULE IS RELOADED WHEN THE REPO MOVES. This claimer is a launchd daemon that lives for
 * days, and ESM caches a module for the life of the process — so on 21 Sep 2026 a claimer started
 * before #149 and #150 landed ran Porter's first real job with the duty code of #144: it blocked
 * Scooter's photo card with "no Drive FOLDER is on the card", a stop that had been deleted from the
 * repo eight hours earlier. A deploy that the Mac never picks up is a deploy that did not happen
 * here. The import URL carries the repo's HEAD, so a new commit is a new DUTY module.
 *
 * THAT WAS NOT ENOUGH, AND THE CLAIMER NOW RESTARTS ITSELF (23 Sep 2026). The per-HEAD URL reloads
 * the duty file only: everything the duty imports keeps its plain URL and stays cached, and this
 * file's own code — the reload itself, the allowlist, the wire — can never be reloaded at all. The
 * proof: a claimer started Mon 21 Sep 17:52, before the per-HEAD reload (#152) and before Drive was
 * mapped (#186), ran today's community job on the 20 Sep duty and began copying the whole Drive
 * folder, a 14.6 GB recording included. So the process remembers the HEAD it started on
 * (`STARTED_HEAD`), and between jobs — only when idle, never mid-job — `restartIfRepoMoved` exits
 * with EXIT_NEW_CODE when HEAD has moved. launchd's `KeepAlive` (true: restart on ANY exit) starts
 * it again on the new code within one ThrottleInterval. `--self-test` pins both halves.
 */
export function repoHead(repoRoot = REPO_ROOT) {
  try {
    return execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

export function dutyModuleUrl(script, repoRoot = REPO_ROOT) {
  return `${pathToFileURL(path.join(repoRoot, script)).href}?head=${repoHead(repoRoot) ?? "unknown"}`;
}

/**
 * The local-jobs claimer's new-code exit: non-zero, because its plist restarts it only on a failed exit
 * (KeepAlive SuccessfulExit false).
 */
export const EXIT_NEW_CODE = 75;

/**
 * The seat claimer's and the Meet listener's new-code exit: 0 (11 Dec 2026). Their plists say KeepAlive
 * true, which restarts them on ANY exit, so the planned restart needs no failure code. With 75 there,
 * `launchctl list` showed "75" beside a running PID after every merge to main, and that was read as a
 * restart loop (Open Loops, 11 Dec: 9 merges since 10 Dec 11:46 CT, 9 restarts, each within a minute
 * of its merge). Now a non-zero last exit on those two means a real failure, and nothing else.
 */
export const EXIT_PLANNED_RESTART = 0;

/**
 * ROUND THE CLOCK (her words, 14 Dec 2026: "i feel like west peek OS should not adhere to quiet hours for my mac").
 * This claimer takes a job at any hour the Mac is on. It kept the Mac's LIGHT hours (10:00-21:59 CT) from 22 Nov, so
 * Scooter's overnight plan sat until 10:00. The plist still starts it through `~/bin/mac-window run`, which is where a
 * pause on her word is kept; its all-hours list names this job.
 */

/** True only when both HEADs are known and differ — a missing git never restarts anything. */
export function headMoved(startedHead, currentHead) {
  return Boolean(startedHead) && Boolean(currentHead) && startedHead !== currentHead;
}

/** Called only when idle. Exits so launchd starts this claimer again on the code now checked out. */
export function restartIfRepoMoved(startedHead, currentHead = repoHead(), exit = process.exit, code = EXIT_NEW_CODE) {
  if (!headMoved(startedHead, currentHead)) return false;
  console.log(`${new Date().toISOString()} the repo moved from ${String(startedHead).slice(0, 10)} to ${String(currentHead).slice(0, 10)} since this claimer started; exiting ${code} so launchd restarts it on the new code`);
  exit(code);
  return true;
}

/**
 * THE CHECKOUT KEEPS ITSELF CURRENT (23 Sep 2026). `land` run from a worktree fetches but never
 * moves ~/GitHub/west-peek-os, which is the checkout launchd runs this claimer from — so the HEAD
 * check above never saw new code until someone pulled by hand (confirmed that afternoon: a manual
 * pull, then "repo moved … exiting 75"). So, when idle, the claimer fetches origin/main and, ONLY
 * if its checkout is on main, clean, and a fast-forward behind, runs `git merge --ff-only`; the HEAD
 * check then restarts it on the new code. A dirty or non-main checkout, or one that has diverged, is
 * never touched — it is said once in the log, not every minute. `git` is injectable for the tests.
 */
function runGit(repoRoot, args) {
  try {
    return { ok: true, out: execFileSync("git", ["-C", repoRoot, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 }).trim() };
  } catch (err) {
    return { ok: false, out: String(err?.stderr ?? err?.message ?? err).trim() };
  }
}

const saidOnce = new Set();
function onceLog(key, line, log) {
  if (saidOnce.has(key)) return;
  saidOnce.add(key);
  log(line);
}

/**
 * OFF MAIN IS NOT A REASON TO STOP UPDATING (13 Nov 2026, #355). The checkout sat on a merged side
 * branch from 30 Oct; this function said "not updating it" once in a log nobody reads and the Mac
 * ran 30 Oct code for two weeks, 42 commits behind. So a clean checkout that is off main is put
 * back on main when idle (the side branch keeps its commits: nothing is lost) and then
 * fast-forwarded as before. What this cannot fix by itself — uncommitted changes, a main with
 * commits origin/main lacks, a detached HEAD holding commits nothing else has, a checkout or merge
 * that fails — comes back as `stuck`, which the heartbeat carries to the Worker's health board, and
 * the board tells the partners. A runner that cannot update is not working (Rule 0).
 */
export function pullMainIfClean(repoRoot = REPO_ROOT, git = (args) => runGit(repoRoot, args), log = console.log) {
  const stuck = (reason, key, line) => {
    onceLog(key, line, log);
    return { updated: false, reason, stuck: reason };
  };
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!branch.ok) return { updated: false, reason: "no_git" };
  const status = git(["status", "--porcelain", "--untracked-files=no"]);
  if (!status.ok || status.out !== "") {
    return stuck("dirty", "dirty", `the checkout at ${repoRoot} has uncommitted changes; not updating it until it is clean`);
  }
  const fetched = git(["fetch", "--quiet", "origin", "main"]);
  if (!fetched.ok) {
    onceLog("fetch", `could not fetch origin main (${fetched.out.split("\n")[0]}); will try again when idle`, log);
    return { updated: false, reason: "fetch_failed" };
  }
  let returned = false;
  if (branch.out !== "main") {
    // A detached HEAD is the one place a commit can live with no branch holding it.
    if (branch.out === "HEAD" && !git(["merge-base", "--is-ancestor", "HEAD", "origin/main"]).ok) {
      return stuck("detached", "detached", `the checkout at ${repoRoot} is on a detached HEAD with commits origin/main does not have; not moving it`);
    }
    const switched = git(["checkout", "--quiet", "main"]);
    if (!switched.ok) {
      return stuck("checkout_failed", `checkout:${branch.out}`, `the checkout at ${repoRoot} is on ${branch.out} and could not be returned to main (${switched.out.split("\n")[0]})`);
    }
    returned = true;
    log(`returned ${repoRoot} from ${branch.out} to main; ${branch.out} keeps its commits`);
  }
  const head = git(["rev-parse", "HEAD"]);
  const remote = git(["rev-parse", "origin/main"]);
  if (!head.ok || !remote.ok) return { updated: false, reason: "no_git" };
  if (head.out === remote.out) return { updated: returned, reason: returned ? "returned_to_main" : "current" };
  const ff = git(["merge-base", "--is-ancestor", "HEAD", "origin/main"]);
  if (!ff.ok) {
    return stuck("diverged", `diverged:${head.out}`, `the checkout at ${repoRoot} has commits on main that origin/main does not; not updating it — a fast-forward is the only move this claimer makes`);
  }
  const merged = git(["merge", "--ff-only", "--quiet", "origin/main"]);
  if (!merged.ok) {
    return stuck("merge_failed", `merge:${remote.out}`, `could not fast-forward to ${remote.out.slice(0, 10)} (${merged.out.split("\n")[0]})`);
  }
  log(`fast-forwarded ${repoRoot} from ${head.out.slice(0, 10)} to ${remote.out.slice(0, 10)}`);
  return { updated: true, reason: "fast_forwarded" };
}

/**
 * What the heartbeat says about this runner's code. `CODE_STUCK_MARK` is read by the Worker's
 * health board (`mac_code` in src/worker/services/health.ts), which is what reaches a partner.
 * A fetch that failed (offline) or a missing git says nothing new, so the last known state stands
 * and the board does not flap between "down" and "working again" with the network.
 */
export const CODE_STUCK_MARK = "code-stuck:";
let codeStuck = null;
export function nextCodeStuck(previous, result) {
  if (result?.reason === "fetch_failed" || result?.reason === "no_git") return previous ?? null;
  return result?.stuck ?? null;
}
export function agentVersionFor(stuck) {
  return stuck ? `jobs-1 ${CODE_STUCK_MARK}${stuck}` : "jobs-1";
}

const execFileAsync = promisify(execFile);
const ARGS = new Set(process.argv.slice(2));
const ONCE = ARGS.has("--once");
const DOCTOR = ARGS.has("--doctor");
const SELF_TEST = ARGS.has("--self-test");

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** Must match HEARTBEAT_INTERVAL_S in src/worker/ai/subscriptionSeats.ts. */
const HEARTBEAT_INTERVAL_S = 30;
/** Must be well inside JOB_SILENCE_MS (10 min) in src/worker/ai/subscriptionSeats.ts. */
const PROGRESS_INTERVAL_S = 60;
/**
 * The queue this machine claims jobs from. WHICH MODEL works each phase is not decided here or by the
 * seat name: `model-roles.json` beside this file gives each phase its job class and the one rule table
 * (src/shared/ai/modelOrder.json) gives each class its routes (13 Nov 2026), read through scripts/lib/model-roles.mjs.
 */
const SEAT = "claude_code";
const RUN_KIND = "LOCAL_JOB";

/**
 * card kind → duty script. THE MAC'S HALF OF THE REGISTRY. A job naming a kind not here, or a
 * script that differs from this, is refused and reported — never run.
 */
export const DUTIES = {
  WEB_PROPERTY_CHANGE: "scripts/duties/web-property-change.mjs",
  PARTNER_SESSION: "scripts/duties/partner-session.mjs",
};

/** Where jobs get their working directory: one per run, under ~/GitHub/wpos-jobs. */
export function jobDirFor(runId) {
  return path.join(homedir(), "GitHub", "wpos-jobs", String(runId).replace(/[^A-Za-z0-9_-]/g, "_"));
}

/**
 * ── THE LID (28 Sep 2026) ────────────────────────────────────────────────────────────────────
 *
 * WHAT HAPPENED. Her lid closed at 22:42; all night the Mac woke for five seconds at a time (Power
 * Nap keeps TCP alive), this loop ran a cycle in each blip, CLAIMED a job, launched `claude -p`,
 * and the Mac slept again. The Worker closed each run as "went quiet" ten minutes later; thirteen
 * runs across five cards died that way, three "attempts" each, every card blocked on the owner,
 * five "Blocked" emails to the partner — for a laptop lid.
 *
 * A CLOSED LID IS NOT A LANE. With the lid down and no external display, macOS re-sleeps within
 * seconds of any wake, so a job claimed now cannot finish; the honest thing is to take nothing and
 * say nothing to the Worker (no heartbeat), so the lane reads as away, the job WAITS in the queue,
 * and the first cycle after the lid opens claims it. `caffeinate` cannot hold a closed lid awake,
 * which is why this is a check before the claim rather than an assertion during the job.
 *
 * `ioreg` is the source: `AppleClamshellState = Yes` means closed. An external display makes
 * clamshell mode a real desktop (the Mac stays awake), read from `AppleClamshellCausesSleep = No`.
 * Pure parse, self-tested; the read itself never throws — an unreadable ioreg reads as OPEN, so a
 * machine that cannot answer the question behaves exactly as before this guard existed.
 *
 * SLEEP DISABLED (19 Nov 2026). `pmset -a disablesleep 1` keeps the Mac awake with the lid shut,
 * and ioreg still says `AppleClamshellCausesSleep = Yes`. Scooter's "publish after these fixes"
 * reply queued a BUILD at 05:27 UTC that sat unclaimed while the lid-down Mac was awake and
 * running other sessions. `pmset -g` printing `SleepDisabled 1` means a closed lid cannot sleep
 * the Mac, so it is NOT away; an unreadable pmset changes nothing.
 */
export function lidStateFrom(ioregText, pmsetText = "") {
  const text = String(ioregText ?? "");
  const closed = /"AppleClamshellState"\s*=\s*Yes/.test(text);
  const sleepDisabled = /^\s*SleepDisabled\s+1\b/m.test(String(pmsetText ?? ""));
  const causesSleep = !sleepDisabled && !/"AppleClamshellCausesSleep"\s*=\s*No/.test(text);
  return { closed, causesSleep, away: closed && causesSleep };
}

export function readLidState(exec = execFileSync) {
  try {
    const out = exec("ioreg", ["-r", "-k", "AppleClamshellState", "-d", "4"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 });
    let pmset = "";
    try {
      pmset = exec("pmset", ["-g"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 });
    } catch {
      pmset = "";
    }
    return lidStateFrom(out, pmset);
  } catch {
    return { closed: false, causesSleep: true, away: false };
  }
}

/** One line per CHANGE of lid state, never per cycle: the log must stay readable across a night. */
let lidWasAway = null;
export function noteLid(state, log = console.log) {
  if (lidWasAway === state.away) return false;
  lidWasAway = state.away;
  log(state.away ? "lid closed: taking no jobs until it opens (the queue holds them; nothing is lost)" : "lid open: taking jobs again");
  return true;
}

/** Refuse anything the registry does not name. Pure, so it is self-tested. */
export function dutyFor(job, roles = loadRoles()) {
  if (!job || typeof job !== "object") return { ok: false, why: "the run carried no job" };
  const kind = String(job.card_kind ?? "");
  const script = DUTIES[kind];
  if (!script) return { ok: false, why: `this claimer runs no duty for card kind "${kind || "(none)"}"` };
  if (job.script && job.script !== script) return { ok: false, why: `the job names ${job.script} but this claimer runs ${script} for ${kind}` };
  // Each kind's phases are the ones model-roles.json gives a job class (PLAN/BUILD/LAND for a site job, SESSION for a partner session).
  if (!Object.keys(roles.jobs?.[kind] ?? {}).includes(String(job.phase))) return { ok: false, why: `the job names no phase ${kind} has (got "${job.phase}")` };
  // What the Claude seat is started with: the seat's own invocation value from the rule table, not a rule about the job.
  if (typeof job.model !== "string" || !/^[a-z0-9][a-z0-9.-]*$/i.test(job.model)) return { ok: false, why: `the job carries no usable value to start the Claude seat with (got "${job.model}")` };
  if (!(Number(job.max_seconds) > 0)) return { ok: false, why: "the job carries no ceiling" };
  const jobClass = roles.jobs?.[kind]?.[String(job.phase)];
  if (!JOB_CLASSES.includes(jobClass)) return { ok: false, why: `scripts/claimer/model-roles.json names no job class for ${kind} ${job.phase}` };
  return { ok: true, script, kind, jobClass };
}

// ── The wire ─────────────────────────────────────────────────────────────────────────────────

/**
 * WHAT A LOG LINE MAY SAY ON THE PUBLIC GITHUB RUNNER (hostile review 18 Dec 2026, finding 2). The repo is public, so
 * its Actions logs are too. A progress note, a purpose or an error body can carry a partner's mail, a file's text or a
 * name: on the runner a line carries the job id and the stop CODE (the leading CAPITAL_WORD of the error) only. The
 * Mac's own log keeps the full text. Pure, so it is self-tested.
 */
export function stopCodeOf(text) {
  const m = /^\s*([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/.exec(String(text ?? ""));
  return m ? m[1] : "FAILED";
}
export function jobLogText(lane, text) {
  return lane === "github" ? stopCodeOf(text) : String(text ?? "");
}

const BASE_URL = process.env.WP_OS_BASE_URL ?? "https://os.joinwestpeek.com";
const DEVICE_ID = process.env.WP_OS_JOBS_DEVICE_ID ?? `mac-${hostname()}-jobs`;
/**
 * Which jobs this machine takes (14 Dec 2026, src/shared/work/localJobs.ts `runsOn`): "github" on the GitHub
 * runner (.github/workflows/local-jobs-runner.yml), "mac" everywhere else. The Worker filters the claim by it.
 */
const LANE = process.env.WP_OS_JOBS_LANE === "github" ? "github" : "mac";

function accessHeaders() {
  // NEVER CF_ACCESS_CLIENT_ID: that token is the browser agent and answers 403 here (see memory
  // west-peek-os-mac-identity). The Mac's own token, from the vault.
  const id = process.env.WP_OS_MAC_ACCESS_CLIENT_ID;
  const secret = process.env.WP_OS_MAC_ACCESS_CLIENT_SECRET;
  if (!id || !secret) return null;
  return { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret, "content-type": "application/json" };
}

async function call(pathname, body, signal, ms = 30_000) {
  const headers = accessHeaders();
  if (!headers) throw new Error("WP_OS_MAC_ACCESS_CLIENT_ID / WP_OS_MAC_ACCESS_CLIENT_SECRET are not in the environment");
  const timeout = AbortSignal.timeout(ms);
  const res = await fetch(`${BASE_URL}${pathname}`, { method: "POST", headers, body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout, ...(signal ? { redirect: "error" } : {}),
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* non-JSON: reported by status */
  }
  return { status: res.status, body: parsed, raw: text.slice(0, 400) };
}

// ── Running one job ──────────────────────────────────────────────────────────────────────────

/** Keep the Mac awake for the job. Killed when the job ends, whatever way it ends. */
function keepAwake() {
  try {
    if (process.platform !== "darwin") return () => {};
    const c = spawn("caffeinate", ["-dimsu"], { stdio: "ignore" });
    c.on("error", () => {});
    return () => {
      try {
        c.kill("SIGTERM");
      } catch {
        /* already gone */
      }
    };
  } catch {
    return () => {};
  }
}

async function runJob(run) {
  const job = run.job;
  const duty = dutyFor(job);
  if (!duty.ok) return { ok: false, error: duty.why, category: chiefRunnerFailures.configuration };

  const jobDir = jobDirFor(run.id);
  mkdirSync(jobDir, { recursive: true });
  const controller = new AbortController();
  const ceilingMs = Math.round(Number(job.max_seconds) * 1000);
  const stopAwake = keepAwake();

  // STILL HERE, every minute. A rejected ping means the run was taken from us: stop the job.
  let lastNote = `${job.phase} started`;
  const pulse = setInterval(async () => {
    try {
      const r = await call("/api/subscription-seats/progress", { device_id: DEVICE_ID, run_id: run.id, note: lastNote });
      if (r.status === 409) {
        console.error(`run ${run.id} is no longer ours (${jobLogText(LANE, r.body?.detail ?? r.status)}); stopping the job`);
        controller.abort(new Error("the run was returned to the pool or closed while this machine held it"));
      }
    } catch (err) {
      console.error(`progress ping failed: ${jobLogText(LANE, err instanceof Error ? err.message : String(err))}`);
    }
  }, PROGRESS_INTERVAL_S * 1000);

  const timeout = new Error(`the ${job.phase} phase did not finish within ${Math.round(ceilingMs / 1000)}s and was stopped`);
  const timer = setTimeout(() => controller.abort(timeout), ceilingMs);

  try {
    const mod = await import(dutyModuleUrl(duty.script));
    if (typeof mod.run !== "function") return { ok: false, error: `${duty.script} exports no run()`, category: chiefRunnerFailures.configuration };
    const workspace = duty.kind === "PARTNER_SESSION" && !job.draft_only && BASE_URL === "https://os.joinwestpeek.com" && process.env.WP_OS_CHIEF_WORKSPACE_ENABLED === "true"
      ? async (tool, args, signal) => (await call("/api/subscription-seats/chief-tool", {
        run_id: run.id, device_id: DEVICE_ID, attempt_count: run.attempt_count, tool, args,
      }, signal, chiefToolMs(tool))).body ?? { ok: false, code: "CHIEF_TOOL_UNAVAILABLE" } : undefined;
    const report = await mod.run(job, {
      repoRoot: REPO_ROOT,
      jobDir,
      signal: controller.signal,
      progress: (note) => {
        lastNote = String(note ?? "").slice(0, 400);
        if (LANE !== "github") console.log(`[${run.id}] ${lastNote}`);
      },
      env: process.env,
      // What a landing needs to ask, right before the merge, whether the partners' yes still stands (merge-gate.mjs).
      land: { run_id: run.id, device_id: DEVICE_ID, base_url: BASE_URL },
      workspace,
    });
    if (!report || typeof report !== "object" || !report.phase || !report.status) {
      const category = controller.signal.reason === timeout ? chiefRunnerFailures.timeout : chiefRunnerFailures.noReport;
      return { ok: false, error: `${duty.script} returned no report for ${job.phase} — a phase that says nothing has not run (Rule 0)`, category };
    }
    return { ok: true, output: JSON.stringify(outOfTime(report, controller.signal)) };
  } catch (err) {
    const why = controller.signal.aborted ? (controller.signal.reason?.message ?? "stopped") : err instanceof Error ? err.message : String(err);
    const category = controller.signal.reason === timeout ? chiefRunnerFailures.timeout : chiefRunnerFailures.execution;
    return { ok: false, error: `${job.phase} on ${job.target_repo ?? "the repo"}: ${why}`.slice(0, 1900), category };
  } finally {
    clearTimeout(timer);
    clearInterval(pulse);
    stopAwake();
  }
}

/**
 * A RUN CUT AT ITS CEILING SAYS SO (17 Nov 2026, wc_76e6d7ff). The claimer aborts the phase at `max_seconds`; the model
 * turn then exits with no code and the step that was cut reported only "ended (exit null) but the phase wrote no
 * result file", which reads like a broken build. A failed report from a run whose signal was aborted is named
 * OUT_OF_TIME, with what was cut and the fact that the branch keeps whatever was pushed for the next BUILD.
 */
export function outOfTime(report, signal) {
  if (!signal?.aborted || !report || report.status !== "failed" || typeof report.waits_seconds === "number") return report;
  if (String(report.reason ?? "").startsWith("NAMED STOP [OUT_OF_TIME]")) return report;
  const why = signal.reason instanceof Error ? signal.reason.message : String(signal.reason ?? "the phase was stopped at its ceiling");
  return { ...report, reason: `NAMED STOP [OUT_OF_TIME] ${why}; what was pushed on the branch stays and the next ${report.phase ?? "run"} carries on from it. The step that was cut: ${String(report.reason ?? "").slice(0, 600)}` };
}

/**
 * "SIGN IN" WINDOWS (Sites page, 28 Nov 2026). The partner pressed Sign in on a chief's site: open that chief's own
 * Chrome profile at the site so they sign in by hand, then say whether it opened. A failure is said with why.
 */
export async function pullChiefSignIns(deps = {}) {
  const callFn = deps.call ?? call;
  const open = deps.open ?? openSignInWindow;
  let pending;
  try {
    pending = await callFn("/api/subscription-seats/chief-sign-ins/pending", { device_id: DEVICE_ID });
  } catch {
    return [];
  }
  const done = [];
  for (const row of pending?.body?.sign_ins ?? []) {
    const out = open({ chief: row.chief, origin: row.origin });
    await callFn("/api/subscription-seats/chief-sign-ins/done", { id: row.id, ok: out.ok, detail: out.detail }).catch(() => {});
    done.push({ id: row.id, ok: out.ok });
  }
  return done;
}

/**
 * SECRET HAND-OFFS → THE VAULT (0253). The Worker holds a partner's emailed value encrypted until this
 * Mac collects it. Each is written with `vault.mjs set <NAME>` reading the value from STDIN (never an
 * argument, never echoed), then the Worker is told and forgets it. A write that fails leaves the row
 * for the next heartbeat. Returns the NAMES vaulted.
 */
export async function pullSecretHandoffs(deps = {}) {
  const callFn = deps.call ?? call;
  const setSecret = deps.setSecret ?? vaultSet;
  const log = deps.log ?? console.log;
  let pending;
  try {
    pending = await callFn("/api/secret-handoffs/pending", { device_id: DEVICE_ID });
  } catch (err) {
    log(`secret hand-offs: could not ask (${err instanceof Error ? err.message : String(err)})`);
    return [];
  }
  const rows = Array.isArray(pending?.body?.handoffs) ? pending.body.handoffs : [];
  const vaulted = [];
  for (const row of rows) {
    const name = String(row?.name ?? "");
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(name) || typeof row?.value !== "string" || !row.value) continue;
    const ok = await setSecret(name, row.value);
    if (!ok) {
      log(`secret hand-off ${name}: vault write failed; left for the next heartbeat`);
      continue;
    }
    const told = await callFn("/api/secret-handoffs/stored", { id: row.id });
    log(`secret hand-off ${name}${row.repo ? ` for ${row.repo}` : ""}: in the vault (${told.status})`);
    vaulted.push(name);
  }
  return vaulted;
}

/** `vault.mjs set NAME` with the value on stdin. Only the exit code comes back. */
function vaultSet(name, value) {
  return new Promise((resolve) => {
    const child = spawn("node", [path.join(REPO_ROOT, "scripts", "vault", "vault.mjs"), "set", name], { stdio: ["pipe", "ignore", "ignore"], env: process.env });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
    child.stdin.end(value);
  });
}

/** Run a claimed job and tell the Worker how it ended. */
async function runAndReport(run) {
  console.log(LANE === "github" ? `claimed ${run.id}` : `claimed ${run.id}: ${run.purpose}`);
  const result = await runJob(run);
  const reported = await call("/api/subscription-seats/report", {
    device_id: DEVICE_ID,
    run_id: run.id,
    ...(result.ok ? { output_text: result.output } : { error: run.job?.card_kind === "PARTNER_SESSION" ? result.category : result.error }),
  });
  console.log(LANE === "github"
    ? `reported ${run.id}: ${result.ok ? "ok" : `FAILED ${stopCodeOf(result.error)}`} (${reported.status})`
    : `reported ${run.id}: ${result.ok ? "ok" : `FAILED — ${result.error}`} (${reported.status} ${reported.body?.detail ?? ""})`);
}

/**
 * A LANDING RUNS BESIDE ANOTHER JOB (31 Dec 2026; beside a BUILD too, 1 Jan 2027). This lane runs one job at a time, so
 * a session waiting for a pull request to merge held the slot that pull request's own queued LAND needed, and a publish
 * a partner had approved waited out a whole build. While any job but a LAND runs, this lane also asks for a queued LAND
 * (`mac-land`: nothing else is ever handed out on it), one at a time. It returns only when both are done, so new code
 * and packages are still picked up only when idle.
 */
async function withLandsBeside(job) {
  let over = false;
  const ended = job.then(() => {}, () => {}).then(() => { over = true; });
  while (!over) {
    try {
      const claimed = readLidState().away ? null
        : await call("/api/subscription-seats/claim", { device_id: DEVICE_ID, seats: [SEAT], kinds: [RUN_KIND], lane: "mac-land" });
      if (claimed?.body?.run) {
        console.log(`landing beside another job: ${claimed.body.run.id}`);
        await runAndReport(claimed.body.run);
      }
    } catch (err) {
      console.error(`a landing beside the job failed: ${jobLogText(LANE, err instanceof Error ? err.message : String(err))}`);
    }
    let timer;
    await Promise.race([ended, new Promise((r) => { timer = setTimeout(r, HEARTBEAT_INTERVAL_S * 1000); })]);
    clearTimeout(timer);
  }
  await job; // a job that could not be reported still fails the cycle, as before
}

async function cycle() {
  // THE LID FIRST, before any word to the Worker: a closed lid takes nothing and says nothing.
  const lid = readLidState();
  noteLid(lid);
  if (lid.away) return { worked: false };
  // THEN THE PACKAGES, so the heartbeat below already says when they could not be installed.
  const packages = packagesReady(REPO_ROOT);
  await call("/api/subscription-seats/heartbeat", {
    device_id: DEVICE_ID,
    hostname: hostname(),
    agent_version: agentVersionFor(packages.stuck ?? codeStuck),
    seats: [SEAT],
    capabilities: ["local_job", ...Object.keys(DUTIES).map((k) => k.toLowerCase())],
  });
  // 0253: SECRETS A PARTNER EMAILED go into the local vault here, on every heartbeat, before any job —
  // so a job queued behind a key finds it. Names are logged; values go process → vault.mjs stdin only.
  await pullSecretHandoffs();
  await pullChiefSignIns();
  // A job waits in the queue rather than run on packages that are not what the code asks for.
  if (!packages.ok) return { worked: false };
  const claimed = await call("/api/subscription-seats/claim", { device_id: DEVICE_ID, seats: [SEAT], kinds: [RUN_KIND], lane: LANE });
  const run = claimed.body?.run;
  if (!run) return { worked: false };
  if (run.run_kind !== RUN_KIND) {
    await call("/api/subscription-seats/report", { device_id: DEVICE_ID, run_id: run.id, error: `this claimer runs ${RUN_KIND} only and was handed ${run.run_kind}` });
    return { worked: true };
  }
  // The Mac only (the GitHub runner's keys cannot merge, and it ends after one job), and never a second landing.
  if (LANE === "mac" && run.job?.phase !== "LAND") await withLandsBeside(runAndReport(run));
  else await runAndReport(run);
  return { worked: true };
}

async function toolPresent(bin) {
  try {
    await execFileAsync("/bin/sh", ["-c", `command -v ${bin}`]);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  if (SELF_TEST) return selfTest();
  const tools = { claude: await toolPresent("claude"), gh: await toolPresent("gh"), git: await toolPresent("git"), ...(process.platform === "darwin" ? { caffeinate: await toolPresent("caffeinate") } : {}), land: existsSync(path.join(homedir(), "bin", "land")) };
  const missing = Object.entries(tools).filter(([, ok]) => !ok).map(([k]) => k);
  const service = Boolean(process.env.GSC_SERVICE_ACCOUNT_JSON);
  if (DOCTOR) {
    console.log(`device: ${DEVICE_ID} (lane ${LANE})`);
    console.log(`codex: ${(await toolPresent("codex")) ? "ok" : "not here — its turns fall to the next lane"}`);
    console.log(`base url: ${BASE_URL}`);
    console.log(`access token in environment: ${accessHeaders() ? "yes" : "NO — the claimer cannot authenticate"}`);
    console.log(`drive service account in environment: ${service ? "yes" : "NO — the PLAN phase cannot pull a folder"}`);
    console.log(`tools: ${Object.entries(tools).map(([k, ok]) => `${k}=${ok ? "ok" : "MISSING"}`).join(" ")}`);
    console.log(`roles: ${Object.entries(loadRoles().jobs).map(([k, p]) => `${k} ${Object.entries(p).map(([ph, r]) => `${ph}=${r}`).join(" ")}`).join(", ")}`);
    console.log(`duties: ${Object.entries(DUTIES).map(([k, s]) => `${k} → ${s}${existsSync(path.join(REPO_ROOT, s)) ? "" : " (MISSING)"}`).join(", ")}`);
    process.exit(missing.length === 0 && accessHeaders() && service ? 0 : 1);
  }
  if (missing.length > 0) {
    // Absence is a clean exit, like the seat claimer: the Worker never hears a heartbeat and the
    // card says the lane is away. A launchd KeepAlive with ThrottleInterval makes this one quiet
    // line every five minutes rather than a spin.
    // Non-zero, so launchd retries (KeepAlive SuccessfulExit false).
    console.log(`This machine cannot run jobs: missing ${missing.join(", ")}. Exiting; launchd tries again in five minutes.`);
    process.exit(1);
  }
  const STARTED_HEAD = repoHead();
  console.log(`claiming ${RUN_KIND} runs (lane ${LANE}) as ${DEVICE_ID} on ${STARTED_HEAD ?? "an unknown HEAD"}`);
  for (;;) {
    let worked = false;
    try {
      ({ worked } = await cycle());
    } catch (err) {
      console.error(`cycle failed: ${jobLogText(LANE, err instanceof Error ? err.message : String(err))}`);
    }
    if (ONCE) return;
    // IDLE: nothing is running, so this is the one safe moment to pick up new code.
    if (!worked) {
      codeStuck = nextCodeStuck(codeStuck, pullMainIfClean());
      restartIfRepoMoved(STARTED_HEAD);
      await new Promise((r) => setTimeout(r, HEARTBEAT_INTERVAL_S * 1000));
    }
  }
}

function selfTest() {
  const good = { card_kind: "WEB_PROPERTY_CHANGE", script: DUTIES.WEB_PROPERTY_CHANGE, phase: "PLAN", model: "opus", max_seconds: 600 };
  const cases = [
    ["the duty module URL carries the repo's HEAD, so a landed change is a fresh load", () => {
      const u = dutyModuleUrl("scripts/duties/web-property-change.mjs");
      return /\?head=[0-9a-f]{40}$/.test(u) && u.includes("scripts/duties/web-property-change.mjs");
    }],
    ["a repo with no git still yields a loadable URL", () => dutyModuleUrl("scripts/duties/web-property-change.mjs", "/nonexistent-repo").endsWith("?head=unknown")],
    ["a moved HEAD restarts the claimer with a non-zero exit; the same HEAD, or an unknown one, never does", () => {
      const exits = [];
      const exit = (code) => exits.push(code);
      const a = "a".repeat(40), b = "b".repeat(40);
      return restartIfRepoMoved(a, b, exit) === true && exits[0] === EXIT_NEW_CODE && EXIT_NEW_CODE !== 0 &&
        restartIfRepoMoved(a, a, exit) === false && restartIfRepoMoved(null, b, exit) === false && restartIfRepoMoved(a, null, exit) === false && exits.length === 1;
    }],
    ["an always-on piece (KeepAlive true) restarts on new code with exit 0, so launchctl's last exit reads 0, not a fault", () => {
      const exits = [];
      const quiet = console.log; console.log = () => {};
      let moved;
      try { moved = restartIfRepoMoved("a".repeat(40), "b".repeat(40), (c) => exits.push(c), EXIT_PLANNED_RESTART); } finally { console.log = quiet; }
      return moved === true && EXIT_PLANNED_RESTART === 0 && exits.length === 1 && exits[0] === 0;
    }],
    ["the idle branch of the loop — and only it — checks for new code, against the HEAD recorded at start", () => {
      const src = readFileSync(fileURLToPath(import.meta.url), "utf8");
      const loop = src.slice(src.indexOf("const STARTED_HEAD = repoHead();"), src.indexOf("function selfTest("));
      // The pull comes first, so a fast-forward in this idle moment is seen by the HEAD check right after it;
      // and what the pull could not do is kept for the next heartbeat.
      return /const STARTED_HEAD = repoHead\(\);/.test(loop) && /if \(!worked\) \{\s*codeStuck = nextCodeStuck\(codeStuck, pullMainIfClean\(\)\);\s*restartIfRepoMoved\(STARTED_HEAD\);/.test(loop) && (loop.match(/restartIfRepoMoved\(/g) ?? []).length === 1 && (loop.match(/pullMainIfClean\(/g) ?? []).length === 1;
    }],
    ["idle self-update (#355): a clean checkout off main returns to main and fast-forwards; dirty, diverged or unmovable is left alone, said once, and comes back as a named stop", () => {
      const fake = (state) => (args) => {
        const k = args.join(" ");
        if (k === "rev-parse --abbrev-ref HEAD") return { ok: true, out: state.branch };
        if (k.startsWith("status")) return { ok: true, out: state.dirty ? " M x" : "" };
        if (k.startsWith("fetch")) return { ok: state.offline !== true, out: "" };
        if (k === "checkout --quiet main") { if (state.checkoutFails) return { ok: false, out: "error: would be overwritten" }; state.branch = "main"; state.switched = true; return { ok: true, out: "" }; }
        if (k === "rev-parse HEAD") return { ok: true, out: state.head };
        if (k === "rev-parse origin/main") return { ok: true, out: state.remote };
        if (k.startsWith("merge-base")) return { ok: state.ff, out: "" };
        if (k.startsWith("merge --ff-only")) { state.merged = true; return { ok: true, out: "" }; }
        return { ok: false, out: k };
      };
      const lines = [];
      const log = (l) => lines.push(l);
      const clean = { branch: "main", dirty: false, head: "a", remote: "b", ff: true };
      const sideBranch = { branch: "fix/x", dirty: false, head: "a", remote: "b", ff: true };
      const sideCurrent = { branch: "fix/x", dirty: false, head: "b", remote: "b", ff: true };
      const detachedOld = { branch: "HEAD", dirty: false, head: "a", remote: "b", ff: true };
      const dirty = { branch: "main", dirty: true, head: "a", remote: "b", ff: true };
      const dirtySide = { branch: "fix/x", dirty: true, head: "a", remote: "b", ff: true };
      const diverged = { branch: "main", dirty: false, head: "a", remote: "b", ff: false };
      const detachedOwn = { branch: "HEAD", dirty: false, head: "a", remote: "b", ff: false };
      const blocked = { branch: "fix/x", dirty: false, head: "a", remote: "b", ff: true, checkoutFails: true };
      const offline = { branch: "fix/x", dirty: false, head: "a", remote: "b", ff: true, offline: true };
      const ok = pullMainIfClean("/r", fake(clean), log).updated === true && clean.merged === true;
      const back = [sideBranch, detachedOld].every((st) => { const r = pullMainIfClean("/r", fake(st), log); return r.updated === true && r.stuck === undefined && st.switched === true && st.merged === true; });
      const backOnly = pullMainIfClean("/r", fake(sideCurrent), log);
      const stops = [[dirty, "dirty"], [dirtySide, "dirty"], [diverged, "diverged"], [detachedOwn, "detached"], [blocked, "checkout_failed"]]
        .every(([st, why]) => { const r = pullMainIfClean("/r", fake(st), log); return r.updated === false && r.stuck === why && !st.merged && !st.switched; });
      const away = pullMainIfClean("/r", fake(offline), log);
      const before = lines.length;
      pullMainIfClean("/r", fake(dirty), log);
      return ok && back && backOnly.updated === true && backOnly.reason === "returned_to_main" && sideCurrent.switched === true && !sideCurrent.merged &&
        stops && away.stuck === undefined && !offline.switched && lines.length === before;
    }],
    ["a named stop rides on the heartbeat until the checkout is fixed: offline keeps it, an update clears it (#355)", () => {
      const src = readFileSync(fileURLToPath(import.meta.url), "utf8");
      const health = readFileSync(path.join(REPO_ROOT, "src", "worker", "services", "health.ts"), "utf8");
      return agentVersionFor(null) === "jobs-1" && agentVersionFor("dirty") === `jobs-1 ${CODE_STUCK_MARK}dirty` && agentVersionFor("checkout_failed").length <= 60 &&
        nextCodeStuck(null, { reason: "dirty", stuck: "dirty" }) === "dirty" && nextCodeStuck("dirty", { reason: "fetch_failed" }) === "dirty" && nextCodeStuck("dirty", { reason: "no_git" }) === "dirty" &&
        nextCodeStuck("dirty", { reason: "current" }) === null && nextCodeStuck("diverged", { reason: "fast_forwarded", updated: true }) === null &&
        /agent_version: agentVersionFor\(packages\.stuck \?\? codeStuck\)/.test(src.slice(src.indexOf("async function cycle()"))) && health.includes(`%${CODE_STUCK_MARK}%`);
    }],
    ["the seat claimer and the Meet listener restart on new code too, only when idle and never mid-call (#355)", () => {
      const seat = readFileSync(path.join(REPO_ROOT, "scripts", "claimer", "subscription-seat-claimer.mjs"), "utf8");
      const meet = readFileSync(path.join(REPO_ROOT, "scripts", "meet", "live-listener.mjs"), "utf8");
      const seatLoop = seat.slice(seat.indexOf("const STARTED_HEAD = repoHead();"), seat.indexOf("function selfTest("));
      const meetLoop = meet.slice(meet.indexOf("const STARTED_HEAD = repoHead();"));
      const plists = ["seat-claimer", "meet-listener"].every((n) => /<key>KeepAlive<\/key>\s*<true\/>/.test(readFileSync(path.join(REPO_ROOT, "deployment", "launchd", `ventures.westpeek.os.${n}.plist`), "utf8").replace(/<!--[\s\S]*?-->/g, "")));
      // Both are KeepAlive true, so both leave on EXIT_PLANNED_RESTART (0); neither may use the local-jobs code.
      return /if \(!worked\) \{\s*restartIfRepoMoved\(STARTED_HEAD, repoHead\(\), process\.exit, EXIT_PLANNED_RESTART\);/.test(seatLoop) && /if \(out\.active === 0 && headMoved\(STARTED_HEAD, repoHead\(\)\)\)/.test(meetLoop) &&
        /process\.exit\(EXIT_PLANNED_RESTART\)/.test(meetLoop) && !/EXIT_NEW_CODE/.test(seatLoop + meetLoop) && plists;
    }],
    ["launchd restarts the claimer on every NON-ZERO exit (KeepAlive SuccessfulExit false), and the new-code exit is non-zero", () => {
      const plist = readFileSync(path.join(REPO_ROOT, "deployment", "launchd", "ventures.westpeek.os.local-jobs.plist"), "utf8").replace(/<!--[\s\S]*?-->/g, "");
      return /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>\s*<\/dict>/.test(plist) && /local-job-claimer\.mjs/.test(plist) &&
        /<string>__HOME__\/bin\/mac-window<\/string><string>run<\/string><string>LIGHT<\/string><string>ventures\.westpeek\.os\.local-jobs<\/string>/.test(plist) &&
        EXIT_NEW_CODE !== 0 &&
        // no clock hour: a tick, day and night
        !/StartCalendarInterval/.test(plist) && /<key>StartInterval<\/key>\s*<integer>900<\/integer>/.test(plist);
    }],
    ["a closed lid with no external display is AWAY; an open lid, or a closed lid on a desk display, is not", () => {
      const closed = lidStateFrom('  |   "AppleClamshellState" = Yes\n  |   "AppleClamshellCausesSleep" = Yes');
      const open = lidStateFrom('  |   "AppleClamshellState" = No\n  |   "AppleClamshellCausesSleep" = Yes');
      const docked = lidStateFrom('  |   "AppleClamshellState" = Yes\n  |   "AppleClamshellCausesSleep" = No');
      return closed.away === true && open.away === false && docked.away === false && docked.closed === true;
    }],
    ["a closed lid on a Mac with sleep disabled (pmset SleepDisabled 1) is NOT away; SleepDisabled 0 still is", () => {
      const ioreg = '  |   "AppleClamshellState" = Yes\n  |   "AppleClamshellCausesSleep" = Yes';
      const awake = lidStateFrom(ioreg, "System-wide power settings:\n SleepDisabled\t\t1\nCurrently in use:\n sleep 0");
      const sleeps = lidStateFrom(ioreg, "System-wide power settings:\n SleepDisabled\t\t0\n");
      const read = readLidState((cmd) => (cmd === "ioreg" ? ioreg : " SleepDisabled\t\t1\n"));
      const pmsetBroken = readLidState((cmd) => { if (cmd === "pmset") throw new Error("no pmset"); return ioreg; });
      return awake.away === false && awake.closed === true && sleeps.away === true && read.away === false && pmsetBroken.away === true;
    }],
    ["an unreadable ioreg reads as an OPEN lid, so the guard can only ever hold jobs back on evidence", () => {
      const broken = readLidState(() => { throw new Error("no ioreg here"); });
      return broken.away === false && lidStateFrom("").away === false && lidStateFrom(null).away === false;
    }],
    ["the lid is read BEFORE the heartbeat and the claim, and a closed lid returns before either", () => {
      const src = readFileSync(fileURLToPath(import.meta.url), "utf8");
      const body = src.slice(src.indexOf("async function cycle()"), src.indexOf("async function toolPresent"));
      const lidAt = body.indexOf("readLidState()");
      const heartbeatAt = body.indexOf("/api/subscription-seats/heartbeat");
      const claimAt = body.indexOf("/api/subscription-seats/claim");
      const returnsAt = body.indexOf("if (lid.away) return { worked: false };");
      return lidAt > 0 && returnsAt > lidAt && heartbeatAt > returnsAt && claimAt > heartbeatAt;
    }],
    ["while a job runs on the Mac, the cycle asks for a landing in its own lane, and never beside another landing", () => {
      const src = readFileSync(fileURLToPath(import.meta.url), "utf8");
      const body = src.slice(src.indexOf("async function cycle()"), src.indexOf("async function toolPresent"));
      const beside = src.slice(src.indexOf("async function withLandsBeside("), src.indexOf("async function cycle()"));
      return /if \(LANE === "mac" && run\.job\?\.phase !== "LAND"\) await withLandsBeside\(runAndReport\(run\)\);/.test(body) && /readLidState\(\)\.away \? null[\s\S]{0,200}lane: "mac-land"/.test(beside);
    }],
    ["the packages are checked after the lid and before the heartbeat, and nothing is claimed until they are what the lockfile says", () => {
      const src = readFileSync(fileURLToPath(import.meta.url), "utf8");
      const health = readFileSync(path.join(REPO_ROOT, "src", "worker", "services", "health.ts"), "utf8");
      const body = src.slice(src.indexOf("async function cycle()"), src.indexOf("async function toolPresent"));
      const order = ["if (lid.away) return { worked: false };", "packagesReady(REPO_ROOT)", "/api/subscription-seats/heartbeat", "if (!packages.ok) return { worked: false };", "/api/subscription-seats/claim"].map((part) => body.indexOf(part));
      return order.every((at, i) => at > (i ? order[i - 1] : 0)) && agentVersionFor(PACKAGES_STUCK).length <= 60 && health.includes(`${PACKAGES_STUCK}:`);
    }],
    ["the lid is logged once per change of state, never once per cycle", () => {
      const lines = [];
      const log = (l) => lines.push(l);
      const away = { closed: true, causesSleep: true, away: true };
      const open = { closed: false, causesSleep: true, away: false };
      lidWasAway = null;
      const first = noteLid(away, log), second = noteLid(away, log), third = noteLid(open, log), fourth = noteLid(open, log);
      lidWasAway = null;
      return first === true && second === false && third === true && fourth === false && lines.length === 2 && /lid closed/.test(lines[0]) && /lid open/.test(lines[1]);
    }],
    ["a registered kind with its own script is accepted", () => dutyFor(good).ok === true],
    ["a kind this claimer does not run is refused", () => dutyFor({ ...good, card_kind: "ROOM_PACKET" }).ok === false],
    ["a job naming a different script is refused", () => dutyFor({ ...good, script: "scripts/duties/other.mjs" }).ok === false],
    ["a job with no phase is refused", () => dutyFor({ ...good, phase: "SHIP" }).ok === false],
    ["a job with nothing to start the Claude seat with is refused", () => dutyFor({ ...good, model: "" }).ok === false],
    ["a job with no ceiling is refused", () => dutyFor({ ...good, max_seconds: 0 }).ok === false],
    ["no job at all is refused", () => dutyFor(null).ok === false],
    ["a phase the role table does not name is refused", () => dutyFor(good, { jobs: { WEB_PROPERTY_CHANGE: { PLAN: "nobody" } } }).ok === false],
    ["every registered kind has a job class for every phase", () => Object.keys(DUTIES).every((k) => { const phases = Object.entries(loadRoles().jobs?.[k] ?? {}); return phases.length > 0 && phases.every(([, c]) => JOB_CLASSES.includes(c)); })],
    ["a site job still has its three phases", () => ["PLAN", "BUILD", "LAND"].every((ph) => JOB_CLASSES.includes(loadRoles().jobs?.WEB_PROPERTY_CHANGE?.[ph]))],
    ["a partner session's one phase is HIGH_STAKES work", () => loadRoles().jobs?.PARTNER_SESSION?.SESSION === "HIGH_STAKES"],
    ["a partner session runs its SESSION phase and nothing else", () => dutyFor({ card_kind: "PARTNER_SESSION", phase: "SESSION", model: "opus", max_seconds: 7200 }).ok === true && dutyFor({ card_kind: "PARTNER_SESSION", phase: "BUILD", model: "opus", max_seconds: 7200 }).ok === false],
    ["a job dir cannot escape ~/GitHub/wpos-jobs", () => !jobDirFor("../../etc").includes("..")],
    ["every duty script named here exists", () => Object.values(DUTIES).every((s) => existsSync(path.join(REPO_ROOT, s)))],
  ];
  let failed = 0;
  for (const [name, fn] of cases) {
    let ok = false;
    try {
      ok = fn() === true;
    } catch {
      ok = false;
    }
    console.log(`${ok ? "  ok  " : "  FAIL"} ${name}`);
    if (!ok) failed += 1;
  }
  if (cases.length === 0 || failed > 0) {
    console.error(`SELF-TEST FAILED: ${failed} of ${cases.length}`);
    process.exit(1);
  }
  console.log(`SELF-TEST PASSED: ${cases.length} cases`);
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? "").href;
if (isMain) {
  main().catch((err) => {
    console.error(jobLogText(LANE, err instanceof Error ? err.message : String(err)));
    process.exit(1);
  });
}
