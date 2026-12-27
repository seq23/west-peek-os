/**
 * WHICH ROUTE DOES A MAC JOB'S TURN — ONE PLACE (owner, 4 Dec 2026, model plan draft 3; supersedes 13 Nov 2026).
 *
 * The order is NOT decided here: it is the kind's row of the one chain list, `src/shared/ai/modelOrder.json`, that the
 * Worker's router reads too. This file works out which row a turn takes:
 *
 *   1. REAL LP DATA FIRST, by THE ONE FENCE (`lpFence`, src/shared/ai/lpFence.mjs, the same function the Worker runs):
 *      the Worker marked the job (`private_model_only`: it names a COMMITTED LP), the prompt or a file beside the job
 *      carries a commitment, deal-term or fund-figure marker, or a file cannot be read (doubt counts as LP data).
 *      → the LP row: Claude → Codex → Gemini 4 Neon via agy. Its masked free lanes run in the Worker only.
 *   2. Otherwise the KIND, from `scripts/claimer/model-roles.json`: kind × phase → HIGH_STAKES, HARD_INTERNAL, READING or
 *      BULK_WRITING (unnamed → HIGH_STAKES). Porter's site builds are HARD_INTERNAL: the Claude plan seat leads; Codex
 *      runs only while her backup switch is on (owner, 17 Dec 2026: Codex is not the default).
 *
 * On the Mac a lane is Claude Code (`claude -p`), Codex (`codex exec`, her ChatGPT plan) or agy (`agy -p`, her Google
 * AI Pro plan). Free lanes run in the Worker and the capped Claude API lane is a named hook (Boss OS's cap ledger),
 * so both are SKIPPED BY NAME here, as is an agy lane whose group `agy usage` shows at 0%.
 * A SECOND-OPINION row (HIGH_STAKES, LP): what another company's lane did is HELD until Claude has checked it.
 * A SPENT PLAN IS A WAIT, NEVER A FAILURE: the turn moves to the next lane, and every lane that does not serve is
 * logged with its lane, its reason and the next lane.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { LP_DATA_MARKERS, lpFence, lpMarkerIn } from "../../src/shared/ai/lpFence.mjs";
import { fileURLToPath } from "node:url";

export const ROLES_FILE = fileURLToPath(new URL("../claimer/model-roles.json", import.meta.url));
/** The one rule table, shared with the Worker's router (src/shared/ai/seatOrder.ts). */
export const ORDER_FILE = fileURLToPath(new URL("../../src/shared/ai/modelOrder.json", import.meta.url));
export const JOB_CLASSES = ["HIGH_STAKES", "HARD_INTERNAL", "READING", "BULK_WRITING"];
/** The Mac's name for each lane. */
const MAC_NAME = { claude: "Claude Code", codex: "Codex", agy: "agy" };
export const CODEX_LIMIT_EXIT = 75;
export const CODEX_LIMIT_TAG = "NAMED STOP [CODEX_LIMIT]";

/** The one table. `text` is injectable so a test can hand it a variant. */
export function loadRoles(text = readFileSync(ROLES_FILE, "utf8"), orderText = readFileSync(ORDER_FILE, "utf8")) {
  const cfg = { ...JSON.parse(text), table: JSON.parse(orderText) };
  if (!cfg.table?.kinds?.LP?.lanes?.length) throw new Error(`${ORDER_FILE} has no LP row — refusing to route anything without the fence's row`);
  return { ...cfg, markers: [...LP_DATA_MARKERS] };
}

/** The LP-data marker found in a text, or null (THE ONE FENCE's marker list). */
export function confidentialMarkerIn(text) {
  return lpMarkerIn([String(text ?? "")]);
}

