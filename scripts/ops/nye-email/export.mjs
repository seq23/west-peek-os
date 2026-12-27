#!/usr/bin/env node
// Read only: the contacts tab, saved to this Mac. Prints counts.
// cd <repo> && node scripts/vault/vault.mjs run -- node scripts/ops/nye-email/export.mjs
import { low, sheetRows } from "./core.mjs";
import { at, chmodPrivate, sheetValues, writeJson } from "./io.mjs";

async function main() {
  chmodPrivate();
  const rows = sheetRows(await sheetValues());
  writeJson("export.json", { at: new Date().toISOString(), rows });
  console.log(`rows: ${rows.length}; with an email: ${rows.filter((r) => low(r.email).includes("@")).length}; saved ${at("export.json")}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
