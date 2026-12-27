/**
 * The Antigravity (agy) seat for a chief session: the same chief tools as the Claude and Codex lanes and no more, behind
 * walls. One turn gets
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
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
export function agyProfile({ read, write, run }) {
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
    "(deny process-exec*)",
    rules("process-exec*", run),
  ].join("\n");
}

/** The session's own HOME: one MCP server, one hook, the lane's permissions, and the sign-in. Nothing of the person's. */
export function prepareAgyHome({ root, workDir, resultPath, socket, tools, token, node = process.execPath }) {
  const home = path.join(root, "home");
  const tmp = path.join(root, "tmp");
  const config = path.join(home, ".gemini", "config");
  const cli = path.join(home, ".gemini", "antigravity-cli");
  for (const dir of [config, cli, tmp, path.join(home, "Library")]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const write = (file, value) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  const gateConfig = path.join(root, "gate.json");
  write(gateConfig, { workDir, resultPath, schemaDir: path.join(cli, "mcp", "chief"), tools: socket ? tools : [] });
  const gateCommand = [node, GATE, gateConfig].map(shellQuote).join(" ");
  write(path.join(config, "mcp_config.json"), { mcpServers: socket ? { chief: { command: node, args: [MCP_SERVER, socket] } } : {} });
  write(path.join(config, "hooks.json"), { "chief-gate": { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: gateCommand, timeout: 30 }] }] } });
  // The hook is the gate; these say the same thing to agy's own permission layer.
  write(path.join(cli, "settings.json"), {
    toolPermission: "request-review", allowNonWorkspaceAccess: false, useG1Credits: false,
    permissions: {
      allow: [`read_file(${workDir})`, `write_file(${resultPath})`, ...(socket ? tools.map((name) => `mcp(chief/${name})`) : [])],
      deny: ["command(*)", "read_url(*)", "execute_url(*)"],
    },
  });
  // A link, not a copy: a refreshed sign-in stays in the lane's own folder, and the turn's HOME holds nothing to leak.
  symlinkSync(token, agyTokenFile(home));
  return { home, tmp, gateCommand };
}

export function agyArgs({ prompt, model, cwd }) {
  // NO --dangerously-skip-permissions. --no-server: never attach to the person's running agy, which has their settings.
  return ["-p", String(prompt ?? ""), "--model", String(model), "--output-format", "text", "--no-server", "--add-dir", cwd];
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

/**
 * One walled agy turn. Returns the turn like the other seats ({code, out, err}), or {code:-1, toolsMissing} when the
 * turn was never started because its tools or walls could not be proven: the caller skips the seat by name.
 * `socket` null is a turn with no tools at all (a session with no Workspace).
 */
export async function runAgyChief({ prompt, model, cwd, signal, resultPath, socket = null, onStart }, { tools, env = process.env,
  platform, sandbox = SANDBOX_EXEC, bin = agyBinary(env), laneHome = agyLaneHome() }) {
  const token = agyTokenFile(laneHome);
  const missing = agyWallsMissing({ platform, sandbox, bin, token });
  if (missing) return { code: -1, out: "", err: missing, toolsMissing: missing };
  // Beside the work folder, never inside it: the model reads the work folder.
  const root = realpathSync(mkdtempSync(path.join(path.dirname(cwd), "chief-agy-")));
  const canary = `${root}-outside`;
  try {
    const work = realpathSync(cwd);
    const result = path.join(work, path.basename(resultPath));
    const signin = realpathSync(token);
    const lane = prepareAgyHome({ root, workDir: work, resultPath: result, socket, tools, token: signin });
    writeFileSync(canary, "outside the walls", { mode: 0o600 });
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
    const walled = (args, options) => run(sandbox, ["-f", profile, ...args], { cwd: work, env: childEnv, signal, ...options });
    const probeConfig = path.join(root, "probe.json");
    writeFileSync(probeConfig, JSON.stringify({ canary, gateCommand: lane.gateCommand, socket, tools, mcpPath: MCP_SERVER }), { mode: 0o600 });
    const probe = await walled([node, PROBE, probeConfig], { timeoutMs: PROBE_MS });
    let down;
    try { down = JSON.parse(probe.out).down; } catch { down = "AGY_WALLS_UNPROVEN: the check inside the walls did not finish"; }
    if (down !== "") return { code: -1, out: "", err: String(down), toolsMissing: String(down) };
    // The check's write attempt never landed; if it had, the walls are not what they say.
    if (readFileSync(canary, "utf8") !== "outside the walls") return { code: -1, out: "", err: "AGY_WALLS_OPEN", toolsMissing: "AGY_WALLS_OPEN: a file outside the work folder was written" };
    onStart?.();
    const turn = await walled([bin, ...agyArgs({ prompt, model, cwd: work })]);
    // A sign-in that ran out is a seat that cannot work, not a turn that did nothing.
    if (turn.code !== 0 && /Authentication required/i.test(`${turn.out}\n${turn.err}`)) return { ...turn, code: -1, toolsMissing: SIGNIN_NEEDED };
    return turn;
  } finally {
    rmSync(canary, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
}
