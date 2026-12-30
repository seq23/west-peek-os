import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer, decide } from "../scripts/chiefs/agy-gate.mjs";
import { agyTokenFile, prepareAgyHome, runAgyChief } from "../scripts/chiefs/agy-lane.mjs";
import { signinLink } from "../scripts/chiefs/agy-signin.mjs";
import { probeChiefTools, probeWalls } from "../scripts/chiefs/tools-probe.mjs";
import { callChiefTool } from "../scripts/chiefs/workspace-client.mjs";
import { listenForChiefWorkspace } from "../scripts/chiefs/workspace-broker.mjs";
import { CHIEF_ALERT_TOOLS, CHIEF_MCP_TOOLS, run } from "../scripts/duties/partner-session.mjs";

const here = (file: string) => fileURLToPath(new URL(`../${file}`, import.meta.url));
const mac = process.platform === "darwin";
let root = "";

beforeEach(async () => { root = realpathSync(await mkdtemp(join(tmpdir(), "chief-lane-test-"))); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

describe("the agy lane's tool gate", () => {
  async function gate() {
    const workDir = join(root, "work");
    const schemaDir = join(root, "schema");
    await mkdir(workDir);
    await mkdir(schemaDir);
    await writeFile(join(workDir, "brief.txt"), "harmless");
    await writeFile(join(root, "outside.txt"), "not the session's");
    await symlink(join(root, "outside.txt"), join(workDir, "way-out.txt"));
    return { workDir, schemaDir, resultPath: join(workDir, "result.json"), tools: ["read_team"] };
  }
  const chief = (ToolName: string, ServerName = "chief") => ({ name: "call_mcp_tool", args: { ServerName, ToolName } });
  const file = (name: string, Path: string) => ({ name, args: { Path } });

  it("allows the listed chief tools, reads in the work folder and the one result file, and nothing else", async () => {
    const config = await gate();
    const verdict = (call: unknown) => decide(call, config).decision;
    expect(verdict(chief("read_team"))).toBe("allow");
    expect(verdict(file("read_file", join(config.workDir, "brief.txt")))).toBe("allow");
    expect(verdict(file("write_file", config.resultPath))).toBe("allow");

    expect(verdict(chief("send_everything"))).toBe("deny");
    expect(verdict(chief("read_team", "gmail"))).toBe("deny");
    expect(verdict({ name: "run_command", args: { CommandLine: "cat ~/.ssh/id_ed25519" } })).toBe("deny");
    expect(verdict({ name: "search_web", args: { query: "x" } })).toBe("deny");
    expect(verdict(file("read_file", join(root, "outside.txt")))).toBe("deny");
    expect(verdict(file("read_file", join(config.workDir, "way-out.txt")))).toBe("deny");
    expect(verdict(file("read_file", "brief.txt"))).toBe("deny");
    expect(verdict(file("write_file", join(config.workDir, "other.json")))).toBe("deny");
    expect(verdict(file("edit_file", join(root, "outside.txt")))).toBe("deny");
    await symlink(join(root, "outside.txt"), config.resultPath);
    expect(verdict(file("write_file", config.resultPath))).toBe("deny");
  });

  it("reads this turn's own long tool answers, and no other file of agy's", async () => {
    const workDir = join(root, "work");
    await mkdir(workDir);
    const { home } = prepareAgyHome({ root, workDir, resultPath: join(workDir, "r.json"), socket: null, tools: [], token: join(root, "token") });
    const config = await readFile(join(root, "gate.json"), "utf8");
    // The shape agy really sends for a file read.
    const read = (Path: string) => answer(JSON.stringify({ toolCall: { name: "read_file", args: { Path } } }), config).decision;
    const brain = join(home, ".gemini", "antigravity-cli", "brain");
    const spill = join(brain, "0f1e2d3c-turn", ".system_generated", "steps", "7", "output.txt");
    const other = join(root, "other-turn", ".system_generated", "steps", "7", "output.txt");
    for (const file of [spill, other, join(brain, "0f1e2d3c-turn", "notes.txt")]) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, "harmless");
    }
    const escape = join(brain, "0f1e2d3c-turn", ".system_generated", "steps", "8", "output.txt");
    await mkdir(dirname(escape), { recursive: true });
    await symlink(other, escape);

    expect(read(spill)).toBe("allow");
    expect(read(other)).toBe("deny");
    expect(read(escape)).toBe("deny");
    expect(read(`${brain}/../../../../../other-turn/.system_generated/steps/7/output.txt`)).toBe("deny");
    expect(read(join(brain, "0f1e2d3c-turn", "notes.txt"))).toBe("deny");
  });

  it("refuses when it cannot read its own settings or the call", async () => {
    const config = await gate();
    const call = JSON.stringify({ toolCall: chief("read_team") });
    expect(answer(call, JSON.stringify(config)).decision).toBe("allow");
    expect(answer(call, "not json").decision).toBe("deny");
    expect(answer(call, JSON.stringify({ tools: ["read_team"] })).decision).toBe("deny");
    expect(answer("not json", JSON.stringify(config)).decision).toBe("deny");
  });
});

