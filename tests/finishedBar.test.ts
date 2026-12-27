import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { codexSpentUsage, FIRST_RUN_WAITS, firstRunArgs, firstRunKey, firstRunVerdict, resumeFirstRun, settleFirstRun, readReview, REVIEW_ROUNDS, reviewAndFix, runReview, settleFixTurn } from "../scripts/duties/web-property-change.mjs";

/**
 * THE v1.0 BAR ON THE MAC (owner, 13 Nov 2026: "v1.0 final with persistence and veteran UX/UI POV"). A fresh-eyes
 * review before the PR is read, its blocking findings fixed by the builder a bounded number of times, then a named
 * stop; and a first run on the preview that must really pass before any preview is sent. The CLIs are fakes.
 */
const SPENT = "You've hit your usage limit. Try again in 3 hours.";
function fakes(claudeSpent: boolean) {
  const calls: string[] = [];
  return {
    calls,
    runBrain: async () => (calls.push("claude"), claudeSpent ? { code: 1, out: "", err: SPENT } : { code: 0, out: "{}", err: "" }),
    runWorker: async () => (calls.push("codex"), { code: 0, out: "wrote a review", err: "" }),
    // agy as it really stands until 9 Dec 2026: 0% left, skipped by name (never the real CLI in a test).
    runAgy: async (model: string) => (calls.push(`agy:${model}`), { code: 1, out: "", err: "agy must not run in this test" }),
    agyReady: (group: string) => ({ ok: false, why: `agy ${group} weekly allowance is at 0%` }),
    brainSpent: (r: { out: string; err: string }) => (`${r.out}${r.err}`.includes("usage limit") ? SPENT : null),
    workerSpent: codexSpentUsage,
    workerUsable: () => ({ ok: true, why: "auth_mode=chatgpt" }),
    resetsIn: () => 3 * 3600,
  };
}

describe("the v1.0 bar on the Mac: a fresh-eyes review and a first run", () => {
  it("the review keeps an LP job's routing (the LP row): Claude first, never a free route; her switch off, Codex never reviews; on, with Claude out of usage Codex's review is HELD for Claude's check", async () => {
    const jobDir = mkdtempSync(path.join(tmpdir(), "wpos-review-"));
    try {
      const prompt = "REQUEST: build Scooter's dashboard with sign-in.";
      const off = fakes(true);
      await runReview({ job: { card_kind: "WEB_PROPERTY_CHANGE", private_model_only: true }, prompt, jobDir: mkdtempSync(path.join(tmpdir(), "wpos-review-")) }, off);
      expect(off.calls, "switch off (the default): Claude only, her Codex never").toEqual(["claude"]);
      const priv = fakes(true);
      const r = await runReview({ job: { card_kind: "WEB_PROPERTY_CHANGE", private_model_only: true, backup_lanes_on: true }, prompt, jobDir }, priv);
      expect(priv.calls, "LP review work: Claude, then its backup Codex; agy at 0% skipped; never a free lane").toEqual(["claude", "codex"]);
      expect(r.servedBy).toBe("codex");
      expect(r.heldForClaude, "Codex's review of LP work does not stand until Claude has checked it").toContain("NAMED WAIT [CLAUDE_CHECK]");
      expect(readFileSync(path.join(jobDir, "routes.log"), "utf8")).toMatch(/REVIEW → brain: .*real LP data/);
      // The same turn on a job that is not private may fall back to Codex, held for Claude's check: the test can fail.
      const open = fakes(true);
      const o = await runReview({ job: { card_kind: "WEB_PROPERTY_CHANGE", backup_lanes_on: true }, prompt, jobDir: mkdtempSync(path.join(tmpdir(), "wpos-review-")) }, open);
      expect(open.calls).toEqual(["claude", "codex"]);
      expect(o.heldForClaude).toBeTruthy();
    } finally {
      rmSync(jobDir, { recursive: true, force: true });
    }
  });

  it("blocking findings go back to the builder, at most REVIEW_ROUNDS times, then a named stop; a clean review passes with what was fixed", async () => {
    const blocking = { findings: [{ lens: "engineer", finding: "notes are kept in memory and vanish on reload", blocking: true }] };
    const clean = { findings: [{ lens: "ux", finding: "the empty state could say more", blocking: false }], summary: "finished" };
    // Fixed on the first round.
    let rebuilds = 0;
    const fixed = await reviewAndFix({ review: async (round) => ({ verdict: readReview(JSON.stringify(round === 0 ? blocking : clean)) }), rebuild: async () => (rebuilds++, {}) });
    expect(rebuilds).toBe(1);
    expect(fixed.line).toMatch(/1 fixed, 1 note — finished/);
    // Never fixed: exactly REVIEW_ROUNDS fix turns, then a stop a human sees, never a pass.
    rebuilds = 0;
    const stuck = await reviewAndFix({ review: async () => ({ verdict: readReview(JSON.stringify(blocking)) }), rebuild: async () => (rebuilds++, {}) });
    expect(rebuilds).toBe(REVIEW_ROUNDS);
    expect(stuck.report).toMatchObject({ phase: "BUILD", status: "failed" });
    expect(stuck.report!.reason).toMatch(/^NAMED STOP \[REVIEW_NOT_MET\].*vanish on reload/);
    // No readable review file is a stop, not a pass.
    const silent = await reviewAndFix({ review: async () => ({ verdict: readReview("not json") }), rebuild: async () => ({}) });
    expect(silent.report!.reason).toMatch(/^NAMED STOP \[REVIEW_UNREADABLE\]/);
    // A wait (the review's route out of usage) is returned as it is.
    const wait = { phase: "BUILD", status: "failed", reason: "NAMED WAIT [CLAUDE_LIMIT] …", waits_seconds: 600 };
    expect((await reviewAndFix({ review: async () => ({ report: wait }), rebuild: async () => ({}) })).report).toBe(wait);
  });

  it("the first run passes only with a zero exit that printed FIRST_RUN OK; no script, a failure or silence stops the preview by name", () => {
    expect(firstRunVerdict({ hasScript: false })).toMatchObject({ ok: false });
    expect(firstRunVerdict({ hasScript: false }).line).toMatch(/^NAMED STOP \[FIRST_RUN_MISSING\]/);
    expect(firstRunVerdict({ hasScript: true, exit: 1, out: "sign-in returned 401" }).line).toMatch(/^NAMED STOP \[FIRST_RUN_FAILED\].*401/);
    expect(firstRunVerdict({ hasScript: true, exit: 0, out: "loaded the page" }).line).toMatch(/^NAMED STOP \[FIRST_RUN_SILENT\]/);
    const ok = firstRunVerdict({ hasScript: true, exit: 0, out: "> first-run\nFIRST_RUN OK signed in, 12 real rows, saved a note, reload kept it" });
    expect(ok).toMatchObject({ ok: true });
    expect(ok.line).toContain("saved a note, reload kept it");
  });
});

