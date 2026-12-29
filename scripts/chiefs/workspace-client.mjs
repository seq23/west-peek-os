// Copied from: seq23/boss-os scripts/ops/lib/simone-tool-client.mjs @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import { connect } from "node:net";

/**
 * How long one chief tool call may take. tell_partner is longer (29 Dec 2026): the Worker has models read the note
 * before it sends, which outlasted the 30 seconds every call had, so the chief was told the send failed.
 */
export const CHIEF_TOOL_MS = { default: 30_000, tell_partner: 120_000, slack: 5_000 };
export const chiefToolMs = (tool) => (tool === "tell_partner" ? CHIEF_TOOL_MS.tell_partner : CHIEF_TOOL_MS.default);

export function callChiefTool(socket, tool, args) {
  return new Promise((resolve, reject) => {
    const client = connect(socket, () => client.end(JSON.stringify({ tool, args })));
    let response = "";
    client.setEncoding("utf8");
    client.setTimeout(chiefToolMs(tool) + CHIEF_TOOL_MS.slack, () => client.destroy(new Error("Timed out")));
    client.on("error", reject);
    client.on("data", (chunk) => {
      response += chunk;
      if (Buffer.byteLength(response) > 1_500_000) client.destroy(new Error("Response exceeded limit"));
    });
    client.on("end", () => {
      try { resolve(JSON.parse(response)); } catch (error) { reject(error); }
    });
  });
}
