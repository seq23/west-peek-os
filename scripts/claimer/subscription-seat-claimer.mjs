#!/usr/bin/env node
/**
 * THE CLAIMER — one process, both subscription seats, on the owner's own Mac.
 *
 *   node scripts/claimer/subscription-seat-claimer.mjs            run until killed
 *   node scripts/claimer/subscription-seat-claimer.mjs --once     one cycle, then exit
 *   node scripts/claimer/subscription-seat-claimer.mjs --doctor   check the machine, run nothing
 *   node scripts/claimer/subscription-seat-claimer.mjs --self-test no network, no seats, pure logic
 *
 * ── WHY ONE PROCESS FOR TWO SEATS, rather than two ───────────────────────────────────────────
 *
 * Asked and answered deliberately, because the opposite choice is defensible.
 *
 * The argument FOR two processes is isolation: Claude Code hanging cannot then stall Codex. That is
 * a real risk and it is handled HERE INSTEAD, by never letting a seat's work block the loop — each
 * run is spawned with a hard timeout and killed, and the heartbeat keeps going every thirty seconds
 * while it runs (`whileStillHere`). A hung child cannot stop the ping, so the seat that is healthy
 * stays visible.
 *
 * The arguments FOR one process are three, and together they win:
 *
 *   1. ONE HEARTBEAT ROUND TRIP says both seats are awake. Two processes would each ping, and the
 *      two pings would drift — and the first symptom of drift is a seat that reads asleep while its
 *      claimer is running perfectly.
 *   2. ONE PLACE WHERE CAPACITY IS SHARED. Both seats draw on subscriptions the owner also uses
 *      interactively. A single process running one run at a time is a real, simple throttle. Two
 *      processes would need a lock between them to say the same thing.
 *   3. ONE THING TO INSTALL, ONE LABEL TO UNLOAD, ONE LOG TO READ. The operational surface the
 *      owner actually touches is halved.
 *
 * ── AND IT IS SEPARATE FROM BOSS OS'S CLAIMER, ABSOLUTELY ────────────────────────────────────
 *
 * Different repository, different script, different launchd label, different log path, different
 * endpoint. Nothing here imports, extends, reads or writes anything belonging to `boss-os`. The two
 * systems are separate properties and a stall in one must never take the other down — which is
 * exactly what sharing a claimer would arrange.
 *
 * ── WHAT THIS PROCESS MAY AND MAY NOT DO ─────────────────────────────────────────────────────
 *
 * It may: say it is awake, take a run the router already parked, run it locally, report the answer.
 * It may NOT create work, choose a model, widen a label, or decide anything about cost or privacy.
 * Every one of those was settled by the router before the run was parked. This is a pair of hands.
 */

