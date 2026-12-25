#!/usr/bin/env node
/**
 * SEED WALKER'S TWO OPEN ASKS (25 Dec 2026). Her words: "the legal stuff we sent to scooter for top barz needs to be
 * owned by walker and he needs to nudge scooter to get started on that after the new year if he hasnt asked for help".
 * Both were sent before the chiefs were copied on mail, so no card exists for them. Run once by hand after this change
 * is live; it is never part of a deploy.
 *
 *   node scripts/ops/seed-chief-asks.mjs --partner <whose ask it is> --asked-by <who sent it> [--apply] [--local]
 *
 * Without --apply it reads and says what it would add. Run it again any time: fixed ids, nothing added twice and
 * nothing overwritten. It sends nothing. Walker's reminder pass does the sending: the Top Barz plan first on Monday
 * 4 January 2027 at 09:00 Central, never if the partner asked for help or replied first, then days 3, 7 and 14; the
 * fund pack on days 3, 7 and 14 from 25 December. No reminder goes on a weekend.
 *
 * The two cards are HELD, so the work sweep does not work them from a one-line note; the first reminder writes the
 * first step. Exit 0 done (or the dry run read everything), 2 something could not be read, written or agreed.
 */
import { pathToFileURL } from "node:url";
import { args, sqlText as q, wranglerSql } from "./sponsor-plan-source.mjs";

export const SEEDS = [
  {
    ask: "cask_seed_topbarz_ip",
    card: "wc_seed_topbarz_ip",
    subject: "Top Barz IP protection plan",
    summary: "The plan for protecting Top Barz's intellectual property was sent to you on 18 December. Walker owns getting it started with you and can have the first step ready.",
    sentAt: "2026-12-18T15:00:00.000Z",
    // Monday 4 January 2027, 09:00 Central: the first working day after New Year.
    nudgeFrom: "2027-01-04T15:00:00.000Z",
  },
  {
    ask: "cask_seed_wpv_fund1",
    card: "wc_seed_wpv_fund1",
    subject: "West Peek Ventures Fund I pack",
    summary: "The Drive folder with the Fund I pack was shared with you on 25 December. Walker owns getting you started on it and can have the first step ready.",
    sentAt: "2026-12-25T15:00:00.000Z",
    nudgeFrom: null,
  },
];

const HELD = "Seeded open ask: Walker's reminders carry it, so the work sweep leaves it alone.";

const list = (ids) => ids.map((id) => q(id)).join(", ");

async function read(run) {
  const asks = await run(`SELECT id, chief, partner, asked_by, work_card_id FROM chief_asks WHERE id IN (${list(SEEDS.map((s) => s.ask))})`);
  const cards = await run(`SELECT id FROM work_card WHERE id IN (${list(SEEDS.map((s) => s.card))})`);
  return { asks, cards };
}

/**
 * @param {{ run: (sql: string) => any, partner: string, askedBy: string, apply?: boolean }} input
 * @returns {Promise<{ ok: boolean, added: string[], lines: string[] }>}
 */
export async function seedChiefAsks({ run, partner, askedBy, apply = false }) {
  const owner = String(partner ?? "").trim().toLowerCase();
  const sender = String(askedBy ?? "").trim().toLowerCase();
  if (!owner.includes("@") || !sender.includes("@") || owner === sender) {
    return { ok: false, added: [], lines: ["--partner and --asked-by must be two different email addresses."] };
  }

  const before = await read(run);
  const missing = SEEDS.filter((s) => !before.asks.some((a) => a.id === s.ask) || !before.cards.some((c) => c.id === s.card));
  const lines = missing.map((s) => `${apply ? "adding" : "would add"}: ${s.subject} (reminds ${owner}${s.nudgeFrom ? `, first on ${s.nudgeFrom}` : ""})`);

  if (apply) {
    for (const s of missing) {
      await run(
        `INSERT OR IGNORE INTO work_card (id, firm_scope, title, description, state, owner_type, owner_id, created_by, created_at, updated_at, requested_by_email, held_reason, held_by, held_at) ` +
          `VALUES (${q(s.card)}, 'west-peek', ${q(s.subject)}, ${q(s.summary)}, 'OPEN', 'AI', 'aie_walker', 'aie_walker', ${q(s.sentAt)}, ${q(s.sentAt)}, ${q(sender)}, ${q(HELD)}, 'aie_walker', ${q(s.sentAt)})`,
      );
      await run(
        `INSERT OR IGNORE INTO chief_asks (id, chief, partner, subject, summary, status, kind, created_at, updated_at, work_card_id, asked_by, nudge_from) ` +
          `VALUES (${q(s.ask)}, 'walker', ${q(owner)}, ${q(s.subject)}, ${q(s.summary)}, 'OPEN', 'ask', ${q(s.sentAt)}, ${q(s.sentAt)}, ${q(s.card)}, ${q(sender)}, ${q(s.nudgeFrom)})`,
      );
    }
  }

  // Read back: a row that is absent, or belongs to somebody else from an earlier run, is a failure and never "done".
  const after = apply ? await read(run) : before;
  let ok = true;
  for (const s of SEEDS) {
    const ask = after.asks.find((a) => a.id === s.ask);
    if (!ask && !apply) continue;
    if (!ask || !after.cards.some((c) => c.id === s.card) || ask.partner !== owner || ask.asked_by !== sender || ask.work_card_id !== s.card) {
      ok = false;
      lines.push(`NOT AS ASKED: ${s.subject} ${ask ? "is stored for different people or another card" : "was not written"}.`);
    } else if (!missing.includes(s)) lines.push(`already there: ${s.subject}`);
  }
  return { ok, added: apply && ok ? missing.map((s) => s.ask) : [], lines };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const o = args(process.argv.slice(2));
  try {
    const result = await seedChiefAsks({ run: wranglerSql({ local: Boolean(o.local) }), partner: o.partner, askedBy: o["asked-by"], apply: Boolean(o.apply) });
    for (const line of result.lines) console.log(line);
    console.log(result.ok ? (o.apply ? `DONE: ${result.added.length} added.` : "DRY RUN: nothing written. Add --apply to write.") : "STOPPED");
    process.exit(result.ok ? 0 : 2);
  } catch (error) {
    console.error(`NOT READ OR NOT WRITTEN: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
