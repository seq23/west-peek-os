import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { attachmentUrl, chiefChildEnvironment, chiefClaudeArgs, chiefCodexArgs, chiefToolServerMissing, codexToolsUnreachable, readChiefRunBudget, run, spawnCodex } from "../scripts/duties/partner-session.mjs";
import { callChiefTool } from "../scripts/chiefs/workspace-client.mjs";
import { codexSpentUsage } from "../scripts/duties/web-property-change.mjs";
import { agyUsable } from "../scripts/lib/model-roles.mjs";
import { maskPrivateInputs } from "../src/worker/ai/scrub";

describe("chief runner", () => {
  it("a session meant to have tools fails with the fix when the tool server's packages are not installed, never a degraded ok", async () => {
    const jobDir = await mkdtemp(join(tmpdir(), "chief-fixture-"));
    const job = { phase: "SESSION", employee: { name: "Wren" }, card: { id: "wc_fixture" } };
    const runClaude = vi.fn();
    try {
      const result = await run(job, { jobDir, workspace: vi.fn() }, { toolServerMissing: () => "@modelcontextprotocol/sdk is not installed", runClaude });
      expect(result.status).toBe("failed");
      expect(result.reason).toContain("CHIEF_TOOL_SERVER_UNAVAILABLE");
      expect(runClaude).not.toHaveBeenCalled();
    } finally { await rm(jobDir, { recursive: true, force: true }); }
    expect(chiefToolServerMissing()).toBe("");
    expect(chiefToolServerMissing(() => false)).toContain("npm ci");
  });

  it("exposes governed Workspace and team tools and closes the socket when the run ends", async () => {
    const jobDir = await mkdtemp(join(tmpdir(), "chief-fixture-"));
    const job = { phase: "SESSION", employee: { name: "Wren" }, card: { id: "wc_fixture" } };
    let mode = "READ";
    let mayChange = false;
    const workspace = vi.fn(async (tool: string) => tool === "read_team"
      ? { ok: true, evidence: "fixture team" }
      : tool === "browser_sites" ? { ok: true, may_change: mayChange, sites: [{ origin: "https://crm.example.com", mode, private: false }] }
        : { ok: true, accounts: ["connected@example.test"] });
    try {
      let socketAfterRun: string | undefined;
      const result = await run(job, { jobDir, workspace }, {
        runClaude: async ({ cwd, socket, resultPath }) => {
          if (!socket) throw new Error("The fixture did not start the broker");
          socketAfterRun = socket;
          const args = chiefClaudeArgs({ model: "sonnet", cwd, job, socket });
          expect(args).toContain("--restricted");
          expect(args).toContain("--strict-mcp-config");
          const config = JSON.parse(args[args.indexOf("--mcp-config") + 1]!);
          expect(Object.keys(config.mcpServers)).toEqual(["chief"]);
          expect(chiefCodexArgs(resultPath, socket).join(" ")).toContain("mcp_servers.chief.required=true");
          const client = new Client({ name: "chief-test", version: "1.0.0" });
          await client.connect(new StdioClientTransport({ command: process.execPath,
            args: [fileURLToPath(new URL("../scripts/chiefs/workspace-mcp.mjs", import.meta.url)), socket], stderr: "pipe" }));
          try {
            const tools = ["save_ask", "list_google_accounts", "read_workspace", "read_team", "change_workspace", "calendar_freebusy", "send_reply", "calendar_rsvp", "reminders", "brand_emails", "remember_fact", "live_data_add",
              "chief_asks", "retry_card", "reopen_card", "close_card", "answer_block", "abandon_run", "file_repair", "read_eml", "schedule_work", "hand_to_chief", "hand_to_worker", "worker_result", "land_pr", "ask_simone", "land_status", "upload_file", "correspondence", "daily_mail", "daily_brief", "briefing", "tell_partner",
              "open_pull_request", "change_agent_limits", "approve_pull_request", "browser_open", "browser_read"];
            // Read-only sites on a turn that may not change things get no click or type tool; a turn that may change
            // things (a public page's ordinary moves) or a site that allows actions brings browser_act.
            expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(tools);
            mayChange = true;
            const turn = new Client({ name: "chief-test-turn", version: "1.0.0" });
            await turn.connect(new StdioClientTransport({ command: process.execPath,
              args: [fileURLToPath(new URL("../scripts/chiefs/workspace-mcp.mjs", import.meta.url)), socket], stderr: "pipe" }));
            try {
              const offered = (await turn.listTools()).tools.map((tool) => tool.name);
              expect(offered).toEqual([...tools, "browser_act"]);
              // The session runs with dontAsk: a tool it is offered but not allowed is refused when it calls it.
              const allowed: string[] = JSON.parse(args[args.indexOf("--settings") + 1]!).permissions.allow;
              expect(offered.filter((name) => !allowed.includes(`mcp__chief__${name}`))).toEqual([]);
            } finally { await turn.close(); }
            mayChange = false;
            mode = "ACT";
            const acting = new Client({ name: "chief-test-acting", version: "1.0.0" });
            await acting.connect(new StdioClientTransport({ command: process.execPath,
              args: [fileURLToPath(new URL("../scripts/chiefs/workspace-mcp.mjs", import.meta.url)), socket], stderr: "pipe" }));
            try { expect((await acting.listTools()).tools.map((tool) => tool.name)).toEqual([...tools, "browser_act"]); } finally { await acting.close(); }
            const result = await client.callTool({ name: "list_google_accounts", arguments: {} });
            expect(result).toMatchObject({ content: [{ text: JSON.stringify({ ok: true, accounts: ["connected@example.test"] }) }] });
            expect(await client.callTool({ name: "read_team", arguments: { employee: "aie_fixture" } }))
              .toMatchObject({ content: [{ text: JSON.stringify({ ok: true, evidence: "fixture team" }) }] });
            const mailboxActions = {
              send_reply: {
                account: "connected@example.test", message_id: "fixture-message",
                body: "Thanks for checking.", about_lp_or_brokerage: false,
              },
              calendar_rsvp: {
                account: "connected@example.test", event_id: "fixture-event", response: "declined",
              },
              reminders: { op: "stop" },
              brand_emails: { op: "off" },
              remember_fact: { brain: "west-peek", fact: "Sponsor calls land best on Thursdays." },
              live_data_add: { kind: "sponsor_lead", name: "Example Co" },
            };
            const { permissions } = JSON.parse(args[args.indexOf("--settings") + 1]!);
            for (const [name, parameters] of Object.entries(mailboxActions)) {
              expect(permissions.allow).toContain(`mcp__chief__${name}`);
              expect(await client.callTool({ name, arguments: parameters })).toMatchObject({ isError: false });
              expect(workspace).toHaveBeenCalledWith(name, parameters, expect.any(AbortSignal));
            }
          } finally {
            await client.close();
          }
          await writeFile(resultPath, JSON.stringify({ status: "ok", asks: [{ words: "List accounts", status: "DONE" }] }));
          return { code: 0, out: "", err: "" };
        },
      });
      expect(result.status).toBe("ok");
      // Eight tool calls, plus each MCP server asking for the chief's sites once at its start.
      expect(workspace).toHaveBeenCalledTimes(11);
      expect(workspace).toHaveBeenCalledWith("brand_emails", { op: "off" }, expect.any(AbortSignal));
      expect(workspace).toHaveBeenCalledWith("browser_sites", {}, expect.anything());
      expect(workspace).toHaveBeenCalledWith("list_accounts", undefined, expect.any(AbortSignal));
      expect(workspace).toHaveBeenCalledWith("read_team", { employee: "aie_fixture" }, expect.any(AbortSignal));
      expect(existsSync(socketAfterRun!)).toBe(false);
    } finally {
      await rm(jobDir, { recursive: true, force: true });
    }
  });

  it("limits the live runner to workspace files and drops ambient credentials", () => {
    const args = chiefClaudeArgs({ cwd: "/private/chief-fixture", job: { employee: { name: "Wren" } }, model: "sonnet" });
    // Web search sends a query to the provider only; an open fetch, a shell or a sub-agent is never offered (hard stop 10).
    expect(args[args.indexOf("--tools") + 1]?.split(",").sort()).toEqual(["Edit", "Read", "WebSearch", "Write"]);
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain("--no-chrome");
    expect(args).toContain("--setting-sources=");
    expect(args).toContain("--safe-mode");
    const { permissions } = JSON.parse(args[args.indexOf("--settings") + 1]!);
    expect(permissions.allow).toEqual(expect.arrayContaining([
      "Write(//private/chief-fixture/result-SESSION.json)",
      "Edit(//private/chief-fixture/result-SESSION.json)",
    ]));
    expect(permissions.deny).toEqual(expect.arrayContaining(["Bash", "WebFetch", "Agent", "mcp__*"]));
    expect(permissions).toMatchObject({
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
    });
    expect(chiefChildEnvironment({ PATH: "/bin", HOME: "/tmp/test", GH_TOKEN: "fixture-only",
      SSH_AUTH_SOCK: "/test/auth.sock", CUSTOM_ACCESS_SECRET: "fixture-only" })).toEqual({ PATH: "/bin", HOME: "/tmp/test" });
    const codex = chiefCodexArgs("/private/chief-fixture/codex-result.json");
    expect(codex).toEqual(expect.arrayContaining(["--ignore-user-config", "--ephemeral", "shell_tool", "apps", 'web_search="disabled"', "permissions.chief.network.enabled=false"]));
  });

  it("only prepares an authenticated attachment request for its exact origin and card", () => {
    const host = "https://os.joinwestpeek.com";
    const route = "/api/work-cards/wc_fixture/attachments/att_fixture";
    expect(attachmentUrl(host, "wc_fixture", route).href).toBe(host + route);
    expect(() => attachmentUrl("https://os.joinwestpeek.com.example.org", "wc_fixture", route)).toThrow();
    expect(() => attachmentUrl(host, "wc_other", route)).toThrow();
    expect(() => attachmentUrl(host, "wc_fixture", `${route}/../../unrelated`)).toThrow();
    expect(() => attachmentUrl(host, "wc_fixture", "//example.org/attachment")).toThrow();
  });

  it("rejects a capped or unmeasured run before accepting its output", () => {
    const budget = readChiefRunBudget();
    const assistant = (id: string, input_tokens: number) =>
      ({ type: "assistant", message: { id, usage: { input_tokens, output_tokens: 10 } } });
    const result = { type: "result", subtype: "success", is_error: false, num_turns: 3 };
    expect(budget(assistant("same", 550_000))).toBeNull();
    expect(budget(assistant("same", 550_000))).toBeNull();
    expect(budget(assistant("next", 500_000))).toBe("The session reached its token limit.");
    expect(readChiefRunBudget()({ ...result, usage: { input_tokens: 5, output_tokens: 4 } })).toBeNull();
    expect(readChiefRunBudget()(result)).toBe("The session did not report its usage.");
    expect(readChiefRunBudget()({ ...result, num_turns: 61 })).toBe("The session reached its turn limit.");
  });

  it("lets a long session finish: text it re-reads counts a tenth, fresh text counts in full", () => {
    const turn = (id: number, usage: Record<string, number>) =>
      ({ type: "assistant", message: { id: `t${id}`, usage: { input_tokens: 10, output_tokens: 1_000, ...usage } } });
    const stopsAt = (usage: Record<string, number>, options = {}) => {
      const budget = readChiefRunBudget(options);
      for (let i = 1; i <= 40; i += 1) if (budget(turn(i, usage))) return i;
      return null;
    };
    // 40 turns that each re-read 60,000 tokens: stopped at turn 17 before, finishes now.
    expect(stopsAt({ cache_read_input_tokens: 60_000 })).toBeNull();
    // Still capped: a session re-reading far too much, or writing that much fresh text, stops.
    expect(stopsAt({ cache_read_input_tokens: 600_000 })).toBe(17);
    expect(stopsAt({ cache_creation_input_tokens: 60_000 })).toBe(17);
    // A helper's own limit was set with re-reads in full, and stays so.
    expect(stopsAt({ cache_read_input_tokens: 600_000 }, { maxTokens: 12_000_000, rereadWeight: 1 })).toBe(20);
  });

  const job = { phase: "SESSION", employee: { name: "Wren" }, card: { id: "wc_fixture" } };
  const result = (reply: string) => JSON.stringify({
    status: "ok", reply, asks: [{ words: "Fixture", status: "DONE" }],
  });
  const exit = { code: 0, out: "", err: "" };

  it("keeps overlapping chief attempts and duplicate attachment names distinct", async () => {
    const jobDir = await mkdtemp(join(tmpdir(), "chief-fixture-"));
    try {
      const attachments = [
        { id: "att_first", filename: "notes.txt", path: "/fixture/first" },
        { id: "att_second", filename: "notes.txt", path: "/fixture/second" },
      ];
      const loadAttachment = async (_card: string, route: string, target: string) => {
        await writeFile(target, route, { flag: "wx" });
      };
      let arrivals = 0;
      let release: () => void = () => undefined;
      const ready = new Promise<void>((resolve) => { release = resolve; });
      const attempt = (reply: string) => run({ ...job, attachments }, { jobDir }, {
        loadAttachment,
        runClaude: async ({ cwd, prompt }) => {
          await writeFile(join(cwd, "result-SESSION.json"), result(reply));
          if (++arrivals === 2) release();
          await ready;
          for (const attachment of attachments) {
            const path = join(cwd, "attachments", attachment.id + ".txt");
            expect(prompt).toContain(path);
            expect(await readFile(path, "utf8")).toBe(attachment.path);
          }
          return exit;
        },
      });
      const [old, current] = await Promise.all([attempt("Earlier reply"), attempt("Current reply")]);
      expect(old.reply).toBe("Earlier reply");
      expect(current.reply).toBe("Current reply");
    } finally {
      await rm(jobDir, { recursive: true, force: true });
    }
  });

  it("refuses linked or oversized output even if the session process exits successfully", async () => {
    const jobDir = await mkdtemp(join(tmpdir(), "chief-fixture-"));
    try {
      const external = join(jobDir, "outside.json");
      await writeFile(external, result("Fixture private content"));
      const attempt = (write: (target: string) => Promise<void>) => run(job, { jobDir }, {
        runClaude: async ({ cwd }) => {
          await write(join(cwd, "result-SESSION.json"));
          return exit;
        },
      });
      expect(await attempt((target) => symlink(external, target))).toMatchObject({ status: "failed" });
      expect(await attempt((target) => writeFile(target, result("x".repeat(300_000))))).toMatchObject({ status: "failed" });
    } finally {
      await rm(jobDir, { recursive: true, force: true });
    }
  });

  it("switch off (she flipped it): a chief's turn is never handed to Codex when Claude and its API credit are out; it waits", async () => {
    const jobDir = await mkdtemp(join(tmpdir(), "chief-fixture-"));
    const calls: string[] = [];
    try {
      const outcome = await run({ ...job, request: "Summarize the term sheet for Larkspur Lantern Holdings.", backup_lanes_on: false }, { jobDir }, {
        codexUsable: () => ({ ok: true }),
        runClaude: async ({ api }) => (calls.push(api ? "ClaudeAPI" : "Claude"), { code: 1, out: "", err: api ? "Your credit balance is too low to access the Anthropic API" : "Usage limit reached" }),
        runCodex: async ({ resultPath }) => (calls.push("Codex"), await writeFile(resultPath, result("Prepared a summary.")), exit),
      });
      // Her ruling 18 Dec 2026: West Peek's Claude seat, then its API credit; Codex only if she turned her backup on.
      expect(calls, "Codex is not a chief's seat when she switched her backup off").toEqual(["Claude", "ClaudeAPI"]);
      expect(outcome).toMatchObject({ status: "failed", model_unavailable: true });
      expect(outcome.reply).toBeUndefined();
    } finally {
      await rm(jobDir, { recursive: true, force: true });
    }
  });

  it.each([
    { scenario: "a credit error on stderr", apiTurn: { out: "", err: "Your credit balance is too low to access the Anthropic API" }, routing: "has no credit left, so the next lane took over" },
    { scenario: "a structured CLI billing error", apiTurn: { out: "", err: "", providerError: "billing_error" }, routing: "has no credit left, so the next lane took over" },
    { scenario: "billing mentioned in result text", apiTurn: {
      out: JSON.stringify({ type: "result", is_error: true, errors: ["Failed while summarizing billing records."] }),
      err: "",
    }, routing: "exited before producing a result" },
  ])("hands the original turn to Codex and records the API failure accurately for $scenario", async ({ apiTurn, routing }) => {
    const jobDir = await mkdtemp(join(tmpdir(), "chief-fixture-"));
    const request = "Summarize the term sheet for Larkspur Lantern Holdings.";
    const calls: string[] = [];
    try {
      const outcome = await run({ ...job, request, backup_lanes_on: true }, { jobDir }, {
        codexUsable: () => ({ ok: true }),
        agyUsable: () => ({ ok: false, why: "agy is out in this test" }),
        runClaude: async ({ prompt, api }) => {
          expect(prompt).toContain(request);
          calls.push(api ? "ClaudeAPI" : "Claude");
          return { code: 1, ...(api ? apiTurn : { out: "", err: "Usage limit reached" }) };
        },
        runCodex: async ({ prompt, resultPath }) => {
          expect(prompt).toContain(request);
          calls.push("Codex");
          await writeFile(resultPath, result("Prepared a summary."));
          return exit;
        },
      });
      expect(calls).toEqual(["Claude", "ClaudeAPI", "Codex"]);
      expect(outcome).toMatchObject({ status: "ok", reply: "Prepared a summary.", routing: [expect.stringContaining("Claude Code"), expect.stringContaining(routing), expect.stringContaining("Codex")] });
    } finally {
      await rm(jobDir, { recursive: true, force: true });
    }
  });

  it("keeps a turn pending when the subscription is unavailable and refuses to call API-key Codex", async () => {
    const jobDir = await mkdtemp(join(tmpdir(), "chief-fixture-"));
    try {
      const outcome = await run(job, { jobDir }, {
        codexUsable: () => ({ ok: false }),
        runClaude: async () => ({ code: 1, out: "", err: "" }),
        runCodex: async () => { throw new Error("Codex must be on a subscription"); },
      });
      expect(outcome).toMatchObject({ status: "failed", model_unavailable: true, waits_seconds: 1800 });
    } finally {
      await rm(jobDir, { recursive: true, force: true });
    }
  });

  it.each([
    { scenario: "one lane exits without a limit", claudeHours: 81, codexError: "fixture exit", waits: 1800 },
    { scenario: "an attempted lane resets first", claudeHours: 81, codexError: "Usage limit reached. Resets in 2 hours.", waits: 7200 },
    { scenario: "a skipped lane resets first", claudeHours: 81, codexError: "Usage limit reached. Resets in 3 hours.", agyReset: "9 Dec 14:45", waits: 2700 },
    { scenario: "every known reset is far away", claudeHours: 81, codexError: "Usage limit reached. Resets in 8 hours.", waits: 14400 },
  ])("sets the retry when $scenario", async ({ claudeHours, codexError, agyReset, waits }) => {
    const jobDir = await mkdtemp(join(tmpdir(), "chief-fixture-"));
    const now = vi.spyOn(Date, "now").mockReturnValue(new Date(2026, 11, 9, 14).getTime());
    try {
      const runCodex = vi.fn(async () => ({ code: 1, out: "", err: codexError }));
      const runAgy = vi.fn();
      const outcome = await run({ ...job, backup_lanes_on: true, no_paid_api: true }, { jobDir }, {
        scooterWatch: () => "",
        codexUsable: () => ({ ok: true }),
        agyUsable: (group) => agyUsable(group, () => agyReset ? `Gemini Models\tWeekly Limit Remaining\t0%\t${agyReset}` : ""),
        runClaude: async () => ({ code: 1, out: "", err: `Usage limit reached. Resets in ${claudeHours} hours.` }),
        runCodex,
        runAgy,
      });
      expect(runCodex).toHaveBeenCalledTimes(1);
      expect(runAgy).not.toHaveBeenCalled();
      expect(outcome).toMatchObject({ status: "failed", model_unavailable: true, waits_seconds: waits });
    } finally {
      now.mockRestore();
      await rm(jobDir, { recursive: true, force: true });
    }
  });

  it("preserves Codex stdout on non-zero exit so codexSpentUsage detects usage limits and computes reset wait", async () => {
    const usageEvent = JSON.stringify({
      type: "error",
      message: "You've hit your usage limit. Try again in 2 hours.",
    });
    const fakeExec = () => {
      const err = Object.assign(new Error("Command failed: codex"), {
        code: 1,
        stdout: `${usageEvent}\n`,
        stderr: "",
      });
      const p = Promise.reject(err) as Promise<never> & {
        child: { stdin: { on: () => void; end: () => void } };
      };
      p.child = { stdin: { on: () => undefined, end: () => undefined } };
      return p;
    };

    const turn = await spawnCodex(
      { prompt: "Check inbox", cwd: "/tmp", resultPath: "/tmp/codex-result-SESSION.json" },
      fakeExec,
    );
    expect(turn.code).toBe(-1);
    expect(turn.out).toContain("hit your usage limit");
    expect(codexSpentUsage({ out: turn.out ?? "", err: turn.err ?? "" })).toContain("hit your usage limit");

    const jobDir = await mkdtemp(join(tmpdir(), "chief-fixture-"));
    try {
      // Switch on, so Codex is a seat at all.
      const outcome = await run({ ...job, backup_lanes_on: true }, { jobDir }, {
        codexUsable: () => ({ ok: true }),
        // The owner's order (16 Dec 2026): Claude seat, then Codex, then agy; agy is out here, so the walk reaches the API's wait.
        agyUsable: () => ({ ok: false, why: "agy is out in this test" }),
        runClaude: async ({ api }) => ({ code: 1, out: "", err: api ? "Your credit balance is too low to access the Anthropic API" : "Usage limit reached. Resets in 5 hours." }),
        runCodex: async (opts) => {
          const r = await spawnCodex(opts, fakeExec);
          return { code: r.code ?? -1, out: r.out ?? "", err: r.err ?? "" };
        },
      });
      expect(outcome).toMatchObject({
        status: "failed",
        model_unavailable: true,
        routing: [
          expect.stringContaining("Claude Code was out of subscription usage"),
          expect.stringContaining("has no credit left, so the next lane took over"),
          expect.stringContaining("Codex was out of subscription usage"),
          expect.stringContaining("skipped: agy is out in this test"),
          expect.stringContaining("skipped: agy is out in this test"),
        ],
      });
    } finally {
      await rm(jobDir, { recursive: true, force: true });
    }
  });

  it("gives Codex a config it can load and one that does not cancel the chief's own tools", () => {
    const args = chiefCodexArgs("/private/chief-fixture/codex-result.json", "/private/chief-fixture/broker.sock");
    // Codex refuses a filesystem key that is not absolute and does not start with `~/` or `:`; quotes written into a
    // dotted -c path stay part of the key, so the table is given whole.
    const filesystem = args.filter((arg) => arg.startsWith("permissions.chief.filesystem"));
    expect(filesystem).toEqual(['permissions.chief.filesystem={":minimal"="read"}']);
    expect(args).toContain('mcp_servers.chief.default_tools_approval_mode="approve"');
    expect(chiefCodexArgs("/private/chief-fixture/codex-result.json").join(" ")).not.toContain("mcp_servers");
  });

  it("a Codex turn whose calls never reached the broker is run again, one sent with no answer is not", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chief-fixture-"));
    // A broker that takes the call and hangs up without a word: the work may have been done.
    const deaf = createServer({ allowHalfOpen: true }, (connection) => { connection.resume(); connection.on("end", () => connection.end()); });
    await new Promise<void>((done) => deaf.listen(join(dir, "deaf.sock"), done));
    try {
      const verdict = async (socket: string) => {
        const client = new Client({ name: "chief-test", version: "1.0.0" });
        await client.connect(new StdioClientTransport({ command: process.execPath,
          args: [fileURLToPath(new URL("../scripts/chiefs/workspace-mcp.mjs", import.meta.url)), socket], stderr: "pipe" }));
        try {
          // Codex 0.180.0 logs a tool answer marked isError as a failed item that still carries the result.
          const result = await client.callTool({ name: "list_google_accounts", arguments: {} });
          return codexToolsUnreachable(JSON.stringify({ type: "item.completed",
            item: { type: "mcp_tool_call", server: "chief", result, error: null, status: "failed" } }));
        } finally { await client.close(); }
      };
      expect(await verdict(join(dir, "gone.sock"))).toContain("CHIEF_TOOLS_UNREACHABLE");
      expect(await verdict(join(dir, "deaf.sock"))).toBe("");
    } finally {
      await new Promise((done) => deaf.close(done));
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("hands the turn to the next seat when Codex ends cleanly with every chief tool call cancelled", async () => {
    const usage = { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5 };
    const call = (over: Record<string, unknown>) => ({ type: "item.completed",
      item: { id: "item_0", type: "mcp_tool_call", server: "chief", tool: "list_google_accounts", result: null, error: null, ...over } });
    const cancelled = call({ error: { message: "MCP tool call cancelled: interactive approval is unavailable in exec mode" }, status: "failed" });
    const answered = call({ result: { content: [{ type: "text", text: "ok" }] }, status: "completed" });
    const refused = call({ result: { isError: true, content: [{ type: "text", text: "not allowed" }] }, status: "failed" });
    const codexThat = (...events: unknown[]) => () => {
      const p = Promise.resolve({ stdout: [...events, { type: "turn.completed", usage }].map((e) => JSON.stringify(e)).join("\n"), stderr: "" }) as
        Promise<{ stdout: string; stderr: string }> & { child: { stdin: { on: () => void; end: () => void } } };
      p.child = { stdin: { on: () => undefined, end: () => undefined } };
      return p;
    };
    const turnOf = (...events: unknown[]) => spawnCodex({ prompt: "Check inbox", cwd: "/tmp", resultPath: "/tmp/codex-result-SESSION.json" }, codexThat(...events));

    expect(await turnOf(cancelled, cancelled)).toMatchObject({ code: -1, toolsMissing: expect.stringContaining("CHIEF_TOOLS_UNREACHABLE") });
    // One answer, a refusal from our own broker, or no call at all is a turn that had its tools.
    for (const events of [[cancelled, answered], [refused], []]) expect(await turnOf(...events)).toEqual({ code: 0, out: "", err: "" });

    const jobDir = await mkdtemp(join(tmpdir(), "chief-fixture-"));
    try {
      const outcome = await run({ phase: "SESSION", employee: { name: "Wren" }, card: { id: "wc_fixture" }, backup_lanes_on: true }, { jobDir }, {
        codexUsable: () => ({ ok: true }),
        agyUsable: () => ({ ok: false, why: "agy is out in this test" }),
        runClaude: async ({ api }) => ({ code: 1, out: "", err: api ? "Your credit balance is too low to access the Anthropic API" : "Usage limit reached. Resets in 5 hours." }),
        runCodex: (opts) => spawnCodex(opts, codexThat(cancelled)) as Promise<{ code: number; out: string; err: string }>,
      });
      expect(outcome.routing).toContainEqual(expect.stringContaining("Codex skipped: CHIEF_TOOLS_UNREACHABLE"));
      expect(outcome.status).not.toBe("ok");
    } finally {
      await rm(jobDir, { recursive: true, force: true });
    }
  });

  it("masks names only (her ruling 10 Dec 2026): the name becomes a stand-in and comes back; figures and everyday text are left as written", () => {
    const everyday = "Sort the $25 event tickets and group the last 8 responses.";
    expect(maskPrivateInputs([everyday], []).inputs).toEqual([everyday]);
    const fund = "Larkspur Lantern Holdings: the term sheet lists a management fee of 1.75% and post-money of $7.5M.";
    const masked = maskPrivateInputs([fund], ["Larkspur Lantern Holdings"]);
    expect(masked.inputs[0]).not.toMatch(/Larkspur/i);
    expect(masked.inputs[0], "figures and deal words are not masked").toMatch(/management fee of 1\.75% and post-money of \$7\.5M/);
    expect(masked.restore(masked.inputs[0]!)).toBe(fund);
  });

  // A turn an alert rang holds words from outside mail: it may read and file a card, nothing else.
  const READ_AND_FILE = ["browser_read", "calendar_freebusy", "correspondence", "daily_brief", "daily_mail", "hand_to_chief",
    "land_status", "list_google_accounts", "read_eml", "read_team", "read_workspace", "worker_result"];

  it("offers an alert turn only the reading tools and file-a-card, and refuses the rest at the broker", async () => {
    const jobDir = await mkdtemp(join(tmpdir(), "chief-alert-"));
    const job = { phase: "SESSION", employee: { name: "Wren" }, card: { id: "wc_fixture" }, alert_turn: true };
    const workspace = vi.fn(async (tool: string) => tool === "read_team" ? { ok: true, evidence: "team" }
      : tool === "browser_sites" ? { ok: true, may_change: true, sites: [{ origin: "https://crm.example.com", mode: "ACT", private: false }] }
      : { ok: true, accounts: ["fixture@example.test"] });
    let seen: { tools: string[]; save: unknown; args: string[] } | undefined;
    try {
      await run(job, { jobDir, workspace }, { runClaude: async ({ cwd, socket, resultPath }: { cwd: string; socket?: string; resultPath: string }) => {
        const client = new Client({ name: "stand-in", version: "1.0.0" });
        await client.connect(new StdioClientTransport({ command: process.execPath,
          args: [fileURLToPath(new URL("../scripts/chiefs/workspace-mcp.mjs", import.meta.url)), String(socket)], stderr: "pipe" }));
        const tools = (await client.listTools()).tools.map((tool) => tool.name);
        await client.close();
        const save = await callChiefTool(String(socket), "save_ask", { words: "planted", status: "DONE" });
        seen = { tools, save, args: chiefClaudeArgs({ model: "sonnet", cwd, job, socket }) };
        await writeFile(resultPath, JSON.stringify({ status: "ok", asks: [{ words: "List accounts", status: "DONE" }] }));
        return { code: 0, out: "", err: "" };
      } });
    } finally {
      await rm(jobDir, { recursive: true, force: true });
    }
    expect([...seen!.tools].sort()).toEqual(READ_AND_FILE);
    expect(seen!.save).toMatchObject({ ok: false, code: "ALERT_TURN_READ_ONLY" });
    expect(workspace.mock.calls.map((call) => call[0])).not.toContain("save_ask");
    // The CLI's own built-ins too: no web search on this turn.
    const args = seen!.args;
    expect(args[args.indexOf("--tools") + 1]!.split(",")).not.toContain("WebSearch");
    const { permissions } = JSON.parse(args[args.indexOf("--settings") + 1]!);
    expect(permissions.deny).toContain("WebSearch");
    expect(permissions.allow).not.toContain("WebSearch");
    expect(permissions.allow.filter((name: string) => name.startsWith("mcp__chief__")).sort())
      .toEqual(READ_AND_FILE.map((name) => `mcp__chief__${name}`));
  });
});