import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { hostname, homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { detectUsageLimit } from "../lib/seat-usage-limit.mjs";
import { codexOnSubscription, codexSeatHome, codexSeatUsable } from "../lib/codex-seat.mjs";
import { attachmentNote, capabilitiesFromProof, claudeAttachArgs, codexAttachArgs, missingCapability, readProof, safeFileName, writeProof } from "../lib/seat-attachments.mjs";
import { runAttachmentProbe } from "../probes/seat-attachments-probe.mjs";
import { claudeSearchArgs, codexSearchArgs, parseClaudeSearch, parseCodexSearch, searchOutcome } from "../lib/seat-search.mjs";
import { SEAT_TOKEN_MISSING, VAULT_INJECTED_VAR, claudeChildEnv, claudeSeatEnv, seatAccountNote } from "../lib/vault-env.mjs";
import { EXIT_PLANNED_RESTART, repoHead, restartIfRepoMoved } from "./local-job-claimer.mjs";
import { loadRoles } from "../lib/model-roles.mjs";

const execFileAsync = promisify(execFile);

const ARGS = new Set(process.argv.slice(2));
const ONCE = ARGS.has("--once");
const DOCTOR = ARGS.has("--doctor");
const SELF_TEST = ARGS.has("--self-test");

/**
 * What this claimer says it can do on every heartbeat (0246). "web_search" means it can run a seat in
 * live-search mode AND counts the searches in the CLI's own event stream; the Worker hands it a search
 * row only because it said so, and believes the answer only with the count.
 */
const BASE_CAPABILITIES = ["web_search"];
const AGENT_VERSION = "3";

/**
 * EVERYTHING THIS CLAIMER DECLARES, read fresh each cycle (0249). Beyond "web_search", the only other tokens are
 * `read_image:<seat>` / `read_document:<seat>` — and they come from exactly one place: the proof file the attachments
 * probe writes after a seat really read a file on THIS machine. No proof, a stale proof or a failed one declares
 * nothing, and the Worker then never parks a file for this claimer. Re-read every cycle so running the probe takes
 * effect without a restart, and a failed re-probe withdraws the claim.
 */
function currentCapabilities() {
  return [...BASE_CAPABILITIES, ...capabilitiesFromProof(readProof())];
}

const PROBE_RENEW_MS = 21 * 24 * 60 * 60 * 1000;
const PROBE_RETRY_MS = 24 * 60 * 60 * 1000;

async function probeSeat(seat) {
  if (seat === "codex" && !codexSeatUsableHere().ok) {
    console.error("Attachment proof fault: Codex is no longer signed in on its subscription.");
    return;
  }
  const rows = await runAttachmentProbe(seat, { quiet: true });
  for (const row of rows) {
    if (row.status !== "PROVEN") console.error(`Attachment proof refresh: ${row.seat} ${row.kind} ${row.status}.`);
  }
}

async function refreshAttachmentProof(seats, { now = Date.now(), probe = probeSeat } = {}) {
  const proof = readProof() ?? { at: null, seats: {} };
  const current = capabilitiesFromProof(proof, now);
  for (const seat of seats) {
    const last = Date.parse(proof.attempted?.[seat]);
    if (last <= now && now - last < PROBE_RETRY_MS) continue;
    const due = [["image", "image"], ["pdf", "document"]].filter(([kind, capability]) =>
      !current.includes(`read_${capability}:${seat}`) || now - Date.parse(proof.seats[seat]?.[kind]?.at) >= PROBE_RENEW_MS,
    );
    if (due.length === 0) continue;
    for (const [kind, capability] of due) {
      if (current.includes(`read_${capability}:${seat}`)) continue;
      const entry = proof.seats[seat]?.[kind];
      const reason = entry?.ok === false ? "the last probe failed" : "the proof is missing or expired";
      console.error(`Attachment proof fault: ${seat} cannot take ${kind} files because ${reason}.`);
    }
    // Record the attempt before calling the seat. Even a restart or an untested result keeps the daily cooldown.
    writeProof({ ...proof, attempted: { ...proof.attempted, [seat]: new Date(now).toISOString() } });
    await probe(seat);
    return;
  }
}

/** Must match HEARTBEAT_INTERVAL_S in src/worker/ai/subscriptionSeats.ts. Asserted at startup. */
const HEARTBEAT_INTERVAL_S = 30;

/**
 * HOW LONG ONE RUN MAY TAKE: THE ROW SAYS (24 Nov 2026). The router parks every run with `max_seconds`, the time it
 * will wait for the answer (its attempt deadline, sized on the output the call may write), and gives up after that.
 * This claimer stops its child at that same number plus SEAT_RUN_GRACE_MS, never at a fixed timer of its own: the
 * fixed 150 s here and the router's fixed 90 s threw away 45 of Preston's deck edits on 24 Nov. Must match
 * SEAT_RUN_GRACE_MS in src/worker/ai/subscriptionSeats.ts (tests/seatWaitIsTheDeadline.test.ts reads both).
 */
const SEAT_RUN_GRACE_MS = 30_000;
/** A row with no usable `max_seconds` (never written by today's router) gets the router's longest attempt, 450 s. */
const FALLBACK_RUN_SECONDS = 450;

export function runTimeoutMs(maxSeconds) {
  const s = Number(maxSeconds);
  return (Number.isFinite(s) && s > 0 ? s : FALLBACK_RUN_SECONDS) * 1000 + SEAT_RUN_GRACE_MS;
}

/** What the Claude seat is started with: one value, in the rule table the router reads. */
const CLAUDE_SEAT_START = String(loadRoles().table.seat_invocation?.claude_code?.model ?? "");
if (!CLAUDE_SEAT_START) throw new Error("src/shared/ai/modelOrder.json names nothing to start the Claude seat with (seat_invocation.claude_code.model)");

/** Both seats, and how to invoke each one headlessly. */
const SEATS = {
  claude_code: {
    bin: "claude",
    displayName: "Claude Code",
    /*
     * `-p` is print mode: read the prompt, answer, exit. Without it the CLI opens an interactive
     * session and a launchd job with no terminal hangs for ever.
     */
    // What the seat is started with is the seat's own value in the one rule table (seat_invocation in
    // src/shared/ai/modelOrder.json), never whatever the CLI's default happens to be that day. It is data about
    // the seat, not a rule about any job (owner, 13 Nov 2026).
    args: (prompt) => ["-p", "--model", CLAUDE_SEAT_START, prompt],
  },
  codex: {
    bin: "codex",
    displayName: "Codex CLI",
    /*
     * TWO FLAGS THAT ARE NOT OPTIONAL, both found the hard way:
     *
     *   --skip-git-repo-check   without it, `codex exec` REFUSES to run outside a git repository
     *                           and resets the working directory on the way out. A launchd job
     *                           starting in `/` hits this every time.
     *   --sandbox read-only     this is answering a question, not editing a repository. Read-only
     *                           is the correct authority for that and it is also the reason this
     *                           process can be trusted to run unattended.
     *
     * stdin is redirected to /dev/null by the spawn below for the same class of reason: without it
     * the CLI blocks waiting to be typed at, which under launchd is indistinguishable from a hang.
     */
    args: (prompt) => ["exec", "--sandbox", "read-only", "--skip-git-repo-check", prompt],
  },
};

/**
 * ── THE LOUD LINE THAT IS NOT A FAILURE ──────────────────────────────────────────────────────
 *
 * `codex exec` prints, to stderr, on a perfectly successful run:
 *
 *     ERROR: failed to refresh available models: unknown variant `max`
 *
 * It is cosmetic — the generation completes and the answer is correct — and it is the single most
 * likely thing to make a future reader's parser declare every Codex run a failure. So the rule here
 * is stated positively rather than by filtering: SUCCESS IS DECIDED BY EXIT CODE AND BY WHETHER
 * ANY ANSWER CAME BACK ON STDOUT. Nothing on stderr can fail a run on its own, and stderr is kept
 * and reported only when there is no answer to report instead.
 */
function looksLikeKnownNoise(stderr) {
  return /failed to refresh available models/i.test(stderr);
}

/**
 * The answer, out of a CLI's stdout.
 *
 * Both tools may print progress, banners or a reasoning trace before the answer. The convention
 * both follow is that the ANSWER IS LAST, so the last non-empty block is taken rather than the
 * whole stream — but the whole stream is returned when there is only one block, which is the
 * ordinary case and must not be mangled by a clever parser.
 */
/*
 * HER OWN SIGN-OFF IS NEVER AN ANSWER (14 Nov 2026, wc_bd8b68cb). `claude -p` on her Mac loads her personal
 * ~/.claude/CLAUDE.md, whose rule is to end every reply with a lone "✅ nothing needed from you" or
 * "🔴 NEEDS YOU: …" line. Taken as the last block, that line WAS the answer: the reading of Scooter's reply came
 * back as "✅ nothing needed from you" three times, two retries failed on it and his card blocked. Trailing
 * sign-off lines are dropped from every seat answer, search or not.
 */
const SIGN_OFF_LINE = /^\s*(?:✅\s*nothing needed from you|🔴\s*NEEDS YOU:.*)\s*$/iu;
export function stripSignOff(text) {
  const lines = (text ?? "").replace(/\r/g, "").split("\n");
  while (lines.length && (lines[lines.length - 1].trim() === "" || SIGN_OFF_LINE.test(lines[lines.length - 1]))) lines.pop();
  return lines.join("\n").trim();
}

/**
 * `whole`: the CLI prints only its answer (Claude Code's `-p`), so every paragraph of it is the answer and none is
 * dropped as a "preamble"; the last-block rule below is for a CLI that prints progress first.
 */
export function extractAnswer(stdout, { whole = false } = {}) {
  const trimmed = stripSignOff(stdout);
  if (!trimmed) return "";
  if (whole) return trimmed;
  const blocks = trimmed.split(/\n{2,}/).map((b) => b.trim()).filter((b) => b.length > 0);
  if (blocks.length <= 1) return trimmed;
  return blocks[blocks.length - 1];
}

/**
 * Is a seat's CLI actually on this machine? A seat we cannot run must never be claimed for.
 * ONE call, the binary passed as an argument to `sh` (11 Dec 2026). The old first try handed execFile
 * an argument list WITH the shell option, which Node 24 answers with DEP0190 on stderr every start:
 * the seat claimer's error log held nothing else, so a real error would sit under that noise, and the
 * warning was read as the cause of the planned exit-75 restarts.
 */
export async function binInstalled(bin) {
  try {
    await execFileAsync("/bin/sh", ["-c", 'command -v "$1"', "sh", bin]);
    return true;
  } catch {
    return false;
  }
}
const seatInstalled = (seat) => binInstalled(SEATS[seat].bin);

/**
 * IS THE CODEX SEAT STILL ON THE SUBSCRIPTION?
 *
 * Checked at startup rather than assumed, and this is a money question rather than a tidiness one.
 * `~/.codex/auth.json` records `auth_mode`. If that ever becomes `apikey` — a re-login, an env var,
 * a tool that helpfully "fixed" the config — the CLI starts billing the API per token while this
 * system goes on recording the lane at $0. A lane that silently costs money while reporting free is
 * worse than a lane that is down.
 */
export { codexOnSubscription };

function codexSeatUsableHere() {
  return codexSeatUsable(homedir());
}

// ── The wire ─────────────────────────────────────────────────────────────────────────────────

const BASE_URL = process.env.WP_OS_BASE_URL ?? "https://os.joinwestpeek.com";
const DEVICE_ID = process.env.WP_OS_CLAIMER_DEVICE_ID ?? `mac-${hostname()}`;

/**
 * Both halves of the Access service token. They are READ FROM THE ENVIRONMENT and never written,
 * echoed or logged — the launchd job sources them from the vault, so no secret exists in this repo
 * or in the plist.
 */
function accessHeaders() {
  const id = process.env.WP_OS_MAC_ACCESS_CLIENT_ID ?? process.env.CF_ACCESS_CLIENT_ID;
  const secret = process.env.WP_OS_MAC_ACCESS_CLIENT_SECRET ?? process.env.CF_ACCESS_CLIENT_SECRET;
  if (!id || !secret) return null;
  return { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret, "content-type": "application/json" };
}

async function call(pathname, body, method = "POST") {
  const headers = accessHeaders();
  if (!headers) throw new Error("WP_OS_MAC_ACCESS_CLIENT_ID / WP_OS_MAC_ACCESS_CLIENT_SECRET are not in the environment");
  const res = await fetch(`${BASE_URL}${pathname}`, {
    method,
    headers,
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* a non-JSON body is reported by status alone */
  }
  return { status: res.status, body: parsed, raw: text.slice(0, 400) };
}

/** Run one claimed job on its seat. Never throws: a failure is a RESULT the router needs. */
async function runOnSeat(seat, prompt, { search = false, files = null, cwd = undefined, maxSeconds = null } = {}) {
  const cfg = SEATS[seat];
  const timeoutMs = runTimeoutMs(maxSeconds);
  // A run that carries files uses the invocation the attachments probe proved (scripts/lib/seat-attachments.mjs).
  const args = files?.length
    ? seat === "codex"
      ? codexAttachArgs(files, prompt)
      : claudeAttachArgs(prompt)
    : search
      ? seat === "codex"
        ? codexSearchArgs(prompt)
        : claudeSearchArgs(prompt)
      : cfg.args(prompt);
  // 9 Dec 2026: the Claude seat runs on West Peek's own plan token when the vault holds it (claudeSeatEnv);
  // Codex gets the plain strip. The account is logged, never the value.
  // No plan token is a named stop (WP_SEAT_TOKEN_MISSING), reported as the run's failure: never a run on the Mac login.
  const onStripped = (names) => names.length && console.log(`seat run: withheld ${names.join(", ")}`);
  let env;
  let codexHome = null;
  try {
    env = seat === "claude_code" ? claudeSeatEnv(process.env, onStripped) : claudeChildEnv(process.env, onStripped);
    // Only the OS's prompt decides the answer: the Mac user's global Codex instructions are not loaded.
    if (seat === "codex") {
      codexHome = codexSeatHome(env);
      env = codexHome.env;
      console.log("seat run: Codex home without the Mac user's global instructions");
    }
  } catch (e) {
    console.error(`seat run: ${e instanceof Error ? e.message : String(e)}`);
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (seat === "claude_code") console.log(`seat run: ${seatAccountNote(env)}`);
  const ran = new Promise((resolve) => {
    const child = spawn(cfg.bin, args, {
      ...(cwd ? { cwd } : {}),
      // stdin closed. Both CLIs block for ever on an open stdin with no terminal, which under
      // launchd looks exactly like a hang and is the second of the two traps.
      stdio: ["ignore", "pipe", "pipe"],
      // HER SEAT, NEVER A KEY, AND NOTHING FROM THE VAULT (23 Sep 2026): the vault injects
      // ANTHROPIC_API_KEY and OPENAI_API_KEY (either CLI would prefer a key over the subscription
      // and bill per token) and every other secret besides; the ONE shared claudeChildEnv removes
      // them (scripts/lib/vault-env.mjs, the same function Porter's jobs use).
      env,
    });
    let out = "";
    let err = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      resolve({
        ok: false,
        error: `${cfg.displayName} did not finish within ${Math.round(timeoutMs / 1000)}s and was stopped.`,
      });
    }, timeoutMs);

    child.stdout.on("data", (d) => (out += String(d)));
    child.stderr.on("data", (d) => (err += String(d)));
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, error: `${cfg.displayName} could not be started: ${e.message}` });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      /*
       * A SEAT THAT HAS RUN OUT OF USAGE SAYS SO IN WORDS, and may exit 0 while doing it — so the
       * old rule (any non-empty stdout is the answer) would save "usage limit reached" as a card's
       * answer and the chain would never reach the next lane. Asked BEFORE the answer is taken, and
       * reported as an exhausted seat so the Worker stops offering it work until it resets
       * (migration 0245). Long output is never inspected: see scripts/lib/seat-usage-limit.mjs.
       */
      /*
       * A SEARCH RUN'S STDOUT IS A LONG EVENT STREAM, and `detectUsageLimit` never inspects long output
       * (so a real answer that mentions limits is not discarded). So for a search run the notice is looked
       * for where it actually appears: the stream's error text when there is no answer, else the answer.
       */
      const searchParsed = search ? (seat === "codex" ? parseCodexSearch(out) : parseClaudeSearch(out)) : null;
      const limit = searchParsed
        ? detectUsageLimit({ stdout: searchParsed.terminal === "completed" && searchParsed.answer ? searchParsed.answer : searchParsed.errorText || searchParsed.answer, stderr: err })
        : detectUsageLimit({ stdout: out, stderr: err });
      if (limit.limited) {
        resolve({
          ok: false,
          exhausted: true,
          retryAfterSeconds: limit.retryAfterSeconds,
          error: `${cfg.displayName} has run out of usage and said: ${limit.snippet}`,
        });
        return;
      }
      if (searchParsed) {
        // SEARCHED, OR IT IS NOT AN ANSWER. See searchOutcome: zero counted events is a failure in words.
        const outcome = searchOutcome(searchParsed, cfg.displayName);
        if (outcome.ok) outcome.output = stripSignOff(outcome.output);
        resolve(outcome.ok && !outcome.output ? { ok: false, error: `${cfg.displayName} finished with no answer.` } : outcome);
        return;
      }
      const answer = extractAnswer(out, { whole: seat === "claude_code" });
      if (answer.length > 0) {
        // EXIT CODE AND ANSWER DECIDE, NOT STDERR. See `looksLikeKnownNoise` above.
        resolve({ ok: true, output: answer });
        return;
      }
      const noise = looksLikeKnownNoise(err) ? " (the models-refresh warning on stderr is cosmetic and is not the cause)" : "";
      resolve({
        ok: false,
        error: `${cfg.displayName} exited ${code} with no answer on stdout${noise}. stderr: ${err.trim().slice(0, 500)}`,
      });
    });
  });
  return ran.finally(() => codexHome?.remove());
}