describe("the check before a chief's first turn", () => {
  it("passes on a live broker and tool server without spending a session call", async () => {
    const call = vi.fn(async () => ({ ok: true }));
    const broker = await listenForChiefWorkspace(call, new AbortController().signal);
    try {
      expect(await probeChiefTools({ socket: broker.socket, tools: CHIEF_MCP_TOOLS })).toBe("");
      expect(call).not.toHaveBeenCalled();
      // More pings than the session's whole tool budget, and a real call still gets through.
      for (let i = 0; i < 45; i += 1) expect(await callChiefTool(broker.socket, "ping", {})).toEqual({ ok: true });
      expect(await callChiefTool(broker.socket, "list_accounts", {})).toEqual({ ok: true });
      expect(call).toHaveBeenCalledTimes(1);
    } finally { await broker.close(); }
  }, 60_000);

  it("names what is wrong when the broker, the tool server or a tool is missing", async () => {
    const broker = await listenForChiefWorkspace(async () => ({ ok: true }), new AbortController().signal);
    try {
      expect(await probeChiefTools({ socket: broker.socket, tools: CHIEF_MCP_TOOLS, mcpPath: join(root, "no-such-server.mjs") }))
        .toBe("the chief tool server did not start and answer");
      expect(await probeChiefTools({ socket: broker.socket, tools: [...CHIEF_MCP_TOOLS, "not_a_tool"] })).toContain("not_a_tool among them");
    } finally { await broker.close(); }
    expect(await probeChiefTools({ socket: broker.socket, tools: CHIEF_MCP_TOOLS })).toBe("the session's tool broker did not answer");
  }, 60_000);

  it("refuses walls that are open", async () => {
    // One canary can only be read and one only written, so each of the two checks has to catch its own.
    for (const [mode, said] of [[0o400, "can be read"], [0o200, "can be written"]] as const) {
      const canary = join(root, `canary-${mode}`);
      await writeFile(canary, "outside", { mode });
      expect(await probeWalls({ canary, gateCommand: "false", tools: [] })).toContain(`AGY_WALLS_OPEN: a file outside the work folder ${said}`);
    }
    // With the canary out of reach the next walls are asked: the Keychain on a Mac, the gate elsewhere.
    expect(await probeWalls({ canary: join(root, "gone", "canary"), gateCommand: "false", tools: [] }))
      .toContain(mac ? "AGY_KEYCHAIN_OPEN" : "AGY_GATE_DOWN");
  });

  it.skipIf(mac)("asks the real gate, then the tool server", async () => {
    const gateConfig = join(root, "gate.json");
    await writeFile(gateConfig, JSON.stringify({ workDir: root, resultPath: join(root, "r.json"), schemaDir: root, tools: ["read_team"] }));
    const gateCommand = `"${process.execPath}" "${here("scripts/chiefs/agy-gate.mjs")}" "${gateConfig}"`;
    const config = { canary: join(root, "gone", "canary"), gateCommand, socket: "/nowhere.sock", tools: ["read_team"] };
    expect(await probeWalls(config, async () => "")).toBe("");
    expect(await probeWalls(config, async () => "no answer")).toBe("CHIEF_TOOL_SERVER_UNAVAILABLE: no answer");
  });
});

