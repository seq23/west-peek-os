#!/usr/bin/env node
// A CHIEF'S BROWSER LANE, PROVEN BY A REAL TEST RUN (12 Dec 2026, overhaul task 42: "FULL AGENTS FINISHED ... incl
// browser lane"). A lane counts only when a real run opened a real page and did something. This runs ONE marked TEST
// session for Wren or Walker through the very code a partner's email starts (scripts/duties/partner-session.mjs run():
// the chief's locked `claude -p` (dontAsk, no settings, no connectors, no Chrome extension, Read/Write/Edit/WebSearch and
// the chief tools only), the chief's own headless Chrome profile, the same gate and hard stops). Only the West Peek OS
// Worker is replaced, by a TEST door: no listed sites (public pages only), and every tool that would reach mail, Drive,
// GitHub, approvals or a card is refused, so a TEST run sends, saves and changes nothing.
//
// Every page and action is one line in the chief's browser log (~/.west-peek-os/chiefs/<chief>/browser.log, marked
// TEST), and the run's verdict is the last line there. A run that read no page is NAMED STOP [NO_PAGE_READ], exit 3;
// one that read a page but did no action is NAMED STOP [NO_ACTION_DONE], exit 3.
//
//   node scripts/vault/vault.mjs run -- node scripts/chiefs/browser-proof.mjs --chief wren --url https://…
//   node scripts/chiefs/browser-proof.mjs --self-test
//
// Exit: 0 PASS · 1 SESSION_FAILED / SESSION_CRASHED · 3 NO_PAGE_READ / NO_ACTION_DONE · 64 NOT_A_CHIEF / NOT_A_PUBLIC_PAGE / LOG_UNWRITABLE
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { browserLogFile, isPublicVenueUrl } from "./browser.mjs";

const CHIEFS = { wren: "Wren", walker: "Walker" };
export const TEST_DOOR_REFUSAL = "TEST_RUN_NO_WORKER";

/**
 * The Worker's place in a TEST run. No listed sites, so only a public page opens (public_venue); a turn may make an
 * ordinary move on that page (the gate still sends every send, post, delete, terms or account change to a tap, which
 * this door refuses, and never pays). Everything else is refused: nothing reaches a mailbox, a card or GitHub.
 */
export async function testDoor(tool) {
  if (tool === "browser_sites") return { ok: true, sites: [], may_change: true };
  if (tool === "browser_bind" || tool === "browser_used" || tool === "save_ask") return { ok: true };
  return { ok: false, code: TEST_DOOR_REFUSAL, detail: "This is a TEST run with no West Peek OS Worker behind it: nothing is sent, saved or changed. Use only the browser tools." };
}

/** The TEST session's job, shaped as the Worker shapes a PARTNER_SESSION claim. */
export function proofJob({ chief, url, stamp }) {
  const name = CHIEFS[chief];
  return {
    phase: "SESSION", model: "opus", max_seconds: 900, backup_lanes_on: false,
    employee: { name },
    card: { id: `test_browser_${chief}_${stamp}`, title: `TEST: ${name}'s browser lane`, requested_by: "TEST run (scripts/chiefs/browser-proof.mjs)" },
    request: [
      `TEST RUN of your browser, ${name}. This is a marked TEST: it is not real work, nothing is sent, and no partner is waiting.`,
      `1. Open ${url} with browser_open and public_venue: true.`,
      "2. Click one link on that page that leads to another page on the same site (browser_act, action click, effect ordinary).",
      "3. In your reply, give each page's title or main heading and the address you ended on, in two short lines.",
      "Use only browser_open, browser_read, browser_act and save_ask. Any other tool is refused in a TEST run.",
    ].join("\n"),
    memory: "", corrections: [], answers: [], attachments: [], drive_files: [],
    limits: ["TEST run: no email, no message, no change to any account, file or card."],
  };
}

const oneLine = (text, limit = 240) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, limit);

/**
 * One TEST run. Returns { code, line }; the line is also the last line of the chief's browser log.
 * deps.runSession(job, ctx, dependencies) is partner-session's run() unless a test passes another.
 */
