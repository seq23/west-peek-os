#!/usr/bin/env node
// NeverBounce, once per address: results are kept, a job that was started is picked up again, and a
// job that may have started without telling us its id is never bought twice. Writes the list the
// sender reads: only "valid", most recently active first.
// cd <repo> && node scripts/vault/vault.mjs run -- node scripts/ops/nye-email/clean.mjs
import { pathToFileURL } from "node:url";
import { Stop, cleanAudience, sortAudience } from "./core.mjs";
import { at, neverBounce, readJson, takeLock, writeJson } from "./io.mjs";

export const RESERVE = 4000;

export async function clean({ people, nb, store, log = () => {} }) {
  const results = store.read("neverbounce-results.json", {});
  let job = store.read("neverbounce-job.json", null);
  if (job?.state === "creating") throw new Stop("NEVERBOUNCE_JOB_UNSURE", "a job was being created and its id was never saved; find it in NeverBounce before anything is bought again");
  const unchecked = () => people.map((p) => p.email).filter((e) => !results[e]);

  if (!job && unchecked().length) {
    const emails = unchecked();
    const credits = await nb.credits();
    log(`credits before: ${credits}; addresses to check: ${emails.length}`);
    if (credits < emails.length) throw new Stop("NEVERBOUNCE_CREDITS", `${credits} credits for ${emails.length} addresses; nothing is bought here`);
    if (credits - emails.length < RESERVE) log(`NOTE: fewer than ${RESERVE} credits will be left for the other senders (${credits - emails.length})`);
    store.write("neverbounce-job.json", { state: "creating", count: emails.length });
    const id = await nb.create(emails, `nye2027-${emails.length}.csv`);
    if (!id) throw new Stop("NEVERBOUNCE_JOB_UNSURE", "no job id came back; find the job in NeverBounce before anything is bought again");
    job = { state: "running", id, count: emails.length };
    store.write("neverbounce-job.json", job);
  }
  if (job) {
    Object.assign(results, await nb.results(job.id));
    store.write("neverbounce-results.json", results);
    store.write("neverbounce-job.json", null);
  }
  const { people: valid, counts } = cleanAudience(people, results);
  return { people: sortAudience(valid), counts };
}

async function main() {
  const release = takeLock("clean.lock");
  try {
    const { people } = readJson("candidates.json");
    const nb = neverBounce();
    const store = { read: (name, fallback) => (name === "neverbounce-job.json" ? readJson(name, fallback) || null : readJson(name, fallback)), write: writeJson };
    const out = await clean({ people, nb, store, log: (line) => console.log(line) });
    const groups = { qc: 0, join: 0, goal: 0 };
    for (const p of out.people) groups[p.group]++;
    writeJson("audience.json", { kind: "network", at: new Date().toISOString(), counts: out.counts, people: out.people });
    console.log(JSON.stringify({ checked: people.length, ...out.counts, kept: out.people.length, groups, creditsLeft: await nb.credits() }, null, 1));
    console.log(`saved ${at("audience.json")}`);
  } finally {
    release();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((e) => { console.error(e.message); process.exit(1); });