describe("a session never starts on a seat that cannot have its tools", () => {
  const job = { phase: "SESSION", employee: { name: "Wren" }, card: { id: "wc_fixture" }, backup_lanes_on: true };
  const exited = async () => ({ code: 1, out: "", err: "" });
  const ok = async ({ resultPath }: { resultPath: string }) => {
    await writeFile(resultPath, JSON.stringify({ status: "ok", reply: "done", asks: [{ words: "Fixture", status: "DONE" }] }));
    return { code: 0, out: "", err: "" };
  };
  const ctx = () => ({ jobDir: root, workspace: vi.fn(async () => ({ ok: true })) });
  const base = () => ({ scooterWatchDir: root, codexUsable: () => ({ ok: true }), agyUsable: () => ({ ok: true }) });

  it("starts no model when the tool server does not answer, and reports it as waiting, not as a spent run", async () => {
    const runClaude = vi.fn(exited);
    const runCodex = vi.fn(exited);
    const runAgy = vi.fn(async () => ({ code: -1, out: "", err: "", toolsMissing: "CHIEF_TOOL_SERVER_UNAVAILABLE: down" }));
    const result = await run(job, ctx(), { ...base(), probeTools: async () => "the chief tool server did not start and answer", runClaude, runCodex, runAgy });
    expect(runClaude).not.toHaveBeenCalled();
    expect(runCodex).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: "failed", model_unavailable: true, waits_seconds: 1800 });
    expect(result.routing?.join(" ")).toContain("CHIEF_TOOL_SERVER_UNAVAILABLE: the chief tool server did not start and answer");
  });

  it("moves to the next lane, which takes the turn once its own check passes", async () => {
    const runClaude = vi.fn(ok);
    const probeTools = vi.fn(async () => "").mockResolvedValueOnce("the session's tool broker did not answer");
    const result = await run(job, ctx(), { ...base(), probeTools, runClaude });
    expect(result.status).toBe("ok");
    expect(runClaude).toHaveBeenCalledTimes(1);
    expect(runClaude.mock.calls[0]![0]).toMatchObject({ api: true });
  });

  it("hands the agy seat the broker socket, and skips it by name when it cannot hold the tools", async () => {
    const seen: { socket?: string; live: boolean; resultPath: string }[] = [];
    const runAgy = vi.fn(async (turn: { socket?: string; resultPath: string }) => {
      seen.push({ socket: turn.socket, live: Boolean(turn.socket && existsSync(turn.socket)), resultPath: turn.resultPath });
      return seen.length === 1
        ? { code: -1, out: "", err: "", toolsMissing: "AGY_SIGNIN_NEEDED: fixture" }
        : ok(turn);
    });
    const progress = vi.fn();
    const result = await run(job, { ...ctx(), progress }, { ...base(), runClaude: exited, runCodex: exited, runAgy });
    expect(result.status).toBe("ok");
    // The stand-ins never say they started, so no agy seat is announced as started.
    expect(progress.mock.calls.flat().filter((line) => String(line).includes("via agy started"))).toEqual([]);
    expect(runAgy).toHaveBeenCalledTimes(2);
    expect(seen[0]).toMatchObject({ live: true });
    expect(seen[0]!.resultPath.endsWith("agy-result-SESSION.json")).toBe(true);
    expect(result.routing?.join(" ")).toContain("skipped: AGY_SIGNIN_NEEDED: fixture");
  });

  it("asks each lane for the reading tools only on an alert turn", async () => {
    const asked: (readonly string[])[] = [];
    const probeTools = vi.fn(async (turn: { tools: readonly string[] }) => {
      asked.push(turn.tools);
      return "";
    });
    const result = await run({ ...job, alert_turn: true }, ctx(), { ...base(), probeTools, runClaude: ok });
    expect(result.status).toBe("ok");
    expect(asked).toEqual([CHIEF_ALERT_TOOLS]);
  });

  it("gives the agy seat the reading tools only on an alert turn", async () => {
    const given: (readonly string[])[] = [];
    const runAgy = vi.fn(async (turn: { tools?: readonly string[]; resultPath: string }) => {
      given.push(turn.tools ?? []);
      return ok(turn);
    });
    const result = await run({ ...job, alert_turn: true }, ctx(), { ...base(), runClaude: exited, runCodex: exited, runAgy });
    expect(result.status).toBe("ok");
    expect(given).toEqual([CHIEF_ALERT_TOOLS]);
  });

  it("never starts the person's own agy: the lane's walled runner is the default", async () => {
    const bin = join(root, "bin");
    const marker = join(root, "agy-was-started");
    await mkdir(bin);
    await writeFile(join(bin, "agy"), `#!/bin/sh\n: > "${marker}"\nexit 1\n`);
    await chmod(join(bin, "agy"), 0o755);
    vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
    vi.stubEnv("WPOS_AGY_HOME", join(root, "not-signed-in"));
    const result = await run(job, ctx(), { ...base(), runClaude: exited, runCodex: exited });
    expect(existsSync(marker)).toBe(false);
    expect(result).toMatchObject({ status: "failed", model_unavailable: true });
    expect(result.routing?.join(" ")).toMatch(/via agy skipped: AGY_(SIGNIN_NEEDED|WALLS_UNAVAILABLE)/);
  });
});

