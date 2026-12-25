/**
 * THE CHECKOUT'S PACKAGES FOLLOW ITS LOCKFILE (13 Dec 2026). The claimer fast-forwards its own checkout, but #699 only
 * made a missing package fail loudly: the next package added to package.json would have stopped Wren and Walker again
 * until a person ran `npm ci`. Now nothing is claimed until what is installed is what package-lock.json says.
 *
 * NEVER HALF INSTALLED. `npm ci` deletes node_modules before it has the new one, so it runs in a folder of its own
 * (.package-install/next) and the finished node_modules is renamed into place. A download that fails, hangs or is cut
 * off leaves the packages that were there. The folder carries the hash of the lockfile it was installed from, so
 * anything else (no mark, an old mark, a lockfile that changed during the install) is simply installed again.
 *
 * ONE AT A TIME. The lock is an SQLite transaction: the system lets go of it when the process dies, so a killed
 * install never leaves a lock behind.
 *
 * NO SECRETS. The claimer runs with the vault in its environment and packages run their own install scripts, so npm
 * gets the bare environment below and nothing else.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** A clean install takes under a minute; past this it is hung, not slow. */
export const INSTALL_LIMIT_MS = 5 * 60_000;
/** After a failure the same lockfile is tried again this often, not on every heartbeat. */
export const INSTALL_RETRY_MS = 5 * 60_000;
export const PACKAGES_STUCK = "packages_failed";
const MARK = ".installed-from-lock";
/** Every install and every stop, kept: the claimer's own log is in /tmp, which a restart of the Mac empties. */
export const PACKAGES_LOG = path.join(homedir(), "Library", "Logs", "west-peek-os-packages.log");

function record(line) {
  console.log(line);
  try {
    mkdirSync(path.dirname(PACKAGES_LOG), { recursive: true });
    appendFileSync(PACKAGES_LOG, `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* the line is already in the claimer's log */
  }
}

const lockHash = (dir) => createHash("sha256").update(readFileSync(path.join(dir, "package-lock.json"))).digest("hex");

/** The hash node_modules was installed from, or "" when nobody can say. */
function installedHash(repoRoot) {
  try {
    return readFileSync(path.join(repoRoot, "node_modules", MARK), "utf8").trim();
  } catch {
    return "";
  }
}

export function bareEnvironment(env = process.env) {
  return Object.fromEntries(["PATH", "HOME", "USER", "TMPDIR", "LANG"].filter((name) => env[name]).map((name) => [name, env[name]]));
}

/** `npm ci` in `dir`, stopped at the limit. Returns "" when it worked, or why not in one line. */
export function npmCi(dir, limitMs = INSTALL_LIMIT_MS, command = ["npm", "ci", "--no-audit", "--no-fund"]) {
  const done = spawnSync(command[0], command.slice(1), {
    cwd: dir, env: bareEnvironment(), encoding: "utf8", stdio: ["ignore", "ignore", "pipe"], timeout: limitMs, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024,
  });
  if (done.error?.code === "ETIMEDOUT") return `npm ci was still running after ${Math.round(limitMs / 1000)}s and was stopped`;
  if (done.error) return `npm ci could not run (${done.error.code ?? done.error.message})`;
  if (done.status === 0) return "";
  const why = String(done.stderr ?? "").split("\n").find((line) => /^npm (error|ERR!)/.test(line));
  return `npm ci ended with ${done.signal ?? done.status}${why ? `: ${why.slice(0, 200)}` : ""}`;
}

/** Runs `work` holding the install lock, or returns null when another runner holds it. */
function alone(dir, work) {
  // Not a plain import: the test runner's loader does not know this built-in by name.
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
  const db = new DatabaseSync(path.join(dir, "lock.sqlite"));
  try {
    try {
      db.exec("BEGIN EXCLUSIVE");
    } catch (err) {
      if (/locked|busy/i.test(String(err?.message))) return null;
      throw err;
    }
    return work();
  } finally {
    db.close();
  }
}

function installAndSwap(repoRoot, dir, install) {
  const next = path.join(dir, "next");
  const old = path.join(dir, "old");
  const live = path.join(repoRoot, "node_modules");
  // Cut off between the two renames below: what was there goes back before anything else is tried.
  if (!existsSync(live) && existsSync(path.join(old, "node_modules"))) renameSync(path.join(old, "node_modules"), live);
  for (const left of [next, old]) {
    rmSync(left, { recursive: true, force: true });
    mkdirSync(left, { recursive: true });
  }
  for (const file of ["package.json", "package-lock.json", ".npmrc"]) {
    if (existsSync(path.join(repoRoot, file))) copyFileSync(path.join(repoRoot, file), path.join(next, file));
  }
  const hash = lockHash(next);
  const failed = install(next);
  if (failed) return failed;
  const made = path.join(next, "node_modules");
  // npm writes its own record of what it installed last of all: without it, nothing was installed.
  if (!existsSync(path.join(made, ".package-lock.json"))) return "npm ci said it worked but installed nothing";
  writeFileSync(path.join(made, MARK), `${hash}\n`);
  const parked = path.join(old, "node_modules");
  if (existsSync(live)) renameSync(live, parked);
  try {
    renameSync(made, live);
  } catch (err) {
    if (existsSync(parked)) renameSync(parked, live);
    throw err;
  }
  for (const left of [next, old]) rmSync(left, { recursive: true, force: true });
  return "";
}

/**
 * Asked before every claim. `ok` only when node_modules is what package-lock.json says now. `stuck` is the named stop
 * the heartbeat carries to the health board, which is what tells the partners; a runner waiting its turn has none.
 */
export function packagesReady(repoRoot, { install = npmCi, log = record, now = Date.now, tries = lastTry } = {}) {
  let wanted = "";
  const stop = (why) => {
    Object.assign(tries, { hash: wanted, at: now() });
    log(`NAMED STOP [PACKAGES_NOT_INSTALLED] ${why}; nothing is claimed, tried again in ${INSTALL_RETRY_MS / 60_000} minutes`);
    return { ok: false, stuck: PACKAGES_STUCK };
  };
  try {
    wanted = lockHash(repoRoot);
    if (installedHash(repoRoot) === wanted) return { ok: true, stuck: null };
    if (tries.hash === wanted && now() - tries.at < INSTALL_RETRY_MS) return { ok: false, stuck: PACKAGES_STUCK };
    const dir = path.join(repoRoot, ".package-install");
    mkdirSync(dir, { recursive: true });
    const started = now();
    // Whoever held the lock a moment ago may have just installed this very lockfile.
    const failed = alone(dir, () => (installedHash(repoRoot) === wanted ? "" : installAndSwap(repoRoot, dir, install)));
    if (failed === null) {
      log("another runner is installing the packages; nothing is claimed until it is done");
      return { ok: false, stuck: null };
    }
    if (failed) return stop(failed);
    // The lockfile moved while npm ran: not ready, and the next look installs the newer one.
    const have = installedHash(repoRoot);
    const ok = have === lockHash(repoRoot);
    // "installed the packages" is the record that the runner is ready, so it is written only once that is checked.
    log(ok ? `installed the packages of package-lock.json ${have.slice(0, 10)} in ${Math.round((now() - started) / 1000)}s`
      : "package-lock.json changed during the install; nothing is claimed until the newer one is installed");
    return { ok, stuck: null };
  } catch (err) {
    return stop(`the packages could not be checked or installed (${err instanceof Error ? err.message.split("\n")[0] : String(err)})`);
  }
}

const lastTry = { hash: null, at: 0 };
