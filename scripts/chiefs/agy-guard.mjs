#!/usr/bin/env node
/**
 * The tool gate for an agy WORKER turn (the helper, a web build): the same command guard its Claude and Codex seats have
 * (~/bin/command-guard.mjs) and the same refused command shapes, asked before agy runs any command. agy calls this file
 * as its PreToolUse hook: stdin {"toolCall":{"name","args"}}, stdout {"decision":"allow"|"deny","reason"}
 * (agy's builtin agy-customizations/docs/hooks.md, read 27 Dec 2026 for agy 1.6.4).
 *
 * agy runs a hook FAIL OPEN, so anything unexpected here is a deny, the walls (agy-lane.mjs) hold the files whatever this
 * says, and a turn starts only after the walled check saw this hook refuse a banned command.
 *
 *   node agy-guard.mjs <config.json>     config: { guard, home, cwd, deny: ["Bash(…)"], hidden: ["<path part>"] }
 */
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Files only (the walls fence which), and reading the web, which the other seats may do too.
const FILE_AND_WEB_TOOLS = new Set([
  "read_file", "view_file", "view_file_outline", "view_code_item", "list_dir", "find_by_name", "grep_search", "codebase_search",
  "write_file", "write_to_file", "edit_file", "replace_file_content", "multi_replace_file_content",
  "search_web", "read_url", "read_url_content", "command_status",
]);
// Never send_input: typing into a running shell is a command nobody checked.
const TASK_ACTIONS = new Set(["status", "list", "kill"]);

const allow = { decision: "allow" };
const deny = (reason) => ({ decision: "deny", reason });

const unquoted = (value) => {
  if (typeof value !== "string" || !value.startsWith('"')) return value;
  try { const parsed = JSON.parse(value); return typeof parsed === "string" ? parsed : value; } catch { return value; }
};

/** Claude Code's permission shapes: "Bash(cmd:*)" is a prefix, "*" matches anywhere. Each part of a chain is checked. */
export function refusedShape(command, shapes) {
  const parts = [command, ...String(command).split(/&&|\|\||;|\||\n/)].map((part) => part.trim()).filter(Boolean);
  return shapes.find((shape) => {
    const inner = /^Bash\((.*)\)$/s.exec(shape)?.[1];
    if (inner === undefined) return false;
    const prefix = inner.endsWith(":*") ? inner.slice(0, -2) : null;
    const glob = prefix === null ? new RegExp(`^${inner.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "s") : null;
    return parts.some((part) => (glob ? glob.test(part) : part === prefix || part.startsWith(`${prefix} `)));
  }) ?? null;
}

// agy FAILS OPEN when a hook runs past its timeout (30 s in hooks.json), so every ask of one call shares this.
const GUARD_BUDGET_MS = 20_000;

/** The real guard, asked in Claude Code's hook shape. "" lets the command run; anything else is why it does not. */
function guardSays(command, cwd, config, until) {
  const r = spawnSync(process.execPath, [config.guard], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd }),
    encoding: "utf8", timeout: Math.max(1, until - Date.now()), killSignal: "SIGKILL",
    // The person's HOME, so "~" means what the guard protects; no global git config, which the walls keep unreadable.
    env: { ...process.env, HOME: config.home, GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  // The guard itself lets a command through when it cannot judge it; here that is a refusal.
  if (r.error || r.status !== 0 || /unreadable hook input|could not judge/.test(r.stderr ?? "")) return "the command guard did not run";
  if (!r.stdout.trim()) return "";
  try {
    const out = JSON.parse(r.stdout).hookSpecificOutput;
    if (out.permissionDecision === undefined || out.permissionDecision === "allow") return "";
    return String(out.permissionDecisionReason || "the command guard refused it");
  } catch {
    return "the command guard did not answer readably";
  }
}

export function decide(call, config) {
  const name = call?.name;
  const args = call?.args ?? {};
  const touchesHidden = () => { const text = JSON.stringify(args); return config.hidden.some((part) => text.includes(part)); };
  if (name === "run_command") {
    const command = args.CommandLine ?? args.command;
    if (typeof command !== "string" || !command.trim()) return deny("The command could not be read, so it cannot be checked.");
    if (touchesHidden()) return deny("The lane's own sign-in is not yours to read.");
    const asked = unquoted(args.Cwd);
    const cwd = typeof asked === "string" && path.isAbsolute(asked) ? asked : config.cwd;
    const until = Date.now() + (config.budgetMs ?? GUARD_BUDGET_MS);
    for (const text of new Set([command, unquoted(command)])) {
      const shape = refusedShape(text, config.deny);
      if (shape) return deny(`Refused for this session: ${shape}.`);
      const why = guardSays(text, cwd, config, until);
      if (why) return deny(why);
    }
    return allow;
  }
  if (name === "manage_task") {
    return TASK_ACTIONS.has(unquoted(args.Action)) ? allow : deny("A background task may only be listed, read or stopped.");
  }
  if (FILE_AND_WEB_TOOLS.has(name)) return touchesHidden() ? deny("The lane's own sign-in is not yours to read.") : allow;
  return deny(`${typeof name === "string" ? name : "That tool"} is not available in this session.`);
}

export function answer(input, configText) {
  try {
    const config = JSON.parse(configText);
    if (!config.guard || !config.home || !config.cwd || !Array.isArray(config.deny) || !Array.isArray(config.hidden)) {
      return deny("The session's command guard is not configured.");
    }
    return decide(JSON.parse(input).toolCall, config);
  } catch {
    return deny("The session's command guard could not read this call.");
  }
}

const real = (target) => { try { return realpathSync(target); } catch { return null; } };
if (process.argv[1] && fileURLToPath(import.meta.url) === real(process.argv[1])) {
  let input = "";
  let configText = "";
  try { input = readFileSync(0, "utf8"); configText = readFileSync(process.argv[2], "utf8"); } catch { /* refused below */ }
  process.stdout.write(JSON.stringify(answer(input, configText)));
}
