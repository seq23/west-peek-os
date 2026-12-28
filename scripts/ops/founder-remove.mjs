#!/usr/bin/env node
/**
 * REMOVE ONE FOUNDER'S WEBSITE APPLICATIONS (a delete-my-info request).
 *
 *   node scripts/ops/founder-remove.mjs --email <address>                      lists what would go
 *   node scripts/ops/founder-remove.mjs --email <address> --confirm <address>  removes it
 *
 * RUN THE FORM SERVER'S REMOVAL FIRST (join-west-peek-main, scripts/ops/held_remove.mjs): an application still waiting
 * there would be filed here again.
 *
 * Removes, for the rows of `founder_submission` whose founder_email IS that address: the row, its stored deck
 * (founder-decks/), and the copy Deal flow queued for reading (pending_deck and its decks/ object) when that copy is the
 * same file. Another person's submission that only mentions the address is not touched. The company, deal and card are
 * business records and stay; their ids are printed.
 *
 * Exit 0 when everything found is settled. Exit 2 NAMED STOP when something could not be read, could not be removed, is
 * being filed right now or needs a person to look: it is never reported as done.
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { args, sqlText, wranglerSql } from "./sponsor-plan-source.mjs";

const BUCKET = "west-peek-os-documents";
/** The door's own rule (founderDoor.ts CLAIM_SECONDS): a filing claimed this recently may still be running. */
const CLAIM_MS = 120_000;

const short = (e) => String(e?.message ?? e).slice(0, 160);
const stop = (name, why) => ({ code: 2, lines: [`NAMED STOP [${name}] ${why}`] });

/** The stored copy is base64 text; true only when it is byte for byte the founder's deck. */
function sameFile(copy, deck) {
  return Buffer.from(Buffer.from(copy).toString("latin1"), "base64").equals(Buffer.from(deck));
}

/**
 * `run(sql)` returns the rows of one statement. `objects.get(key)` returns the bytes, or null only when there is no
 * such object, and throws when it cannot tell; `objects.delete(key)` removes it.
 */
export async function removeFounder({ run, objects, email, apply = false, now = Date.now() }) {
  const wanted = String(email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(wanted)) return stop("NO_EMAIL", "--email needs one whole email address");

  let rows;
  try {
    rows = await run(
      `SELECT submission_id, status, claimed_at, deck_filename, deck_object_key, company_id, opportunity_id, work_card_id
         FROM founder_submission WHERE lower(trim(founder_email)) = ${sqlText(wanted)} ORDER BY received_at`,
    );
  } catch (e) {
    return stop("FOUNDER_REMOVE_UNREADABLE", `the submissions could not be read, so nothing is known: ${short(e)}`);
  }

  const lines = [apply ? "REMOVING. Nothing is sent." : "DRY RUN: nothing removed."];
  let unsettled = 0;
  let removed = 0;
  for (const row of rows) {
    const id = row.submission_id;
    const look = (why) => {
      unsettled += 1;
      lines.push(`${id}: NOT SETTLED: ${why}`);
    };
    if (row.status === "RECEIVED" && now - Date.parse(row.claimed_at) < CLAIM_MS) {
      look("it is being filed right now; run this again in a few minutes");
      continue;
    }
    try {
      // A filing that died after the deal was made has its ids only on the arrival event.
      const made = row.company_id
        ? row
        : ((await run(
            `SELECT object_id AS opportunity_id, json_extract(payload_json, '$.company_id') AS company_id,
                    json_extract(payload_json, '$.work_card_id') AS work_card_id
               FROM event_record WHERE event_type = 'dealflow.arrival' AND json_extract(payload_json, '$.external_ref') = ${sqlText(id)} LIMIT 1`,
          ))[0] ?? {});
      // The door's own key, so a deck stored just before its row could be updated is found too.
      const deckKey = row.deck_object_key ?? `founder-decks/${id}.pdf`;
      const deck = await objects.get(deckKey);
      const queued =
        made.company_id || made.work_card_id
          ? await run(
              `SELECT id, object_key, filename, bytes FROM pending_deck
                WHERE company_id = ${sqlText(made.company_id)} OR work_card_id = ${sqlText(made.work_card_id)}`,
            )
          : [];

      const theirs = [];
      let unsure = null;
      if (deck) {
        for (const copy of queued) {
          const stored = await objects.get(copy.object_key);
          // No object left: the row is ours only if it is what an earlier, half-finished removal would have left.
          if (stored ? sameFile(stored, deck) : copy.filename === row.deck_filename && copy.bytes === deck.length) theirs.push(copy);
        }
      } else if (row.deck_object_key && queued.some((c) => c.filename === row.deck_filename)) {
        unsure = `the stored deck is already gone, so the copy on company ${made.company_id} cannot be matched to it; look at it and remove it by hand, then run this again`;
      }
      if (unsure) {
        look(unsure);
        continue;
      }

      const what = `the submission${deck ? ", its deck" : ""}${theirs.length ? `, ${theirs.length} queued cop${theirs.length === 1 ? "y" : "ies"} of the deck` : ""}`;
      if (apply) {
        // Copies first and the row last: a run that fails half way still knows where to look.
        for (const copy of theirs) {
          await objects.delete(copy.object_key);
          await run(`DELETE FROM pending_deck WHERE id = ${sqlText(copy.id)}`);
        }
        if (deck) await objects.delete(deckKey);
        await run(`DELETE FROM founder_submission WHERE submission_id = ${sqlText(id)}`);
        removed += 1;
      }
      lines.push(`${id}: ${apply ? "removed" : "would remove"} ${what}`);
      if (made.company_id) {
        lines.push(`${id}: stays: company ${made.company_id}, deal ${made.opportunity_id}, card ${made.work_card_id ?? "none"} (what was typed about the company; remove by hand if asked)`);
      }
    } catch (e) {
      look(`a read or a delete failed: ${short(e)}`);
    }
  }
  lines.push(`${rows.length} submission${rows.length === 1 ? "" : "s"} for that address; ${removed} removed, ${unsettled} not settled`);
  if (unsettled) lines.push(`NAMED STOP [FOUNDER_REMOVE_NOT_FINISHED] ${unsettled} not settled; do what the lines say and run it again`);
  return { code: unsettled ? 2 : 0, lines };
}

/** The live bucket over `wrangler r2 object`. */
export function wranglerObjects(exec = execFileSync) {
  const r2 = (verb, key, ...more) =>
    exec("npx", ["wrangler", "r2", "object", verb, `${BUCKET}/${key}`, "--env", "production", "--remote", ...more], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
      maxBuffer: 64 * 1024 * 1024,
    });
  return {
    get: async (key) => {
      try {
        return r2("get", key, "--pipe");
      } catch (e) {
        if (String(e?.stderr ?? "").includes("The specified key does not exist")) return null;
        throw e;
      }
    },
    delete: async (key) => {
      r2("delete", key);
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const o = args(process.argv.slice(2));
  const email = typeof o.email === "string" ? o.email : "";
  const apply = o.confirm !== undefined;
  const result =
    apply && String(o.confirm).trim().toLowerCase() !== email.trim().toLowerCase()
      ? stop("CONFIRM_MISMATCH", "--confirm must repeat the --email address; nothing was removed")
      : await removeFounder({ run: wranglerSql(), objects: wranglerObjects(), email, apply });
  console.log(result.lines.join("\n"));
  process.exit(result.code);
}
