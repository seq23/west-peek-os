#!/usr/bin/env node
/**
 * EVERY CHIEF HAS EVERY CAPABILITY, OR SAYS WHEN IT WILL, OR SHE SAID NO (her ask 10 Dec 2026: Wren and Walker are full
 * agents, Claude first). The West Peek OS twin of boss-os scripts/validate/every-full-agent-has-every-capability.mjs.
 *
 * `src/shared/chiefs/full-agents.json` is the one list. This fails when any capability of any chief is not one of:
 * `have` with files that exist and still hold the named text; `missing` with an Open Loops row (its id as `loop`, or
 * its title as `loop_title` until the row has an id) and a due day not yet past (Central); `her_ruling` with her words.
 * It also fails when a power disappears: a pinned id gone from the list, or a HELD power marked missing again.
 * Zero capabilities or zero chiefs FAILS (Rule 0).
 *
 *   node scripts/validate/every-chief-has-every-capability.mjs
 *   node scripts/validate/every-chief-has-every-capability.mjs --self-test
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const LIST_FILE = "src/shared/chiefs/full-agents.json";
export const STATES = Object.freeze(["have", "missing", "her_ruling"]);
/**
 * The pin lives here, not in the list, so dropping a power from the list alone cannot pass.
 * HELD: every chief has it today, and only her ruling takes it away. OWED: not built yet.
 * The day an owed power is built for every chief, its id moves from OWED to HELD (the check says so).
 */
export const PINNED = Object.freeze({
  held: Object.freeze(["first_read", "web_search", "browser", "signed_in_browser", "email", "google_workspace", "calendar",
    "files", "github", "shell", "schedule", "daily_wake", "partner_memory", "helpers", "second_model", "two_lanes", "card_tools",
    "live_data_write", "any_turn", "send_publish", "land_deploy"]),
  owed: Object.freeze(["memory", "tail_powers"]),
  // The latest day each owed power may name. Pinned here so moving the list's date cannot quietly buy more time.
  owedBy: Object.freeze({ memory: "2027-01-15", tail_powers: "2027-01-08" }),
});
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LOOP_ID = /^[a-z0-9]{6}$/;
const SLUG = /^[a-z0-9-]+$/;
const realDay = (s) => typeof s === "string" && DAY.test(s) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;
const said = (r) => Boolean(r) && typeof r.words === "string" && r.words.trim().length >= 8 && SLUG.test(String(r.brain ?? "")) && realDay(r.date);
const hasRow = (e) => LOOP_ID.test(String(e.loop ?? "")) || (typeof e.loop_title === "string" && e.loop_title.trim().length > 0);

