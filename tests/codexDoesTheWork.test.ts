import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { agyUsable, loadRoles, routeFor, runInOrder, ROLES_FILE } from "../scripts/lib/model-roles.mjs";
import { CLAUDE_CHECK_NOTE, codexSpentUsage, runModel, spentReport } from "../scripts/duties/web-property-change.mjs";

/**
 * WHICH ROUTE DOES A MAC JOB'S TURN (owner, 4 Dec 2026, model plan draft 3; her rulings 10 Dec 2026: agy and Codex
 * taken out of West Peek OS's order, "but i want agy and codex to be available in a switch to flip manually"). By KIND,
 * from the one chain list (src/shared/ai/modelOrder.json), with one fence for real LP data:
 *   SWITCH OFF (the default; the Worker stamps `backup_lanes_on` on the job at the claim): every kind runs on West
 *                 Peek's own Claude only; agy and Codex are never handed the work, and a spent Claude is a named wait.
 *   SWITCH ON     her Codex and agy come right after West Peek's Claude plan, in the backup block's order (owner,
 *                 16 Dec 2026: Claude plan first, then Codex and Antigravity, API credit last):
 *     HIGH_STAKES   Claude → Codex → Claude Opus via agy → Gemini 4 Neon XHigh via agy; another company's result is
 *                   held for Claude's check.
 *     HARD_INTERNAL Claude → Codex → Claude Sonnet via agy → Gemini 4 Neon High via agy; nothing is held.
 *     LP            Claude → Codex → Gemini 4 Neon High via agy; another company's result is held; never a free lane.
 * The CLIs are fakes: each records that it was called. agy defaults to its real state until 9 Dec 2026: 0% left,
 * so it is skipped by name. Names and figures are made up.
 */
const SPENT = "You've hit your usage limit. Try again in 3 hours.";
const spentWords = (r: { out: string; err: string }) => (`${r.out}${r.err}`.includes("usage limit") ? SPENT : null);
/** Switch off: West Peek's own Claude only, every kind. */
const OWN = ["claude"];
/** Switch on: her Codex, then agy, after Claude. */
const HS = ["claude", "codex", "agy:claude-opus-5-5-high", "agy:gemini-4-neon-xhigh"];
const HI = ["claude", "codex", "agy:claude-sonnet-5-5-high", "agy:gemini-4-neon-high"];
const LP = ["claude", "codex", "agy:gemini-4-neon-high"];
function fakes(opts: { claudeSpent?: boolean; codexSpent?: boolean; codexUsable?: boolean; agyZero?: boolean; agyAnswers?: (model: string) => boolean } = {}) {
  const calls: string[] = [];
  const lines: string[] = [];
  const agyZero = opts.agyZero ?? true;
  return {
    calls,
    lines,
    onLine: (l: string) => lines.push(l),
    runBrain: async () => (calls.push("claude"), opts.claudeSpent ? { code: 1, out: "", err: SPENT } : { code: 0, out: "{}", err: "" }),
    runWorker: async () => (calls.push("codex"), opts.codexSpent ? { code: 0, out: "", err: SPENT } : { code: 0, out: "wrote result", err: "" }),
    runAgy: async (model: string) => (calls.push(`agy:${model}`), opts.agyAnswers?.(model) ? { code: 0, out: `agy result (${model})`, err: "" } : { code: 0, out: "", err: SPENT }),
    agyReady: (group: string) => (agyZero ? { ok: false, why: `agy ${group} weekly allowance is at 0% until 9 Dec` } : { ok: true, why: "" }),
    agySpent: spentWords,
    brainSpent: spentWords,
    workerSpent: codexSpentUsage,
    workerUsable: () => (opts.codexUsable === false ? { ok: false, why: "auth.json records an API key, not the ChatGPT plan" } : { ok: true, why: "auth_mode=chatgpt" }),
    resetsIn: () => 3 * 3600,
  };
}
const PLAIN = "REQUEST: make the RSVP button on the Rooms page orange and add the 14 Nov date.";
const WEB = "WEB_PROPERTY_CHANGE";
/** The real table with one made-up kind added, so READING and BULK_WRITING phases can be asked for. */
const rolesWith = () => {
  const cfg = JSON.parse(readFileSync(ROLES_FILE, "utf8"));
  cfg.jobs.TIDY_UP = { SWEEP: "READING", LIST: "BULK_WRITING" };
  return loadRoles(JSON.stringify(cfg));
};