/** Why the files in these folders cannot go to a non-LP lane, or null when every one was read and is clean. */
export function materialsBlock(dirs, roles = loadRoles()) {
  const textExt = new Set(roles.scannable_extensions ?? []);
  const imageExt = new Set(roles.image_extensions ?? []);
  const maxFiles = Number(roles.max_material_files ?? 2000);
  const maxBytes = Number(roles.max_scan_bytes ?? 2 * 1024 * 1024);
  let seen = 0;
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return `${dir} could not be listed`;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        const why = walk(p);
        if (why) return why;
        continue;
      }
      if (++seen > maxFiles) return `more than ${maxFiles} files beside the job, too many to read`;
      const ext = path.extname(e.name).slice(1).toLowerCase();
      if (imageExt.has(ext)) continue;
      if (!textExt.has(ext)) return `${e.name} cannot be read for LP data`;
      let st;
      try {
        st = statSync(p);
      } catch {
        return `${e.name} could not be read`;
      }
      if (st.size > maxBytes) return `${e.name} is too large to read for LP data`;
      const hit = confidentialMarkerIn(readFileSync(p, "utf8"));
      if (hit) return `${e.name} contains "${hit}"`;
    }
    return null;
  };
  for (const d of dirs ?? []) {
    if (!d || !existsSync(d)) continue;
    const why = walk(d);
    if (why) return why;
  }
  return null;
}

/** The kind of a job's phase: what the table names, and the default kind for anything it does not. */
export function jobClassFor(kind, phase, roles = loadRoles()) {
  const named = roles.jobs?.[String(kind ?? "")]?.[String(phase ?? "")];
  return JOB_CLASSES.includes(named) ? named : (roles.table.default_kind ?? "HIGH_STAKES");
}

/**
 * HER BACKUP ACCOUNTS (agy, Codex) ARE OFF UNLESS HER SWITCH IS ON (10 Dec 2026): the same rule as the Worker's
 * seatOrder.ts#lanesFor, read from the one list's `backup` block. Off: dropped from every kind. On: placed right after
 * West Peek's own Claude plan seat, in the block's order (Codex, then agy), ahead of the capped Claude API. Pure.
 */
export function lanesWithBackup(table, workClass, backupOn = false) {
  const steps = table.kinds?.[workClass]?.lanes ?? [];
  const backup = table.backup ?? { lanes: [], after: [] };
  const own = steps.filter((s) => !backup.lanes.includes(s.lane));
  if (!backupOn) return own;
  const extra = steps.filter((s) => backup.lanes.includes(s.lane)).sort((a, b) => backup.lanes.indexOf(a.lane) - backup.lanes.indexOf(b.lane));
  let at = -1;
  own.forEach((s, i) => { if (backup.after.includes(s.lane)) at = i; });
  return [...own.slice(0, at + 1), ...extra, ...own.slice(at + 1)];
}

/**
 * The chiefs' session seats on the Mac, in the plan's order (chief_session.lanes, her ruling 14 Dec 2026):
 * "claude_code", then "claude_api" (West Peek's key, only while it has credit: out of credit moves on), then "codex"
 * and "agy:<model>" unless her backup switch is off. The free lanes are not here: they draft in the
 * Worker (partnerSession.ts#draftAfterSeatOutage). Pure.
 */
export function chiefSeats(table, backupOn = false) {
  const backup = table.backup?.lanes ?? [];
  const seats = [];
  for (const step of table.chief_session?.lanes ?? []) {
    const def = table.lanes?.[step.lane];
    if (!def || def.free) continue;
    if (backup.includes(step.lane) && !backupOn) continue;
    if (step.lane === "claude_api") seats.push("claude_api");
    else if (def.mac === "claude") seats.push("claude_code");
    else if (def.mac === "codex") seats.push("codex");
    else if (def.mac === "agy") seats.push(`agy:${step.model}`);
  }
  return seats;
}

/** The plan's model for the chiefs' capped Claude API turn. */
export const chiefApiModel = (table) => (table.chief_session?.lanes ?? []).find((s) => s.lane === "claude_api")?.model ?? "opus";

/**
 * A kind's lanes as the Mac runs them: `{ order, skipped }`. `order` holds "claude", "codex" and "agy:<model>";
 * `skipped` names every lane the Mac cannot run, with why. Pure.
 */
