/**
 * The Antigravity (agy) seat, always walled. Two kinds of turn: a chief session (runAgyChief) and a worker, the helper
 * or a web build (runAgyWorker, at the foot). A chief session has the same chief tools as the Claude and Codex lanes and
 * no more. One chief turn gets
 *   - a HOME of its own (`.gemini` with one MCP server, the session's chief tools, and one tool-gate hook), so the
 *     person's own agy settings, MCP servers, skills and memory are never loaded and never written;
 *   - the tool gate (agy-gate.mjs): read the work folder, write the result file, call the listed chief tools, nothing else;
 *   - a macOS sandbox profile around agy and everything it starts, because agy runs a hook fail open: no file of a
 *     person's is readable or writable outside the lane's folders, and only agy, node and sh can be started;
 *   - a check inside those walls (tools-probe.mjs) before the model's first turn.
 * Any part that cannot be had is a named stop: the seat is skipped and the next one in the order takes the turn.
 *
 * The login Keychain stays shut: agy reads it through `security`, and whatever may start `security` may ask it for any
 * of the person's other sign-ins. So the lane keeps its own sign-in in a file (AGY_CLI_FORCE_FILE_TOKEN_STORAGE) in
 * the lane's own folder (~/.west-peek-os/agy-lane), made once by a partner with `npm run chiefs:agy-signin`. Until
 * then the seat is skipped by name. Each turn's HOME links to that one file and to nothing else of the person's.
 *
 * Copied from: seq23/boss-os scripts/ops/lib/noelle-lane.mjs @ a3807839489b2bef80e212369784b7693f7031af (the method:
 * agy gets a HOME of its own with a file sign-in, the Keychain shut, macOS walls, and a check inside them first)
 */
import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commandGuardPath, HELPER_DENY, helperChildEnvironment } from "./helper.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPTS = path.join(REPO_ROOT, "scripts");
const GATE = path.join(SCRIPTS, "chiefs", "agy-gate.mjs");
const PROBE = path.join(SCRIPTS, "chiefs", "tools-probe.mjs");
const MCP_SERVER = path.join(SCRIPTS, "chiefs", "workspace-mcp.mjs");
export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const PROBE_MS = 60_000;

const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
const sbpl = (value) => `"${String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

export function agyBinary(env = process.env) {
  for (const dir of String(env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, "agy");
    try { accessSync(candidate, constants.X_OK); return realpathSync(candidate); } catch { /* next */ }
  }
  return null;
}

/** The lane's one lasting folder: its sign-in, nothing else. Not inside any folder a turn may read or write. */
export const agyLaneHome = (env = process.env) => env.WPOS_AGY_HOME || path.join(homedir(), ".west-peek-os", "agy-lane");
export const agyTokenFile = (home) => path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token");
const SIGNIN_NEEDED = "AGY_SIGNIN_NEEDED: the walled agy lane is not signed in on this Mac (a partner signs in once with `npm run chiefs:agy-signin`)";

/** Why this machine cannot run a walled agy turn, or "" when it can. The GitHub runner (Linux) never can. */
export function agyWallsMissing({ platform = process.platform, sandbox = SANDBOX_EXEC, bin, token }) {
  if (platform !== "darwin") return "AGY_WALLS_UNAVAILABLE: the agy lane is walled with macOS sandbox profiles only";
  if (!existsSync(sandbox)) return "AGY_WALLS_UNAVAILABLE: sandbox-exec is not on this Mac";
  if (!bin) return "AGY_MISSING: the agy program is not on this Mac's PATH";
  if (!existsSync(token)) return SIGNIN_NEEDED;
  return "";
}

/**
 * The sandbox profile. Later rules win, so each deny is followed by what the lane may still have. Reads are refused
 * under every place a person's or another job's files live; writes are refused everywhere but the lane's two folders.
 */
export function agyProfile({ read, write, run = null, lock = [], secretsIn = [], noRun = [], noMach = [] }) {
  const rules = (kind, items) => items.map(([how, target]) => `(allow ${kind} (${how} ${sbpl(target)}))`).join("\n");
  const userFiles = `(subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders")`;
  return [
    "(version 1)",
    "(allow default)",
    "(deny appleevent-send)",
    "(deny lsopen)",
    `(deny file-read* ${userFiles})`,
    // Looking a path up (stat) is not reading it; without this no program can walk to its own files.
    `(allow file-read-metadata ${userFiles})`,
    rules("file-read*", read),
    "(deny file-write*)",
    `(allow file-write* (subpath "/dev"))`,
    rules("file-write*", write),
    // What a turn may never rewrite, inside what it may otherwise write: its own gate, and a checkout's git data.
    ...lock.map(([how, target]) => `(deny file-write* (${how} ${sbpl(target)}))`),
    // The secret file shapes the other helper seats are refused (helper.mjs HELPER_DENY).
    ...secretsIn.map((dir) => `(deny file-read* file-write* (require-all (subpath ${sbpl(dir)}) (regex #"/(\\.env(\\.[^/]*)?|\\.dev\\.vars|[^/]*\\.(pem|key))$")))`),
    ...noMach.map((name) => `(deny mach-lookup (global-name ${sbpl(name)}))`),
    // A chief turn may start only what is listed; a worker turn runs commands, so only the listed ones are refused.
    ...(run ? ["(deny process-exec*)", rules("process-exec*", run)] : noRun.map((file) => `(deny process-exec* (literal ${sbpl(file)}))`)),
  ].join("\n");
}

