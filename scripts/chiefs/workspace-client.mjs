// Copied from: seq23/boss-os scripts/ops/lib/simone-tool-client.mjs @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import { connect } from "node:net";

export function callChiefTool(socket, tool, args) {
  return new Promise((resolve, reject) => {
    const client = connect(socket, () => client.end(JSON.stringify({ tool, args })));
    let response = "";
    client.setEncoding("utf8");
    client.setTimeout(35_000, () => client.destroy(new Error("Timed out")));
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
