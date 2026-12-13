#!/usr/bin/env node
/**
 * HAS EACH CHIEF DONE A REAL FIRST READ ON CLAUDE? (#689's outcome, recounted 13 Dec 2026)
 *
 *   npm run chiefs:first-read [-- <log file>]
 *
 * The check on #689 was `grep -c LIVE_FIRST_READ` with "at least 2": two reads by Wren passed it with Walker never seen.
 * This counts each chief on their own. No log yet is "not yet seen"; a log nobody can read is said, and is never "seen".
 * Exit 0 both seen, 1 someone not yet seen, 2 the log could not be read.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Held equal to JOINT_CHIEFS (src/shared/work/chiefOfStaff.ts) by tests/firstReadCheck.test.ts. */
export const CHIEFS = ["Walker", "Wren"];
export const FIRST_READ_LOG = path.join(homedir(), "Work", "tasks", "wpos-claude-first-live.log");
/** One line per real partner email: LIVE_FIRST_READ <chief> <message> read <when> reader=<model> via=<how>. */
const LINE = /^LIVE_FIRST_READ (\S+) \S+ read (\S+) reader=(\S*) via=(\S+)/;

/** `log` is the file's text, or null when there is no file yet. */
export function firstReads(log) {
  const reads = String(log ?? "").split("\n").map((line) => LINE.exec(line)).filter(Boolean)
    .filter(([, , , reader, via]) => via === "MODEL" && /claude|anthropic/i.test(reader));
  const chiefs = CHIEFS.map((name) => ({ name, at: reads.find(([, chief]) => chief === name)?.[2] ?? null }));
  return { ok: chiefs.every((chief) => chief.at), lines: chiefs.map((chief) => `${chief.name}: ${chief.at ? `seen ${chief.at}` : "not yet seen"}`) };
}

export function checkFirstReads(file = FIRST_READ_LOG, read = readFileSync) {
  let log = null;
  try {
    log = read(file, "utf8");
  } catch (err) {
    if (err?.code !== "ENOENT") return { code: 2, lines: [`NAMED STOP [FIRST_READ_LOG_UNREADABLE] ${file} could not be read (${err?.code ?? err}); nobody can say whether either chief was seen`] };
  }
  const { ok, lines } = firstReads(log);
  return { code: ok ? 0 : 1, lines: log === null ? [...lines, `(there is no log yet at ${file})`] : lines };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { code, lines } = checkFirstReads(process.argv[2]);
  console.log(lines.join("\n"));
  process.exitCode = code;
}