describe("a first run stopped only by the preview's request cap waits; it does not spend the build (27 Dec 2026)", () => {
  const capped = '429 {"ok":false,"error":"rate_limited"}';
  it("a 429 cap is a wait; any other failure, alone or beside it, still stops", () => {
    expect(firstRunVerdict({ hasScript: true, exit: 1, out: `${capped}\nnpm error code 1\nCommand failed: npm run first-run` })).toMatchObject({ ok: false, waits_seconds: 3600, line: expect.stringMatching(/^NAMED WAIT \[FIRST_RUN_RATE_LIMITED\]/) });
    expect(firstRunVerdict({ hasScript: true, exit: 1, out: '429 {"error":"rate_limited","retry_after":900}' }).waits_seconds).toBe(900);
    for (const out of ['500 {"ok":false}', `500 {"ok":false}\n${capped}`, `${capped}\nretried, signed in\nsaved a note\nexpected 12 rows, saw 0`, "loaded 429 rows, then the button did nothing"]) {
      const v = firstRunVerdict({ hasScript: true, exit: 1, out });
      expect(v.line, out).toMatch(/^NAMED STOP \[FIRST_RUN_FAILED\]/);
      expect(v.waits_seconds).toBeUndefined();
    }
  });

  it("the finished build is kept and only its first run is tried again; other words or another commit build as always", async () => {
    const packageDir = mkdtempSync(path.join(tmpdir(), "first-run-"));
    const job = { target_repo: "site", request: "add the hours", plan: { text: "the plan" }, last_refusal: null };
    const key = firstRunKey(job);
    expect(firstRunKey({ ...job, last_refusal: "1. NAMED WAIT" }), "the wait's own record is not a new job").toBe(key);
    const kept = { key, head: "abc", preview_url: "https://p.pages.dev", report: { phase: "BUILD", status: "ok", pr_url: "https://github.com/o/r/pull/9", proof: "validate green" } };
    const cap = firstRunVerdict({ hasScript: true, exit: 1, out: capped });
    let runs = 0;
    const again = (ran: ReturnType<typeof firstRunVerdict>, over = {}) => resumeFirstRun({ packageDir, repo: "site", key, head: "abc", firstRun: async (url) => (runs++, expect(url).toBe("https://p.pages.dev"), ran), ...over });
    try {
      expect(await again(cap), "nothing kept: a normal build").toBeNull();
      expect(settleFirstRun({ packageDir, repo: "site", kept, ran: cap })).toMatchObject({ status: "failed", waits_seconds: 3600 });
      expect(await again(cap), "still capped: it waits again").toMatchObject({ status: "failed", waits_seconds: 3600 });
      const ok = await again(firstRunVerdict({ hasScript: true, exit: 0, out: "FIRST_RUN OK saved a note" }));
      expect(ok).toMatchObject({ status: "ok", pr_url: "https://github.com/o/r/pull/9", proof: expect.stringMatching(/validate green\nfirst run on the preview: FIRST_RUN OK/) });
      expect(runs).toBe(2);
      expect(await again(cap), "used once").toBeNull();
      settleFirstRun({ packageDir, repo: "site", kept, ran: cap });
      expect(await again(cap, { head: "def" }), "the branch moved: build").toBeNull();
      settleFirstRun({ packageDir, repo: "site", kept, ran: cap });
      expect(await again(cap, { key: firstRunKey({ ...job, request: "add the address" }) }), "new words: build").toBeNull();
      const last = settleFirstRun({ packageDir, repo: "site", kept: { ...kept, waits: FIRST_RUN_WAITS }, ran: cap });
      expect(last, "a cap that never clears stops by name").toMatchObject({ reason: expect.stringMatching(/^NAMED STOP \[FIRST_RUN_FAILED\]/) });
      expect(last).not.toHaveProperty("waits_seconds");
    } finally {
      rmSync(packageDir, { recursive: true, force: true });
    }
  });
});

