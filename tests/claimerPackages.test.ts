import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error — a plain .mjs script with no type declarations.
import { INSTALL_RETRY_MS, bareEnvironment, npmCi, packagesReady } from "../scripts/claimer/packages.mjs";

/**
 * A NEW PACKAGE NEVER STOPS WREN AND WALKER AGAIN (#699 said packages install when the lockfile changes; nothing did).
 * How it breaks, each proven here: no network, an install that hangs or is cut off, a lockfile that moves mid-install,
 * two runners at once, and the real claimer claiming a job on packages that are not there.
 */
const REPO = path.resolve(__dirname, "..");
let root: string;
let n = 0;
let co: string;
const quiet = () => {};
const lock = (v: string, dir = co) => writeFileSync(path.join(dir, "package-lock.json"), JSON.stringify({ name: "x", version: v, lockfileVersion: 3, packages: {} }));
const have = (dir = co) => existsSync(path.join(dir, "node_modules", "pkg.txt")) ? readFileSync(path.join(dir, "node_modules", "pkg.txt"), "utf8") : null;
/** What npm ci does, without npm: the packages of the lockfile in that folder. */
const put = (dir: string) => {
  mkdirSync(path.join(dir, "node_modules"), { recursive: true });
  writeFileSync(path.join(dir, "node_modules", "pkg.txt"), JSON.parse(readFileSync(path.join(dir, "package-lock.json"), "utf8")).version);
  writeFileSync(path.join(dir, "node_modules", ".package-lock.json"), "{}");
};
const fakeNpm = () => { const calls: string[] = []; return { calls, install: (dir: string) => { calls.push(dir); put(dir); return ""; } }; };

beforeAll(() => { root = realpathSync(mkdtempSync(path.join(tmpdir(), "claimer-packages-"))); });
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  co = path.join(root, `co${n += 1}`);
  mkdirSync(co);
  writeFileSync(path.join(co, "package.json"), JSON.stringify({ name: "x", version: "1" }));
  lock("1");
});

describe("packages follow the lockfile", () => {
  it("installs once when the lockfile changes, then leaves it alone", () => {
    const npm = fakeNpm();
    const look = () => packagesReady(co, { install: npm.install, log: quiet, tries: {} });
    expect(look()).toEqual({ ok: true, stuck: null });
    expect(look()).toEqual({ ok: true, stuck: null });
    expect(npm.calls).toHaveLength(1);
    lock("2");
    expect(look()).toEqual({ ok: true, stuck: null });
    expect(look()).toEqual({ ok: true, stuck: null });
    expect(npm.calls).toHaveLength(2);
    expect(have()).toBe("2");
  });

  it("a failed install is a named stop: not ready, the packages that were there stay, and it is tried again after the wait", () => {
    put(co);
    lock("2");
    const lines: string[] = [];
    const tries = {};
    let at = 1_000_000;
    let calls = 0;
    const offline = (dir: string) => { calls += 1; mkdirSync(path.join(dir, "node_modules")); return "npm ci ended with 1: npm error network"; };
    const look = (install: (dir: string) => string) => packagesReady(co, { install, log: (l: string) => lines.push(l), now: () => at, tries });
    expect(look(offline)).toEqual({ ok: false, stuck: "packages_failed" });
    expect(lines.join("\n")).toContain("NAMED STOP [PACKAGES_NOT_INSTALLED] npm ci ended with 1: npm error network");
    expect(have(), "the old packages are untouched").toBe("1");
    expect(look(offline)).toEqual({ ok: false, stuck: "packages_failed" });
    expect(calls, "not retried on every heartbeat").toBe(1);
    at += INSTALL_RETRY_MS;
    expect(look(fakeNpm().install)).toEqual({ ok: true, stuck: null });
    expect(have()).toBe("2");
  });

  it("an npm that says it worked and installed nothing is a failure", () => {
    put(co);
    const empty = (dir: string) => { mkdirSync(path.join(dir, "node_modules")); return ""; };
    expect(packagesReady(co, { install: empty, log: quiet, tries: {} })).toEqual({ ok: false, stuck: "packages_failed" });
    expect(have(), "the packages that were there stay").toBe("1");
  });

  it("a lockfile that moves while npm runs is not ready, and the next look installs the newer one at once", () => {
    const npm = fakeNpm();
    const tries = {};
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    expect(packagesReady(co, { install: (dir: string) => { lock("2"); return npm.install(dir); }, log, tries })).toEqual({ ok: false, stuck: null });
    expect(lines.join("\n"), "no ready record for a runner that will not claim").not.toContain("installed the packages");
    expect(packagesReady(co, { install: npm.install, log, tries })).toEqual({ ok: true, stuck: null });
    expect(lines.at(-1)).toContain("installed the packages");
    expect(have()).toBe("2");
  });

  it("an unreadable lockfile is a named stop, never ready", () => {
    rmSync(path.join(co, "package-lock.json"));
    expect(packagesReady(co, { install: fakeNpm().install, log: quiet, tries: {} })).toEqual({ ok: false, stuck: "packages_failed" });
  });

  it.each(["while npm was running", "between taking the old folder away and putting the new one in"])("an install cut off %s is done again", (when) => {
    const npm = fakeNpm();
    packagesReady(co, { install: npm.install, log: quiet, tries: {} });
    lock("2");
    const left = path.join(co, ".package-install");
    mkdirSync(path.join(left, "next", "node_modules"), { recursive: true });
    if (when.startsWith("between")) {
      mkdirSync(path.join(left, "old"), { recursive: true });
      execFileSync("mv", [path.join(co, "node_modules"), path.join(left, "old", "node_modules")]);
      // Put back even when the install that follows fails: the runner is never left with no packages at all.
      expect(packagesReady(co, { install: () => "npm ci ended with 1", log: quiet, tries: {} }).ok).toBe(false);
      expect(have()).toBe("1");
    }
    expect(packagesReady(co, { install: npm.install, log: quiet, tries: {} })).toEqual({ ok: true, stuck: null });
    expect(have()).toBe("2");
  });

  it("two runners at once: one installs, the other claims nothing meanwhile; a killed one leaves no lock", async () => {
    // A real second process holding the lock inside its install, until it is killed.
    const script = `import { packagesReady } from ${JSON.stringify(path.join(REPO, "scripts/claimer/packages.mjs"))};
      packagesReady(${JSON.stringify(co)}, { install: () => { console.log("INSTALLING"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000); return ""; } });`;
    const other = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      await new Promise<void>((resolve) => other.stdout.on("data", (d) => { if (String(d).includes("INSTALLING")) resolve(); }));
      const npm = fakeNpm();
      expect(packagesReady(co, { install: npm.install, log: quiet, tries: {} })).toEqual({ ok: false, stuck: null });
      expect(npm.calls).toEqual([]);
      const gone = new Promise((resolve) => other.on("exit", resolve));
      other.kill("SIGKILL");
      await gone;
      expect(packagesReady(co, { install: npm.install, log: quiet, tries: {} })).toEqual({ ok: true, stuck: null });
    } finally { other.kill("SIGKILL"); }
  });
});

