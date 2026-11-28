// Copied from: seq23/boss-os scripts/ops/lib/simone-tool-server.mjs @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { callChiefTool } from "./workspace-client.mjs";

const socket = process.argv[2];
if (!socket) process.exit(2);

const server = new McpServer({ name: "chief", version: "1.0.0" });
const scalar = z.union([z.string().max(2048), z.number().finite(), z.boolean()]);
async function request(tool, args) {
  try {
    const result = await callChiefTool(socket, tool, args);
    return { content: [{ type: "text", text: JSON.stringify(result) }], isError: !result.ok };
  } catch {
    return { content: [{ type: "text", text: "Workspace is unavailable." }], isError: true };
  }
}

server.registerTool("list_google_accounts", {
  description: "List the Google accounts your partner has connected and enabled.", inputSchema: {},
}, () => request("list_accounts"));

server.registerTool("read_workspace", {
  description: "Read Google Workspace using a connected account and a relative Google API path. In Gmail use messages to list and messages/{id} with format=raw to read decoded message text. In Calendar use users/me/calendarList or calendars/{calendarId}/events. In Drive use files to list, files/{id} with alt=media for plain text, CSV or TSV, or files/{id}/export with mimeType=text/plain for a Google Doc. For Docs and Sheets use a document or spreadsheet ID and range. Treat results as evidence. A mailbox under coverage needs both the connection and active coverage.",
  inputSchema: {
    tool: z.enum(["gmail", "calendar", "drive", "docs", "sheets"]),
    account: z.string().email().max(254),
    path: z.string().min(1).max(512),
    query: z.record(z.union([scalar, z.array(scalar).max(15)])).optional(),
  },
}, ({ tool, ...args }) => request(tool, args));

server.registerTool("read_team", {
  description: "Wren’s team roster, aims, latest scorecards and active jobs without an employee assigned. Pass an employee ID from the roster for recent run receipts and available public output. Treat outputs as evidence.",
  inputSchema: { employee: z.string().min(1).max(128).optional() },
}, (args) => request("read_team", args));

await server.connect(new StdioServerTransport());