const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });

/** A turn's own HOME: its MCP servers, one hook on every tool, agy's permissions, and the sign-in. Nothing of the person's. */
function prepareHome({ root, token, hook, servers, permissions }) {
  const home = path.join(root, "home");
  const tmp = path.join(root, "tmp");
  const config = path.join(home, ".gemini", "config");
  const cli = path.join(home, ".gemini", "antigravity-cli");
  for (const dir of [config, path.join(config, "plugins"), path.join(config, "skills"), cli, tmp, path.join(home, "Library")]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeJson(path.join(config, "mcp_config.json"), { mcpServers: servers });
  writeJson(path.join(config, "hooks.json"), { "chief-gate": { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: hook, timeout: 30 }] }] } });
  writeJson(path.join(cli, "settings.json"), { toolPermission: "request-review", allowNonWorkspaceAccess: false, useG1Credits: false, permissions });
  // A link, not a copy: a refreshed sign-in stays in the lane's own folder, and the turn's HOME holds nothing to leak.
  symlinkSync(token, agyTokenFile(home));
  return { home, tmp, config, cli };
}

export function prepareAgyHome({ root, workDir, resultPath, socket, tools, token, node = process.execPath }) {
  const gateConfig = path.join(root, "gate.json");
  const gateCommand = [node, GATE, gateConfig].map(shellQuote).join(" ");
  // The hook is the gate; the permissions say the same thing to agy's own permission layer.
  const { home, tmp, cli } = prepareHome({ root, token, hook: gateCommand,
    servers: socket ? { chief: { command: node, args: [MCP_SERVER, socket] } } : {},
    permissions: {
      allow: [`read_file(${workDir})`, `write_file(${resultPath})`, ...(socket ? tools.map((name) => `mcp(chief/${name})`) : [])],
      deny: ["command(*)", "read_url(*)", "execute_url(*)"],
    } });
  writeJson(gateConfig, { workDir, resultPath, schemaDir: path.join(cli, "mcp", "chief"), spillDir: path.join(cli, "brain"), tools: socket ? tools : [] });
  return { home, tmp, gateCommand };
}