describe("npm itself", () => {
  it("installs a real package from a real lockfile, and with no network says so and keeps what was there", () => {
    const dep = path.join(root, "dep");
    mkdirSync(dep, { recursive: true });
    writeFileSync(path.join(dep, "package.json"), JSON.stringify({ name: "wpos-fixture-dep", version: "1.0.0" }));
    execFileSync("npm", ["pack", "--pack-destination", root], { cwd: dep, stdio: "ignore" });
    const withDep = (spec: string) => writeFileSync(path.join(co, "package.json"), JSON.stringify({ name: "x", version: "1", dependencies: { "wpos-fixture-dep": spec } }));
    withDep(`file:${path.join(root, "wpos-fixture-dep-1.0.0.tgz")}`);
    rmSync(path.join(co, "package-lock.json"));
    execFileSync("npm", ["install", "--package-lock-only", "--no-audit", "--no-fund"], { cwd: co, stdio: "ignore" });
    expect(packagesReady(co, { log: quiet, tries: {} })).toEqual({ ok: true, stuck: null });
    const installed = path.join(co, "node_modules", "wpos-fixture-dep", "package.json");
    expect(existsSync(installed)).toBe(true);

    writeFileSync(path.join(co, ".npmrc"), "registry=http://127.0.0.1:1/\nfetch-retries=0\n");
    withDep("2.0.0");
    const url = "http://127.0.0.1:1/wpos-fixture-dep-2.0.0.tgz";
    writeFileSync(path.join(co, "package-lock.json"), JSON.stringify({ name: "x", version: "1", lockfileVersion: 3, requires: true, packages: {
      "": { name: "x", version: "1", dependencies: { "wpos-fixture-dep": "2.0.0" } }, "node_modules/wpos-fixture-dep": { version: "2.0.0", resolved: url, integrity: `sha512-${"A".repeat(86)}==` } } }));
    const lines: string[] = [];
    expect(packagesReady(co, { log: (l: string) => lines.push(l), tries: {} })).toEqual({ ok: false, stuck: "packages_failed" });
    expect(lines.join("\n")).toMatch(/PACKAGES_NOT_INSTALLED\] npm ci ended with 1: npm error/);
    expect(JSON.parse(readFileSync(installed, "utf8")).version, "the old package still works").toBe("1.0.0");
  }, 60_000);

  it("an install that hangs is stopped at its limit, with whatever it started still holding its output", () => {
    const started = Date.now();
    expect(npmCi(co, 500, ["/bin/sh", "-c", "sleep 20 & sleep 20"])).toMatch(/still running after .* was stopped/);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("npm never sees the vault the runner holds", () => {
    expect(bareEnvironment({ PATH: "/bin", HOME: "/h", WP_OS_MAC_ACCESS_CLIENT_SECRET: "s", ANTHROPIC_API_KEY: "k", NODE_ENV: "production" })).toEqual({ PATH: "/bin", HOME: "/h" });
    process.env.WPOS_FIXTURE_SECRET = "must-not-leak";
    try {
      npmCi(co, 5_000, ["/bin/sh", "-c", "env > seen.txt"]);
      expect(readFileSync(path.join(co, "seen.txt"), "utf8")).not.toContain("WPOS_FIXTURE_SECRET");
    } finally { delete process.env.WPOS_FIXTURE_SECRET; }
  });
});

describe("the real claimer, one cycle", () => {
  let server: Server;
  let base: string;
  let hits: { url: string; body: { agent_version?: string; lane?: string; run_id?: string } }[] = [];
  let claim: object | undefined;
  let landing: object | undefined;
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => { body += d; });
      req.on("end", () => {
        const said = JSON.parse(body || "{}");
        hits.push({ url: req.url ?? "", body: said });
        const beside = said.lane === "mac-land" ? landing : undefined;
        if (beside) landing = undefined; // a queued run is handed out once
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(req.url?.endsWith("/claim") ? { run: said.lane === "mac-land" ? beside : claim } : {}));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const at = server.address();
    base = `http://127.0.0.1:${typeof at === "object" && at ? at.port : 0}`;
  });
  afterAll(() => server.close());

  /** The claimer's own files in a checkout of their own, with stand-ins for the tools of a Mac. */
  async function cycle(npmBody: string, run?: object) {
    hits = [];
    claim = run;
    for (const dir of ["scripts/claimer", "scripts/lib", "scripts/chiefs", "src/shared/ai"]) cpSync(path.join(REPO, dir), path.join(co, dir), { recursive: true });
    const home = path.join(co, "home");
    const bin = path.join(home, "bin");
    mkdirSync(bin, { recursive: true });
    const tool = (name: string, body: string) => { writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
    for (const name of ["claude", "codex", "gh", "caffeinate", "land", "mac-window", "ioreg", "pmset"]) tool(name, "exit 0");
    tool("npm", npmBody);
    const child = spawn(process.execPath, [path.join(co, "scripts/claimer/local-job-claimer.mjs"), "--once"], {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, WP_OS_BASE_URL: base, WP_OS_JOBS_DEVICE_ID: "fixture-claimer", WP_OS_MAC_ACCESS_CLIENT_ID: "x", WP_OS_MAC_ACCESS_CLIENT_SECRET: "y" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    await new Promise((resolve) => child.on("exit", resolve));
    const kept = readFileSync(path.join(home, "Library/Logs/west-peek-os-packages.log"), "utf8");
    return { out, kept, urls: hits.map((h) => h.url), said: hits.find((h) => h.url.endsWith("/heartbeat"))?.body.agent_version };
  }

  it("installs the packages first, then claims", async () => {
    const { out, kept, urls, said } = await cycle("mkdir -p node_modules && echo {} > node_modules/.package-lock.json");
    expect(urls, out).toContain("/api/subscription-seats/claim");
    expect(said).toBe("jobs-1");
    expect(kept).toMatch(/^\S+Z installed the packages of package-lock\.json [0-9a-f]{10} in \d+s\n$/);
  }, 30_000);

  it("claims nothing when the install fails, and its heartbeat says so to the health board", async () => {
    const { out, kept, urls, said } = await cycle("echo 'npm error network down' >&2; exit 1");
    expect(out).toContain("NAMED STOP [PACKAGES_NOT_INSTALLED] npm ci ended with 1: npm error network down");
    expect(kept).toContain("PACKAGES_NOT_INSTALLED");
    expect(urls).toContain("/api/subscription-seats/heartbeat");
    expect(urls).not.toContain("/api/subscription-seats/claim");
    expect(said).toBe("jobs-1 code-stuck:packages_failed");
  }, 30_000);

  it("the chief claimer reports an execution category without the thrown message", async () => {
    const dir = path.join(co, "scripts/duties");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "partner-session.mjs"), 'export function run() { throw new Error("fixture private detail"); }');
    const { out } = await cycle("mkdir -p node_modules && echo {} > node_modules/.package-lock.json", {
      id: "fixture-run", run_kind: "LOCAL_JOB", purpose: "Fixture",
      job: { card_kind: "PARTNER_SESSION", phase: "SESSION", model: "opus", max_seconds: 30 },
    });
    expect(hits.find((h) => h.url.endsWith("/report"))?.body, out).toEqual({
      device_id: "fixture-claimer", run_id: "fixture-run", error: "CHIEF_RUNNER_EXECUTION",
    });
  }, 30_000);

  // The session waits for its pull request to merge; only the queued LAND merges it (31 Dec 2026: neither ever moved).
  it("a session waiting on a pull request does not hold back the LAND that merges it", async () => {
    const dir = path.join(co, "scripts/duties");
    const merged = JSON.stringify(path.join(co, "pr-7-merged"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "partner-session.mjs"), `import { existsSync } from "node:fs";
export async function run(job, ctx) {
  while (!existsSync(${merged}) && !ctx.signal.aborted) await new Promise((r) => setTimeout(r, 50));
  return { phase: "SESSION", status: existsSync(${merged}) ? "ok" : "failed" };
}`);
    writeFileSync(path.join(dir, "web-property-change.mjs"), `import { writeFileSync } from "node:fs";
export function run() { writeFileSync(${merged}, ""); return { phase: "LAND", status: "ok" }; }`);
    landing = { id: "fixture-land", run_kind: "LOCAL_JOB", purpose: "Fixture", job: { card_kind: "WEB_PROPERTY_CHANGE", phase: "LAND", model: "opus", max_seconds: 10 } };
    const { out } = await cycle("mkdir -p node_modules && echo {} > node_modules/.package-lock.json", {
      id: "fixture-session", run_kind: "LOCAL_JOB", purpose: "Fixture", job: { card_kind: "PARTNER_SESSION", phase: "SESSION", model: "opus", max_seconds: 8 },
    });
    const reports = hits.filter((h) => h.url.endsWith("/report")).map((h) => h.body);
    expect(reports, out).toHaveLength(2);
    expect(reports, out).toContainEqual({ device_id: "fixture-claimer", run_id: "fixture-land", output_text: JSON.stringify({ phase: "LAND", status: "ok" }) });
    expect(reports, out).toContainEqual({ device_id: "fixture-claimer", run_id: "fixture-session", output_text: JSON.stringify({ phase: "SESSION", status: "ok" }) });
  }, 30_000);

  // A publish a partner approved does not wait out a whole build either (1 Jan 2027).
  it("a build does not hold back a queued LAND", async () => {
    const dir = path.join(co, "scripts/duties");
    const landed = JSON.stringify(path.join(co, "pr-8-landed"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "web-property-change.mjs"), `import { existsSync, writeFileSync } from "node:fs";
export async function run(job, ctx) {
  if (job.phase === "LAND") { writeFileSync(${landed}, ""); return { phase: "LAND", status: "ok" }; }
  while (!existsSync(${landed}) && !ctx.signal.aborted) await new Promise((r) => setTimeout(r, 50));
  return { phase: "BUILD", status: existsSync(${landed}) ? "ok" : "failed" };
}`);
    landing = { id: "fixture-land-2", run_kind: "LOCAL_JOB", purpose: "Fixture", job: { card_kind: "WEB_PROPERTY_CHANGE", phase: "LAND", model: "opus", max_seconds: 10 } };
    const { out } = await cycle("mkdir -p node_modules && echo {} > node_modules/.package-lock.json", {
      id: "fixture-build", run_kind: "LOCAL_JOB", purpose: "Fixture", job: { card_kind: "WEB_PROPERTY_CHANGE", phase: "BUILD", model: "opus", max_seconds: 8 },
    });
    const reports = hits.filter((h) => h.url.endsWith("/report")).map((h) => h.body);
    expect(reports, out).toContainEqual({ device_id: "fixture-claimer", run_id: "fixture-land-2", output_text: JSON.stringify({ phase: "LAND", status: "ok" }) });
    expect(reports, out).toContainEqual({ device_id: "fixture-claimer", run_id: "fixture-build", output_text: JSON.stringify({ phase: "BUILD", status: "ok" }) });
  }, 30_000);

  it("a landing never takes a second landing beside it", async () => {
    const dir = path.join(co, "scripts/duties");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "web-property-change.mjs"), 'export function run() { return { phase: "LAND", status: "ok" }; }');
    const { out } = await cycle("mkdir -p node_modules && echo {} > node_modules/.package-lock.json", {
      id: "fixture-first-land", run_kind: "LOCAL_JOB", purpose: "Fixture", job: { card_kind: "WEB_PROPERTY_CHANGE", phase: "LAND", model: "opus", max_seconds: 10 },
    });
    expect(hits.filter((h) => h.url.endsWith("/claim")).map((h) => h.body.lane), out).toEqual(["mac"]);
  }, 30_000);
});
