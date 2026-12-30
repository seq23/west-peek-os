import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { HELPER_DENY, HELPER_ENV_ALLOW, HELPER_RULES, helperChildEnvironment, helperClaudeArgs, helperCodexArgs, helperGuardMissing, helperSettings } from "../scripts/chiefs/helper.mjs";
import { chiefChildEnvironment, chiefSpawnBase, spawnCodex } from "../scripts/duties/partner-session.mjs";
import { claudeApiEnv, claudeSeatEnv } from "../scripts/lib/vault-env.mjs";
import { createChiefWorker, workerPrompt } from "../scripts/chiefs/worker.mjs";

/** Her ruling 14 Dec 2026: nothing the developer's Claude can do that the chiefs cannot; their helper gets the same tools. */
describe("the chiefs' full-powered helper", () => {
  it("has the developer's tools: shell, files, search, any page", () => {
    const args = helperClaudeArgs({ model: "opus", home: "/h" });
    const tools = String(args[args.indexOf("--tools") + 1]).split(",");
    for (const t of ["Bash", "Read", "Write", "Edit", "WebSearch", "WebFetch"]) expect(tools).toContain(t);
    expect(args).not.toContain("--safe-mode");
    expect(args.join(" ")).not.toMatch(/disallowedTools/);
  });
  it("runs every shell command through the developer's own command guard", () => {
    const s = helperSettings("/h");
    expect(s.hooks.PreToolUse[0]?.matcher).toBe("Bash");
    expect(s.hooks.PreToolUse[0]?.hooks[0]?.command).toMatch(/\/h\/bin\/command-guard\.mjs$/);
    expect(helperGuardMissing(() => false, "/h")).toMatch(/command guard/);
    expect(helperGuardMissing(() => true, "/h")).toBe("");
  });
  it("keeps the hard stops: no keychain reads, no direct merge or push to main, no payments", () => {
    for (const d of ["Bash(security find-generic-password:*)", "Bash(gh pr merge:*)", "Bash(git push origin main:*)", "Bash(stripe:*)"]) expect(HELPER_DENY).toContain(d);
    expect(HELPER_RULES.join(" ")).toMatch(/never pay/i);
    expect(HELPER_RULES.join(" ")).toMatch(/password/);
  });
  // Hostile review 18 Dec 2026, finding 16: the owner keeps every command (full agents), so the wall is what the shell holds.
  it("the helper's environment holds no vault name outside its allowlist, on the real seat and API paths", () => {
    const polluted: Record<string, string> = {
      HOME: "/h", PATH: "/bin", LANG: "en_US.UTF-8", WP_OS_VAULT_INJECTED: "CLOUDFLARE_API_TOKEN,STRIPE_SECRET_KEY",
      CLOUDFLARE_API_TOKEN: "x", STRIPE_SECRET_KEY: "x", GITHUB_TOKEN: "x", WP_ANTHROPIC_API_KEY: "api-x", OPENROUTER_API_KEY: "x",
      WP_CLAUDE_CODE_OAUTH_TOKEN: "seat-x", ANTHROPIC_API_KEY: "personal-x", SSH_AUTH_SOCK: "/s",
    };
    for (const built of [claudeSeatEnv(chiefChildEnvironment(polluted), undefined, undefined, polluted), claudeApiEnv(chiefChildEnvironment(polluted), undefined, undefined, polluted)]) {
      const env = helperChildEnvironment(built!);
      expect(Object.keys(env).filter((n) => !HELPER_ENV_ALLOW.includes(n))).toEqual([]);
      for (const name of ["WP_OS_VAULT_INJECTED", "CLOUDFLARE_API_TOKEN", "STRIPE_SECRET_KEY", "GITHUB_TOKEN", "OPENROUTER_API_KEY", "WP_ANTHROPIC_API_KEY", "SSH_AUTH_SOCK"]) expect(env, name).not.toHaveProperty(name);
    }
    // What spawnClaude starts the helper's child from: the base is cut to the allowlist, then the shared builders add the one token.
    for (const built of [claudeSeatEnv(chiefSpawnBase(true, polluted), undefined, undefined, polluted), claudeApiEnv(chiefSpawnBase(true, polluted), undefined, undefined, polluted)]) {
      expect(Object.keys(built!).filter((n) => !HELPER_ENV_ALLOW.includes(n))).toEqual([]);
    }
    expect(chiefSpawnBase(true, { ...polluted, WP_WIDENED: "x" })).not.toHaveProperty("WP_WIDENED");
    // Even a caller that hands over a whole environment gets it cut to the allowlist.
    expect(Object.keys(helperChildEnvironment(polluted)).sort()).toEqual(["ANTHROPIC_API_KEY", "HOME", "LANG", "PATH"]);
    expect(helperChildEnvironment(undefined)).toEqual({});
  });
  it("spawnClaude builds the child's environment from chiefSpawnBase(helper, ...), on the seat and the API lane", () => {
    const src = readFileSync("scripts/duties/partner-session.mjs", "utf8");
    const spawnCalls = src.match(/spawn\("claude", args, \{[^\n]*\}/g) ?? [];
    expect(spawnCalls.length).toBe(1);
    expect(spawnCalls[0]!.match(/chiefSpawnBase\(helper, process\.env\)/g)?.length).toBe(2);
  });
  it("keeps every command but denies the vault, ~/.ssh and env or secret-file reads", () => {
    const args = helperClaudeArgs({ model: "opus", home: "/h" });
    expect(String(args[args.indexOf("--tools") + 1]).split(",")).toEqual(expect.arrayContaining(["Bash", "WebFetch", "WebSearch"]));
    expect(args).toContain("dontAsk");
    expect(HELPER_DENY).not.toContain("Bash");
    for (const d of ["Bash(*vault:run*)", "Bash(*vault:set*)", "Bash(*vault.mjs*)", "Bash(*.ssh*)", "Bash(printenv*)", "Bash(env)", "Read(~/.ssh/**)", "Read(**/.env)", "Read(~/.west-peek-os/**)"]) expect(HELPER_DENY).toContain(d);
    expect(HELPER_RULES.join(" ")).not.toMatch(/npm run -s vault:run/);
    expect(HELPER_RULES.join(" ")).toMatch(/no secrets/i);
  });
  it("Codex backup has the shell and the web", () => {
    const a = helperCodexArgs("/out.json");
    expect(a).toContain("danger-full-access");
    expect(a).not.toContain("shell_tool");
  });
  it("tells the seat it has tools, never that it has none", () => {
    const p = workerPrompt({ chief: "Walker", task: "fix the footer", files: [], inlined: [], resultPath: "/r.json" });
    expect(p).toMatch(/shell/);
    expect(p).not.toMatch(/no tools/);
  });
});

describe("chief helper result receipts", () => {
  const completed = 'console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 10 } }));';
  const answer = '{"status":"ok","answer":{"checks":[{"n":1,"verdict":"confirmed"}]}}';
  const runFile = promisify(execFile);

  async function turn(script: string) {
    const root = mkdtempSync(path.join(tmpdir(), "wpos-helper-result-"));
    const worker = createChiefWorker({ backup_lanes_on: true }, new AbortController().signal, {
      root,
      workspace: async () => ({ ok: true }),
      runClaude: async () => ({ code: 1, out: "", err: "" }),
      brainSpent: () => "synthetic usage limit",
      codexUsable: () => ({ ok: true }),
      runCodex: ({ prompt, cwd, signal, resultPath }: { prompt: string; cwd: string; signal: AbortSignal; resultPath: string }) =>
        spawnCodex({ prompt, cwd, signal, resultPath }, () => {
          const running = runFile(process.execPath, ["-e", script, resultPath], { cwd, signal });
          const { stdin } = running.child;
          if (!stdin) throw new Error("Fixture subprocess has no stdin stream");
          return Object.assign(running.then(), { child: { stdin } });
        }),
      readResult: (file: string) => existsSync(file) ? readFileSync(file, "utf8") : null,
    });
    try {
      const started = await worker.start({ task: "Verify a synthetic finding" });
      return await worker.result({ id: started.id });
    } finally {
      await worker.close();
      rmSync(root, { recursive: true, force: true });
    }
  }

  function writeResult(value: string) {
    return `require("node:fs").writeFileSync(process.argv[1], ${JSON.stringify(value)}); ${completed}`;
  }

  it.each([
    ["bare JSON", answer + "\nThanks!"],
    ["fenced JSON", "```json\r\n" + answer + "\r\n```\r\nThanks!"],
  ])("completes a real fixture subprocess with %s before a signoff", async (_format, receipt) => {
    expect(await turn(writeResult(receipt))).toMatchObject({
      status: "done", served_by: "codex", answer: JSON.stringify({ checks: [{ n: 1, verdict: "confirmed" }] }),
    });
  });

  it.each([
    ['console.error("synthetic private diagnostic"); process.exit(23);', "Codex exited with code 23"],
    ['console.log("synthetic private diagnostic");', "Codex exited without a completed turn"],
    [completed, "Codex wrote no answer"],
    [writeResult("synthetic private diagnostic"), "Codex wrote an answer that is not JSON"],
    [writeResult(answer + '\n{"status":"failed"}'), "Codex wrote an answer that is not JSON"],
  ])("fails closed with a safe reason for an unusable receipt (%#)", async (script, reason) => {
    const result = await turn(script);
    expect(result).toMatchObject({ status: "failed", reason });
    expect(result).not.toHaveProperty("answer");
  });
});

/**
 * Audit F1: the helper is told to fix West Peek OS, so the checkout it is pointed at must exist on the
 * machine the session woke on. Real `git init`s for both layouts; the prompt is read where the seat gets it.
 */
describe("the helper can reach the repo it is asked to fix", () => {
  async function promptOn(layout: "mac" | "github" | "none") {
    const base = mkdtempSync(path.join(tmpdir(), "wpos-helper-"));
    const home = path.join(base, "home");
    const repoRoot = path.join(base, "runner", "west-peek-os");
    const macCheckout = path.join(home, "GitHub", "west-peek-os");
    for (const dir of [home, repoRoot]) mkdirSync(dir, { recursive: true });
    if (layout === "mac") { mkdirSync(macCheckout, { recursive: true }); execFileSync("git", ["init", "-q", macCheckout]); }
    if (layout !== "none") execFileSync("git", ["init", "-q", repoRoot]);
    let prompt = "";
    const seat = async (a: { prompt: string }) => { prompt = a.prompt; return { code: 0, err: "" }; };
    const worker = createChiefWorker({ employee: { name: "Wren" }, model: "opus" }, new AbortController().signal, {
      home, repoRoot, root: path.join(base, "attempt"), workspace: async () => ({ ok: true }), runClaude: seat, runCodex: seat,
      codexUsable: () => ({ ok: false, why: "off in this test" }), readResult: () => '{"status":"ok","answer":"done"}',
    });
    try {
      const started = await worker.start({ task: "fix the footer" });
      expect(started.ok).toBe(true);
      await worker.result({ id: started.id });
      const named = /checked out (?:only )?at ([^\s,]+?)[.,](?: |$)/m.exec(prompt)?.[1] ?? null;
      const isCheckout = named ? execFileSync("git", ["-C", named, "rev-parse", "--is-inside-work-tree"], { encoding: "utf8" }).trim() : null;
      return { prompt, named, isCheckout, macCheckout, repoRoot };
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }

  it("on the developer's Mac: the main checkout, which is a real one", async () => {
    const r = await promptOn("mac");
    expect(r.named).toBe(r.macCheckout);
    expect(r.isCheckout).toBe("true");
    expect(r.prompt).not.toContain("not the developer's Mac");
  });
  it("on the GitHub fallback: the runner's own checkout, and it says it is not the Mac", async () => {
    const r = await promptOn("github");
    expect(r.named).toBe(r.repoRoot);
    expect(r.isCheckout).toBe("true");
    expect(r.prompt).toContain("This is not the developer's Mac");
  });
  it("with no checkout at all: told to do no code work", async () => {
    const r = await promptOn("none");
    expect(r.named).toBeNull();
    expect(r.prompt).toContain("NO WEST PEEK OS CHECKOUT");
  });
});