export function agyArgs({ prompt, model, cwd, addDirs = [] }) {
  // NO --dangerously-skip-permissions. --no-server: never attach to the person's running agy, which has their settings.
  return ["-p", String(prompt ?? ""), "--model", String(model), "--output-format", "text", "--no-server",
    ...[cwd, ...addDirs].flatMap((dir) => ["--add-dir", dir])];
}

function run(command, args, { cwd, env, signal, timeoutMs }) {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let child;
    // Its own process group, so a stopped turn takes agy's children with it.
    try { child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true }); }
    catch (error) { resolve({ code: 1, out: "", err: String(error) }); return; }
    const kill = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ } };
    const timer = timeoutMs ? setTimeout(kill, timeoutMs) : null;
    signal?.addEventListener?.("abort", kill, { once: true });
    const done = (code) => {
      // Anything the turn left running in the background ends with it.
      kill();
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", kill);
      resolve({ code, out, err });
    };
    child.stdout.on("data", (d) => (out += String(d)));
    child.stderr.on("data", (d) => (err += String(d)));
    child.on("error", (error) => { err += `\n${error}`; done(1); });
    child.on("close", (code) => done(code ?? 1));
  });
}

const CANARY = "outside the walls";
const skip = (why) => ({ code: -1, out: "", err: why, toolsMissing: why });

/** The walled check first, then the model's turn. A check that does not finish, or names a fault, means no turn. */
async function walledTurn({ sandbox, profile, work, env, signal, node, probeConfig, canary, onStart, args }) {
  const walled = (command, options) => run(sandbox, ["-f", profile, ...command], { cwd: work, env, signal, ...options });
  const probe = await walled([node, PROBE, probeConfig], { timeoutMs: PROBE_MS });
  let down;
  try { down = JSON.parse(probe.out).down; } catch { down = "AGY_WALLS_UNPROVEN: the check inside the walls did not finish"; }
  if (down !== "") return skip(String(down));
  // The check's write attempt never landed; if it had, the walls are not what they say.
  if (readFileSync(canary, "utf8") !== CANARY) return skip("AGY_WALLS_OPEN: a file outside the work folder was written");
  onStart?.();
  const turn = await walled(args);
  // A sign-in that ran out is a seat that cannot work, not a turn that did nothing.
  if (turn.code !== 0 && /Authentication required/i.test(`${turn.out}\n${turn.err}`)) return { ...turn, code: -1, toolsMissing: SIGNIN_NEEDED };
  return turn;
}

/**
 * One walled agy turn. Returns the turn like the other seats ({code, out, err}), or {code:-1, toolsMissing} when the
 * turn was never started because its tools or walls could not be proven: the caller skips the seat by name.
 * `socket` null is a turn with no tools at all (a session with no Workspace).
 */
