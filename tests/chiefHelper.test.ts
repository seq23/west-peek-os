import { describe, expect, it } from "vitest";
import { HELPER_DENY, HELPER_RULES, helperClaudeArgs, helperCodexArgs, helperGuardMissing, helperSettings } from "../scripts/chiefs/helper.mjs";
import { workerPrompt } from "../scripts/chiefs/worker.mjs";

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