/** Fetch one of a held run's files from the Worker as bytes. Throws with a sentence on any failure. */
async function fetchAttachment(runId, n) {
  const headers = accessHeaders();
  if (!headers) throw new Error("no Access token in the environment");
  const url = `${BASE_URL}/api/subscription-seats/attachment?run_id=${encodeURIComponent(runId)}&device_id=${encodeURIComponent(DEVICE_ID)}&n=${n}`;
  const res = await fetch(url, { headers: { "CF-Access-Client-Id": headers["CF-Access-Client-Id"], "CF-Access-Client-Secret": headers["CF-Access-Client-Secret"] }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`the Worker answered ${res.status} for file ${n + 1}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Write a run's files into a fresh private directory; the caller removes it. Every size must match the Worker's own. */
async function downloadAttachments(run) {
  const dir = mkdtempSync(path.join(tmpdir(), "wp-seat-files-"));
  const files = [];
  try {
    for (const a of run.attachments ?? []) {
      const bytes = await fetchAttachment(run.id, a.n);
      if (bytes.length !== a.bytes) throw new Error(`file ${a.n + 1} arrived as ${bytes.length} bytes, expected ${a.bytes}`);
      const name = safeFileName(a.label, a.n);
      const dest = path.join(dir, name);
      writeFileSync(dest, bytes, { mode: 0o600 });
      files.push({ kind: a.kind === "image" ? "image" : "document", path: dest, name });
    }
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  return { dir, files };
}

function sendHeartbeat(seats, capabilities) {
  return call("/api/subscription-seats/heartbeat", {
    device_id: DEVICE_ID,
    hostname: hostname(),
    agent_version: AGENT_VERSION,
    seats,
    capabilities,
  });
}

/**
 * STILL HERE, WHILE A RUN IS IN PROGRESS (28 Dec 2026). A run may take up to 480 s and the Worker calls a seat stale
 * after 120 s of silence, so one ping per cycle made every seat on this machine read as asleep during any long run.
 * It lives in this process and stops when `work` settles, so a dead claimer still goes quiet. A failed ping is logged
 * and never touches the run; a slow one is not stacked on.
 */
async function whileStillHere(seats, everyMs, work) {
  let sending = false;
  const pulse = setInterval(async () => {
    if (sending) return;
    sending = true;
    try {
      await sendHeartbeat(seats, currentCapabilities());
    } catch (err) {
      console.error(`heartbeat during a run failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      sending = false;
    }
  }, everyMs);
  try {
    return await work();
  } finally {
    clearInterval(pulse);
  }
}