describe("a fix turn after the review may ask for runs (14 Nov 2026)", () => {
  it("its needs_runs goes through the build turn's run loop with the findings kept, never back to the Worker as the report", async () => {
    const seen: Array<{ status: string; note: string | null }> = [];
    const settle = async (r: { status: string }, note: string | null) => {
      seen.push({ status: r.status, note });
      return { result: { phase: "BUILD", status: "ok", pr_url: "https://github.com/o/r/pull/9" }, problem: null };
    };
    const asked = { phase: "BUILD", status: "needs_runs", runs: [{ script: "dashboard:setup", env: "preview" }] };
    const out = await settleFixTurn(asked, null, settle, "THE FRESH-EYES REVIEW FOUND: 1. the empty state has no button");
    expect(out.result?.status, "the runs were run and the turn finished").toBe("ok");
    expect(seen).toEqual([{ status: "needs_runs", note: "THE FRESH-EYES REVIEW FOUND: 1. the empty state has no button" }]);
    const ok = { phase: "BUILD", status: "ok", pr_url: "https://github.com/o/r/pull/9" };
    expect((await settleFixTurn(ok, null, settle, "x")).result, "an ok turn is untouched").toBe(ok);
    expect(seen, "and runs nothing").toHaveLength(1);
  });
});

describe("first run on a job across several sites of one repo (wc_d4b961bc, 17 Nov 2026)", () => {
  it("each preview link is its own --url, never the email's joined line", () => {
    const line = "https://work-wpc-d4b961bc.west-peek-ventures.pages.dev · https://work-wpc-d4b961bc.west-peek-productions.pages.dev · https://work-wpc-d4b961bc.join-west-peek-main.pages.dev";
    const { args, envUrl } = firstRunArgs(line);
    expect(args).toEqual([
      "run", "first-run", "--",
      "--url", "https://work-wpc-d4b961bc.west-peek-ventures.pages.dev",
      "--url", "https://work-wpc-d4b961bc.west-peek-productions.pages.dev",
      "--url", "https://work-wpc-d4b961bc.join-west-peek-main.pages.dev",
    ]);
    expect(args.some((a) => a.includes(" · ")), "no argument carries the joined line").toBe(false);
    expect(envUrl.split(",")).toHaveLength(3);
    expect(firstRunArgs("https://x.y.pages.dev").args).toEqual(["run", "first-run", "--", "--url", "https://x.y.pages.dev"]);
  });
});
