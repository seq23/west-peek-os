#!/usr/bin/env node
/**
 * STOP EVERY LEARNING CLUB BRAND EMAIL (24 Dec 2026).
 *
 * On 14 Dec a stop was typed by hand into the live database under a key no code reads, so it stopped nothing. This writes
 * the one switch the send code reads (`brand_send`), reads it back, and says "off" only when the read back says so.
 *
 *   node scripts/ops/brand-email-off.mjs
 *
 * Turning sending back on is a partner's button on the Learning Club page, never a script.
 * Exit 0 it is off and read back, 2 it could not be written or could not be read back (treat sending as still on).
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const WRITE_SQL = "INSERT INTO tlc_setting (key, value, set_by, set_at) VALUES ('brand_send', 'off', 'brand-email-off', strftime('%Y-%m-%dT%H:%M:%fZ','now')) "
  + "ON CONFLICT(key) DO UPDATE SET value = excluded.value, set_by = excluded.set_by, set_at = excluded.set_at";
const READ_SQL = "SELECT value FROM tlc_setting WHERE key = 'brand_send'";

function liveSql(sql) {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "west-peek-os-db", "--env", "production", "--remote", "--json", "--command", sql],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
  return JSON.parse(out)[0].results;
}

export function brandEmailOff(run = liveSql) {
  try {
    run(WRITE_SQL);
    const value = run(READ_SQL)[0]?.value;
    if (value !== "off") return { code: 2, line: `NAMED STOP [BRAND_EMAIL_OFF_NOT_CONFIRMED] the switch reads ${JSON.stringify(value ?? null)}, not "off"; treat brand sending as still on` };
    return { code: 0, line: "Brand emails are OFF (brand_send read back as off). Turn them on again from the Learning Club page." };
  } catch (err) {
    return { code: 2, line: `NAMED STOP [BRAND_EMAIL_OFF_NOT_CONFIRMED] the live database could not be written or read (${String(err?.message ?? err).slice(0, 160)}); treat brand sending as still on` };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { code, line } = brandEmailOff();
  console.log(line);
  process.exit(code);
}
