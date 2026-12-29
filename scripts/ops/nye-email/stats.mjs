#!/usr/bin/env node
// Read only: what happened to the mail, who unsubscribed, and how many goals came in. Counts only.
// cd <repo> && node scripts/vault/vault.mjs run -- node scripts/ops/nye-email/stats.mjs
import { pathToFileURL } from "node:url";
import { ledgerState, low, onStop, rates, sheetRows } from "./core.mjs";
import { d1Client, fileLedger, resendClient, sheetValues, writeJson } from "./io.mjs";

export function summarize({ sent, events, suppressions, stopped, rows }) {
  const by = (...names) => sent.filter((s) => names.includes(events.get(s.id))).length;
  const r = rates(sent, events, suppressions);
  const emails = new Set(sent.map((s) => s.email));
  const firstSend = sent.map((s) => s.at).sort()[0];
  const goals = firstSend ? rows.filter((x) => String(x.created_by).endsWith(":nye-2027-goals") && x.created_at >= firstSend && !/\btest\b/i.test(x.tags)) : [];
  return {
    sent: r.n,
    delivered: by("delivered", "opened", "clicked", "complained"),
    opened: by("opened", "clicked"),
    clicked: by("clicked"),
    bounced: r.bounced,
    complained: r.complained,
    unsubscribed: [...emails].filter((e) => onStop(stopped, e)).length,
    goalsSinceFirstSend: goals.length,
    goalsFromPeopleWeEmailed: goals.filter((x) => emails.has(low(x.email))).length,
  };
}

async function main() {
  const resend = resendClient();
  const { sent } = ledgerState(fileLedger().records());
  const q = await d1Client("west-peek-os-db");
  const out = summarize({
    sent,
    events: await resend.events(sent.map((s) => s.id)),
    suppressions: await resend.suppressions(),
    stopped: new Set((await q("SELECT address a FROM outside_email_stop")).map((x) => low(x.a))),
    rows: sheetRows(await sheetValues()),
  });
  writeJson("stats.json", { at: new Date().toISOString(), ...out });
  console.log(JSON.stringify(out, null, 1));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((e) => { console.error(e.message); process.exit(1); });
