import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listenForChiefWorkspace } from "../scripts/chiefs/workspace-broker.mjs";
import { createChiefWorker, RESULT_WAIT_MS, SHORT_WAIT_MS } from "../scripts/chiefs/worker.mjs";
import { MAX_CALLS } from "../scripts/chiefs/workspace-broker.mjs";
import { CHIEF_TOOL_MS, callChiefTool, chiefToolMs } from "../scripts/chiefs/workspace-client.mjs";

/** tell_partner waits on the Worker's model checks, so it outlasts every other tool's limit (29 Dec 2026). */

const real = { ...CHIEF_TOOL_MS };
const read = (file: string) => readFileSync(path.resolve(__dirname, "..", file), "utf8");

describe("the send tool's time limit", () => {
  // Scaled down so the test takes a second, not two minutes.
  beforeAll(() => Object.assign(CHIEF_TOOL_MS, { default: 100, tell_partner: 3_000, slack: 100 }));
  afterAll(() => Object.assign(CHIEF_TOOL_MS, real));

  it("lets a slow send answer, and still cuts another tool that slow", async () => {
    const slow = async () => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 700));
    const broker = await listenForChiefWorkspace(slow, new AbortController().signal);
    try {
      await expect(callChiefTool(broker.socket, "tell_partner", {})).resolves.toEqual({ ok: true });
      await expect(callChiefTool(broker.socket, "list_accounts", {})).rejects.toThrow();
    } finally {
      await broker.close();
    }
  });

  it("is longer at every layer between the chief and the Worker", () => {
    expect(real.tell_partner).toBeGreaterThan(real.default);
    expect(chiefToolMs("save_ask")).toBe(CHIEF_TOOL_MS.default);
    expect(read("scripts/claimer/local-job-claimer.mjs")).toContain("signal, chiefToolMs(tool))");
    const codex = Number(/mcp_servers\.chief\.tool_timeout_sec=(\d+)/.exec(read("scripts/duties/partner-session.mjs"))![1]);
    expect(codex * 1000).toBeGreaterThan(real.tell_partner + real.slack);
  });
});

/** Each wait for a helper is one of the chief's turns; at 30 seconds a wait, the waits ended 11 of Wren's 63 runs (1 Jan 2027). */
describe("waiting for the helper", () => {
  const source = read("scripts/duties/partner-session.mjs");

  it("asks once for a job of four minutes, hears the answer as soon as it is there, and the backup seat asks sooner", async () => {
    vi.useFakeTimers();
    const stop = new AbortController();
    try {
      const minutes = (n: number) => n * 60_000;
      const worker = createChiefWorker({ run_id: "r", employee: { name: "Wren" }, attachments: [] } as never, stop.signal, {
        workspace: async () => ({ ok: true, private: false }), attachments: () => [], root: mkdtempSync(path.join(tmpdir(), "wait-")), codexUsable: () => ({ ok: false }),
        brainSpent: () => null, workerSpent: () => null, readResult: () => JSON.stringify({ status: "ok", answer: "Done." }),
        runClaude: () => new Promise((resolve) => setTimeout(() => resolve({ code: 0, out: "", err: "", stopped: "" }), minutes(4))),
      } as never);
      const { id } = await worker.start({ task: "Summarise the notes" });
      const short = worker.result({ id }, SHORT_WAIT_MS);
      await vi.advanceTimersByTimeAsync(SHORT_WAIT_MS);
      expect(await short).toMatchObject({ status: "running" });
      const long = worker.result({ id });
      await vi.advanceTimersByTimeAsync(minutes(4));
      expect(await long).toMatchObject({ status: "done", answer: "Done." });
    } finally {
      stop.abort();
      vi.useRealTimers();
    }
  });

  it("is allowed by every layer, and the run has turns left for its warning, its files and its result", () => {
    expect(real.worker_result).toBeGreaterThan(RESULT_WAIT_MS);
    expect(chiefToolMs("worker_result")).toBe(real.worker_result);
    expect(Number(/mcp_servers\.chief\.tool_timeout_sec=(\d+)/.exec(source)![1]) * 1000).toBeGreaterThan(real.worker_result + real.slack);
    expect(Number(/const MAX_TURNS = MAX_CALLS \+ (\d+);/.exec(source)?.[1])).toBeGreaterThanOrEqual(MAX_CALLS / 4);
  });
});