/** The self-tests inject a short heartbeat interval and a synthetic probe. */
async function cycle(seats, { heartbeatMs = HEARTBEAT_INTERVAL_S * 1000, refresh = refreshAttachmentProof } = {}) {
  const capabilities = currentCapabilities();
  await sendHeartbeat(seats, capabilities);

  const claimed = await call("/api/subscription-seats/claim", {
    device_id: DEVICE_ID,
    seats,
    can_search: capabilities.includes("web_search"),
  });
  const run = claimed.body?.run;
  if (!run) {
    if (!ONCE && claimed.status === 200 && run === null) {
      const eligible = seats.filter((seat) => seat !== "codex" || claimed.body.backup_lanes_on === true);
      await whileStillHere(seats, heartbeatMs, () => refresh(eligible));
    }
    return { worked: false };
  }

  const seat = run.seat;
  if (!SEATS[seat]) {
    await call("/api/subscription-seats/report", {
      device_id: DEVICE_ID,
      run_id: run.id,
      error: `this claimer does not know the seat "${seat}"`,
    });
    return { worked: true };
  }

  /*
   * THE HANDLING LINE GOES IN FRONT OF THE WORK, not into a log. The router puts it on every run
   * because this is PRIVATE_MODEL_ONLY material, and the model about to read the prompt is the only
   * thing that can act on it.
   */
  let prompt = `${run.handling}\n\n---\n\n${run.prompt}`;
  let result;
  let fileDir = null;
  const stillHere = (work) => whileStillHere(seats, heartbeatMs, work);
  try {
    const carried = Array.isArray(run.attachments) ? run.attachments : [];
    if (carried.length > 0) {
      /*
       * THE SECOND WALL (0249). The Worker only parks a file for a claimer that declared the capability, but a stale
       * heartbeat or a second machine must not turn that into a model answering about a file it never opened.
       * A run whose files this machine has not proven it can read is reported as a failure in words, unrun.
       */
      const lacking = missingCapability(seat, carried, capabilities);
      if (lacking) {
        result = { ok: false, error: `this claimer has not proved it can read this kind of file on the ${SEATS[seat].displayName} seat (missing ${lacking}), so it did not run the work` };
      } else {
        const got = await stillHere(() => downloadAttachments(run));
        fileDir = got.dir;
        prompt = `${prompt}\n\n${attachmentNote(seat, got.files)}`;
        result = await stillHere(() => runOnSeat(seat, prompt, { files: got.files, cwd: got.dir, maxSeconds: run.max_seconds }));
      }
    } else {
      result = await stillHere(() => runOnSeat(seat, prompt, { search: run.needs_search === true, maxSeconds: run.max_seconds }));
    }
  } catch (err) {
    result = { ok: false, error: `the files for this run could not be fetched: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    // The files were for this run alone.
    if (fileDir) rmSync(fileDir, { recursive: true, force: true });
  }

  await call("/api/subscription-seats/report", {
    device_id: DEVICE_ID,
    run_id: run.id,
    ...(result.ok ? { output_text: result.output } : { error: result.error }),
    // A search run reports what it COUNTED; the Worker believes the answer only with at least one.
    ...(run.needs_search === true ? { search_events: result.ok ? result.searchEvents : 0, ...(result.ok && result.searchQueries?.length ? { search_queries: result.searchQueries } : {}) } : {}),
    // An exhausted seat is a fact about the plan, not about this prompt: the Worker skips the seat
    // until it resets instead of parking the next call on it too.
    ...(result.exhausted ? { seat_exhausted: true, ...(result.retryAfterSeconds ? { retry_after_seconds: result.retryAfterSeconds } : {}) } : {}),
  });
  return { worked: true };
}

async function usableSeats() {
  const seats = [];
  for (const seat of Object.keys(SEATS)) {
    if (!(await seatInstalled(seat))) continue;
    if (seat === "codex") {
      const verdict = codexSeatUsableHere();
      if (!verdict.ok) {
        console.error(`codex seat unusable: ${verdict.why}`);
        continue;
      }
    }
    seats.push(seat);
  }
  return seats;
}

async function main() {
  if (SELF_TEST) return selfTest();

  const seats = await usableSeats();
  if (DOCTOR) {
    console.log(`device: ${DEVICE_ID}`);
    console.log(`base url: ${BASE_URL}`);
    console.log(`access token in environment: ${accessHeaders() ? "yes" : "NO — the claimer cannot authenticate"}`);
    console.log(`usable seats: ${seats.length > 0 ? seats.join(", ") : "NONE"}`);
    console.log(`declares: ${currentCapabilities().join(", ")} (agent version ${AGENT_VERSION})`);
    process.exit(seats.length > 0 && accessHeaders() ? 0 : 1);
  }

  /*
   * NO USABLE SEAT IS A CLEAN EXIT, NOT AN ERROR, and this is the `bk_local_runtime` lesson from
   * the sister system: a backend permanently disabled with the reason "NO LOCAL HOST" is a lane
   * that looked broken for months. Here, absence is ordinary. The router never hears a heartbeat,
   * skips both seats with no delay, and the firm's work runs on the ladder exactly as before.
   */
  if (seats.length === 0) {
    console.log("No subscription seat is usable on this machine. Exiting quietly; the firm's work is unaffected.");
    return;
  }
  // #355: the job claimer keeps the checkout current; this process restarts onto it when idle.
  const STARTED_HEAD = repoHead();
  console.log(`${new Date().toISOString()} claiming for: ${seats.join(", ")} as ${DEVICE_ID} on ${STARTED_HEAD ?? "an unknown HEAD"}`);

  for (;;) {
    let worked = false;
    try {
      ({ worked } = await cycle(seats));
    } catch (err) {
      // A LOOP THAT DIES ON A NETWORK BLIP IS A LANE THAT SILENTLY DISAPPEARS. Logged and continued.
      console.error(`cycle failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (ONCE) return;
    /*
     * A cycle that DID work goes straight round again — a queue with two runs in it should not wait
     * thirty seconds for the second. A cycle that found nothing sleeps for the heartbeat interval,
     * which is also exactly how often the firm needs to hear from us.
     */
    if (!worked) {
      restartIfRepoMoved(STARTED_HEAD, repoHead(), process.exit, EXIT_PLANNED_RESTART);
      await new Promise((r) => setTimeout(r, HEARTBEAT_INTERVAL_S * 1000));
    }
  }
}

/** No network, no CLIs, no seats. Just the two parsers that decide whether a run succeeded. */
async function selfTest() {
  const cases = [
    ["single block is returned whole", () => extractAnswer("lane is alive") === "lane is alive"],
    ["the last block wins over a preamble", () => extractAnswer("thinking...\n\nlane is alive") === "lane is alive"],
    ["blank output is empty, never a false answer", () => extractAnswer("   \n \n ") === ""],
    ["undefined output does not throw", () => extractAnswer(undefined) === ""],
    ["her sign-off is never the answer (wc_bd8b68cb)", () => extractAnswer('UNDERSTOOD: check the trackers\n\n{"steer":["x"]}\n\n✅ nothing needed from you') === '{"steer":["x"]}'],
    ["a Claude answer keeps every paragraph and drops only her sign-off", () => extractAnswer("UNDERSTOOD: a\n\nANSWER: b\n\n🔴 NEEDS YOU: nothing", { whole: true }) === "UNDERSTOOD: a\n\nANSWER: b"],
    ["an answer that is only her sign-off is no answer", () => extractAnswer("✅ nothing needed from you", { whole: true }) === ""],
    ["the models-refresh line is known noise", () => looksLikeKnownNoise("ERROR: failed to refresh available models: unknown variant `max`")],
    ["an unrelated stderr line is not excused", () => !looksLikeKnownNoise("ERROR: authentication failed")],
    ["chatgpt auth mode is on the subscription", () => codexOnSubscription('{"auth_mode":"chatgpt","OPENAI_API_KEY":null}')],
    ["apikey auth mode is refused — it would bill per token", () => !codexOnSubscription('{"auth_mode":"apikey"}')],
    ["unparseable auth.json is refused, not assumed", () => !codexOnSubscription("{{{")],
    ["the seat never sees a vaulted key (OPENAI_API_KEY included) and keeps the ordinary environment", () => { const e = claudeChildEnv({ PATH: "/bin", HOME: "/h", [VAULT_INJECTED_VAR]: "ANTHROPIC_API_KEY,OPENAI_API_KEY,CLOUDFLARE_API_TOKEN", ANTHROPIC_API_KEY: "sk", OPENAI_API_KEY: "ok", CLAUDE_CODE_OAUTH_TOKEN: "o", CLOUDFLARE_API_TOKEN: "cf" }, undefined, new Set()); return Object.keys(e).sort().join() === "HOME,PATH,REPLY_CHECK_HARD_ONLY" && e.REPLY_CHECK_HARD_ONLY === "1"; }],
    ["a usage-limit notice is not an answer, even on exit 0", () => detectUsageLimit({ stdout: "Claude AI usage limit reached|1759071600" }).limited],
    ["'You've hit your limit' is a usage-limit notice", () => detectUsageLimit({ stdout: "You've hit your limit · resets 3pm" }).limited],
    ["a Codex usage-limit notice on stderr with no stdout is caught", () => detectUsageLimit({ stdout: "", stderr: "You've hit your usage limit. Try again in 3 hours." }).limited],
    ["an ordinary short answer is not a limit notice", () => !detectUsageLimit({ stdout: "The fund's reserve ratio is 0.35." }).limited],
    ["a long answer that discusses usage limits is still an answer", () => !detectUsageLimit({ stdout: `Usage limit reached is what the CLI prints. ${"x".repeat(700)}` }).limited],
    ["the reset time in a notice is read and clamped", () => { const r = detectUsageLimit({ stdout: "usage limit reached|1759071600" }, 1759071000_000).retryAfterSeconds; return r === 600; }],
    ["search: Codex's real probe output counts five searches and returns the last message", () => { const p = parseCodexSearch(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/codex-search-probe.jsonl"), "utf8")); return p.events === 5 && p.answer.startsWith("Two 2026 sponsors") && p.terminal === "completed"; }],
    ["search: searches and partial text followed by a failed turn is a failure, not an answer", () => { const o = searchOutcome({ events: 3, queries: [], answer: "I will look at the sponsor pages", errorText: "quota exceeded", terminal: "failed" }, "Codex CLI"); return o.ok === false && /before it finished/.test(o.error); }],
    ["search: a stream cut off before the turn ended is a failure even with text", () => searchOutcome({ events: 2, queries: [], answer: "partial", errorText: "", terminal: null }, "Codex CLI").ok === false],
    ["search: an answer with no counted searches is a failure in words, not an answer", () => { const o = searchOutcome({ events: 0, queries: [], answer: "Acme sponsors it", errorText: "", terminal: "completed" }, "Codex CLI"); return o.ok === false && /without running a single web search/.test(o.error); }],
    ["search: a Claude weekly-limit stream has no answer and its notice is found", () => { const p = parseClaudeSearch(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/claude-weekly-limit-stream.jsonl"), "utf8")); return p.answer === "" && detectUsageLimit({ stdout: p.errorText }).limited; }],
    ["a run is stopped at the row's own max_seconds plus grace (a 450 s deck edit is not killed at 150 s)", () => runTimeoutMs(450) === 480_000 && runTimeoutMs(78) === 108_000],
    ["a row with no max_seconds gets the router's longest attempt, never zero", () => runTimeoutMs(undefined) === 480_000 && runTimeoutMs(0) === 480_000],
    ["the Claude seat spawns on claudeSeatEnv and Codex on the plain claudeChildEnv", () => /seat === "claude_code" \? claudeSeatEnv\(process\.env\b[^:]*: claudeChildEnv\(process\.env\b/.test(readFileSync(fileURLToPath(import.meta.url), "utf8").split("function runOnSeat")[1]?.split("\n}\n")[0] ?? "")],
    // 9 Dec 2026: West Peek's plan token. The ONE name a Claude seat may hold is CLAUDE_CODE_OAUTH_TOKEN, and only from WP_CLAUDE_CODE_OAUTH_TOKEN.
    ["with West Peek's plan token vaulted the Claude seat gets exactly CLAUDE_CODE_OAUTH_TOKEN (that value) and the ordinary environment, no other key", () => { const e = claudeSeatEnv({ PATH: "/bin", HOME: "/h", [VAULT_INJECTED_VAR]: "ANTHROPIC_API_KEY,OPENAI_API_KEY,WP_CLAUDE_CODE_OAUTH_TOKEN,WP_ANTHROPIC_API_KEY", ANTHROPIC_API_KEY: "sk", OPENAI_API_KEY: "ok", WP_ANTHROPIC_API_KEY: "wk", CLAUDE_CODE_OAUTH_TOKEN: "seq-login", WP_CLAUDE_CODE_OAUTH_TOKEN: "wp-tok" }, undefined, new Set()); return Object.keys(e).sort().join() === "CLAUDE_CODE_OAUTH_TOKEN,HOME,PATH,REPLY_CHECK_HARD_ONLY" && e.CLAUDE_CODE_OAUTH_TOKEN === "wp-tok"; }],
    ["without the plan token no Claude seat env is made: the named stop WP_SEAT_TOKEN_MISSING, never the Mac's own login", () => { for (const t of [undefined, "", "  "]) { try { claudeSeatEnv({ PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "sk", CLAUDE_CODE_OAUTH_TOKEN: "seq-login", ...(t === undefined ? {} : { WP_CLAUDE_CODE_OAUTH_TOKEN: t }) }, undefined, new Set()); return false; } catch (e) { if (e?.code !== SEAT_TOKEN_MISSING) return false; } } return true; }],
    ["a claimed Claude run with no plan token fails by name before any child starts (the real runOnSeat path)", async () => { const had = process.env.WP_CLAUDE_CODE_OAUTH_TOKEN; delete process.env.WP_CLAUDE_CODE_OAUTH_TOKEN; try { const r = await runOnSeat("claude_code", "ping", { maxSeconds: 5 }); return r.ok === false && r.error.startsWith(SEAT_TOKEN_MISSING); } finally { if (had !== undefined) process.env.WP_CLAUDE_CODE_OAUTH_TOKEN = had; } }],
    ["the run's log line names West Peek's plan, never the token value", () => { const n = seatAccountNote(claudeSeatEnv({ WP_CLAUDE_CODE_OAUTH_TOKEN: "wp-secret-value" }, undefined, new Set())); return /West Peek plan token/.test(n) && !n.includes("wp-secret-value"); }],
    ["a Codex child never gets the Claude plan token", () => !("CLAUDE_CODE_OAUTH_TOKEN" in claudeChildEnv({ PATH: "/bin", WP_CLAUDE_CODE_OAUTH_TOKEN: "wp-tok" }, undefined, new Set())) && !("WP_CLAUDE_CODE_OAUTH_TOKEN" in claudeChildEnv({ PATH: "/bin", WP_CLAUDE_CODE_OAUTH_TOKEN: "wp-tok" }, undefined, new Set()))],
    ["a Codex run (plain, files, search) loads none of the Mac user's global instructions, keeps the sign-in and config, and leaves nothing behind (the real runOnSeat path)", async () => {
      const root = mkdtempSync(path.join(tmpdir(), "wp-seat-selftest-"));
      const had = { PATH: process.env.PATH, CODEX_HOME: process.env.CODEX_HOME };
      try {
        for (const [name, text] of [["AGENTS.md", "MARKER"], ["AGENTS.override.md", "MARKER"], ["auth.json", "signed-in"], ["config.toml", "configured"]]) writeFileSync(path.join(root, name), text);
        // Stands in for Codex: reports what its home holds, and refreshes the sign-in the way the CLI does (in place).
        writeFileSync(path.join(root, "codex"), `#!/bin/sh
printf '%s' "$(cat "$CODEX_HOME/AGENTS.md" "$CODEX_HOME/AGENTS.override.md" 2>/dev/null)|$(cat "$CODEX_HOME/auth.json")|$(cat "$CODEX_HOME/config.toml")" > "${root}/seen"
printf '%s' "$CODEX_HOME" > "${root}/home"
printf 'refreshed' > "$CODEX_HOME/auth.json"
echo answered
`, { mode: 0o755 });
        process.env.PATH = `${root}:${had.PATH}`;
        process.env.CODEX_HOME = root;
        for (const opts of [{}, { files: [{ kind: "document", path: "a.txt", name: "a.txt" }] }, { search: true }]) {
          writeFileSync(path.join(root, "auth.json"), "signed-in");
          const r = await runOnSeat("codex", "ping", { ...opts, maxSeconds: 5 });
          if (!opts.search && !(r.ok && r.output === "answered")) return false;
          if (readFileSync(path.join(root, "seen"), "utf8") !== "|signed-in|configured") return false;
          if (readFileSync(path.join(root, "auth.json"), "utf8") !== "refreshed") return false;
          if (existsSync(path.join(readFileSync(path.join(root, "home"), "utf8"), "auth.json"))) return false;
        }
        return true;
      } finally {
        for (const [k, v] of Object.entries(had)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
        rmSync(root, { recursive: true, force: true });
      }
    }],
    ["a run that outlasts the heartbeat interval keeps the seats awake: pings during it, none after it, a failed ping never costs the answer, one run at a time (the real cycle path)", async () => {
      const root = mkdtempSync(path.join(tmpdir(), "wp-seat-selftest-"));
      const names = ["PATH", "CODEX_HOME", "WP_OS_MAC_ACCESS_CLIENT_ID", "WP_OS_MAC_ACCESS_CLIENT_SECRET"];
      const had = Object.fromEntries(names.map((k) => [k, process.env[k]]));
      const realFetch = globalThis.fetch;
      const calls = [];
      try {
        writeFileSync(path.join(root, "auth.json"), "signed-in");
        writeFileSync(path.join(root, "codex"), "#!/bin/sh\nsleep 2\necho answered\n", { mode: 0o755 });
        Object.assign(process.env, { PATH: `${root}:${had.PATH}`, CODEX_HOME: root, WP_OS_MAC_ACCESS_CLIENT_ID: "test", WP_OS_MAC_ACCESS_CLIENT_SECRET: "test" });
        globalThis.fetch = async (url, init) => {
          const name = new URL(url).pathname.split("/").pop();
          calls.push({ name, body: JSON.parse(init.body) });
          if (name === "heartbeat" && calls.filter((c) => c.name === "heartbeat").length === 3) throw new Error("network blip");
          return new Response(JSON.stringify(name === "claim" ? { run: { id: "ccr_test", seat: "codex", handling: "h", prompt: "p", max_seconds: 20 } } : {}));
        };
        const { worked } = await cycle(["claude_code", "codex"], { heartbeatMs: 200 });
        const atEnd = calls.length;
        await new Promise((r) => setTimeout(r, 700));
        const order = calls.map((c) => c.name);
        const during = calls.slice(2, -1);
        return worked && calls.length === atEnd && order[0] === "heartbeat" && order[1] === "claim" && order.at(-1) === "report" && calls.at(-1).body.output_text === "answered" &&
          during.length >= 4 && during.every((c) => c.name === "heartbeat" && c.body.seats.join() === "claude_code,codex" && c.body.capabilities.includes("web_search"));
      } finally {
        globalThis.fetch = realFetch;
        for (const [k, v] of Object.entries(had)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
        rmSync(root, { recursive: true, force: true });
      }
    }],
    ["an idle claimer renews old or missing proof once a day, leaves fresh proof alone, and respects the backup switch", async () => {
      const root = mkdtempSync(path.join(tmpdir(), "wp-seat-proof-test-"));
      const names = ["HOME", "WP_OS_MAC_ACCESS_CLIENT_ID", "WP_OS_MAC_ACCESS_CLIENT_SECRET"];
      const saved = Object.fromEntries(names.map((k) => [k, process.env[k]]));
      const fetch = globalThis.fetch;
      const probed = [];
      const now = Date.parse("2026-12-31T00:00:00Z");
      let backupOn = false;
      try {
        Object.assign(process.env, { HOME: root, WP_OS_MAC_ACCESS_CLIENT_ID: "test", WP_OS_MAC_ACCESS_CLIENT_SECRET: "test" });
        globalThis.fetch = async (url) => new Response(JSON.stringify(
          new URL(url).pathname.endsWith("/claim") ? { run: null, backup_lanes_on: backupOn } : {},
        ));
        const at = (days) => new Date(now - days * 86_400_000).toISOString();
        writeProof({ at: at(1), seats: { claude_code: { image: { ok: true, at: at(1) }, pdf: { ok: true, at: at(22) } } } });
        const refresh = (seats) => refreshAttachmentProof(seats, {
          now, probe: async (seat) => probed.push(seat),
        });
        const idle = () => cycle(["claude_code", "codex"], { refresh });
        await idle();
        await idle();
        if (probed.join() !== "claude_code") return false;
        backupOn = true;
        await idle();
        await idle();
        if (probed.join() !== "claude_code,codex") return false;
        backupOn = false;
        writeProof({ at: at(1), seats: { claude_code: { image: { ok: true, at: at(1) }, pdf: { ok: true, at: at(1) } } } });
        await idle();
        return probed.filter((seat) => seat === "claude_code").length === 1;
      } finally {
        globalThis.fetch = fetch;
        for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
        rmSync(root, { recursive: true, force: true });
      }
    }],
    ["the seat check finds a real binary, refuses a missing one, and prints no Node deprecation warning (DEP0190, 11 Dec 2026)", async () => {
      const seen = [];
      const onWarn = (w) => seen.push(w.code ?? w.name);
      process.on("warning", onWarn);
      try {
        const there = await binInstalled("sh");
        const missing = await binInstalled("no-such-seat-binary-xyz");
        const injected = await binInstalled("sh; echo pwned");
        await new Promise((r) => setImmediate(r));
        return there === true && missing === false && injected === false && seen.length === 0;
      } finally { process.off("warning", onWarn); }
    }],
  ];
  let failed = 0;
  for (const [name, fn] of cases) {
    let ok = false;
    try {
      ok = (await fn()) === true;
    } catch {
      ok = false;
    }
    console.log(`${ok ? "  ok  " : "  FAIL"} ${name}`);
    if (!ok) failed += 1;
  }
  // Rule 0: a self-test that ran nothing has not passed.
  if (cases.length === 0) {
    console.error("SELF-TEST examined ZERO cases — it cannot have passed.");
    process.exit(1);
  }
  if (failed > 0) {
    console.error(`SELF-TEST FAILED: ${failed} of ${cases.length}`);
    process.exit(1);
  }
  console.log(`SELF-TEST PASSED: ${cases.length} cases`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
