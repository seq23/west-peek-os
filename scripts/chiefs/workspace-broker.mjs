// Copied from: seq23/boss-os scripts/ops/lib/simone-tools.mjs @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHIEF_TOOL_MS, chiefToolMs } from "./workspace-client.mjs";

const refusal = (code) => ({ ok: false, code });
export const MAX_CALLS = 40;
const LOW_CALLS_REMAINING = 5;
export const MAX_REQUEST_BYTES = 262_144;

/**
 * `only`, when given, is the whole tool list of this turn: a call to anything else is refused here, whichever lane asks,
 * and the MCP server reads it ("offered") to register nothing else.
 */
export async function listenForChiefWorkspace(call, signal, { only = null } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "wp-chief-"));
  const socket = join(dir, "tools.sock");
  const clients = new Set();
  let calls = 0;
  let stopped = false;
  const server = createServer({ allowHalfOpen: true }, (client) => {
    clients.add(client);
    client.setEncoding("utf8");
    client.setTimeout(CHIEF_TOOL_MS.default + CHIEF_TOOL_MS.slack, () => client.destroy());
    client.on("close", () => clients.delete(client));
    client.on("error", () => client.destroy());
    let request = "";
    client.on("data", (chunk) => {
      request += chunk;
      // Fits the largest tool input (a 54,000-character PR patch, up to 4 bytes a character); 8 KB dropped every real
      // patch before it reached the dispatcher (review 3, finding 5).
      if (Buffer.byteLength(request) > MAX_REQUEST_BYTES) client.destroy();
    });
    client.on("end", async () => {
      let parsed = null;
      try { parsed = JSON.parse(request); } catch { parsed = null; }
      // Now the tool is known, the wait for its answer is that tool's own.
      client.setTimeout(chiefToolMs(parsed?.tool) + CHIEF_TOOL_MS.slack);
      // The before-the-first-turn check (tools-probe.mjs): it reaches no tool, so it spends no call.
      if (parsed?.tool === "ping" && !stopped && !signal.aborted) {
        client.end(JSON.stringify({ ok: true }));
        return;
      }
      if (parsed?.tool === "offered" && !stopped && !signal.aborted) {
        client.end(JSON.stringify({ ok: true, only }));
        return;
      }
      if (only && !only.includes(parsed?.tool)) {
        client.end(JSON.stringify(refusal("ALERT_TURN_READ_ONLY")));
        return;
      }
      // Waiting on a worker's answer reaches nothing outside the Mac, so it does not spend the session's tool calls;
      // the session's own time and token ceilings still bound it.
      const waiting = parsed?.tool === "worker_result";
      if (stopped || signal.aborted || (!waiting && calls >= MAX_CALLS)) {
        client.end(JSON.stringify({ ...refusal("CHIEF_TOOL_LIMIT"), calls_remaining: MAX_CALLS - calls }));
        return;
      }
      if (!waiting) calls += 1;
      let response;
      try {
        const { tool, args } = parsed;
        response = await call(tool, args);
      } catch {
        response = refusal("CHIEF_TOOL_UNAVAILABLE");
      }
      const remaining = MAX_CALLS - calls;
      if (!stopped && !signal.aborted && !client.destroyed) {
        client.end(JSON.stringify(remaining <= LOW_CALLS_REMAINING ? { ...response, calls_remaining: remaining } : response));
      }
    });
  });
  const abort = () => { for (const client of clients) client.destroy(); };
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, resolve);
    });
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  signal.addEventListener("abort", abort, { once: true });
  return {
    socket,
    async close() {
      stopped = true;
      signal.removeEventListener("abort", abort);
      abort();
      await new Promise((resolve) => server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    },
  };
}
