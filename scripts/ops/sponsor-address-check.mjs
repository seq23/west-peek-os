/**
 * ASK NEVERBOUNCE ABOUT THE SPONSOR ADDRESSES, ONCE, BEFORE THEY ARE LOADED (25 Dec 2026). The command is
 * check-sponsor-addresses.mjs; this is what it does.
 *
 * load-sponsor-plan.mjs refuses a person with no stored NeverBounce "valid" answer, and the only other place an address
 * is checked is the send pass, which is off. This runs that same check (tlcVolume.addressResult, the same table) for
 * the addresses in the private files. It sends nothing, makes no deal and touches no follow-up. Its one write is the
 * answer in tlc_address_check, so an address already there is never bought again.
 *
 * It prints counts only, never an address, a name or a brand, and no error text that could carry one.
 * Code 0 done, 2 something could not be read, asked or stored (run it again: stored answers are not bought twice).
 */
import { readFileSync } from "node:fs";
import { addressResult } from "../../src/worker/services/tlcVolume.ts";
import { isRoleInbox } from "../../src/shared/tlc/roleInbox.ts";
import { ADDRESS_RESULTS } from "../../src/shared/tlc/volume.ts";
import { listEmails } from "./sponsor-plan-load.mjs";
import { readContacts, sqlText } from "./sponsor-plan-source.mjs";

/** This many addresses in a row with no answer (a bad key, no credits, no network) and it stops asking. */
export const GIVE_UP_AFTER = 3;

const ADDRESS = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const PLURAL = (n, one, many = `${one}es`) => `${n} ${n === 1 ? one : many}`;

/** The one D1 shape addressResult uses (prepare, bind, first, run), over a function that runs one SQL statement. */
function database(run) {
  return {
    prepare: (sql) => ({
      bind: (...values) => {
        const text = sql.replace(/\?(\d+)/g, (_, n) => sqlText(values[Number(n) - 1]));
        return { first: async () => (await run(text))[0] ?? null, run: async () => { await run(text); return {}; } };
      },
    }),
  };
}

const tallyWords = (tally) => ADDRESS_RESULTS.filter((r) => r !== "bounced" || tally[r]).map((r) => `${r} ${tally[r] ?? 0}`).join(", ");

/** `contacts` and `list` are the two files' own paths; at least one is needed. */
export async function checkSponsorAddresses({ run, contacts, list, apply = false, local = false, apiKey, fetchImpl = fetch, now = () => new Date() }) {
  const lines = [];
  const stop = (name, why) => ({ code: 2, lines: [...lines, `NAMED STOP [${name}] ${why}`] });

  // An answer bought into the local database never reaches production, so the next real run would buy it again.
  if (apply && local) return stop("LOCAL_APPLY", "--apply buys answers, so it cannot store them in the local database; drop --local or --apply; nothing was asked");

  // A reading error can quote the file, so neither file's error text is ever printed.
  const people = [];
  if (!contacts && !list) return stop("NO_INPUT", "give --contacts <file>, --list <file> or both; nothing was asked");
  if (contacts) {
    try {
      for (const c of readContacts(contacts).contacts) people.push({ address: c.email, loadable: true });
    } catch {
      return stop("CONTACTS_UNREAD", "the contacts file could not be read in the loader's shape (the loader's dry run says which entry); nothing was asked");
    }
  }
  if (list) {
    try {
      for (const e of listEmails(readFileSync(list, "utf8"))) people.push({ address: e.address, loadable: Boolean(e.contact) });
    } catch {
      return stop("LIST_UNREAD", "the list file could not be read in the loader's shape (the loader's dry run says where); nothing was asked");
    }
  }
  if (!people.length) return stop("NOTHING_READ", "the files hold nobody; nothing was asked");

  const addresses = new Map();
  for (const p of people) {
    if (!p.address) continue;
    const key = p.address.trim().toLowerCase();
    addresses.set(key, addresses.get(key) || p.loadable);
  }
  const noAddress = people.filter((p) => !p.address).length;
  let notAnAddress = 0, role = 0, noSource = 0;
  const wanted = [];
  for (const [address, loadable] of addresses) {
    if (!ADDRESS.test(address)) notAnAddress++;
    else if (isRoleInbox(address)) role++;
    else if (!loadable) noSource++;
    else wanted.push(address);
  }
  lines.push(`read: ${people.length} people, ${PLURAL(addresses.size, "different address")}`);
  lines.push(`not checked: role inbox ${role}, no published source ${noSource}, not an address ${notAnAddress}, person with no address ${noAddress}`);

  let stored;
  try {
    stored = wanted.length ? await run(`SELECT email, result FROM tlc_address_check WHERE email IN (${wanted.map(sqlText).join(", ")})`) : [];
  } catch {
    return stop("STORE_UNREAD", "the stored answers could not be read (is wrangler signed in, from the repository root?); nothing was asked");
  }
  const have = new Map(stored.map((r) => [r.email, r.result]));
  const tallyStored = {};
  for (const result of have.values()) tallyStored[result] = (tallyStored[result] ?? 0) + 1;
  const toAsk = wanted.filter((a) => !have.has(a));
  lines.push(`already stored: ${have.size} (${tallyWords(tallyStored)})`);

  if (!apply) {
    lines.push(`would ask NeverBounce about ${PLURAL(toAsk.length, "address")}: up to ${toAsk.length} credits. Nothing was asked or written; add --apply to do it.`);
    return { code: 0, lines };
  }
  if (toAsk.length && !apiKey) return stop("NO_NEVERBOUNCE_KEY", "the NeverBounce key is not in the environment (run it under npm run vault:run --); nothing was asked");

  // NeverBounce's own one-word reason, when it refuses. Only a bare code is kept: a message could repeat the address.
  let why = "no answer (network or timeout)";
  let asked = false;
  const listening = async (url, init) => {
    asked = true;
    why = "no answer (network or timeout)";
    const res = await fetchImpl(url, init);
    if (!res.ok) why = `HTTP ${res.status}`;
    else {
      const status = (await res.clone().json().catch(() => null))?.status;
      why = /^[a-z_]{1,40}$/.test(status ?? "") ? status : "an answer that could not be read";
    }
    return res;
  };
  const env = { WP_OS_DB: database(run), WP_OS_NEVERBOUNCE_API_KEY: apiKey };
  const fresh = {};
  let answered = 0, unanswered = 0, inARow = 0, stoppedBecause = null;
  for (const address of toAsk) {
    asked = false;
    let result;
    try {
      result = await addressResult(env, address, now(), listening);
    } catch {
      stoppedBecause = asked
        ? ["ANSWER_NOT_STORED", "1 answer was bought and could not be stored, so it stopped before buying more"]
        : ["STORE_UNREAD", "the database stopped answering, so it stopped asking"];
      break;
    }
    if (result === null) {
      unanswered++;
      if (++inARow >= GIVE_UP_AFTER) break;
      continue;
    }
    inARow = 0;
    answered++;
    fresh[result] = (fresh[result] ?? 0) + 1;
  }

  const left = toAsk.length - answered;
  lines.push(`checked now: ${answered} (${tallyWords(fresh)})`);
  lines.push(`stored valid, of these files' addresses: ${(tallyStored.valid ?? 0) + (fresh.valid ?? 0)} of ${wanted.length}`);
  if (stoppedBecause) return stop(stoppedBecause[0], `${stoppedBecause[1]}; ${left} have no stored answer`);
  if (unanswered) return stop("NEVERBOUNCE_NOT_ASKED", `${left} have no stored answer (NeverBounce said: ${why}); nothing was stored for them; run it again`);
  return { code: 0, lines };
}
