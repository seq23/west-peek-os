#!/usr/bin/env node
/**
 * HAS EACH CHIEF DONE A REAL FIRST READ ON CLAUDE? (#689's outcome, recounted 13 Dec 2026; read from the live database
 * 14 Dec 2026)
 *
 *   npm run -s vault:run -- npm run chiefs:first-read          # production
 *   node scripts/ops/first-read-check.mjs --rows <file.json>    # rows already fetched (tests)
 *
 * It used to read a log file on her Mac that nothing wrote, so Walker read "not yet seen" while he had read Scooter's
 * mail on Claude all day. The truth is the ai_run table: a completed run, on Claude, for that chief, reading a
 * partner's or an inbound email. Each chief is counted on their own (two reads by Wren once passed with Walker never
 * seen). A database nobody could read is said, and is never "seen".
 * Exit 0 both seen, 1 someone not yet seen, 2 the database could not be read.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Held equal to JOINT_CHIEFS (src/shared/work/chiefOfStaff.ts) by tests/firstReadCheck.test.ts. */
export const CHIEFS = ["Walker", "Wren"];
const ID = { Walker: "aie_walker", Wren: "aie_wren" };
/** The two reads that are a chief's first read of mail: a partner's words, or any inbound email. */
const READ_PURPOSES = ["reading a partner's words", "the read of an inbound email"];
const CLAUDE = new Set(["prov_claude_code", "prov_anthropic"]);

export const FIRST_READ_SQL = `SELECT ai_employee_id, provider_id, purpose, MAX(created_at) AS at FROM ai_run
  WHERE status = 'COMPLETED' AND ai_employee_id IN ('aie_walker','aie_wren')
    AND provider_id IN ('prov_claude_code','prov_anthropic')
    AND (purpose LIKE 'reading a partner''s words%' OR purpose LIKE 'the read of an inbound email%')
  GROUP BY ai_employee_id`;

/** `rows` are ai_run rows; any that are not a completed Claude read by that chief are ignored. */
export function firstReads(rows) {
  const reads = (rows ?? []).filter((r) => CLAUDE.has(r?.provider_id) && READ_PURPOSES.some((p) => String(r?.purpose ?? "").startsWith(p)));
  const chiefs = CHIEFS.map((name) => ({ name, at: reads.filter((r) => r.ai_employee_id === ID[name]).map((r) => r.at).sort().at(-1) ?? null }));
  return { ok: chiefs.every((chief) => chief.at), lines: chiefs.map((chief) => `${chief.name}: ${chief.at ? `seen ${chief.at}` : "not yet seen"}`) };
}

function liveRows() {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "west-peek-os-db", "--env", "production", "--remote", "--json", "--command", FIRST_READ_SQL],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..") });
  const results = JSON.parse(out)?.[0]?.results;
  if (!Array.isArray(results)) throw new Error("the answer had no rows");
  return results;
}

export function checkFirstReads(fetchRows = liveRows) {
  let rows;
  try {
    rows = fetchRows();
  } catch (err) {
    return { code: 2, lines: [`NAMED STOP [FIRST_READ_DB_UNREADABLE] the live database could not be read (${String(err?.message ?? err).slice(0, 160)}); nobody can say whether either chief was seen`] };
  }
  const { ok, lines } = firstReads(rows);
  return { code: ok ? 0 : 1, lines };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--rows");
  const { code, lines } = checkFirstReads(at > 0 ? () => JSON.parse(readFileSync(process.argv[at + 1], "utf8")) : undefined);
  console.log(lines.join("\n"));
  process.exitCode = code;
}