export async function proveBrowserLane({ chief, url }, deps = {}) {
  const now = deps.now ?? (() => new Date());
  const home = deps.home ?? homedir();
  const stop = (code, name, why) => ({ code, line: `NAMED STOP [${name}] ${why}` });
  if (!CHIEFS[chief]) return stop(64, "NOT_A_CHIEF", `--chief must be wren or walker (got ${oneLine(chief, 40) || "nothing"})`);
  if (!isPublicVenueUrl(url)) return stop(64, "NOT_A_PUBLIC_PAGE", "--url must be a public https page (no login, no local or private address)");
  const logFile = browserLogFile(chief, home);
  const stamp = now().toISOString().replace(/[-:.]/g, "").slice(0, 15);
  let pages = 0;
  let actions = 0;
  const jobDir = mkdtempSync(path.join(tmpdir(), "chief-browser-proof-"));
  let result;
  try {
    const runSession = deps.runSession ?? (await import("../duties/partner-session.mjs")).run;
    result = await runSession(proofJob({ chief, url, stamp }), {
      jobDir, env: deps.env ?? process.env, workspace: (tool, args) => testDoor(tool, args), progress: deps.progress ?? ((m) => console.log(`  ${m}`)),
    }, {
      browser: { tag: "TEST", onEntry: (entry) => { if (entry.ok) { pages += 1; if (entry.tool === "act") actions += 1; } (deps.onEntry ?? ((e) => console.log(`  ${e.line}`)))(entry); } },
      scooterWatch: () => "",
    });
  } catch (error) {
    result = { status: "failed", reason: `SESSION_CRASHED: ${oneLine(error?.message ?? error, 300)}` };
  } finally {
    rmSync(jobDir, { recursive: true, force: true });
  }
  const verdict = result?.status !== "ok"
    ? stop(1, String(result?.reason ?? "").startsWith("SESSION_CRASHED") ? "SESSION_CRASHED" : "SESSION_FAILED", oneLine(result?.reason ?? "the session gave no result", 400))
    : pages === 0 ? stop(3, "NO_PAGE_READ", "the session finished but its browser read no page, so the lane is not proven")
      // "Opened a real page AND did something": Wren's first run read the page, could not click, and was not a pass.
      : actions === 0 ? stop(3, "NO_ACTION_DONE", `the browser read ${pages} page(s) but did no action, so the lane is half proven`)
      : { code: 0, line: `PASS pages=${pages} actions=${actions} reply="${oneLine(result.reply ?? result.asks?.[0]?.why ?? "")}"` };
  const record = `${now().toISOString()} ${chief} TEST proof ${verdict.line}\n`;
  try {
    mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 });
    appendFileSync(logFile, record, { mode: 0o600 });
  } catch {
    return stop(verdict.code || 64, "LOG_UNWRITABLE", `the verdict could not be written to ${logFile}: ${verdict.line}`);
  }
  return { ...verdict, logFile, pages, actions };
}

// ── Self-test (CI: "A chief's browser lane proof never passes on nothing") ───────────────────────────────────────

