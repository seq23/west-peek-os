#!/usr/bin/env node
// NeverBounce once more, for the audience addresses nobody has been mailed yet. It keeps its own result and
// job files, so the first check and the audience are never touched, and writes recheck.json, which
// `send.mjs wave <n> rechecked` reads. recheck-yes.json ({from, quote}) is the partner's own words asking for it.
// cd <repo> && node scripts/vault/vault.mjs run -- node scripts/ops/nye-email/recheck.mjs
import { pathToFileURL } from "node:url";
import { clean } from "./clean.mjs";
import { Stop, ledgerState } from "./core.mjs";
import { at, fileLedger, neverBounce, readJson, takeLock, writeJson } from "./io.mjs";

export const PRICE = 0.008; // dollars an address, NeverBounce pay as you go
export const MOST = 10; // dollars; one batch over this is a new decision

export async function recheck({ audience, records, yes, nb, store, now = () => Date.now(), log = () => {} }) {
  const { claimed } = ledgerState(records);
  const people = audience.people.filter((p) => !claimed.has(p.email));
  if (!people.length) throw new Stop("RECHECK", "everyone in the audience has already been mailed");
  if (people.length * PRICE > MOST) throw new Stop("RECHECK_COST", `${people.length} addresses would cost more than $${MOST}; nothing is bought here`);
  const own = { read: (name, fallback) => store.read(`recheck-${name}`, fallback), write: (name, value) => store.write(`recheck-${name}`, value) };
  await clean({ people, nb, store: own, log });
  const all = own.read("neverbounce-results.json", {});
  const results = Object.fromEntries(people.map((p) => [p.email, all[p.email] ?? "notChecked"]));
  return { from: yes.from, quote: yes.quote, checkedAt: new Date(now()).toISOString(), results };
}

export const tally = (results) => Object.values(results).reduce((counts, r) => ({ ...counts, [r]: (counts[r] ?? 0) + 1 }), {});

async function main() {
  const release = takeLock("recheck.lock");
  try {
    let done = readJson("recheck.json", null);
    if (!done) {
      const nb = neverBounce();
      done = await recheck({ audience: readJson("audience.json"), records: fileLedger().records(), yes: readJson("recheck-yes.json"), nb, store: { read: readJson, write: writeJson }, log: (line) => console.log(line) });
      writeJson("recheck.json", done);
      console.log(`credits left: ${await nb.credits()}`);
    }
    console.log(JSON.stringify({ checkedAt: done.checkedAt, ...tally(done.results) }));
    console.log(`in ${at("recheck.json")}`);
  } finally {
    release();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((e) => { console.error(e.message); process.exit(1); });