export function macLanes(workClass, roles = loadRoles(), backupOn = false) {
  const lanes = roles.table.lanes ?? {};
  const order = [];
  const skipped = [];
  const models = {};
  for (const step of lanesWithBackup(roles.table, workClass, backupOn)) {
    const def = lanes[step.lane];
    if (!def) skipped.push({ lane: step.lane, reason: "the chain list does not define this lane" });
    else if (def.mac === "claude" || def.mac === "codex") {
      if (!order.includes(def.mac)) order.push(def.mac);
      if (def.mac === "claude" && step.model && !models.claude) models.claude = step.model;
    } else if (def.mac === "agy") order.push(`agy:${step.model}`);
    else if (def.free) skipped.push({ lane: step.lane, reason: step.masked_only ? "free lanes see masked text only, and masking runs in the Worker only" : "free lanes run in the Worker, not on the Mac" });
    else if (def.hook) skipped.push({ lane: step.lane, reason: `waits on Boss OS's cap ledger (${def.hook}); not built yet, so nothing is spent here` });
    else skipped.push({ lane: step.lane, reason: "this lane has no Mac route" });
  }
  return { order, skipped, models };
}

/** The agy group a model belongs to, as `agy usage` names it. */
export const agyGroupOf = (model) => (/^gemini/i.test(String(model ?? "")) ? "Gemini Models" : "Claude and GPT models");
const companyOf = (name) => (name === "claude" || (name.startsWith("agy:") && agyGroupOf(name.slice(4)) !== "Gemini Models") ? "anthropic" : name === "codex" ? "openai" : "google");

/**
 * The route for one model turn: `{ jobClass, private, workClass, order, skipped, models, held, role, why }`.
 * `order` is the lanes in the order they are tried; `held` says a result from another company's lane waits for
 * Claude's check; `role` is who leads ("brain" = Claude, "worker" = anyone else).
 */
export function routeFor({ kind, phase, prompt, materialDirs = [], privateModelOnly = false, backupOn = false }, roles = loadRoles()) {
  const jobClass = jobClassFor(kind, phase, roles);
  // THE FENCE, FIRST. The Worker read the commitment records; the markers and the files are read here.
  const block = privateModelOnly === true || confidentialMarkerIn(prompt) ? null : materialsBlock(materialDirs, roles);
  const fence = lpFence({ inputs: [String(prompt ?? "")], declaredLpData: privateModelOnly === true || Boolean(block) });
  const isPrivate = fence.lpData;
  const reason = privateModelOnly === true ? "the Worker marked this job as naming a committed LP" : block ?? fence.reason;
  const workClass = isPrivate ? "LP" : jobClass;
  // Her backup switch (agy, Codex) as the Worker stamped it on this job at the claim; anything but true is off.
  const { order, skipped, models } = macLanes(workClass, roles, backupOn === true);
  if (order.length === 0) throw new Error(`${ORDER_FILE} names no route the Mac can run for ${workClass}`);
  const held = roles.table.kinds?.[workClass]?.second_opinion === true && companyOf(order[0]) === "anthropic";
  const label = `${kind ?? "?"} ${phase ?? "?"}`;
  const names = order.map((r) => (r.startsWith("agy:") ? `${r.slice(4)} via agy` : MAC_NAME[r])).join(", then ");
  const why = isPrivate
    ? `${label} is real LP data (${reason}): the LP row, ${names}; never a free lane on the Mac${held ? " (another company's result waits for Claude's check)" : ""}`
    : `${label} is ${jobClass} work: ${names}${held ? " (another company's result waits for Claude's check)" : ""}`;
  return { jobClass, private: isPrivate, workClass, order, skipped, models, held, role: order[0] === "claude" ? "brain" : "worker", why };
}

/**
 * Can an agy lane of this group run now? Reads `agy usage` once per process: "<group>\tWeekly Limit Remaining\t<n>%\t<reset>".
 * 0% left, or a usage read that fails, is SKIPPED BY NAME (unknown is never "free to run"). `read` is injectable.
 */