export const readRepo = (p) => { const f = join(ROOT, p); return existsSync(f) ? readFileSync(f, "utf8") : null; };
export const loadList = () => JSON.parse(readRepo(LIST_FILE) ?? "null");
export function centralToday(now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

/** The one file that holds the chiefs' model order, and the row in it they walk. */
export const LANE_ORDER_FILE = "src/shared/ai/modelOrder.json";
export const LANE_ORDER_KIND = "chief_session";

/**
 * The list points at the order and never repeats it: every lane row names its credential and its privacy floor, every
 * free lane takes private text masked only, and the cited code still walks the order. An order that cannot be read is a
 * failure, never "no limits". Pure.
 */
export function laneOrderProblems(data, { read }) {
  const pointer = data?.lane_order;
  if (!pointer || typeof pointer !== "object") return ["NO_LANE_ORDER: the list does not point at a model order"];
  const out = [];
  for (const key of Object.keys(pointer)) if (!["path", "kind", "proof"].includes(key)) out.push(`LANE_ORDER_SHAPE: "${key}" is not part of a pointer (path, kind, proof)`);
  if (pointer.path !== LANE_ORDER_FILE) out.push(`LANE_ORDER_FILE: the pointer must be ${LANE_ORDER_FILE}`);
  if (pointer.kind !== LANE_ORDER_KIND) out.push(`LANE_ORDER_KIND: the pointer must name ${LANE_ORDER_KIND}`);
  let table = null;
  try { table = JSON.parse(read(LANE_ORDER_FILE) ?? ""); } catch { table = null; }
  const lanes = Object.entries(table?.lanes ?? {}).filter(([id]) => !id.startsWith("$"));
  const order = table?.[LANE_ORDER_KIND]?.lanes;
  if (!lanes.length || !Array.isArray(order) || !order.length) {
    return [...out, `LANE_ORDER_UNREAD: ${LANE_ORDER_FILE} has no readable lanes and ${LANE_ORDER_KIND} order`];
  }
  const whole = JSON.stringify(data);
  for (const [id, lane] of lanes) {
    if (typeof lane?.credential !== "string" || !lane.credential.trim()) out.push(`LANE_NO_CREDENTIAL: lane ${id} names no credential`);
    if (!["any", "masked"].includes(lane?.floor)) out.push(`LANE_NO_FLOOR: lane ${id} needs floor "any" or "masked"`);
    else if (lane.free && lane.floor !== "masked") out.push(`LANE_FLOOR_OPEN: free lane ${id} must take private text masked only`);
    if (new RegExp(`(?<![a-z0-9_])${id}(?![a-z0-9_])`, "i").test(whole)) out.push(`LANE_NAMED: the list names the lane ${id}; it points at the order instead`);
  }
  for (const step of order) {
    const lane = table.lanes[step?.lane];
    if (!lane) out.push(`LANE_ORDER_UNKNOWN: ${LANE_ORDER_KIND} names a lane with no row`);
    else if (lane.floor === "masked" && step.masked_only !== true) out.push(`LANE_FLOOR_UNKEPT: the chiefs' order takes ${step.lane} without masked_only`);
  }
  const proof = Array.isArray(pointer.proof) ? pointer.proof : [];
  if (!proof.length) out.push("LANE_ORDER_NO_PROOF: the pointer cites no code that walks the order");
  for (const p of proof) {
    const text = typeof p?.path === "string" && !p.path.includes("..") ? read(p.path) : null;
    if (text == null) out.push(`lane_order: proof ${p?.path ?? "(none)"} does not exist`);
    else if (typeof p.shows !== "string" || !p.shows.trim()) out.push(`lane_order: proof ${p.path} names no text to find`);
    else if (!text.includes(p.shows)) out.push(`lane_order: proof ${p.path} no longer holds ${JSON.stringify(p.shows)}`);
  }
  return out;
}

/** Every gap in the list, as one line each; an empty list means every chief is accounted for. Pure. */
export function problems(data, { today, read, chiefs, pinned = { held: [], owed: [] } }) {
  const out = [];
  const caps = Array.isArray(data?.capabilities) ? data.capabilities : [];
  const agents = data?.agents && typeof data.agents === "object" ? Object.entries(data.agents) : [];
  if (!caps.length) out.push("NO_CAPABILITIES: the capability list is empty");
  if (!agents.length) out.push("NO_AGENTS: no chief is listed");
  if (!said(data?.ruling)) out.push("NO_RULING: the ruling that names the chiefs as full agents needs her words, brain and date");
  const ids = caps.map((c) => c?.id);
  for (const c of caps) if (!c?.id || !String(c.what ?? "").trim()) out.push(`CAPABILITY_SHAPE: ${JSON.stringify(c)} needs id and what`);
  if (new Set(ids).size !== ids.length) out.push("CAPABILITY_TWICE: a capability id is listed twice");
  for (const id of [...pinned.held, ...pinned.owed]) if (!ids.includes(id)) out.push(`${id}: a pinned capability is gone from the list`);
  for (const id of ids) {
    const everyChiefHasIt = agents.length > 0 && agents.every(([, rows]) => rows?.[id]?.state === "have");
    if (pinned.held.length && !pinned.held.includes(id) && everyChiefHasIt) {
      out.push(`${id}: every chief has it now; move it to PINNED.held so it cannot quietly go away`);
    }
  }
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
        if (pinned.held.includes(id)) out.push(`${at}: held before, now missing; only her ruling takes a power away`);
        if (!hasRow(e)) out.push(`${at}: missing, with no Open Loops row`);
        if (!realDay(e.due)) out.push(`${at}: missing, with no due day`);
        else if (e.due < today) out.push(`${at}: PAST DUE (was due ${e.due}, Open Loops ${e.loop ?? e.loop_title})`);
        else if (pinned.owedBy?.[id] && e.due > pinned.owedBy[id]) out.push(`${at}: due day moved past ${pinned.owedBy[id]}, the pinned one`);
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

/**
 * Each kind of gap, planted in a small made-up list. Returns the names of the cases the check got wrong, and how many
 * cases ran; a case passes only when the expected failure line is the one that appears.
 */
export function selfTest() {
  const files = { "a.mjs": "export const browse = 1;" };
  const read = (p) => files[p] ?? null;
  const base = () => ({
    ruling: { brain: "west-peek-ventures", date: "2026-11-23", words: "Wren and Walker are Claude agents" },
    capabilities: [{ id: "browser", what: "a real browser" }, { id: "posting", what: "posts" }],
    agents: { Wren: {
      browser: { state: "have", proof: [{ path: "a.mjs", shows: "browse" }] },
      posting: { state: "her_ruling", brain: "west-peek", date: "2026-11-29", words: "she presses post herself" },
    } },
  });
  const opts = { today: "2026-12-10", read, chiefs: ["Wren"], pinned: { held: ["browser"], owed: ["posting"] } };
  const unpinned = { ...opts, pinned: { held: [], owed: [] } };
  const bad = [];
  let cases = 0;
  const check = (name, expected, mutate, with_ = opts) => {
    cases += 1;
    const d = base();
    mutate(d);
    const got = problems(d, with_);
    if (expected === null ? got.length !== 0 : !got.some((line) => line.includes(expected))) bad.push(name);
  };
  const missing = (extra) => (d) => { d.agents.Wren.browser = { state: "missing", ...extra }; };
  check("a complete list passes", null, () => {});
  check("due today with a row id passes", null, missing({ loop: "15s8rb", due: "2026-12-10" }), unpinned);
  check("a row title counts until there is an id", null, missing({ loop_title: "Build the browser", due: "2026-12-11" }), unpinned);
  check("past due", "PAST DUE", missing({ loop: "15s8rb", due: "2026-12-09" }), unpinned);
  check("past due with only a title", "PAST DUE", missing({ loop_title: "Build the browser", due: "2026-12-09" }), unpinned);
  check("no row", "no Open Loops row", missing({ due: "2026-12-20" }), unpinned);
  check("a blank title is no row", "no Open Loops row", missing({ loop_title: "  ", due: "2026-12-20" }), unpinned);
  check("no due day", "no due day", missing({ loop: "15s8rb" }), unpinned);
  check("a due day moved past the pinned one", "moved past", missing({ loop: "15s8rb", due: "2027-02-01" }), { ...unpinned, pinned: { held: [], owed: [], owedBy: { browser: "2027-01-15" } } });
  check("a day that does not exist", "no due day", missing({ loop: "15s8rb", due: "2027-02-30" }), unpinned);
  check("proof file gone", "does not exist", (d) => { d.agents.Wren.browser.proof[0].path = "gone.mjs"; });
  check("proof text gone", "no longer holds", (d) => { d.agents.Wren.browser.proof[0].shows = "launchBrowser"; });
  check("proof outside the repo", "does not exist", (d) => { d.agents.Wren.browser.proof[0].path = "../a.mjs"; });
  check("have with no proof", "no file that proves it", (d) => { d.agents.Wren.browser.proof = []; });
  check("a capability left out of a chief", "not accounted for", (d) => { delete d.agents.Wren.posting; });
  check("a pinned capability dropped from the whole list", "pinned capability is gone", (d) => { d.capabilities.pop(); delete d.agents.Wren.posting; });
  check("a held power marked missing", "held before", missing({ loop: "15s8rb", due: "2027-01-08" }));
  check("a built power left out of the pin", "move it to PINNED.held", (d) => { d.agents.Wren.posting = { state: "have", proof: [{ path: "a.mjs", shows: "browse" }] }; });
  check("a fourth state", "is not have, missing or her_ruling", (d) => { d.agents.Wren.browser = { state: "partial" }; });
  check("her_ruling without her words", "needs her words", (d) => { d.agents.Wren.posting.words = ""; });
  check("not a chief", "not a chief of staff", (d) => { d.agents.Zed = d.agents.Wren; });
  check("a roster chief left off", "Walker: a chief of staff on the roster", () => {}, { ...opts, chiefs: ["Wren", "Walker"] });
  check("zero chiefs (Rule 0)", "NO_AGENTS", (d) => { d.agents = {}; });

  // The lane pointer, judged against a small made-up order. `set` edits the order; null means the file is gone.
  const order = () => ({
    lanes: { $comment: "x", paid_one: { credential: "a", floor: "any" }, free_one: { credential: "b", floor: "masked", free: true } },
    chief_session: { lanes: [{ lane: "paid_one" }, { lane: "free_one", masked_only: true }] },
  });
  const lanes = (name, expected, mutate, set = () => {}, raw = null) => {
    cases += 1;
    const d = { lane_order: { path: LANE_ORDER_FILE, kind: LANE_ORDER_KIND, proof: [{ path: "a.mjs", shows: "browse" }] } };
    mutate(d);
    const table = order();
    const text = set === null ? null : (set(table), raw ?? JSON.stringify(table));
    const got = laneOrderProblems(d, { read: (p) => (p === LANE_ORDER_FILE ? text : read(p)) });
    if (expected === null ? got.length !== 0 : !got.some((line) => line.includes(expected))) bad.push(name);
  };
  lanes("a good pointer passes", null, () => {});
  lanes("no pointer", "NO_LANE_ORDER", (d) => { delete d.lane_order; });
  lanes("a lane list in the pointer", "LANE_ORDER_SHAPE", (d) => { d.lane_order.lanes = ["x"]; });
  lanes("another file", "LANE_ORDER_FILE", (d) => { d.lane_order.path = "src/shared/ai/other.json"; });
  lanes("another row", "LANE_ORDER_KIND", (d) => { d.lane_order.kind = "backup"; });
  lanes("order file gone", "LANE_ORDER_UNREAD", () => {}, null);
  lanes("order file unreadable", "LANE_ORDER_UNREAD", () => {}, () => {}, "{not json");
  lanes("no lanes at all (Rule 0)", "LANE_ORDER_UNREAD", () => {}, (t) => { t.lanes = { $comment: "x" }; });
  lanes("an empty order (Rule 0)", "LANE_ORDER_UNREAD", () => {}, (t) => { t.chief_session.lanes = []; });
  lanes("a row with no credential", "LANE_NO_CREDENTIAL", () => {}, (t) => { delete t.lanes.paid_one.credential; });
  lanes("a row with no floor", "LANE_NO_FLOOR", () => {}, (t) => { delete t.lanes.paid_one.floor; });
  lanes("an open free lane", "LANE_FLOOR_OPEN", () => {}, (t) => { t.lanes.free_one.floor = "any"; });
  lanes("a free lane the order takes unmasked", "LANE_FLOOR_UNKEPT", () => {}, (t) => { delete t.chief_session.lanes[1].masked_only; });
  lanes("a step with no row", "LANE_ORDER_UNKNOWN", () => {}, (t) => { t.chief_session.lanes.push({ lane: "ghost" }); });
  lanes("the list names a lane", "LANE_NAMED", (d) => { d.note = "runs on free_one first"; });
  lanes("no proof", "LANE_ORDER_NO_PROOF", (d) => { d.lane_order.proof = []; });
  lanes("cited code gone", "does not exist", (d) => { d.lane_order.proof[0].path = "gone.mjs"; });
  lanes("cited symbol gone", "no longer holds", (d) => { d.lane_order.proof[0].shows = "walkTheOrder"; });
  check("zero capabilities (Rule 0)", "NO_CAPABILITIES", (d) => { d.capabilities = []; d.agents.Wren = {}; });
  return { cases, bad };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes("--self-test")) {
    const { cases, bad } = selfTest();
    if (!cases || bad.length) {
      for (const name of bad) console.error(`FAIL self-test: ${name}`);
      process.exit(1);
    }
    console.log(`OUTPUT self-test: ${cases} planted cases, each judged right`);
  } else {
    const chiefs = rosterChiefs();
    const list = loadList();
    const today = centralToday();
    const found = chiefs.length === 0 ? ["NO_CHIEFS: the roster names no chief of staff"] : [...problems(list, { today, read: readRepo, chiefs, pinned: PINNED }), ...laneOrderProblems(list, { read: readRepo })];
    if (found.length) {
      for (const p of found) console.error(`FAIL ${p}`);
      process.exit(1);
    }
    for (const name of chiefs) {
      const rows = Object.entries(list.agents[name]);
      const owed = rows.filter(([, e]) => e.state === "missing").map(([id, e]) => `${id} by ${e.due}`);
      console.log(`OUTPUT ${name}: ${rows.filter(([, e]) => e.state === "have").length} of ${rows.length} held; owed: ${owed.join(", ") || "nothing"}`);
    }
  }
}