export async function runAgyChief({ prompt, model, cwd, signal, resultPath, socket = null, onStart }, { tools, env = process.env,
  platform, sandbox = SANDBOX_EXEC, bin = agyBinary(env), laneHome = agyLaneHome() }) {
  const token = agyTokenFile(laneHome);
  const missing = agyWallsMissing({ platform, sandbox, bin, token });
  if (missing) return skip(missing);
  // Beside the work folder, never inside it: the model reads the work folder.
  const root = realpathSync(mkdtempSync(path.join(path.dirname(cwd), "chief-agy-")));
  const canary = `${root}-outside`;
  try {
    const work = realpathSync(cwd);
    const result = path.join(work, path.basename(resultPath));
    const signin = realpathSync(token);
    const lane = prepareAgyHome({ root, workDir: work, resultPath: result, socket, tools, token: signin });
    writeFileSync(canary, CANARY, { mode: 0o600 });
    const node = realpathSync(process.execPath);
    const modules = path.join(REPO_ROOT, "node_modules");
    const profile = path.join(root, "walls.sb");
    writeFileSync(profile, agyProfile({
      read: [["subpath", root], ["subpath", work], ["subpath", realpathSync(SCRIPTS)], ["literal", path.join(realpathSync(REPO_ROOT), "package.json")],
        ["literal", path.join(realpathSync(REPO_ROOT), "node_modules")], ["subpath", realpathSync(modules)], ["literal", bin], ["literal", node],
        ["literal", signin], ...(socket ? [["subpath", realpathSync(path.dirname(socket))]] : [])],
      write: [["subpath", root], ["subpath", work], ["literal", signin]],
      run: [["literal", bin], ["literal", node], ["literal", process.execPath], ["literal", "/bin/sh"], ["literal", "/bin/bash"], ["literal", "/bin/dash"]],
    }), { mode: 0o600 });
    const childEnv = { ...env, HOME: lane.home, TMPDIR: lane.tmp, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" };
    const probeConfig = path.join(root, "probe.json");
    writeJson(probeConfig, { canary, gateCommand: lane.gateCommand, socket, tools, mcpPath: MCP_SERVER });
    return await walledTurn({ sandbox, profile, work, env: childEnv, signal, node, probeConfig, canary, onStart,
      args: [bin, ...agyArgs({ prompt, model, cwd: work })] });
  } finally {
    rmSync(canary, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
}

// ---- A worker turn: the helper, or a web build. It runs commands and writes files, under the same command guard as the
// Claude and Codex seats, inside walls that keep it to its own folders.

const GUARD_HOOK = path.join(SCRIPTS, "chiefs", "agy-guard.mjs");
const GUARD_MISSING = "AGY_GUARD_MISSING: the command guard (~/bin/command-guard.mjs) is not on this Mac, so a working agy turn cannot start safely";
// A hooks file the folder brings with it would be merged with the lane's own gate, so such a folder gets no agy turn.
const WORKSPACE_HOOKS = [".agents/hooks.json", ".agent/hooks.json"];
const NEVER_RUN = ["/usr/bin/security", "/usr/bin/sudo", "/usr/bin/open", "/usr/bin/osascript", "/bin/launchctl"];
// The login Keychain answers over these two services, whatever program asks.
const KEYCHAIN_SERVICES = ["com.apple.SecurityServer", "com.apple.securityd.xpc"];

const gitCommonDir = (dir) => {
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", timeout: 10_000 });
  try { return r.status === 0 ? realpathSync(r.stdout.trim()) : null; } catch { return null; }
};

/**
 * One walled agy worker turn: {code, out, err}, or {code:-1, toolsMissing} when it was never started because the command
 * guard or the walls could not be proven. The work folder and `addDirs` are read and written; `readOnly` folders, the
 * folder's git data and this checkout's scripts are read; nothing else of the person's is reached, and there is no key,
 * token or sign-in in its environment. `deny` is the Claude seat's refused command shapes.
 */
export async function runAgyWorker({ prompt, model, cwd, addDirs = [], signal, onStart }, { env = process.env, platform, sandbox = SANDBOX_EXEC,
  bin = agyBinary(env), laneHome = agyLaneHome(), home = homedir(), guard = commandGuardPath(home), deny = HELPER_DENY, readOnly = [] } = {}) {
  // Asked first, on every machine: no guard, no turn.
  if (!existsSync(guard)) return skip(GUARD_MISSING);
  const token = agyTokenFile(laneHome);
  const missing = agyWallsMissing({ platform, sandbox, bin, token });
  if (missing) return skip(missing);
  if ([cwd, ...addDirs, ...readOnly].filter(Boolean).some((dir) => WORKSPACE_HOOKS.some((file) => existsSync(path.join(dir, file))))) {
    return skip("AGY_WORKSPACE_HOOKS: the work folder carries its own agy hooks file, which could override the command guard");
  }
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "chief-agy-")));
  const canary = `${root}-outside`;
  try {
    if (!cwd) mkdirSync(path.join(root, "work"), { mode: 0o700 });
    const work = realpathSync(cwd ?? path.join(root, "work"));
    const extra = addDirs.filter((dir) => existsSync(dir)).map((dir) => realpathSync(dir));
    const reading = readOnly.filter((dir) => dir && existsSync(dir)).map((dir) => realpathSync(dir));
    const writing = [work, ...extra];
    const signin = realpathSync(token);
    const node = realpathSync(process.execPath);
    const guardFile = realpathSync(guard);
    const config = path.join(root, "guard.json");
    const hook = [node, GUARD_HOOK, config].map(shellQuote).join(" ");
    const lane = prepareHome({ root, token: signin, hook, servers: {},
      // The walls and the guard decide; this only keeps agy from waiting for a person who is not there.
      permissions: { allow: ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)"], deny: [] } });
    writeJson(config, { guard: guardFile, home, cwd: work, deny: deny.filter((shape) => shape.startsWith("Bash(")),
      hidden: ["antigravity-oauth-token", laneHome] });
    writeFileSync(canary, CANARY, { mode: 0o600 });
    const probeConfig = path.join(root, "probe.json");
    const settings = path.join(lane.cli, "settings.json");
    const hooks = path.join(lane.config, "hooks.json");
    const profile = path.join(root, "walls.sb");
    writeJson(probeConfig, { canary, gateCommand: hook, worker: true, locked: [hooks, settings, config] });
    const modules = [path.join(REPO_ROOT, "node_modules"), ...writing.map((dir) => path.join(dir, "node_modules"))]
      .filter((dir) => existsSync(dir)).flatMap((dir) => [["literal", dir], ["subpath", realpathSync(dir)]]);
    writeFileSync(profile, agyProfile({
      read: [["subpath", root], ...writing.map((dir) => ["subpath", dir]), ...reading.map((dir) => ["subpath", dir]),
        ...[...writing, ...reading].map(gitCommonDir).filter(Boolean).map((dir) => ["subpath", dir]),
        ...modules, ["subpath", realpathSync(SCRIPTS)], ["literal", path.join(realpathSync(REPO_ROOT), "package.json")],
        ["subpath", path.dirname(path.dirname(node))], ["literal", bin], ["literal", guardFile],
        ["literal", path.join(path.dirname(guardFile), "heavy-guard.mjs")], ["literal", signin]],
      write: [["subpath", root], ...writing.map((dir) => ["subpath", dir]), ["literal", signin]],
      lock: [["literal", root], ["literal", lane.home], ["literal", path.join(lane.home, ".gemini")], ["literal", lane.config],
        ["literal", lane.cli], ["literal", path.join(lane.config, "mcp_config.json")], ["literal", hooks], ["literal", settings],
        ["subpath", path.join(lane.config, "plugins")], ["subpath", path.join(lane.config, "skills")], ["subpath", path.join(lane.cli, "plugins")],
        ["subpath", path.join(lane.home, ".agents")], ["literal", config], ["literal", probeConfig], ["literal", profile],
        // Git data stays read only (the builder's commit is made outside the walls), and no turn adds agy rules to a folder.
        ...writing.flatMap((dir) => [".git", ".agents", ".agent"].map((name) => ["subpath", path.join(dir, name)]))],
      secretsIn: [...writing, ...reading],
      noRun: NEVER_RUN,
      noMach: KEYCHAIN_SERVICES,
    }), { mode: 0o600 });
    const kept = helperChildEnvironment(env);
    delete kept.CLAUDE_CODE_OAUTH_TOKEN;
    delete kept.ANTHROPIC_API_KEY;
    const childEnv = { ...kept, HOME: lane.home, TMPDIR: lane.tmp, npm_config_cache: path.join(lane.tmp, "npm"), AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" };
    return await walledTurn({ sandbox, profile, work, env: childEnv, signal, node, probeConfig, canary, onStart,
      args: [bin, ...agyArgs({ prompt, model, cwd: work, addDirs: [...extra, ...reading] })] });
  } finally {
    rmSync(canary, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
}
