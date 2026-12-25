import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error — a plain .mjs duty script
import { ensureWorktree } from "../scripts/duties/web-property-change.mjs";

/** 25 Dec 2026: a card re-planned from one repo to two failed 6 times on `git worktree add`; its branch was held. */
const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe" }).toString().trim();
function repo(root: string, name: string): string {
  const bare = path.join(root, `${name}.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  const clone = path.join(root, name);
  execFileSync("git", ["clone", "-q", bare, clone], { stdio: "pipe" });
  g(clone, "config", "user.email", "t@t"); g(clone, "config", "user.name", "t");
  writeFileSync(path.join(clone, `${name}.txt`), name);
  g(clone, "add", "."); g(clone, "commit", "-q", "-m", "init"); g(clone, "push", "-q", "origin", "HEAD:main");
  return clone;
}
const branch = "porter/wpc-fixture";
const names = (root: string, folder: string) => ({ branch, worktree: path.join(root, "jobs", folder) });
const quiet = () => {};

describe("a card re-planned from one repo to two builds on the first try", () => {
  it("moves the folder that holds the branch, keeping unsaved work as a commit", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "wt-replan-"));
    const a = repo(root, "site");
    const b = repo(root, "admin");
    // As a real repo has it: the duty links node_modules, and a `node_modules/` line does not ignore a link.
    mkdirSync(path.join(a, "node_modules"));
    writeFileSync(path.join(a, ".gitignore"), "node_modules/\n");
    g(a, "add", ".gitignore"); g(a, "commit", "-q", "-m", "ignore"); g(a, "push", "-q", "origin", "HEAD:main");
    await ensureWorktree(a, names(root, "wt-fix"), "PLAN", quiet);
    writeFileSync(path.join(root, "jobs", "wt-fix", "draft.txt"), "unsaved");
    writeFileSync(path.join(root, "jobs", "wt-fix", ".dev.vars"), "LOCAL=1");
    await ensureWorktree(a, names(root, "wt-fix-site"), "BUILD", quiet);
    await ensureWorktree(b, names(root, "wt-fix-admin"), "BUILD", quiet);
    const moved = names(root, "wt-fix-site").worktree;
    expect(existsSync(path.join(root, "jobs", "wt-fix"))).toBe(false);
    expect(g(moved, "rev-parse", "--abbrev-ref", "HEAD")).toBe(branch);
    expect(g(moved, "show", "HEAD:draft.txt"), "the work is committed, not discarded").toBe("unsaved");
    expect(g(moved, "ls-tree", "--name-only", "HEAD").split("\n"), "no link to this Mac, no local secret").toEqual([".gitignore", "draft.txt", "site.txt"]);
    expect(existsSync(path.join(moved, ".dev.vars")), "what is not committed moves with the folder").toBe(true);
    expect(existsSync(path.join(names(root, "wt-fix-admin").worktree, "admin.txt"))).toBe(true);
  });

  it("a folder with nothing to save is moved without a commit", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "wt-clean-"));
    const a = repo(root, "site");
    mkdirSync(path.join(a, "node_modules"));
    await ensureWorktree(a, names(root, "wt-fix"), "PLAN", quiet);
    await ensureWorktree(a, names(root, "wt-fix-site"), "PLAN", quiet);
    expect(g(names(root, "wt-fix-site").worktree, "log", "--oneline").split("\n")).toHaveLength(1);
  });

  it("a folder that was deleted is forgotten, and the branch's own commits survive", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "wt-gone-"));
    const a = repo(root, "site");
    const first = names(root, "wt-fix");
    await ensureWorktree(a, first, "PLAN", quiet);
    writeFileSync(path.join(first.worktree, "kept.txt"), "kept");
    g(first.worktree, "add", "."); g(first.worktree, "commit", "-q", "-m", "local only");
    rmSync(first.worktree, { recursive: true, force: true });
    await ensureWorktree(a, names(root, "wt-fix-site"), "BUILD", quiet);
    expect(g(names(root, "wt-fix-site").worktree, "show", "HEAD:kept.txt")).toBe("kept");
  });

  it("a branch held outside the job folder is a named stop and is not touched", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "wt-person-"));
    const a = repo(root, "site");
    g(a, "checkout", "-q", "-b", branch);
    writeFileSync(path.join(a, "mine.txt"), "a person's work");
    await expect(ensureWorktree(a, names(root, "wt-fix"), "BUILD", quiet)).rejects.toThrow(/WORKTREE_BRANCH_HELD/);
    expect(g(a, "status", "--porcelain")).toContain("mine.txt");
    expect(g(a, "log", "--oneline").split("\n")).toHaveLength(1);
  });
});
