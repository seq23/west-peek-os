/**
 * The Antigravity (agy) chief lane's tool gate: agy's PreToolUse hook (`node agy-gate.mjs <config.json>`), one answer per
 * tool call. It is the agy form of the Claude lane's allow and deny lists (partner-session.mjs chiefClaudeArgs): read
 * inside the work folder, write the one result file, call the listed chief tools. Everything else is refused, and so is
 * anything this gate cannot read.
 *
 * agy runs a user hook FAIL OPEN (a crash, a timeout or bad JSON lets the call through), so this is never the only wall:
 * agy-lane.mjs also runs agy inside a macOS sandbox profile.
 */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const allow = { decision: "allow" };
const deny = (reason) => ({ decision: "deny", reason });

const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
};
// Symlinks are followed before the folder check; a path that does not resolve is not inside anything.
const real = (target) => { try { return realpathSync(target); } catch { return null; } };

// agy saves a tool answer too long to show inline as <brain>/<conversation>/.system_generated/steps/<n>/output.txt. The
// brain folder is in this turn's own HOME, so no other session's answers are in it. Only that one file shape is read.
function isSpill(spillDir, target) {
  const brain = typeof spillDir === "string" ? real(spillDir) : null;
  if (!brain || !inside(brain, target)) return false;
  const [conversation, generated, steps, step, file, ...rest] = path.relative(brain, target).split(path.sep);
  return Boolean(conversation) && generated === ".system_generated" && steps === "steps" && /^\d+$/.test(step ?? "") && file === "output.txt" && !rest.length;
}

export function decide(call, config) {
  const name = call?.name;
  const args = call?.args ?? {};
  if (name === "call_mcp_tool") {
    return args.ServerName === "chief" && config.tools.includes(args.ToolName) ? allow : deny("Only the chief tools are attached to this session.");
  }
  if (name === "read_file") {
    const target = typeof args.Path === "string" && path.isAbsolute(args.Path) ? real(args.Path) : null;
    const roots = [config.workDir, config.schemaDir].map(real).filter(Boolean);
    return target && (roots.some((root) => inside(root, target)) || isSpill(config.spillDir, target))
      ? allow : deny("Reading is limited to the work folder and this turn's own long tool answers.");
  }
  if (name === "write_file" || name === "edit_file") {
    if (args.Path !== config.resultPath) return deny("Writing is limited to the result file.");
    const parent = real(path.dirname(config.resultPath));
    let link = false;
    try { link = lstatSync(config.resultPath).isSymbolicLink(); } catch { link = false; }
    return parent && parent === real(config.workDir) && !link ? allow : deny("Writing is limited to the result file.");
  }
  return deny(`${typeof name === "string" ? name : "That tool"} is not available in this session.`);
}

export function answer(input, configText) {
  try {
    const config = JSON.parse(configText);
    if (!Array.isArray(config.tools) || !config.workDir || !config.resultPath || !config.schemaDir) return deny("The session's tool gate is not configured.");
    return decide(JSON.parse(input).toolCall, config);
  } catch {
    return deny("The session's tool gate could not read this call.");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === real(process.argv[1])) {
  let input = "";
  let configText = "";
  try { input = readFileSync(0, "utf8"); configText = readFileSync(process.argv[2], "utf8"); } catch { /* refused below */ }
  process.stdout.write(JSON.stringify(answer(input, configText)));
}
