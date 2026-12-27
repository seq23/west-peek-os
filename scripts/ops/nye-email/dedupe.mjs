#!/usr/bin/env node
// Read only on every live system: one entry per address, every leave-out counted. Any list it
// cannot read stops it, so nobody is kept because an opt-out list was unreachable.
// cd <repo> && node scripts/vault/vault.mjs run -- node scripts/ops/nye-email/dedupe.mjs
import { buildAudience, low } from "./core.mjs";
import { lpAddresses, optOutReader, readJson, resendClient, writeJson } from "./io.mjs";

async function main() {
  const { rows } = readJson("export.json");
  const { partners } = readJson("private.json");
  const optOut = await (await optOutReader())();
  const suppressed = await resendClient().suppressions();
  for (const s of suppressed) optOut.add(low(s.email));
  for (const r of rows) if (["true", "yes", "1"].includes(low(r.opted_out ?? r.unsubscribed ?? r.do_not_contact))) optOut.add(low(r.email));
  const lp = await lpAddresses();
  for (const r of rows) if (/\blp\b|limited partner/i.test(`${r.relationship_type},${r.tags}`)) lp.add(low(r.email));
  const { people, counts } = buildAudience(rows, { optOut, lp, partners: new Set(partners.map(low)) });
  writeJson("candidates.json", { at: new Date().toISOString(), counts, people });
  console.log(JSON.stringify({ ...counts, keptTotal: people.length, onStopLists: optOut.size, lpList: lp.size, resendSuppressions: suppressed.length }, null, 1));
}

main().catch((e) => { console.error(e.message); process.exit(1); });
