import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listenForChiefWorkspace } from "../scripts/chiefs/workspace-broker.mjs";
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