describe("which route does a Mac job's turn", () => {
  it("HIGH_STAKES work (a site REVIEW, a partner session, anything unnamed): switch off, Claude only and a spent Claude is a wait; switch on, then Codex, Claude via agy, Gemini 4 Neon via agy, another company's result held for Claude's check", async () => {
    for (const [kind, phase] of [[WEB, "REVIEW"], ["PARTNER_SESSION", "SESSION"], ["SOMETHING_NEW", "BUILD"], [WEB, "A_PHASE_NOBODY_NAMED"]] as const) {
      // SWITCH OFF (the default): West Peek's own Claude only; agy and Codex are never handed the work.
      const own = routeFor({ kind, phase, prompt: PLAIN });
      expect(own, `${kind} ${phase} off`).toMatchObject({ jobClass: "HIGH_STAKES", private: false, workClass: "HIGH_STAKES", order: OWN, role: "brain" });
      const offFine = fakes();
      expect((await runInOrder({ route: own, ...offFine })).servedBy).toBe("claude");
      expect(offFine.calls).toEqual(["claude"]);
      const offOut = fakes({ claudeSpent: true, agyZero: false, agyAnswers: () => true });
      const ro0 = await runInOrder({ route: own, ...offOut });
      expect(offOut.calls, "switch off: a spent Claude is never handed to agy or Codex, even with allowance").toEqual(["claude"]);
      expect(ro0.heldForClaude).toBeUndefined();
      expect(spentReport(phase, ro0), "it waits for Claude's reset").toMatchObject({ phase, status: "failed", waits_seconds: 3 * 3600 });

      // SWITCH ON: her Codex, then agy, come right after Claude.
      const route = routeFor({ kind, phase, prompt: PLAIN, backupOn: true });
      expect(route, `${kind} ${phase}`).toMatchObject({ jobClass: "HIGH_STAKES", private: false, workClass: "HIGH_STAKES", order: HS, held: true, role: "brain" });
      const fine = fakes();
      expect((await runInOrder({ route, ...fine })).servedBy).toBe("claude");
      expect(fine.calls, "nobody else is asked while Claude answers").toEqual(["claude"]);

      // Claude out: Codex is next and does it, held for Claude; agy is never asked.
      const out = fakes({ claudeSpent: true, agyZero: false, agyAnswers: () => true });
      const r = await runInOrder({ route, ...out });
      expect(out.calls).toEqual(["claude", "codex"]);
      expect(r.servedBy).toBe("codex");
      expect(r.heldForClaude, "Codex's high-stakes work does not land or reach a partner unchecked").toContain("NAMED WAIT [CLAUDE_CHECK]");
      const report = spentReport(phase, r, { phase, status: "ok" });
      expect(report).toMatchObject({ phase, status: "failed", waits_seconds: 3 * 3600 });
      expect(report!.reason).toContain("Claude checks it before it lands or reaches a partner");

      // Claude and Codex out, agy at 0%: both agy lanes are skipped BY NAME and the turn waits.
      const allOut = fakes({ claudeSpent: true, codexSpent: true });
      const ra = await runInOrder({ route, ...allOut });
      expect(allOut.calls).toEqual(["claude", "codex"]);
      expect(ra.servedBy).toBe("none");
      expect(allOut.lines.filter((l) => /model lane agy (claude-opus-5-5-high|gemini-4-neon-xhigh) did not serve: .*0%/.test(l)), "each agy lane is skipped by name").toHaveLength(2);

      // Codex out, agy has allowance: Claude Opus via agy (same company) stands, unheld; Gemini via agy is held.
      const opus = fakes({ claudeSpent: true, codexSpent: true, agyZero: false, agyAnswers: (m) => m.startsWith("claude") });
      const ro = await runInOrder({ route, ...opus });
      expect(opus.calls).toEqual(["claude", "codex", "agy:claude-opus-5-5-high"]);
      expect(ro).toMatchObject({ servedBy: "agy" });
      expect(ro.heldForClaude).toBeUndefined();
      const gem = fakes({ claudeSpent: true, codexSpent: true, agyZero: false, agyAnswers: (m) => m.startsWith("gemini") });
      const rg = await runInOrder({ route, ...gem });
      expect(gem.calls).toEqual(["claude", "codex", "agy:claude-opus-5-5-high", "agy:gemini-4-neon-xhigh"]);
      expect(rg.heldForClaude).toContain("NAMED WAIT [CLAUDE_CHECK]");
    }
  });

  it("agy's allowance is read, never assumed: 0% or an unreadable `agy usage` skips the lane by name; only a positive reading runs it", () => {
    const usage = "Gemini Models\tWeekly Limit Remaining\t0%\t9 Dec 07:08\nClaude and GPT models\tWeekly Limit Remaining\t35%\t9 Dec 11:00\n";
    expect(agyUsable("Gemini Models", () => usage)).toMatchObject({ ok: false });
    expect(agyUsable("Gemini Models", () => usage).why).toContain("0%");
    expect(agyUsable("Claude and GPT models", () => usage)).toEqual({ ok: true, why: "" });
    expect(agyUsable("Gemini Models", () => "")).toMatchObject({ ok: false });
    expect(agyUsable("Gemini Models", () => "Gemini Models\tWeekly Limit Remaining\t??\tsoon\n")).toMatchObject({ ok: false });
  });

  it("the held turn is retried on Claude only, with the check written into its prompt, and the hold ends when Claude has answered (switch on); switch off, nothing is ever held because Codex never runs", async () => {
    const jobDir = mkdtempSync(path.join(tmpdir(), "wpos-held-"));
    try {
      // SWITCH OFF (no stamp on the job): Claude spent is a plain wait; Codex is not asked, nothing is held or kept.
      const offJob = { card_kind: WEB };
      const off = fakes({ claudeSpent: true });
      const offRun = await runModel({ job: offJob, phase: "REVIEW", prompt: PLAIN, jobDir }, off);
      expect(off.calls).toEqual(["claude"]);
      expect(offRun.heldForClaude).toBeUndefined();
      expect(existsSync(path.join(jobDir, "codex-did-REVIEW.txt"))).toBe(false);

      // SWITCH ON: the Worker stamped it on this job at the claim.
      const job = { card_kind: WEB, backup_lanes_on: true };
      const prompts: string[] = [];
      const first = fakes({ claudeSpent: true });
      writeFileSync(path.join(jobDir, "result-REVIEW.json"), JSON.stringify({ phase: "REVIEW", status: "ok", items: [{ item: "the ask", state: "done", done_when: [{ check: "it works on the preview", met: true }] }], pr_url: "https://example.test/pull/1" }));
      const held = await runModel({ job, phase: "REVIEW", prompt: PLAIN, jobDir }, first);
      expect(held.heldForClaude).toBeTruthy();
      expect(existsSync(path.join(jobDir, "codex-result-REVIEW.json")), "Codex's result is kept for Claude to read").toBe(true);

      // Claude is still out: the retry does not go back to Codex, and it is a wait again.
      const still = fakes({ claudeSpent: true });
      const again = await runModel({ job, phase: "REVIEW", prompt: PLAIN, jobDir }, still);
      expect(still.calls, "a held turn never goes to Codex a second time").toEqual(["claude"]);
      expect(spentReport("REVIEW", { ...again, out: SPENT })!.waits_seconds).toBeGreaterThan(0);

      // Claude is back: it is told to check Codex's work, and the hold is over for the run after.
      const back = fakes();
      const checked = await runModel({ job, phase: "REVIEW", prompt: PLAIN, jobDir }, { ...back, runBrain: async () => (back.calls.push("claude"), prompts.push("asked"), { code: 0, out: "{}", err: "" }) });
      expect(back.calls).toEqual(["claude"]);
      expect(checked.servedBy).toBe("claude");
      expect(readFileSync(path.join(jobDir, "routes.log"), "utf8")).toContain("Claude checks it now");
      expect(CLAUDE_CHECK_NOTE).toContain("Check it against the request and the plan");
      const after = fakes({ claudeSpent: true });
      await runModel({ job, phase: "REVIEW", prompt: PLAIN, jobDir }, after);
      expect(after.calls, "with the check done, the row is the ordinary one again (agy at 0% skipped)").toEqual(["claude", "codex"]);
    } finally {
      rmSync(jobDir, { recursive: true, force: true });
    }
  });

  it("real LP data takes the LP row in EVERY phase and kind (switch off: Claude only; switch on: Claude → Gemini 4 Neon via agy → Codex), never a free lane on the Mac, and what Codex or Gemini did is held for Claude — in the prompt, in a file beside it, in a file it cannot read, or marked by the Worker", async () => {
    // Owner ruling, 4 Nov 2026: LP data is ONLY a committed LP's name (the Worker's `private_model_only`) or
    // deal terms / fund figures. A mention of LPs, prospects, investors or the TLC class page is not.
    for (const prompt of [`${PLAIN}\nAlso list our limited partners on the about page.`, `${PLAIN}\nThe LPs want the deck link.`, `${PLAIN}\nAdd the children's class page.`]) {
      expect(routeFor({ kind: WEB, phase: "BUILD", prompt }).private, prompt).toBe(false);
    }
    const roles = rolesWith();
    const dir = mkdtempSync(path.join(tmpdir(), "wpos-roles-"));
    const unreadable = mkdtempSync(path.join(tmpdir(), "wpos-roles-"));
    try {
      writeFileSync(path.join(dir, "notes.md"), "Investor update: the cap table and pro rata rights.");
      writeFileSync(path.join(unreadable, "list.pdf"), "%PDF");
      const privateTurns = [
        { prompt: `${PLAIN}\nPost the term sheet summary.` },
        { prompt: `${PLAIN}\nShow the fund size and the management fee.` },
        { prompt: `${PLAIN}\nAdd each LP's commitment amount.` },
        { prompt: PLAIN, privateModelOnly: true },
        { prompt: PLAIN, materialDirs: [dir] },
        { prompt: PLAIN, materialDirs: [unreadable] },
      ];
      for (const turn of privateTurns) {
        for (const [kind, phase] of [[WEB, "PLAN"], [WEB, "BUILD"], [WEB, "LAND"], [WEB, "A_PHASE_NOBODY_NAMED"], ["TIDY_UP", "SWEEP"], ["TIDY_UP", "LIST"]] as const) {
          // SWITCH OFF (the default): the LP row is West Peek's own Claude only; a spent Claude is a wait.
          const own = routeFor({ kind, phase, ...turn }, roles);
          expect(own, `${kind} ${phase} ${JSON.stringify(turn)} off`).toMatchObject({ private: true, workClass: "LP", order: OWN, role: "brain" });
          expect(own.skipped!.map((x: { lane: string }) => x.lane)).toEqual(expect.arrayContaining(["gemini_free", "workers_ai_main", "openrouter_free"]));
          const offOut = fakes({ claudeSpent: true, agyZero: false, agyAnswers: () => true });
          const ro0 = await runInOrder({ route: own, ...offOut });
          expect(offOut.calls, "switch off: LP text never reaches agy or Codex").toEqual(["claude"]);
          expect(spentReport(phase, ro0)).toMatchObject({ phase, status: "failed" });
          // SWITCH ON: her agy and Codex after Claude (agy at 0% is skipped by name).
          const route = routeFor({ kind, phase, ...turn, backupOn: true }, roles);
          expect(route, `${kind} ${phase} ${JSON.stringify(turn)}`).toMatchObject({ private: true, workClass: "LP", order: LP, held: true, role: "brain" });
          expect(route.skipped!.map((x: { lane: string }) => x.lane), "every free lane is skipped by name on the Mac").toEqual(expect.arrayContaining(["gemini_free", "workers_ai_main", "openrouter_free"]));
          expect(route.why).toContain("real LP data");
          // Claude answers: Claude did it.
          const fine = fakes();
          await runInOrder({ route, ...fine });
          expect(fine.calls).toEqual(["claude"]);
          // Claude out of usage: Codex does it, and it is HELD for Claude's check — never landed unchecked.
          const out = fakes({ claudeSpent: true });
          const r = await runInOrder({ route, ...out });
          expect(out.calls).toEqual(["claude", "codex"]);
          expect(r.servedBy).toBe("codex");
          expect(r.heldForClaude).toContain("NAMED WAIT [CLAUDE_CHECK]");
          expect(spentReport(phase, r, { phase, status: "ok" })).toMatchObject({ phase, status: "failed" });
          // Claude and Codex out, agy at 0%: a named wait with a reset time; nothing else is asked.
          const both = fakes({ claudeSpent: true, codexSpent: true });
          const w = await runInOrder({ route, ...both });
          expect(both.calls).toEqual(["claude", "codex"]);
          expect(w).toMatchObject({ servedBy: "none", bothSpent: true, resetsInSeconds: 3 * 3600 });
          expect(spentReport(phase, w)).toMatchObject({ status: "failed", waits_seconds: 3 * 3600 });
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(unreadable, { recursive: true, force: true });
    }
  });

  it("Codex counts only when it is signed in with her ChatGPT plan (switch on): on an API key it is never run, and the turn waits for Claude", async () => {
    const route = routeFor({ kind: WEB, phase: "LAND", prompt: PLAIN, privateModelOnly: true, backupOn: true });
    const f = fakes({ claudeSpent: true, codexUsable: false });
    const r = await runInOrder({ route, ...f });
    expect(f.calls).toEqual(["claude"]);
    expect(r.servedBy).toBe("claude");
    expect(r.err).toContain("Codex cannot take it");
    expect(spentReport("LAND", { ...r, out: SPENT })!.waits_seconds).toBeGreaterThanOrEqual(60);
  });

  it("HARD_INTERNAL work (a site PLAN, BUILD or LAND): switch off, Claude only; switch on, Claude → Codex → Claude Sonnet via agy → Gemini 4 Neon via agy; nothing is held; every lane spent is a wait", async () => {
    for (const phase of ["PLAN", "BUILD", "LAND"]) {
      // SWITCH OFF (the default): Codex never takes the work, even when it is ready and Claude is out.
      const own = routeFor({ kind: WEB, phase, prompt: PLAIN });
      expect(own, `${phase} off`).toMatchObject({ jobClass: "HARD_INTERNAL", private: false, workClass: "HARD_INTERNAL", order: OWN, held: false, role: "brain" });
      const offFine = fakes();
      expect((await runInOrder({ route: own, ...offFine })).servedBy).toBe("claude");
      expect(offFine.calls).toEqual(["claude"]);
      const offOut = fakes({ claudeSpent: true, agyZero: false, agyAnswers: () => true });
      const ro0 = await runInOrder({ route: own, ...offOut });
      expect(offOut.calls, "switch off: a spent Claude is a wait, never Codex or agy").toEqual(["claude"]);
      expect(spentReport(phase, ro0)).toMatchObject({ phase, status: "failed", waits_seconds: 3 * 3600 });

      // SWITCH ON: Claude leads; her Codex, then agy, come after it.
      const route = routeFor({ kind: WEB, phase, prompt: PLAIN, backupOn: true });
      expect(route, phase).toMatchObject({ jobClass: "HARD_INTERNAL", private: false, workClass: "HARD_INTERNAL", order: HI, held: false, role: "brain" });
      const fine = fakes();
      expect((await runInOrder({ route, ...fine })).servedBy).toBe("claude");
      expect(fine.calls, "nobody else is asked while Claude answers").toEqual(["claude"]);
      // Claude out: Codex is next and does it, and its result stands (this row has no second opinion).
      const out = fakes({ claudeSpent: true, agyZero: false, agyAnswers: () => true });
      const rc = await runInOrder({ route, ...out });
      expect(out.calls, "agy is not asked while Codex answers").toEqual(["claude", "codex"]);
      expect(rc.servedBy).toBe("codex");
      expect(spentReport(phase, rc, { phase, status: "ok" }), "its result stands: nothing is held").toBeNull();
      // Codex out, agy with allowance: Gemini 4 Neon High takes it after Claude Sonnet via agy, unheld.
      const g = fakes({ claudeSpent: true, codexSpent: true, agyZero: false, agyAnswers: (m) => m.startsWith("gemini") });
      const rg = await runInOrder({ route, ...g });
      expect(g.calls).toEqual(["claude", "codex", "agy:claude-sonnet-5-5-high", "agy:gemini-4-neon-high"]);
      expect(rg.heldForClaude).toBeUndefined();
      // Every lane spent (Codex by its words or by its named stop): a wait with a reset time.
      for (const worker of [
        { code: 75, out: "", err: "NAMED STOP [CODEX_LIMIT] resets in 3 hours" },
        { code: 0, out: "", err: SPENT },
      ]) {
        const f = fakes({ claudeSpent: true });
        const w = await runInOrder({ route, ...f, runWorker: async () => (f.calls.push("codex"), worker) });
        expect(f.calls).toEqual(["claude", "codex"]);
        expect(w.servedBy).toBe("none");
        expect(w.code).not.toBe(0);
        const report = spentReport(phase, w);
        expect(report).toMatchObject({ phase, status: "failed", waits_seconds: 3 * 3600 });
        expect(report!.reason).toContain("out of usage");
      }
    }
  });

  it("READING and BULK_WRITING on the Mac run Claude (switch on: then agy); their free lanes and the capped API are skipped by name", () => {
    const roles = rolesWith();
    const skippedReading = ["gemini_free", "workers_ai_cf2", "workers_ai_main", "openrouter_free", "claude_api"];
    const reading = routeFor({ kind: "TIDY_UP", phase: "SWEEP", prompt: PLAIN }, roles);
    expect(reading, "switch off").toMatchObject({ workClass: "READING", private: false, order: OWN, held: false });
    expect(reading.skipped!.map((x: { lane: string }) => x.lane)).toEqual(skippedReading);
    const readingOn = routeFor({ kind: "TIDY_UP", phase: "SWEEP", prompt: PLAIN, backupOn: true }, roles);
    expect(readingOn, "switch on").toMatchObject({ workClass: "READING", private: false, order: ["claude", "agy:gemini-4-hydrogen-medium"], held: false });
    expect(readingOn.skipped!.map((x: { lane: string }) => x.lane)).toEqual(skippedReading);
    const bulk = routeFor({ kind: "TIDY_UP", phase: "LIST", prompt: PLAIN }, roles);
    expect(bulk, "switch off").toMatchObject({ workClass: "BULK_WRITING", private: false, order: OWN, held: false });
    const bulkOn = routeFor({ kind: "TIDY_UP", phase: "LIST", prompt: PLAIN, backupOn: true }, roles);
    expect(bulkOn, "switch on").toMatchObject({ workClass: "BULK_WRITING", private: false, order: ["claude", "agy:gemini-4-carbon-medium"], held: false });
  });
});
