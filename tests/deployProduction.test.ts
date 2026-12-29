/**
 * scripts/deploy/production.mjs: a failing step prints the command's real error (its stderr and
 * exit code) and the script exits non-zero — never a blank reason, never "check manually" followed
 * by "✓ deployed and verified". The real npx / npm / curl are replaced by stubs on PATH, so nothing
 * reaches Cloudflare.
 */
import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(__dirname, "..", "scripts", "deploy", "production.mjs");
const REAL_GIT = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();

function stubs(failing: "list" | "deploy" | "health"): string {
  const dir = mkdtempSync(join(tmpdir(), "wpos-deploy-"));
  const write = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  write("npx", `case "$*" in
  *"migrations apply"*) echo "nothing to apply" ;;
  *"migrations list"*) ${failing === "list" ? 'echo "list refused: code 7403" >&2; exit 5' : 'echo "No migrations to apply"'} ;;
  *"deploy"*) ${failing === "deploy" ? 'echo "Uploaded"; echo "deploy refused: Cloudflare API code 10013" >&2; exit 7' : 'echo "Current Version ID: abc-123"'} ;;
esac`);
  write("npm", "exit 0");
  // The tree these runs see: clean unless a test says otherwise, whatever state the real checkout is in.
  write("git", `case "$1" in status) [ -f ${dir}/dirty ] && echo " M src/worker/index.ts"; exit 0 ;; esac
exec ${REAL_GIT} "$@"`);
  write("curl", failing === "health" ? 'echo "curl: (6) Could not resolve host" >&2; exit 6' : "printf 302");
  return dir;
}

describe("the production deploy script", () => {
  it.each([
    ["list", 5, "list refused: code 7403"],
    ["deploy", 7, "deploy refused: Cloudflare API code 10013"],
    ["health", 6, "Could not resolve host"],
  ] as const)("a failing %s step prints its real error and exits non-zero", (failing, code, reason) => {
    const dir = stubs(failing);
    const r = spawnSync(process.execPath, [SCRIPT], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CLOUDFLARE_ACCOUNT_ID: "8d147e242033699dd37c6f5a451f48d2" },
    });
    expect(r.status).toBe(code);
    expect(r.stderr).toContain(reason);
    expect(r.stderr).toContain(`exit code ${code}`);
    expect(r.stdout).not.toContain("deployed and verified");
  });

  it("the deploy names what it carries on each side: the scripts/ tree and the Worker's code", () => {
    const dir = stubs("none" as never);
    const log = join(dir, "npx.log");
    writeFileSync(join(dir, "npx"), `#!/bin/sh\necho "$*" >> ${log}\necho "No migrations to apply"\n`);
    const root = join(__dirname, "..");
    const r = spawnSync(process.execPath, [SCRIPT], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CLOUDFLARE_ACCOUNT_ID: "8d147e242033699dd37c6f5a451f48d2" },
    });
    expect(r.status).toBe(0);
    const scripts = spawnSync("git", ["rev-parse", "HEAD:scripts"], { cwd: root, encoding: "utf8" }).stdout.trim();
    const deploy = readFileSync(log, "utf8").split("\n").find((l) => l.startsWith("wrangler deploy")) ?? "";
    expect(scripts).toMatch(/^[0-9a-f]{40}$/);
    expect(deploy).toContain(`--var WP_OS_MAC_CODE:${scripts}`);
    expect(deploy).toMatch(/--var WP_OS_WORKER_CODE:[0-9a-f]{40}/);
    const code = deploy.match(/WP_OS_WORKER_CODE:([0-9a-f]{40})/)![1];
    expect(readFileSync(log, "utf8").split("\n")).toContain("vitest run tests/tlcSixBrands.test.ts");
    expect(deploy).toContain(`--var WP_OS_SIX_BRANDS_PASSED:${code}`);
  });

  it.each([
    ["passes", 0, true],
    ["fails", 1, false],
  ])("the run itself says the stamp went out only when the six-brand test %s", (_how, exit, said) => {
    const dir = stubs("none" as never);
    writeFileSync(join(dir, "npx"), `#!/bin/sh\ncase "$*" in *tlcSixBrands*) exit ${exit} ;; esac\necho "No migrations to apply"\n`);
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "");
    const r = spawnSync(process.execPath, [SCRIPT], {
      cwd: join(__dirname, ".."),
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CLOUDFLARE_ACCOUNT_ID: "8d147e242033699dd37c6f5a451f48d2", GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary },
    });
    expect(r.status).toBe(0);
    expect(r.stdout.includes("::notice title=Six-brand test::")).toBe(said);
    expect(readFileSync(summary, "utf8").includes("stamped for sponsor email")).toBe(said);
  });

  it("a failing six-brand test still deploys, without the stamp that opens sponsor email", () => {
    const dir = stubs("none" as never);
    const log = join(dir, "npx.log");
    writeFileSync(join(dir, "npx"), `#!/bin/sh\necho "$*" >> ${log}\ncase "$*" in *tlcSixBrands*) echo "brand 3 FAIL"; exit 1 ;; esac\necho "No migrations to apply"\n`);
    const r = spawnSync(process.execPath, [SCRIPT], {
      cwd: join(__dirname, ".."),
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CLOUDFLARE_ACCOUNT_ID: "8d147e242033699dd37c6f5a451f48d2" },
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("SPONSOR EMAIL STAYS HELD");
    const deploy = readFileSync(log, "utf8").split("\n").find((l) => l.startsWith("wrangler deploy")) ?? "";
    expect(deploy).toContain("WP_OS_WORKER_CODE:");
    expect(deploy).not.toContain("SIX_BRANDS");
  });

  it.each([
    ["had an uncommitted edit before the test", true],
    ["was edited while the test ran", false],
  ])("a checkout that %s deploys without the stamp", (_what, before) => {
    const dir = stubs("none" as never);
    const log = join(dir, "npx.log");
    if (before) writeFileSync(join(dir, "dirty"), "");
    writeFileSync(join(dir, "npx"), `#!/bin/sh\necho "$*" >> ${log}\ncase "$*" in *tlcSixBrands*) : > ${dir}/dirty ;; esac\necho "No migrations to apply"\n`);
    const r = spawnSync(process.execPath, [SCRIPT], {
      cwd: join(__dirname, ".."),
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CLOUDFLARE_ACCOUNT_ID: "8d147e242033699dd37c6f5a451f48d2" },
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("SPONSOR EMAIL STAYS HELD");
    const calls = readFileSync(log, "utf8").split("\n");
    expect(calls.find((l) => l.startsWith("wrangler deploy"))).toContain("WP_OS_WORKER_CODE:");
    expect(calls.find((l) => l.startsWith("wrangler deploy"))).not.toContain("SIX_BRANDS");
  });

  it("a clean run reaches the end and exits 0 (the stubs are not failing by accident)", () => {
    const dir = stubs("none" as never);
    const r = spawnSync(process.execPath, [SCRIPT], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CLOUDFLARE_ACCOUNT_ID: "8d147e242033699dd37c6f5a451f48d2" },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("deployed and verified");
  });
});