async function selfTest() {
  const home = mkdtempSync(path.join(tmpdir(), "chief-proof-home-"));
  const at = () => new Date("2026-12-12T15:00:00Z");
  const quiet = { home, now: at, progress: () => {}, onEntry: () => {}, env: {} };
  const ok = { status: "ok", asks: [{ words: "TEST", status: "DONE", why: "read it" }], reply: "Example Domains\nIANA-managed Reserved Domains" };
  const pagesThen = (n, acts = 0, out = ok) => async (job, ctx, deps) => {
    for (let i = 0; i < n; i += 1) deps.browser.onEntry({ tool: i < acts ? "act" : "open", ok: true, code: null, line: "x" });
    deps.browser.onEntry({ tool: "act", ok: false, code: "NEEDS_YOUR_TAP", line: "x" });
    return out;
  };
  const log = (chief) => { try { return readFileSync(browserLogFile(chief, home), "utf8"); } catch { return ""; } };
  const URL_OK = "https://www.iana.org/help/example-domains";
  let seen = null;
  const cases = [
    ["a session that read no page is NAMED STOP [NO_PAGE_READ], exit 3, never a pass", async () => {
      const r = await proveBrowserLane({ chief: "wren", url: URL_OK }, { ...quiet, runSession: pagesThen(0) });
      return r.code === 3 && r.line.includes("NAMED STOP [NO_PAGE_READ]") && /wren TEST proof NAMED STOP \[NO_PAGE_READ\]/.test(log("wren"));
    }],
    ["a page read with no action done is NAMED STOP [NO_ACTION_DONE], exit 3 (Wren's first real run, 12 Dec 2026)", async () => {
      const r = await proveBrowserLane({ chief: "wren", url: URL_OK }, { ...quiet, runSession: pagesThen(1, 0) });
      return r.code === 3 && r.line.includes("NAMED STOP [NO_ACTION_DONE]");
    }],
    ["only refused browser calls count as no page read", async () => {
      const r = await proveBrowserLane({ chief: "walker", url: URL_OK }, { ...quiet, runSession: async (job, ctx, deps) => {
        deps.browser.onEntry({ tool: "open", ok: false, code: "CAPTCHA", line: "x" }); return ok; } });
      return r.code === 3;
    }],
    ["a failed session is NAMED STOP [SESSION_FAILED], exit 1, even when a page was read", async () => {
      const r = await proveBrowserLane({ chief: "walker", url: URL_OK }, { ...quiet, runSession: pagesThen(1, 0, { status: "failed", reason: "WP_SEAT_TOKEN_MISSING: no token" }) });
      return r.code === 1 && r.line.includes("NAMED STOP [SESSION_FAILED]") && r.line.includes("WP_SEAT_TOKEN_MISSING");
    }],
    ["a crashed session is NAMED STOP [SESSION_CRASHED], exit 1", async () => {
      const r = await proveBrowserLane({ chief: "wren", url: URL_OK }, { ...quiet, runSession: async () => { throw new Error("spawn claude ENOENT"); } });
      return r.code === 1 && r.line.includes("NAMED STOP [SESSION_CRASHED]");
    }],
    ["pages read and a finished session is PASS with the counts, marked TEST in the chief's own log", async () => {
      const r = await proveBrowserLane({ chief: "walker", url: URL_OK }, { ...quiet, runSession: pagesThen(2, 1) });
      return r.code === 0 && r.line.startsWith("PASS pages=2 actions=1") && /walker TEST proof PASS pages=2 actions=1 reply="Example Domains IANA/.test(log("walker"));
    }],
    ["the TEST run is a real partner session job for that chief, through the TEST door", async () => {
      await proveBrowserLane({ chief: "wren", url: URL_OK }, { ...quiet, runSession: async (job, ctx) => { seen = { job, ctx }; return ok; } });
      return seen.job.phase === "SESSION" && seen.job.employee.name === "Wren" && seen.job.request.includes(URL_OK) && /^TEST/.test(seen.job.card.title) &&
        seen.job.backup_lanes_on === false && (await seen.ctx.workspace("browser_sites")).sites.length === 0;
    }],
    ["the TEST door refuses every tool that could send, save or change: mail, partner, GitHub, approvals, uploads", async () => {
      const tools = ["daily_mail", "tell_partner", "correspondence", "change_workspace", "github", "approve", "request_approval", "use_approval", "upload_file", "schedule_work", "hand_to_chief"];
      const answers = await Promise.all(tools.map((t) => testDoor(t)));
      return answers.every((a) => a.ok === false && a.code === TEST_DOOR_REFUSAL);
    }],
    ["not a chief, or not a public https page, stops before any session starts", async () => {
      let started = 0;
      const runSession = async () => { started += 1; return ok; };
      const a = await proveBrowserLane({ chief: "simone", url: URL_OK }, { ...quiet, runSession });
      const b = await proveBrowserLane({ chief: "wren", url: "http://example.com/" }, { ...quiet, runSession });
      const c = await proveBrowserLane({ chief: "wren", url: "https://localhost/admin" }, { ...quiet, runSession });
      return a.code === 64 && b.code === 64 && c.code === 64 && started === 0 && a.line.includes("NOT_A_CHIEF") && b.line.includes("NOT_A_PUBLIC_PAGE");
    }],
  ];
  let failed = 0;
  for (const [name, fn] of cases) {
    let pass = false;
    try { pass = (await fn()) === true; } catch (error) { console.error(`  error in "${name}": ${error?.message ?? error}`); }
    console.log(`${pass ? "  ok  " : "  FAIL"} ${name}`);
    if (!pass) failed += 1;
  }
  rmSync(home, { recursive: true, force: true });
  if (!cases.length || failed) {
    console.error(`SELF-TEST FAILED: ${failed} of ${cases.length}`);
    process.exit(1);
  }
  console.log(`SELF-TEST PASSED: ${cases.length} cases`);
}

async function main(argv) {
  if (argv.includes("--self-test")) return selfTest();
  const arg = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] ?? "" : ""; };
  const out = await proveBrowserLane({ chief: arg("--chief").toLowerCase(), url: arg("--url") });
  console.log(out.line);
  if (out.logFile) console.log(`OUTPUT chief-browser-proof ${arg("--chief").toLowerCase()} ${out.code === 0 ? "PASS" : "STOP"} pages=${out.pages} actions=${out.actions} log=${out.logFile}`);
  process.exit(out.code);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) await main(process.argv.slice(2));
