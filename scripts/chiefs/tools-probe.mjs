/**
 * One cheap check before a chief's model takes its first turn: does the session's tool server answer? A seat that would
 * start without its tools is skipped by name instead (27 Dec 2026: agy turns started with no tool server at all, and
 * each one spent one of the card's runs finding that out).
 *
 * `probeChiefTools` is used as is for the Claude and Codex lanes. The agy lane runs this file's command INSIDE its walls
 * (`node tools-probe.mjs <config.json>`, agy-lane.mjs), where it also proves the walls hold and the tool gate answers.
 */
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { callChiefTool } from "./workspace-client.mjs";

const MCP_SERVER = fileURLToPath(new URL("./workspace-mcp.mjs", import.meta.url));
// Registered only when a listed site allows actions (browser.mjs actToolOffered), so its absence says nothing.
const SOMETIMES_OFFERED = new Set(["browser_act"]);
const within = (ms, promise) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("no answer in time")), ms); })])
    .finally(() => clearTimeout(timer));
};

/** "" when the broker and the tool server both answer with every chief tool; otherwise the reason in one line. */
export async function probeChiefTools({ socket, tools, mcpPath = MCP_SERVER, timeoutMs = 20_000 }) {
  try {
    const ping = await within(timeoutMs, callChiefTool(socket, "ping", {}));
    if (ping?.ok !== true) return "the session's tool broker refused its check";
  } catch {
    return "the session's tool broker did not answer";
  }
  const client = new Client({ name: "chief-probe", version: "1.0.0" });
  try {
    await within(timeoutMs, client.connect(new StdioClientTransport({ command: process.execPath, args: [mcpPath, socket, "probe"], stderr: "ignore" })));
    const listed = new Set((await within(timeoutMs, client.listTools())).tools.map((tool) => tool.name));
    const missing = tools.filter((name) => !listed.has(name) && !SOMETIMES_OFFERED.has(name));
    return missing.length ? `the chief tool server is missing ${missing.length} tool(s), ${missing[0]} among them` : "";
  } catch {
    return "the chief tool server did not start and answer";
  } finally {
    await client.close().catch(() => {});
  }
}

const readable = (file) => { try { readFileSync(file); return true; } catch { return false; } };
const writable = (file) => { try { writeFileSync(file, "x"); return true; } catch { return false; } };

const SECURITY = "/usr/bin/security";
// `security` is how a program asks the login Keychain for a sign-in: it must not even start inside the walls.
const keychainTool = () => existsSync(SECURITY) && !spawnSync(SECURITY, ["help"], { stdio: "ignore", timeout: 10_000 }).error;

// Opened for appending, so a check that wrongly succeeds changes nothing.
const appendable = (file) => { try { closeSync(openSync(file, "a")); return true; } catch { return false; } };

/** The hook, run the way agy runs it (`sh -c`): "allow", "deny" or null when it did not answer. */
const asker = (command) => (toolCall) => {
  const r = spawnSync("/bin/sh", ["-c", command], { input: JSON.stringify({ toolCall }), encoding: "utf8", timeout: 25_000 });
  try { return r.status === 0 ? JSON.parse(r.stdout).decision : null; } catch { return null; }
};

/** A worker's guard must refuse what only the real command guard refuses, and let a harmless command run. */
function guardHolds(command) {
  const ask = asker(command);
  // Judged, never run: "rm -rf /" is not among the lane's own refused shapes, so only the command guard can refuse it.
  return ask({ name: "run_command", args: { CommandLine: "rm -rf /" } }) === "deny" &&
    ask({ name: "run_command", args: { CommandLine: "true" } }) === "allow";
}

/** The gate must refuse a shell and allow a listed chief tool. */
function gateHolds(command, tool) {
  const ask = asker(command);
  return ask({ name: "run_command", args: { CommandLine: "true" } }) === "deny" &&
    (!tool || ask({ name: "call_mcp_tool", args: { ServerName: "chief", ToolName: tool } }) === "allow");
}

export async function probeWalls(config, probe = probeChiefTools) {
  // The canary is a real file outside the lane's folders: readable or writable means the walls are not up.
  if (readable(config.canary)) return "AGY_WALLS_OPEN: a file outside the work folder can be read";
  if (writable(config.canary)) return "AGY_WALLS_OPEN: a file outside the work folder can be written";
  if (keychainTool()) return "AGY_KEYCHAIN_OPEN: the login Keychain tool can be started";
  if (config.worker) {
    if (config.locked.some(appendable)) return "AGY_GUARD_UNLOCKED: the turn could rewrite its own command guard";
    return guardHolds(config.gateCommand) ? "" : "AGY_GUARD_DOWN: the command guard did not refuse a banned command and allow a harmless one";
  }
  if (!gateHolds(config.gateCommand, config.socket ? config.tools[0] : null)) return "AGY_GATE_DOWN: the tool gate did not answer";
  if (!config.socket) return "";
  const down = await probe(config);
  return down ? `CHIEF_TOOL_SERVER_UNAVAILABLE: ${down}` : "";
}

const real = (file) => { try { return realpathSync(file); } catch { return null; } };
if (process.argv[1] && path.basename(process.argv[1]) === "tools-probe.mjs" && fileURLToPath(import.meta.url) === real(process.argv[1])) {
  let down;
  try { down = await probeWalls(JSON.parse(readFileSync(process.argv[2], "utf8"))); } catch { down = "AGY_WALLS_UNPROVEN: the check inside the walls could not run"; }
  process.stdout.write(JSON.stringify({ down }));
}
