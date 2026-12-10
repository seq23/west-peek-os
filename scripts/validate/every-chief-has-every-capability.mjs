#!/usr/bin/env node
/**
 * EVERY CHIEF HAS EVERY CAPABILITY, OR SAYS WHEN IT WILL, OR SHE SAID NO (her ask 10 Dec 2026: Wren and Walker are full
 * agents, Claude first). The West Peek OS twin of boss-os scripts/validate/every-full-agent-has-every-capability.mjs.
 *
 * `src/shared/chiefs/full-agents.json` is the one list. This fails when any capability of any chief is not one of:
 * `have` with files that exist and still hold the named text; `missing` with an Open Loops row and a due day not yet
 * past (Central); `her_ruling` with her words. Zero capabilities or zero chiefs FAILS (Rule 0). CI runs it through
 * tests/everyChiefHasEveryCapability.test.ts.
 *
 *   node scripts/validate/every-chief-has-every-capability.mjs
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const LIST_FILE = "src/shared/chiefs/full-agents.json";
export const STATES = Object.freeze(["have", "missing", "her_ruling"]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LOOP_ID = /^[a-z0-9]{6}$/;
const SLUG = /^[a-z0-9-]+$/;
const realDay = (s) => typeof s === "string" && DAY.test(s) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;
const said = (r) => Boolean(r) && typeof r.words === "string" && r.words.trim().length >= 8 && SLUG.test(String(r.brain ?? "")) && realDay(r.date);

export const readRepo = (p) => { const f = join(ROOT, p); return existsSync(f) ? readFileSync(f, "utf8") : null; };
export const loadList = () => JSON.parse(readRepo(LIST_FILE) ?? "null");
export function centralToday(now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

/** Every gap in the list, as one line each; an empty list means every chief is accounted for. Pure. */
export function problems(data, { today, read, chiefs }) {
  const out = [];
  const caps = Array.isArray(data?.capabilities) ? data.capabilities : [];
  const agents = data?.agents && typeof data.agents === "object" ? Object.entries(data.agents) : [];
  if (!caps.length) out.push("NO_CAPABILITIES: the capability list is empty");
  if (!agents.length) out.push("NO_AGENTS: no chief is listed");
  if (!said(data?.ruling)) out.push("NO_RULING: the ruling that names the chiefs as full agents needs her words, brain and date");
  const ids = caps.map((c) => c?.id);
  for (const c of caps) if (!c?.id || !String(c.what ?? "").trim()) out.push(`CAPABILITY_SHAPE: ${JSON.stringify(c)} needs id and what`);
  if (new Set(ids).size !== ids.length) out.push("CAPABILITY_TWICE: a capability id is listed twice");
  for (const name of chiefs) if (!agents.some(([n]) => n === name)) out.push(`${name}: a chief of staff on the roster is not on the list`);
  for (const [name, rows] of agents) {
    if (!chiefs.includes(name)) out.push(`${name}: not a chief of staff on the roster`);
    for (const key of Object.keys(rows ?? {})) if (!ids.includes(key)) out.push(`${name}.${key}: not a capability on the list`);
    for (const id of ids) {
      const e = rows?.[id];
      const at = `${name}.${id}`;
      if (!e) { out.push(`${at}: not accounted for (have, missing or her_ruling)`); continue; }
      if (!STATES.includes(e.state)) { out.push(`${at}: state "${e.state}" is not have, missing or her_ruling`); continue; }
      if (e.state === "have") {
        const proof = Array.isArray(e.proof) ? e.proof : [];
        if (!proof.length) out.push(`${at}: have, with no file that proves it`);
        for (const p of proof) {
          const text = typeof p?.path === "string" && !p.path.includes("..") ? read(p.path) : null;
          if (text == null) out.push(`${at}: proof ${p?.path ?? "(none)"} does not exist`);
          else if (typeof p.shows !== "string" || !p.shows.trim()) out.push(`${at}: proof ${p.path} names no text to find`);
          else if (!text.includes(p.shows)) out.push(`${at}: proof ${p.path} no longer holds ${JSON.stringify(p.shows)}`);
        }
      } else if (e.state === "missing") {
        if (!LOOP_ID.test(String(e.loop ?? ""))) out.push(`${at}: missing, with no Open Loops row`);
        if (!realDay(e.due)) out.push(`${at}: missing, with no due day`);
        else if (e.due < today) out.push(`${at}: PAST DUE (was due ${e.due}, Open Loops ${e.loop})`);
      } else if (!said(e)) {
        out.push(`${at}: her_ruling needs her words, brain and date`);
      }
    }
  }
  return out;
}

/** The chiefs of staff on the roster, read from the roster's own text (no TypeScript loader needed). */
export function rosterChiefs(read = readRepo) {
  const text = read("src/shared/registry/aiEmployees.ts") ?? "";
  return [...text.matchAll(/E\("([A-Z][a-z]+)", "[^"]*'s Chief of Staff"/g)].map((m) => m[1]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const chiefs = rosterChiefs();
  const found = chiefs.length === 0 ? ["NO_CHIEFS: the roster names no chief of staff"] : problems(loadList(), { today: centralToday(), read: readRepo, chiefs });
  if (found.length) {
    for (const p of found) console.error(`FAIL ${p}`);
    process.exit(1);
  }
  console.log(`OUTPUT ${chiefs.length} chiefs (${chiefs.join(", ")}) have every capability on the list`);
}
