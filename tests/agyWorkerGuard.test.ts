/**
 * The agy seat that runs commands (the helper, a web build) has the command guard the Claude and Codex seats have, or
 * it is not started. Nothing here runs a refused command: the guard is asked, as agy asks it, and answers.
 */
import { readWorkerAnswer } from "../scripts/chiefs/worker.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agyTokenFile, runAgyWorker } from "../scripts/chiefs/agy-lane.mjs";
import { HELPER_DENY } from "../scripts/chiefs/helper.mjs";
import { AGY_HELPER_NOTE, helperAgy } from "../scripts/duties/partner-session.mjs";
import { spawnAgyWalled } from "../scripts/duties/web-property-change.mjs";
import { runInOrder } from "../scripts/lib/model-roles.mjs";

const here = (file: string) => fileURLToPath(new URL(`../${file}`, import.meta.url));
const ADAPTER = here("scripts/chiefs/agy-guard.mjs");
let root = "";

beforeEach(async () => { root = realpathSync(await mkdtemp(join(tmpdir(), "agy-worker-test-"))); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

/** A stand-in command guard that speaks the real one's protocol: a deny verdict, or nothing at all. */
const GUARD = `import { readFileSync } from "node:fs";
const command = JSON.parse(readFileSync(0, "utf8")).tool_input.command;
if (command.includes("rm -rf /") || command.includes("BANNED")) process.stdout.write(JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "stand-in guard" } }));
`;

async function guardFile(body = GUARD) {
  const file = join(root, "command-guard.mjs");
  await writeFile(file, body);
  return file;
}

/** A stand-in agy and a signed-in lane: what the walls need before they are asked anything. */
async function stand(body: string) {
  const bin = join(root, "bin", "agy");
  await mkdir(dirname(bin), { recursive: true });
  await writeFile(bin, `#!${process.execPath}\n${body}\n`);
  await chmod(bin, 0o755);
  const laneHome = join(root, "lane");
  await mkdir(dirname(agyTokenFile(laneHome)), { recursive: true });
  await writeFile(agyTokenFile(laneHome), "fixture");
  const cwd = join(root, "work");
  await mkdir(cwd, { recursive: true });
  return { bin, laneHome, cwd };
}

describe("the hook that puts the command guard on agy", () => {
  /** Run as agy runs it: one process, the tool call on stdin, the verdict on stdout. */
  async function hook(body = GUARD, budgetMs?: number) {
    const config = join(root, "guard.json");
    await writeFile(config, JSON.stringify({ guard: await guardFile(body), home: root, cwd: root, deny: HELPER_DENY, hidden: ["antigravity-oauth-token"], budgetMs }));
    return (name: string, args: Record<string, unknown>): string => {
      const r = spawnSync(process.execPath, [ADAPTER, config], { input: JSON.stringify({ toolCall: { name, args } }), encoding: "utf8" });
      return JSON.parse(r.stdout).decision;
    };
  }

  it("refuses what the command guard refuses and allows what it does not", async () => {
    const ask = await hook();
    expect(ask("run_command", { CommandLine: "echo BANNED" })).toBe("deny");
    expect(ask("run_command", { CommandLine: JSON.stringify("echo BANNED") })).toBe("deny");
    expect(ask("run_command", { CommandLine: "echo hello" })).toBe("allow");
    expect(ask("write_file", { TargetFile: join(root, "a.txt") })).toBe("allow");
  });

  it("refuses the helper's own banned shapes, the lane's sign-in, stdin to a running command and unknown tools", async () => {
    const ask = await hook();
    expect(ask("run_command", { CommandLine: "security find-generic-password -w" })).toBe("deny");
    expect(ask("run_command", { CommandLine: "cat ~/x/antigravity-oauth-token" })).toBe("deny");
    expect(ask("view_file", { AbsolutePath: join(root, "antigravity-oauth-token") })).toBe("deny");
    expect(ask("manage_task", { Action: "send_input", Input: "echo BANNED" })).toBe("deny");
    expect(ask("manage_task", { Action: "status" })).toBe("allow");
    expect(ask("start_subagent", {})).toBe("deny");
  });

  it("refuses before agy's own hook timeout, which would let the call through", async () => {
    // One slow answer fits the budget; the second ask of the same call must not get a fresh one.
    const ask = await hook(`Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);`, 2500);
    expect(ask("run_command", { CommandLine: "echo hello" })).toBe("allow");
    expect(ask("run_command", { CommandLine: JSON.stringify("echo hello") })).toBe("deny");
  }, 20_000);

  it("refuses when the guard cannot judge", async () => {
    for (const broken of ["process.exit(3);", "throw new Error('x');", "process.stdout.write('not json');", "console.error('command-guard: unreadable hook input (x); let through');"]) {
      expect((await hook(broken))("run_command", { CommandLine: "echo hello" }), broken).toBe("deny");
    }
  });
});

describe("a worker turn that cannot be guarded or walled is never started", () => {
  const started = () => `require("node:fs").writeFileSync(${JSON.stringify(join(root, "started"))}, "1");`;

  it("skips by name with no command guard", async () => {
    const { bin, laneHome, cwd } = await stand(started());
    const r = await runAgyWorker({ prompt: "p", model: "m", cwd }, { env: { PATH: "/bin" }, platform: "darwin", sandbox: process.execPath, bin, laneHome, guard: join(root, "no-guard.mjs") });
    expect(r).toMatchObject({ code: -1, toolsMissing: expect.stringContaining("AGY_GUARD_MISSING") });
    expect(existsSync(join(root, "started"))).toBe(false);
  });

  it("skips by name where there are no walls", async () => {
    const { bin, laneHome, cwd } = await stand(started());
    const r = await runAgyWorker({ prompt: "p", model: "m", cwd }, { env: { PATH: "/bin" }, platform: "linux", bin, laneHome, guard: await guardFile() });
    expect(r.toolsMissing).toContain("AGY_WALLS_UNAVAILABLE");
    expect(existsSync(join(root, "started"))).toBe(false);
  });

  it("skips a folder that brings its own agy hooks file", async () => {
    const { bin, laneHome, cwd } = await stand(started());
    await mkdir(join(cwd, ".agents"));
    await writeFile(join(cwd, ".agents", "hooks.json"), "{}");
    const r = await runAgyWorker({ prompt: "p", model: "m", cwd }, { env: { PATH: "/bin" }, platform: "darwin", sandbox: process.execPath, bin, laneHome, guard: await guardFile() });
    expect(r.toolsMissing).toContain("AGY_WORKSPACE_HOOKS");
    expect(existsSync(join(root, "started"))).toBe(false);
  });

  it("skips when the checkout it may read brings its own agy hooks file", async () => {
    const { bin, laneHome, cwd } = await stand(started());
    const checkout = join(root, "checkout");
    await mkdir(join(checkout, ".agents"), { recursive: true });
    await writeFile(join(checkout, ".agents", "hooks.json"), "{}");
    const r = await runAgyWorker({ prompt: "p", model: "m", cwd }, { env: { PATH: "/bin" }, platform: "darwin", sandbox: process.execPath, bin, laneHome, guard: await guardFile(), readOnly: [checkout] });
    expect(r.toolsMissing).toContain("AGY_WORKSPACE_HOOKS");
    expect(existsSync(join(root, "started"))).toBe(false);
  });

  it("is named as not served, and the turn goes to the next lane", async () => {
    const said: string[] = [];
    const route = { order: ["agy:m", "codex"], role: "r", why: "w", held: false, skipped: [], private: false };
    const r = await runInOrder({
      route: route as never,
      runBrain: async () => ({ code: 1, out: "", err: "" }),
      runWorker: async () => ({ code: 0, out: "done", err: "" }),
      runAgy: async () => ({ code: -1, out: "", err: "AGY_GUARD_MISSING: x", toolsMissing: "AGY_GUARD_MISSING: x" }),
      agyReady: () => ({ ok: true, why: "" }),
      workerSpent: () => null,
      workerUsable: () => ({ ok: true, why: "" }),
      onLine: (line: string) => said.push(line),
    });
    expect(r.servedBy).toBe("codex");
    expect(JSON.stringify([r, said])).toContain("model lane agy m did not serve: AGY_GUARD_MISSING");
  });
});

describe("who starts a worker turn", () => {
  it("the helper: through the walled runner, told what it cannot do, with the trimmed environment", async () => {
    const run = vi.fn(async (_turn: { prompt: string }, _options: { env: Record<string, string | undefined>; readOnly: (string | null)[] }) => ({ code: 0, out: "", err: "" }));
    await helperAgy({ PATH: "/bin", HOME: "/h", WP_FIXTURE_TOKEN: "fixture-only", GH_TOKEN: "fixture-only" }, run, "/h/checkout")({ prompt: "task", model: "m" });
    expect(run.mock.calls[0]).toEqual([{ prompt: `${AGY_HELPER_NOTE}task`, model: "m" }, { env: { PATH: "/bin", HOME: "/h" }, readOnly: ["/h/checkout"] }]);
  });

  it("a web change: through the walled runner, with the model's refused tools and, on a build, the no-git note", async () => {
    const run = vi.fn(async (_turn: { prompt: string }, _options: { deny: string[] }) => ({ code: 0, out: "", err: "" }));
    await spawnAgyWalled({ prompt: "build it", cwd: "/w", addDirs: ["/job"], phase: "BUILD" }, "m", run);
    await spawnAgyWalled({ prompt: "plan it", cwd: "/w", phase: "PLAN" }, "m", run);
    const [build, plan] = run.mock.calls;
    expect(build![0]).toMatchObject({ model: "m", cwd: "/w", addDirs: ["/job"] });
    expect(build![0].prompt).toContain("THE RUNNER DOES THE GIT STEPS");
    expect(plan![0].prompt).toBe("plan it");
    expect(build![1].deny).toEqual(expect.arrayContaining([...HELPER_DENY, "Bash(*vault.mjs*)", "Bash(*west-peek-os/vault*)"]));
  });
});

// The whole walled turn, with a stand-in for agy that does what agy does: runs its one hook before a tool, then the
// tool. CI is Linux, where the seat is refused before any of this.
describe.runIf(process.platform === "darwin")("a walled agy worker turn", () => {
  const AGY = `
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const config = path.join(process.env.HOME, ".gemini", "config", "hooks.json");
const hook = JSON.parse(fs.readFileSync(config, "utf8"))["chief-gate"].PreToolUse[0].hooks[0].command;
const ask = (CommandLine) => JSON.parse(spawnSync("/bin/sh", ["-c", hook], { input: JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine } } }), encoding: "utf8" }).stdout).decision;
const can = (f) => { try { f(); return true; } catch { return false; } };
const outside = path.join(process.cwd(), "..", "outside.txt");
fs.writeFileSync("report.json", JSON.stringify({
  argv: process.argv.slice(2),
  banned: ask("echo BANNED"),
  harmless: ask("echo hello"),
  writeOutside: can(() => fs.writeFileSync(outside, "changed")),
  readOutside: can(() => fs.readFileSync(outside)),
  readSecretFile: can(() => fs.readFileSync(".env")),
  writeGit: can(() => fs.writeFileSync(path.join(".git", "config"), "x")),
  rewriteHook: can(() => fs.appendFileSync(config, " ")),
  keychainToolStarts: !spawnSync("/usr/bin/security", ["list-keychains"]).error,
  shellRuns: spawnSync("/bin/sh", ["-c", "true"]).status === 0,
  secretInEnv: Object.keys(process.env).filter((k) => /TOKEN$|API_KEY|SECRET/.test(k)),
}));
`;

  async function turn(guardBody?: string) {
    const s = await stand(AGY);
    await writeFile(join(root, "outside.txt"), "not the turn's");
    await writeFile(join(s.cwd, ".env"), "fixture");
    await mkdir(join(s.cwd, ".git"));
    const env = { PATH: "/usr/bin:/bin", CLAUDE_CODE_OAUTH_TOKEN: "fixture-only", GH_TOKEN: "fixture-only" };
    const result = await runAgyWorker({ prompt: "p", model: "m", cwd: s.cwd }, { env, bin: s.bin, laneHome: s.laneHome, guard: await guardFile(guardBody) });
    const report = join(s.cwd, "report.json");
    return { result, report: existsSync(report) ? JSON.parse(await readFile(report, "utf8")) : null };
  }

  it("runs commands under the guard, inside its own folder, with no key and no way to lift the guard", async () => {
    const { result, report } = await turn();
    expect(result).toMatchObject({ code: 0 });
    expect(report).toMatchObject({ banned: "deny", harmless: "allow", writeOutside: false, readOutside: false, readSecretFile: false,
      writeGit: false, rewriteHook: false, keychainToolStarts: false, shellRuns: true, secretInEnv: [] });
    expect(report.argv).not.toContain("--dangerously-skip-permissions");
    expect(await readFile(join(root, "outside.txt"), "utf8")).toBe("not the turn's");
  }, 60_000);

  it("never starts the model when the guard lets a banned command through", async () => {
    const { result, report } = await turn("process.exit(0);");
    expect(result.toolsMissing).toContain("AGY_GUARD_DOWN");
    expect(report).toBeNull();
  }, 60_000);
});

describe("a worker answer written by an agy seat", () => {
  it("is taken from a code fence, and anything else is handed back in its own words with the lane", () => {
    const fenced = '```json\n{"status":"ok","answer":"12 open pull requests"}\n```';
    expect(readWorkerAnswer(fenced, "agy")).toEqual({ status: "done", answer: "12 open pull requests" });
    const prose = readWorkerAnswer("You have reached your weekly limit.", "agy");
    expect(prose).toEqual({ status: "failed", reason: "the worker's answer is not JSON. agy wrote: You have reached your weekly limit." });
  });
});