let agyUsageCache = null;
export function agyUsable(group, read = () => {
  if (agyUsageCache === null) {
    const r = spawnSync("agy", ["usage"], { encoding: "utf8", timeout: 20_000 });
    agyUsageCache = r.status === 0 ? String(r.stdout ?? "") : "";
  }
  return agyUsageCache;
}) {
  const text = read();
  const line = text.split("\n").map((l) => l.split("\t")).find((c) => c[0] === group && /weekly/i.test(c[1] ?? ""));
  if (!line) return { ok: false, why: `agy usage could not be read for ${group}, so the lane is skipped` };
  const left = Number(String(line[2] ?? "").replace("%", ""));
  if (!Number.isFinite(left)) return { ok: false, why: `agy usage for ${group} is unreadable (${line[2]}), so the lane is skipped` };
  if (left <= 0) return { ok: false, why: `agy ${group} weekly allowance is at 0% until ${line[3] ?? "its reset"}` };
  return { ok: true, why: "" };
}

/**
 * Start one agy turn: `agy -p --model <model>` in the job's worktree, the prompt as the argument. A run that cannot
 * start (no binary, signed out) exits non-zero with nothing on stdout, and `runInOrder` hands the turn on.
 */
export function spawnAgy({ prompt, model, cwd, addDirs = [], signal, env }) {
  return new Promise((resolve) => {
    const args = ["-p", String(prompt ?? ""), "--model", String(model), "--dangerously-skip-permissions", "--output-format", "text", ...addDirs.flatMap((d) => ["--add-dir", d])];
    let out = "";
    let err = "";
    let child;
    try {
      child = spawn("agy", args, { cwd, stdio: ["ignore", "pipe", "pipe"], ...(env ? { env } : {}) });
    } catch (e) {
      resolve({ code: 1, out: "", err: String(e) });
      return;
    }
    child.stdout.on("data", (d) => (out += String(d)));
    child.stderr.on("data", (d) => (err += String(d)));
    const onAbort = () => child.kill("SIGKILL");
    signal?.addEventListener?.("abort", onAbort, { once: true });
    child.on("error", (e) => resolve({ code: 1, out, err: `${err}\n${e}` }));
    child.on("close", (code) => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve({ code, out, err });
    });
  });
}

/** The limit notice a worker run carried, or null. `spent` reads the CLI's own words. */
export function workerLimit(result, spent = () => null) {
  const text = `${result?.out ?? ""}\n${result?.err ?? ""}`;
  const named = text.match(/NAMED STOP \[CODEX_LIMIT\][^\n]*/);
  if (named) return named[0].trim();
  if (result?.code === CODEX_LIMIT_EXIT) return `${CODEX_LIMIT_TAG} (exit ${CODEX_LIMIT_EXIT})`;
  return spent(result) ?? null;
}

export const CLAUDE_CHECK_TAG = "NAMED WAIT [CLAUDE_CHECK]";

/**
 * Run one turn down its row. Side effects injected: `runBrain`, `runWorker` → `{ code, out, err }`;
 * `brainSpent` / `workerSpent` read a spent-plan notice (or null); `workerUsable` says whether Codex is signed in
 * with the ChatGPT plan; `resetsIn(notices)` reads the earliest reset.
 *
 * A route whose plan is spent, or that cannot run, hands the turn to the next route in the row. Any other result,
 * a failure included, IS the turn's result: a failed build is not handed to a second route to fail again.
 * Returns the result plus `servedBy` ("claude" | "codex" | "none") and:
 *   · `heldForClaude` + `resetsInSeconds` when Codex did a turn whose row says Claude checks it first;
 *   · `bothSpent` + `resetsInSeconds` when every route in the row is out of usage;
 *   · the Claude run itself (servedBy "claude") when Claude is spent and nothing may stand in: the caller reads the
 *     notice from it and waits.
 */
