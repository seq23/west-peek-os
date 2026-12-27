#!/usr/bin/env vite-node
/**
 * List the partner asks that stalled. Reads production; writes, sends and changes nothing; has no apply mode.
 *
 *   npm run vault:run -- npm run -s asks:stalled > <a file off GitHub>
 *
 * This file is only the command, and it always runs: a "was I called directly?" guard answers no under vite-node.
 * Exit 0 everything was read, 2 something was NOT READ (the list says what) or an option was passed.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readStalled, render } from "./stalled-asks-list.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function query(sql) {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "west-peek-os-db", "--env", "production", "--remote", "--json", "--command", sql], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const rows = JSON.parse(out)?.[0]?.results;
  if (!Array.isArray(rows)) throw new Error("the database answered with no rows list");
  return rows;
}

async function page(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { "user-agent": "west-peek-os-stalled-asks" } });
    return res.status;
  } catch {
    return null;
  }
}

if (process.argv.length > 2) {
  console.error("NAMED STOP [STALLED_ASKS_NO_OPTIONS]: this command only reads; it takes no options and has no apply mode.");
  process.exit(2);
}
const report = await readStalled({ query, page, token: process.env.GITHUB_TOKEN });
console.log(render(report));
if (report.notRead.length) {
  console.error(`NAMED STOP [STALLED_ASKS_NOT_READ]: ${report.notRead.length} read(s) failed; the list is not complete.`);
  process.exit(2);
}
