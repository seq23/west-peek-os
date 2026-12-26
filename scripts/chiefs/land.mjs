/**
 * A CHIEF LANDS A GREEN PULL REQUEST (F7; her words: "wren is walker's boss if scooter needs to be answered she should do
 * it and i wnat my full agnts to be albe to publish and send", "keep going and land each one as it's green").
 *
 * The Worker has already decided that they may (services/chiefTools.ts `land_pr`: Wren on a turn a partner wrote, Walker
 * on Scooter's own email or page turn, and the words are that partner's own). Here the Mac runs the developer's own
 * ~/bin/land, which keeps every one of its
 * stops (CI, the safety stops, the deploy, the live check). This file only adds stops in front of it:
 *   · the PR is open, not a draft, and every check on it is green (an unread check is not green);
 *   · its Review class is `none` or `outreach`: money, private data, deleting, a store or a launch wait for her;
 *   · it changes nothing under .github/ and its branch is not noelle/...: those are owner-only;
 *   · `land --check` is clean (run first by the detached half, so a chief's short tool call never cuts it off);
 *   · one land at a time, from its own detached checkout, never from the developer's main checkout.
 * The land itself runs detached, because it takes longer than a chief's tool call: `land_status` reads the result.
 */
import { execFile, spawn as nodeSpawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LAND_OWNER = "seq23";
export const OS_LAND_REPO = "west-peek-os";
/** The West Peek repos a chief may land in: the OS and its sites (WEB_PROPERTIES; a test keeps the two lists equal). */
export const LAND_REPOS = Object.freeze([OS_LAND_REPO, "join-west-peek-main", "westpeek-live", "west-peek-pitch-lab", "west-peek-network-os", "secondaries", "founder-dilution-dashboard"]);
/** The review classes she lets an agent land on a partner's words. Anything else, or no line at all, waits for her. */
export const AGENT_REVIEW_CLASSES = Object.freeze(["none", "outreach"]);
const EXIT_LINE = "CHIEF_LAND_EXIT";
const SELF = fileURLToPath(import.meta.url);

export function landPaths(home = homedir(), repo = OS_LAND_REPO) {
  const logs = path.join(home, "Work", "tasks", "logs");
  return {
    base: path.join(home, "GitHub", repo),
    checkout: path.join(home, "GitHub", `.wt-chief-land-${repo}`),
    command: path.join(home, "bin", "land"),
    logs,
    lock: path.join(logs, "chief-land.lock"),
    log: (pr) => path.join(logs, `chief-land-${repo}-${pr}.log`),
  };
}

/** The developer's shell names only: no vault value, token or job secret rides into a land. */
export function landEnvironment(env = process.env) {
  const kept = Object.fromEntries(["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "LANG", "LC_ALL", "SHELL", "SSH_AUTH_SOCK"].filter((key) => env[key]).map((key) => [key, env[key]]));
  return { ...kept, PATH: [kept.PATH, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].filter(Boolean).join(":") };
}

function run(file, args, options = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 120_000, maxBuffer: 4_000_000, env: landEnvironment(), ...options }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** Every check finished and passed. None at all, or one still running, is not green. */
export function allGreen(rollup) {
  const passed = ["SUCCESS", "NEUTRAL", "SKIPPED"];
  return Array.isArray(rollup) && rollup.length > 0 && rollup.every((check) => (check?.state !== undefined
    ? check.state === "SUCCESS"
    : check?.status === "COMPLETED" && passed.includes(check.conclusion)));
}

/** Every `Review class:` line names only classes an agent may land. No line is a wait, never a pass. */
export function agentMayLand(body) {
  const lines = [...String(body ?? "").matchAll(/^[ \t>*-]*Review class:(.*)$/gim)].map((found) => found[1]);
  return lines.length > 0 && lines.every((line) => {
    const named = line.split(/—|–| - /)[0].toLowerCase().split(/[^a-z-]+/).filter(Boolean);
    return named.length > 0 && named.every((word) => AGENT_REVIEW_CLASSES.includes(word));
  });
}

const tail = (text) => String(text ?? "").split("\n").map((line) => line.slice(0, 300)).filter(Boolean).slice(-15);
const readText = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

export function createChiefLand({ home = homedir(), exec = run, spawn = nodeSpawn, alive = pidAlive } = {}) {
  const shared = landPaths(home); // one land at a time on this Mac, whichever repository
  const refused = (code, detail) => ({ ok: false, code, ...(detail ? { detail } : {}) });

  function running() {
    const text = readText(shared.lock);
    if (text === null) return null;
    try {
      const held = JSON.parse(text);
      return Number.isInteger(held.pid) && alive(held.pid) ? held : null;
    } catch {
      return null;
    }
  }

  /** Its own detached checkout at origin/main: the developer's checkout and its branch are never touched. */
  async function ownCheckout(paths) {
    if (!existsSync(path.join(paths.base, ".git"))) return "NO_CHECKOUT";
    const git = (cwd, ...args) => exec("git", ["-C", cwd, ...args]);
    if (!existsSync(path.join(paths.checkout, ".git"))) {
      if ((await git(paths.base, "fetch", "origin", "main")).code !== 0) return "LAND_FETCH_FAILED";
      if ((await git(paths.base, "worktree", "add", "--detach", paths.checkout, "origin/main")).code !== 0) return "LAND_CHECKOUT_FAILED";
    } else {
      const status = await git(paths.checkout, "status", "--porcelain");
      if (status.code !== 0) return "LAND_CHECKOUT_UNREAD";
      if (status.stdout.split("\n").some((line) => line.trim() && line !== "?? node_modules")) return "LAND_CHECKOUT_DIRTY";
      if ((await git(paths.checkout, "fetch", "origin", "main")).code !== 0) return "LAND_FETCH_FAILED";
      if ((await git(paths.checkout, "checkout", "--detach", "origin/main")).code !== 0) return "LAND_CHECKOUT_FAILED";
    }
    const modules = path.join(paths.base, "node_modules");
    const linked = path.join(paths.checkout, "node_modules");
    let present = true;
    try {
      lstatSync(linked);
    } catch {
      present = false;
    }
    if (!present && existsSync(modules)) symlinkSync(modules, linked);
    return "";
  }

  /**
   * `--owner` clears land's own owner-only path stop, so it is held here: a noelle/ branch or any change under
   * .github/ (a rename out of it included) waits for a partner. A file list that cannot be read is refused.
   */
  async function ownerOnly(pr, repo, branch) {
    const listed = await exec("gh", ["api", "--paginate", `repos/${LAND_OWNER}/${repo}/pulls/${pr}/files`, "--jq", ".[] | .filename, (.previous_filename // empty)"]);
    if (listed.code !== 0) return refused("PR_UNREAD", tail(listed.stderr));
    const names = listed.stdout.split("\n").filter(Boolean);
    if (!names.length || typeof branch !== "string") return refused("PR_UNREAD");
    const held = branch.startsWith("noelle/") || names.length >= 3000 || names.some((name) => name.startsWith(".github/"));
    return held ? refused("WAITS_FOR_OWNER", "It is an owner-only change (.github or a noelle/ branch): a partner lands it.") : null;
  }

  async function checks(pr, repo, paths) {
    const view = await exec("gh", ["pr", "view", String(pr), "--repo", `${LAND_OWNER}/${repo}`, "--json", "state,isDraft,statusCheckRollup,body,headRefName"]);
    if (view.code !== 0) return refused("PR_UNREAD", tail(view.stderr));
    let found;
    try {
      found = JSON.parse(view.stdout);
    } catch {
      return refused("PR_UNREAD");
    }
    if (found.state !== "OPEN") return refused("PR_NOT_OPEN", String(found.state));
    if (found.isDraft !== false) return refused("PR_DRAFT");
    if (!allGreen(found.statusCheckRollup)) return refused("PR_NOT_GREEN");
    if (!agentMayLand(found.body)) return refused("WAITS_FOR_OWNER", "Its Review class is not `none` or `outreach`: a partner lands it.");
    const owned = await ownerOnly(pr, repo, found.headRefName);
    if (owned) return owned;
    const trouble = await ownCheckout(paths);
    return trouble ? refused(trouble) : null;
  }

  return {
    async start({ pr, words, repo = OS_LAND_REPO }) {
      const said = String(words ?? "").replace(/\s+/g, " ").trim();
      if (!Number.isInteger(pr) || pr < 1) return refused("LAND_BAD_PR");
      if (!LAND_REPOS.includes(repo)) return refused("LAND_REPO_NOT_LISTED");
      const paths = landPaths(home, repo);
      if (said.split(" ").length < 3) return refused("LAND_WORDS_TOO_SHORT");
      if (!existsSync(paths.command)) return refused("NO_LAND_COMMAND", "Landing runs on the developer's Mac only.");
      mkdirSync(paths.logs, { recursive: true });
      const held = running();
      if (held) return refused("LAND_BUSY", `PR #${held.pr} in ${held.repo} is landing now.`);
      rmSync(paths.lock, { force: true }); // a dead land's lock
      const claim = () => JSON.stringify({ pid: process.pid, pr, repo });
      try {
        writeFileSync(paths.lock, claim(), { flag: "wx" });
      } catch {
        return refused("LAND_BUSY");
      }
      let started = false;
      try {
        const stop = await checks(pr, repo, paths);
        if (stop) return stop;
        writeFileSync(paths.log(pr), `landing ${repo} #${pr}\n`);
        const child = spawn(process.execPath, [SELF, "--run", String(pr), said, repo], { cwd: paths.checkout, detached: true, stdio: "ignore", env: landEnvironment() });
        if (!child?.pid) return refused("LAND_NOT_STARTED");
        child.on?.("error", () => {});
        writeFileSync(paths.lock, JSON.stringify({ pid: child.pid, pr, repo }));
        child.unref();
        started = true;
        return { ok: true, pr, repo, state: "running", note: "Land started. It takes minutes: read land_status before telling anyone it landed." };
      } finally {
        if (!started) rmSync(paths.lock, { force: true });
      }
    },

    /** `landed` only on land's own exit 0. A missing end with nothing running is `unknown`, never landed. */
    async status({ pr, repo = OS_LAND_REPO }) {
      if (!LAND_REPOS.includes(repo)) return refused("LAND_REPO_NOT_LISTED");
      const log = readText(landPaths(home, repo).log(pr));
      if (log === null) return { ok: true, pr, state: "none" };
      const ended = [...log.matchAll(new RegExp(`^${EXIT_LINE} (\\d+)$`, "gm"))].pop();
      if (ended) return { ok: true, pr, state: ended[1] === "0" ? "landed" : "failed", log: tail(log) };
      const held = running();
      return { ok: true, pr, state: held?.pr === pr && held.repo === repo ? "running" : "unknown", log: tail(log) };
    },
  };
}

/**
 * The detached half: `land --check` (read-only), and only if it is clean, the land; then write how it ended. A step that
 * could not run is a failure, never silence.
 */
export function runLand({ pr, words, repo = OS_LAND_REPO, home = homedir(), sync = spawnSync, cwd = process.cwd() }) {
  const paths = landPaths(home, repo);
  mkdirSync(paths.logs, { recursive: true });
  const out = openSync(paths.log(pr), "a");
  const step = (args) => {
    const done = sync(paths.command, args, { cwd, stdio: ["ignore", out, out], env: landEnvironment() });
    return Number.isInteger(done.status) ? done.status : 1;
  };
  let code = 1;
  try {
    code = step(["--check", String(pr)]);
    if (code === 0) code = step([String(pr), `--owner=${words}`]);
  } finally {
    closeSync(out);
    appendFileSync(paths.log(pr), `\n${EXIT_LINE} ${code}\n`);
    rmSync(paths.lock, { force: true });
  }
  return code;
}

if (process.argv[1] === SELF && process.argv[2] === "--run") {
  process.exitCode = runLand({ pr: Number(process.argv[3]), words: process.argv[4], repo: process.argv[5] });
}