export async function runInOrder({ route, runBrain, runWorker, runAgy, brainSpent = () => null, workerSpent, agySpent = () => null, workerUsable = () => ({ ok: true, why: "" }), agyReady = (group) => agyUsable(group), resetsIn = () => 3600, onLine }) {
  onLine?.(route.why);
  const notices = [];
  const said = [];
  let last = null;
  let claudeRun = null;
  const order = route.order;
  const nameOf = (r) => (r === undefined ? "none (the row is used up)" : r.startsWith("agy:") ? `agy ${r.slice(4)}` : r === "claude" ? "Claude Code" : "Codex");
  // EVERY LANE THAT DOES NOT SERVE IS LOGGED: its lane, its reason, the next lane (model plan draft 3).
  const failed = (i, reason) => onLine?.(`model lane ${nameOf(order[i])} did not serve: ${reason}; next lane ${nameOf(order[i + 1])}`);
  for (const s of route.skipped ?? []) onLine?.(`model lane ${s.lane} skipped: ${s.reason}`);
  const heldNote = (who) =>
    `${CLAUDE_CHECK_TAG} ${who} did this turn${notices.length ? ` while Claude Code was out of usage (${notices[0]})` : ""}. Its row has a second opinion, so Claude checks it before it lands or reaches a partner; the turn is retried when Claude's plan resets.`;
  for (let i = 0; i < order.length; i++) {
    const name = order[i];
    if (name === "claude") {
      const r = await runBrain();
      const limit = brainSpent(r);
      if (!limit) return { ...r, servedBy: "claude", role: route.role };
      notices.push(limit);
      said.push(`Claude Code said: ${limit}.`);
      failed(i, limit);
      claudeRun = r;
      last = r;
      continue;
    }
    if (name.startsWith("agy:")) {
      const model = name.slice(4);
      const ready = runAgy ? agyReady(agyGroupOf(model)) : { ok: false, why: "this runner has no agy launcher" };
      if (!ready.ok) {
        said.push(`agy ${model} skipped: ${ready.why}.`);
        failed(i, ready.why);
        continue;
      }
      const r = await runAgy(model);
      const limit = agySpent(r) ?? (r.code !== 0 && !String(r.out ?? "").trim() ? `agy could not run (exit ${r.code})` : null);
      if (!limit) {
        if (route.held && agyGroupOf(model) === "Gemini Models") return { ...r, servedBy: "agy", role: route.role, heldForClaude: heldNote(`Gemini (${model}) via agy`), resetsInSeconds: resetsIn(notices) };
        return { ...r, servedBy: "agy", role: route.role };
      }
      notices.push(limit);
      said.push(`agy ${model} said: ${limit}.`);
      failed(i, limit);
      last = r;
      continue;
    }
    const seat = workerUsable();
    if (!seat.ok) {
      said.push(`Codex cannot take it: ${seat.why}.`);
      failed(i, seat.why);
      continue;
    }
    if (notices.length) onLine?.(`earlier lanes are out (${notices[0]}); handing this turn to Codex on her ChatGPT plan, same worktree, same prompt`);
    const r = await runWorker();
    const limit = workerLimit(r, workerSpent);
    if (!limit) {
      if (!route.held) return { ...r, servedBy: "codex", role: route.role };
      return { ...r, servedBy: "codex", role: route.role, heldForClaude: heldNote("Codex"), resetsInSeconds: resetsIn(notices) };
    }
    notices.push(limit);
    said.push(`Codex said: ${limit}.`);
    failed(i, limit);
    last = r;
  }
  // Claude is spent and no other lane in the row ran: its own run is the result, and the caller waits on its notice.
  if (claudeRun && notices.length === 1) {
    const rest = said.slice(1).join(" ");
    return { ...claudeRun, err: `${claudeRun.err ?? ""}\n[${rest || "No other lane in this row could take the turn, so it waits for Claude."}]`, servedBy: "claude", role: route.role };
  }
  if (notices.length === 0) return { code: 1, out: "", err: said.join(" ") || "no lane in this row could run", servedBy: "none", role: route.role };
  const both = notices.length > 1;
  return {
    ...(last ?? { out: "" }),
    code: last?.code ? last.code : 1,
    err: `${last?.err ?? ""}\n[${both ? "Every lane in this row that ran is out of usage" : "The only lane that could take this turn is out of usage"}. ${said.join(" ")} This turn cannot run until a plan resets — it is retried then.]`,
    servedBy: "none",
    role: route.role,
    bothSpent: true,
    resetsInSeconds: resetsIn(notices),
  };
}