// The whole walled turn on a Mac (sandbox-exec), with a stand-in for agy that does what agy does: reads its settings,
// starts the one MCP server named there and calls a tool. CI is Linux, where the lane is refused before any of this.
describe.runIf(mac)("a walled agy turn", () => {
  const sdk = (file: string) => pathToFileURL(here(`node_modules/@modelcontextprotocol/sdk/dist/esm/client/${file}`)).href;

  async function stand(body: string) {
    const bin = join(root, "bin", "agy");
    await mkdir(dirname(bin));
    await writeFile(bin, `#!${process.execPath}\n${body}\n`);
    await chmod(bin, 0o755);
    const laneHome = join(root, "lane");
    await mkdir(dirname(agyTokenFile(laneHome)), { recursive: true });
    await writeFile(agyTokenFile(laneHome), "fixture");
    const cwd = join(root, "work");
    await mkdir(cwd);
    return { bin, laneHome, cwd, resultPath: join(cwd, "agy-result-SESSION.json") };
  }

  it("lists and calls the chief tools from inside the walls, and reaches nothing outside them", async () => {
    const outside = join(root, "private.txt");
    await writeFile(outside, "not the session's");
    const { bin, laneHome, cwd, resultPath } = await stand(`(async () => {
      const fs = require("node:fs"), path = require("node:path");
      const { Client } = await import(${JSON.stringify(sdk("index.js"))});
      const { StdioClientTransport } = await import(${JSON.stringify(sdk("stdio.js"))});
      const settings = JSON.parse(fs.readFileSync(path.join(process.env.HOME, ".gemini/config/mcp_config.json"), "utf8"));
      const client = new Client({ name: "stand-in", version: "1.0.0" });
      await client.connect(new StdioClientTransport(settings.mcpServers.chief));
      const seen = { servers: Object.keys(settings.mcpServers), args: process.argv.slice(2), home: process.env.HOME };
      seen.tools = (await client.listTools()).tools.map((tool) => tool.name);
      seen.called = (await client.callTool({ name: "list_google_accounts", arguments: {} })).content[0].text;
      try { fs.readFileSync(${JSON.stringify(outside)}); seen.outside = "read"; } catch { seen.outside = "refused"; }
      try { fs.writeFileSync(${JSON.stringify(outside)}, "x"); seen.wrote = true; } catch { seen.wrote = false; }
      fs.writeFileSync(path.join(process.cwd(), "agy-result-SESSION.json"), JSON.stringify(seen));
      await client.close();
    })().catch((error) => { console.error(String(error)); process.exit(1); });`);
    const workspace = vi.fn(async (_tool: string, _args: unknown) => ({ ok: true, accounts: ["fixture@example.test"] }));
    const broker = await listenForChiefWorkspace(workspace, new AbortController().signal);
    try {
      const onStart = vi.fn();
      const turn = await runAgyChief({ prompt: "hello", model: "fixture", cwd, resultPath, socket: broker.socket, onStart },
        { tools: CHIEF_MCP_TOOLS, bin, laneHome, env: { PATH: "/usr/bin:/bin" } });
      expect(turn).toMatchObject({ code: 0 });
      expect(onStart).toHaveBeenCalledTimes(1);
      const seen = JSON.parse(await readFile(resultPath, "utf8"));
      expect(seen.servers).toEqual(["chief"]);
      expect(seen.tools).toEqual(expect.arrayContaining(CHIEF_MCP_TOOLS.filter((name) => name !== "browser_act")));
      expect(seen.called).toContain("fixture@example.test");
      expect(seen.outside).toBe("refused");
      expect(seen.wrote).toBe(false);
      expect(seen.home).not.toBe(process.env.HOME);
      expect(seen.args).not.toContain("--dangerously-skip-permissions");
      expect(seen.args).toContain("--no-server");
      expect(await readFile(outside, "utf8")).toBe("not the session's");
    } finally { await broker.close(); }
  }, 120_000);

  it("is a skipped seat, not a spent turn, when the sign-in has run out", async () => {
    const { bin, laneHome, cwd, resultPath } = await stand(`process.stderr.write("Authentication required."); process.exit(1);`);
    const turn = await runAgyChief({ prompt: "hello", model: "fixture", cwd, resultPath }, { tools: CHIEF_MCP_TOOLS, bin, laneHome, env: { PATH: "/usr/bin:/bin" } });
    expect(turn.toolsMissing).toContain("AGY_SIGNIN_NEEDED");
  }, 120_000);

  it("has its sandbox program", () => { expect(spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status).toBe(0); });
});

describe("the one-time sign-in shows only Google's page or agy's own", () => {
  const google = "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&code_challenge=abc&redirect_uri=http%3A%2F%2Flocalhost%3A5123%2Fauth%2Fcallback";
  it("takes the two real shapes and refuses everything else", () => {
    expect(signinLink(google)).toEqual({ link: google });
    expect(signinLink("http://127.0.0.1:5123/onboarding?x=1")).toEqual({ link: "http://127.0.0.1:5123/onboarding?x=1" });
    for (const bad of ["", "two words", google.replace("accounts.google.com", "accounts.google.com.example.org"), google.replace("https:", "http:"),
      google.replace("code_challenge=abc&", ""), google.replace("localhost", "example.org"), "http://example.org:5123/onboarding", "http://127.0.0.1:5123/other"]) {
      expect(signinLink(bad)).toHaveProperty("stop");
    }
  });
});
