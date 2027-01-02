import { afterEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NOT_BUILT_HEADING, landLinesProblem, parseLandCheck, prBodyWithLandLines, sortCodes, writeLandLines } from "../scripts/lib/pr-land-lines.mjs";
import { freshReview, freshReviewPrompt, onlyNeedsFreshReview, readFreshReview, reviewClaudeArgs, standingFail } from "../scripts/lib/pr-fresh-review.mjs";
import { landLinesFirst, landProof, runModel } from "../scripts/duties/web-property-change.mjs";

/**
 * PORTER WRITES THE LINES land READS BEFORE IT LANDS (28 Nov 2026, wc_59ef2d40). Scooter's "Go ahead and publish"
 * spent two LAND attempts on `~/bin/land 41` stopping for a missing Review class, Forms, Outcome and Not built, lines
 * nothing in the runner wrote. The check output below is land --check's real shape (problems_print).
 */
const CHECK_41 = `
PR #41: 4 problem(s) to fix in its description. ALL of them are listed here, each with the line to add (the forms live in pr-body-template.md, seq-bin):
  1. [REVIEW_CLASS_UNDECLARED] PR #41 does not say its review class (money (functions/_lib/pd/pricing.mjs)), so land cannot tell whether it waits on a reviewer.
       add: Review class: none — <why this is in no review class, 3+ words>
  2. [FORMS_UNDECLARED] the diff touches a form (functions/api/lead.js).
       add: Forms: none — <why no form page or server path is touched, 3+ words>
  3. [OUTCOME_UNDECLARED] PR #41 says nothing about its outcome.
       add: Outcome: none — <why nothing scheduled or produced changes, 3+ words>
  4. [NOT_BUILT_UNDECLARED] PR #41 has no '## Not built' section.
       add: ## Not built

STOPPED: NAMED STOP [REVIEW_CLASS_UNDECLARED] ...`;
const REVIEWER_LEFT = `
PR #41: 1 problem(s) to fix in its description.
  1. [REVIEW_PASS_MISSING] PR #41 needs a review (money) and changes code: no fresh reviewer's Ship-ready PASS stands for head 3091c0a.
       add: Ship-ready: PASS — <fresh reviewer> looked at <the real output> at 3091c0a; Engineering: PASS`;

const lines = () => ({
  review_class: "Review class: money — the quote flow computes the prices quoted to clients",
  forms: "Forms: lead form — preview: TEST Porter lead submitted on the preview, received by the Work sheet",
  outcome: "Outcome: the live dashboard sign-in page answers — check: curl -s -o /dev/null -w '%{http_code}' https://westpeekproductions.com/dashboard — expect: >= 200 — by: next day",
  not_built: ["Nothing cut."],
});

function fakeGh(body: string) {
  const state = { body };
  const run = (_cmd: string, args: string[]) => {
    if (args[1] === "view") return { status: 0, stdout: JSON.stringify({ body: state.body }) };
    if (args[1] === "edit") {
      state.body = readFileSync(String(args[args.indexOf("--body-file") + 1]), "utf8");
      return { status: 0, stdout: "" };
    }
    throw new Error("unexpected gh");
  };
  return { state, run };
}

describe("land --check is read for what the PR lacks", () => {
  it("reads every numbered code, and sorts them by who can clear them", () => {
    const { codes } = parseLandCheck(CHECK_41);
    expect(codes.map((c) => c.code)).toEqual(["REVIEW_CLASS_UNDECLARED", "FORMS_UNDECLARED", "OUTCOME_UNDECLARED", "NOT_BUILT_UNDECLARED"]);
    expect(sortCodes(codes).builder).toHaveLength(4);
    const r = sortCodes(parseLandCheck(REVIEWER_LEFT).codes);
    expect(r.builder).toHaveLength(0);
    expect(r.reviewer.map((c) => c.code)).toEqual(["REVIEW_PASS_MISSING"]);
  });
});

describe("the lines are checked for land's shape and written into the body", () => {
  const codes = parseLandCheck(CHECK_41).codes;
  it("refuses a missing line, a kept placeholder, a line without its prefix and a reason too thin", () => {
    expect(landLinesProblem(lines(), codes)).toBeNull();
    expect(landLinesProblem({ ...lines(), forms: undefined }, codes)).toMatch(/forms is missing/);
    expect(landLinesProblem({ ...lines(), review_class: "Review class: none — <why this is in no review class, 3+ words>" }, codes)).toMatch(/placeholder/);
    expect(landLinesProblem({ ...lines(), outcome: "the site works — check: curl" }, codes)).toMatch(/must start with "Outcome:"/);
    expect(landLinesProblem({ ...lines(), review_class: "Review class: none — fine" }, codes)).toMatch(/reason/);
    expect(landLinesProblem({ ...lines(), not_built: [] }, codes)).toMatch(/not_built is missing/);
  });

  it("rewrites earlier copies instead of adding a second, and keeps the rest of the body", () => {
    const before = "## What changed\nBoard and quote flow.\n\nReview class: none — old\n\n## Not built\n- old item\n\n## Self-review\n1. **Abuse:** checked";
    const out = prBodyWithLandLines(before, lines(), codes);
    expect(out.ok).toBe(true);
    const body = out.body as string;
    expect(body).toContain("Board and quote flow.");
    expect(body).toContain("## Self-review\n1. **Abuse:** checked");
    expect(body.split("\n").filter((l) => l.startsWith("Review class:"))).toEqual([lines().review_class]);
    expect(body).not.toContain("old item");
    expect(body.split("\n").filter((l) => l.trim() === NOT_BUILT_HEADING)).toHaveLength(1);
    expect(body).toMatch(/## Not built\nNothing cut\./);
  });

  it("writes through gh and reads it back", () => {
    const gh = fakeGh("Board.");
    const out = writeLandLines({ cwd: "/tmp", number: 41, lines: lines(), codes, run: gh.run });
    expect(out.ok).toBe(true);
    expect(gh.state.body).toContain("Forms: lead form — preview: TEST Porter lead");
  });
});

describe("LAND writes the lines first, and never lands on a stop no turn can clear", () => {
  const base = () => ({ job: { pr: { number: 41 }, reading: { privacy: null } }, names: { worktree: "/tmp" }, jobDir: mkdtempSync(path.join(tmpdir(), "landlines-")), packageDir: "/nope", attachments: [], ctx: {}, progress: () => {}, land: "/bin/land" });

  it("wc_59ef2d40: four missing lines → one turn writes them → land --check passes", async () => {
    const checks = [{ code: 1, out: CHECK_41 }, { code: 0, out: "" }];
    const written: unknown[] = [];
    let turns = 0;
    const out = await landLinesFirst(base(), {
      check: async () => checks.shift()!,
      turn: async () => ((turns += 1), { status: "ok", land_lines: lines(), pre_land: "Google sign-in and both sheets read on the preview" }),
      write: (l: unknown) => (written.push(l), { ok: true, line: "written" }),
    });
    expect(out.ok).toBe(true);
    expect(turns).toBe(1);
    expect(written).toHaveLength(1);
  });

  it("a clean PR lands with no turn", async () => {
    let turns = 0;
    const out = await landLinesFirst(base(), { check: async () => ({ code: 0, out: "" }), turn: async () => ((turns += 1), null), write: () => ({ ok: true }) });
    expect(out.ok).toBe(true);
    expect(turns).toBe(0);
  });

  it("a review class names LAND_NEEDS_REVIEWER, never a land the builder signed for", async () => {
    const checks = [{ code: 1, out: CHECK_41 }, { code: 1, out: REVIEWER_LEFT }];
    const out = await landLinesFirst(base(), { check: async () => checks.shift()!, turn: async () => ({ status: "ok", land_lines: lines() }), write: () => ({ ok: true, line: "w" }) });
    expect(out.ok).toBe(false);
    expect(out.reason).toMatch(/LAND_NEEDS_REVIEWER/);
  });

  it("the builder's pre-deploy check failing stops the landing by name", async () => {
    const out = await landLinesFirst(base(), { check: async () => ({ code: 1, out: CHECK_41 }), turn: async () => ({ status: "failed", reason: "the preview's Google sign-in refuses the live client id" }), write: () => ({ ok: true }) });
    expect(out.ok).toBe(false);
    expect(out.reason).toMatch(/PRE_LAND_CHECK.*Google sign-in/);
  });

  it("lines the turn left out stop by name before anything is written", async () => {
    let wrote = 0;
    const out = await landLinesFirst(base(), {
      check: async () => ({ code: 1, out: CHECK_41 }),
      turn: async () => ({ status: "ok", land_lines: { ...lines(), outcome: undefined } }),
      write: (l: any, c: any) => {
        wrote += 1;
        return writeLandLines({ cwd: "/tmp", number: 41, lines: l, codes: c, run: fakeGh("x").run });
      },
    });
    expect(out.ok).toBe(false);
    expect(out.reason).toMatch(/LAND_LINES_MISSING.*outcome/);
    expect(wrote).toBe(1);
  });

  it("GitHub unread (75) is said as unread, never as lines to write", async () => {
    let turns = 0;
    const out = await landLinesFirst(base(), { check: async () => ({ code: 75, out: "HTTP 502" }), turn: async () => ((turns += 1), null), write: () => ({ ok: true }) });
    expect(out.ok).toBe(false);
    expect(out.reason).toMatch(/could not read/);
    expect(turns).toBe(0);
  });
});

describe("a private job's cut items never go on the public PR", () => {
  const CUT = "the sample fund figure on the home page";
  const PROOF = "https://sample.example.test -> 200";

  /** One landing whose builder cut one item: what was written to the PR, and what the LAND report then says. */
  async function landed(job: Record<string, unknown>) {
    const jobDir = mkdtempSync(path.join(tmpdir(), "landcut-"));
    const written: string[][] = [];
    const checks = [{ code: 1, out: CHECK_41 }, { code: 0, out: "" }];
    const out = await landLinesFirst(
      { job: { pr: { number: 41 }, ...job }, names: { worktree: "/tmp" }, jobDir, packageDir: "/nope", attachments: [], ctx: {}, progress: () => {}, land: "/bin/land" },
      { check: async () => checks.shift()!, turn: async () => ({ status: "ok", land_lines: { ...lines(), not_built: [CUT] } }), write: (l: { not_built: string[] }) => (written.push(l.not_built), { ok: true, line: "w" }), mayPublish: async () => ({ ok: true }) },
    );
    expect(out.ok).toBe(true);
    return { onPr: written[0], report: landProof({ live_proof: PROOF }, jobDir) };
  }

  it.each([
    ["carries a privacy sentence", { reading: { privacy: "Keep this private.", live: "unstated" } }],
    ["has no privacy reading", {}],
    ["is marked private-model only", { reading: { privacy: null, live: "unstated" }, private_model_only: true }],
  ])("a job that %s says only where the items are, and the LAND report carries them", async (_name, job) => {
    const r = await landed(job);
    expect(r.onPr).toEqual(["Items are on the card."]);
    expect(r.report).toContain(CUT);
    expect(r.report).toContain(PROOF);
  });

  it("a job read as not private keeps the words on the PR", async () => {
    const r = await landed({ reading: { privacy: null, live: "unstated" }, request: "Add a header link." });
    expect(r.onPr).toEqual([CUT]);
    expect(r.report).toBe(PROOF);
  });

  it("a long live proof never pushes the kept items past what the card keeps", async () => {
    const jobDir = mkdtempSync(path.join(tmpdir(), "landcut-"));
    writeFileSync(path.join(jobDir, "cut-kept-off-pr-41.txt"), `Not built on PR #41: ${CUT}`);
    expect(landProof({ live_proof: "x".repeat(9000) }, jobDir).slice(0, 8000)).toContain(CUT);
  });
});

/**
 * THE LANDING ARRANGES THE REVIEW IT WAITS FOR (1 Jan 2027). An approved publish stopped for a missing review and
 * nothing on the landing path asked anyone to review it, so it sat until someone did it by hand.
 */
describe("a missing fresh review is arranged, and only an honest PASS lands", () => {
  const HEAD = "3091c0a7".padEnd(40, "b");
  const REQUIRED = REVIEWER_LEFT;
  const PROTECTED = REVIEWER_LEFT.replace("REVIEW_PASS_MISSING", "REVIEW_REQUIRED");
  const PROTECTED_STALE = "  1. [STALE_PASS] PR #41 is protected (a noelle/ branch or a change under .github/), and its Ship-ready PASS names an older commit";
  const wants = parseLandCheck(REQUIRED).codes;
  const ruling = (o = {}) => JSON.stringify({ verdict: "PASS", engineering: "PASS", looked_at: "the full diff, the form handler and its two test files", findings: [], ...o });
  const landing = (url: string | null = "https://github.com/seq23/sample-site/pull/41") => ({ job: { pr: { number: 41, url } }, names: { worktree: "/tmp" }, jobDir: mkdtempSync(path.join(tmpdir(), "landreview-")), packageDir: "/nope", attachments: [], ctx: {}, progress: () => {}, land: "/bin/land" });
  /** A pull request: its commit, its comments, and a reviewer that answers `said`. */
  const world = (said: string | null, o: { heads?: string[]; comments?: unknown[]; refuses?: boolean } = {}) => {
    const heads = [...(o.heads ?? [])];
    const posted: string[] = [];
    let turns = 0;
    const deps = {
      mayPublish: async () => ({ ok: true }),
      view: async () => ({ head: heads.length > 1 ? heads.shift()! : (heads[0] ?? HEAD), comments: o.comments ?? [] }),
      turn: async () => ((turns += 1), { text: said }),
      postPass: async (line: string) => (o.refuses ? { ok: false, out: "REFUSED, nothing posted" } : (posted.push(line), { ok: true })),
      postFail: async (body: string) => (posted.push(body), { ok: true }),
    };
    return { posted, turns: () => turns, review: () => freshReview({ number: 41, runId: "run_sample", reviewer: wants }, deps) };
  };

  it.each([["REVIEW_REQUIRED", PROTECTED], ["a protected STALE_PASS", PROTECTED_STALE]])("%s is never cleared by the landing: no reviewer is started and nothing is posted", async (_name, stop) => {
    const w = world(ruling());
    const out = await landLinesFirst(landing(), { check: async () => ({ code: 1, out: stop }), turn: async () => null, write: () => ({ ok: true }), review: w.review });
    expect(out.reason).toMatch(/LAND_NEEDS_REVIEWER/);
    expect(w.turns()).toBe(0);
    expect(w.posted).toEqual([]);
  });

  it("the review turn cannot act: it may write its one result file and read the preview, and nothing else", () => {
    const args = reviewClaudeArgs({ model: "opus", outPath: "/jobs/a/result.json", readPage: "/repo/read-page.mjs", addDirs: ["/jobs/a"], denied: ["Bash(security:*)"] });
    const after = (flag: string): string => args[args.indexOf(flag) + 1]!;
    expect(after("--permission-mode")).toBe("dontAsk");
    expect(args).toContain("--setting-sources=");
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("--allowedTools");
    expect(after("--tools").split(",")).not.toContain("Edit");
    const { allow, deny } = JSON.parse(after("--settings")).permissions as { allow: string[]; deny: string[] };
    expect(allow).toEqual(["Bash(node /repo/read-page.mjs *)", "Edit(//jobs/a/result.json)"]);
    expect(deny).toEqual(expect.arrayContaining(["Bash(gh *)", "Bash(git push *)", "Bash(git commit *)", "Bash(land *)", "Bash(*bin/land*)", "Bash(*pass-line*)", "Bash(security:*)"]));
  });

  it("a held turn never moves to another lane: with Claude out of room it waits", async () => {
    let other = 0;
    // With her backup switch on Codex stands next in the row, so only the hold keeps this turn off it.
    const r = await runModel({ job: { backup_lanes_on: true }, phase: "REVIEW", prompt: "read the diff", claudeOnly: true }, {
      runBrain: async () => ({ code: 1, out: "", err: "You've hit your session limit · resets 3pm" }),
      runWorker: async () => ((other += 1), { code: 0, out: "{}", err: "" }),
      brainSpent: () => "spent",
    });
    expect(other).toBe(0);
    expect(r.servedBy).not.toBe("codex");
  });

  it("a fail that names no commit stops standing only when a commit is newer than it", () => {
    const fail = { authorAssociation: "OWNER", body: "VERDICT: fail\n\nThe form drops a field.", createdAt: "2027-01-01T10:00:00Z" };
    expect(standingFail([fail], HEAD, "2027-01-01T11:00:00Z")).toBeNull();
    expect(standingFail([fail], HEAD, "2027-01-01T09:00:00Z")).toBe(fail.body);
    expect(standingFail([fail], HEAD, null), "an unread commit time keeps it").toBe(fail.body);
    const named = { ...fail, body: `VERDICT: fail at ${HEAD.slice(0, 12)}` };
    expect(standingFail([named], HEAD, "2027-01-01T11:00:00Z"), "a named commit is judged by its name").toBe(named.body);
  });

  it("the only stop is a missing review: a reviewer is started, its PASS is posted for that commit, and the landing goes on", async () => {
    const w = world(ruling());
    const checks = [{ code: 1, out: REQUIRED }, { code: 0, out: "" }];
    const out = await landLinesFirst(landing(), { check: async () => checks.shift()!, turn: async () => null, write: () => ({ ok: true }), review: w.review });
    expect(out.ok, out.reason).toBe(true);
    expect(w.turns()).toBe(1);
    expect(w.posted).toHaveLength(1);
    // land's own form: who, what it looked at, the commit, and the engineering check on the same line.
    expect(w.posted[0]).toMatch(/^Ship-ready: PASS — fresh reviewer of landing run run_sample looked at the full diff.+ at 3091c0a7bbbb; Engineering: PASS$/);
  });

  it("findings are posted as a fail and nothing lands", async () => {
    const w = world(ruling({ verdict: "FAIL", findings: [{ finding: "The form drops the phone number; ask a@example.com", blocking: true }] }));
    const out = await landLinesFirst(landing(), { check: async () => ({ code: 1, out: REQUIRED }), turn: async () => null, write: () => ({ ok: true }), review: w.review });
    expect(out.ok).toBe(false);
    expect(out.reason).toMatch(/LAND_REVIEW_FAILED.*drops the phone number/);
    expect(w.posted).toHaveLength(1);
    expect(w.posted[0]).toMatch(/^VERDICT: fail at 3091c0a7bbbb/);
    expect(w.posted[0], "the pull request is public").not.toContain("@example.com");
  });

  it("a commit that failed is not reviewed again until it changes, so a retry never shops for a yes", async () => {
    const fail = { authorAssociation: "OWNER", body: `VERDICT: fail at ${HEAD.slice(0, 12)}\n\n- Blocking: the form drops the phone number` };
    const w = world(ruling(), { comments: [fail] });
    expect((await w.review()).reason).toMatch(/LAND_REVIEW_FAILED/);
    expect(w.turns()).toBe(0);
    expect(standingFail([fail], "c".repeat(40)), "a new commit is a new question").toBeNull();
    expect(standingFail([{ ...fail, body: `VERDICT: fail\n\nCompare the form with ${"c".repeat(40)}` }], HEAD)).not.toBeNull();
    expect(standingFail([fail, { authorAssociation: "OWNER", body: "Ship-ready: PASS — someone looked at it" }], HEAD)).toBeNull();
    expect(standingFail([{ ...fail, authorAssociation: "NONE" }], HEAD), "a passer-by rules on nothing").toBeNull();
  });

  it("no ruling, a branch that moved, or a line land would refuse: nothing passes, and it may be tried again", async () => {
    for (const w of [world(null), world("PASS"), world(ruling({ looked_at: "" })), world(ruling(), { heads: [HEAD, "d".repeat(40)] }), world(ruling(), { refuses: true })]) {
      const out = await w.review();
      expect(out.ok).toBe(false);
      expect(out.reason).toMatch(/LAND_REVIEW_NOT_DONE/);
      expect(w.posted).toEqual([]);
    }
  });

  it("a failing owner review posted during the turn prevents an automatic sign-off", async () => {
    const views = [
      { head: HEAD, comments: [] },
      { head: HEAD, comments: [{ authorAssociation: "OWNER", body: `VERDICT: fail at ${HEAD.slice(0, 12)}\n\nThe form drops a field.` }] },
    ];
    const postPass = vi.fn(async () => ({ ok: true }));
    const postFail = vi.fn(async () => ({ ok: true }));
    const result = await freshReview({ number: 41, runId: "run_sample", reviewer: wants }, {
      view: async () => views.shift() ?? null,
      turn: async () => ({ text: ruling() }),
      postPass,
      postFail,
    });
    expect(result.reason).toMatch(/LAND_REVIEW_FAILED/);
    expect(postPass).not.toHaveBeenCalled();
    expect(postFail).not.toHaveBeenCalled();
  });

  it("a PASS that carries a blocking finding, or skipped the engineering list, is not a PASS", () => {
    expect(readFreshReview(ruling({ findings: [{ finding: "Anyone can read the list", blocking: true }] }))?.pass).toBe(false);
    expect(readFreshReview(ruling({ engineering: "FAIL", findings: [{ finding: "No test covers the new path", blocking: false }] }))?.pass).toBe(false);
    expect(readFreshReview(ruling({ findings: [{ finding: "The label could be shorter", blocking: false }] }))?.pass).toBe(true);
  });

  it("an incomplete finding cannot be read as a PASS", () => {
    expect(readFreshReview(ruling({ findings: [{ finding: "An attachment is exposed" }] }))).toBeNull();
    expect(readFreshReview(ruling({ findings: [{ finding: "", blocking: true }] }))).toBeNull();
  });

  it("a launch, a stop that is not a review, or a pull request with no address is never arranged", async () => {
    const sorted = (out: string) => sortCodes(parseLandCheck(out).codes);
    expect(onlyNeedsFreshReview(sorted(REQUIRED))).toBe(true);
    expect(onlyNeedsFreshReview(sorted(REVIEWER_LEFT.replace("REVIEW_PASS_MISSING", "LAUNCH_PASS_MISSING")))).toBe(false);
    expect(onlyNeedsFreshReview(sorted("  1. [STALE_PASS] PR #41's Launch-ready PASS names an older commit"))).toBe(false);
    expect(onlyNeedsFreshReview(sorted(`${REQUIRED}\n  2. [CHECKS_RED] a check failed`))).toBe(false);
    const none = await landLinesFirst(landing(null), { check: async () => ({ code: 1, out: REQUIRED }), turn: async () => null, write: () => ({ ok: true }) });
    expect(none.reason).toMatch(/LAND_NEEDS_REVIEWER/);
  });

  it("the reviewer is told the commit, that it did not build it, and that the description is not proof", () => {
    const said = freshReviewPrompt({ number: 41, url: "https://github.com/seq23/sample-site/pull/41", head: HEAD, why: "money", request: "a sample request", outPath: "/tmp/r.json", checklist: "/tmp/engineering.md", readPage: "/tmp/read-page.mjs", diffPath: "/tmp/d.patch" });
    expect(said).toContain("written for you at /tmp/d.patch");
    expect(said).toContain(`git show ${HEAD}:<path>`);
    expect(said).toMatch(/You did not build this change/);
    expect(said).toMatch(/builder's claims, not proof/);
  });
});

/** The same road with nothing injected: the runner's own gh, model and pass-line calls, each a stand-in program. */
describe("the landing's review through the real programs' doors", () => {
  afterEach(() => vi.unstubAllEnvs());
  const HEAD = "3091c0a7".padEnd(40, "b");

  async function land(verdict: object, modelExit = 0, o: { job?: object; gitExit?: number } = {}) {
    const home = mkdtempSync(path.join(tmpdir(), "landreview-home-"));
    const bin = path.join(home, "bin");
    const jobDir = path.join(home, "job");
    for (const d of [bin, jobDir]) mkdirSync(d, { recursive: true });
    const tool = (name: string, body: string) => { writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
    const said = (name: string) => (existsSync(path.join(home, name)) ? readFileSync(path.join(home, name), "utf8") : "");
    writeFileSync(path.join(home, "stop.txt"), REVIEWER_LEFT);
    writeFileSync(path.join(home, "verdict.json"), JSON.stringify(verdict));
    tool("land", `[ -f "${home}/passed" ] && exit 0\ncat "${home}/stop.txt"; exit 1`);
    tool("gh", `if [ "$2" = view ]; then echo '{"headRefOid":"${HEAD}","comments":[]}'; else printf '%s\\n' "$@" > "${home}/commented"; fi`);
    tool("pass-line", `printf '%s\\n' "$@" > "${home}/passed"`);
    tool("git", `echo "$@" >> "${home}/git"\nfor a in "$@"; do case "$a" in --output=*) echo the-diff > "\${a#--output=}";; esac; done\nexit ${o.gitExit ?? 0}`);
    tool("claude", `printf '%s\\n' "$@" > "${home}/claude-args"\ncat > "${home}/prompt"\ncp "${home}/verdict.json" "${jobDir}/result-LAND-review-41.json"\necho '{}'\nexit ${modelExit}`);
    vi.stubEnv("HOME", home);
    vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
    vi.stubEnv("WP_CLAUDE_CODE_OAUTH_TOKEN", "fixture");
    const out = await landLinesFirst({
      job: { phase: "LAND", card_kind: "WEB_PROPERTY_CHANGE", model: "opus", request: "a sample request", reading: { privacy: null }, pr: { number: 41, url: "https://github.com/seq23/sample-site/pull/41" }, ...o.job },
      names: { worktree: home }, jobDir, packageDir: path.join(home, "none"), attachments: [], ctx: { land: { run_id: "run_sample" } }, progress: () => {}, land: path.join(bin, "land"),
    });
    return { out, prompt: said("prompt"), passed: said("passed"), commented: said("commented"), git: said("git"), args: said("claude-args"), diff: existsSync(path.join(jobDir, "diff-LAND-review-41.patch")), jobDir };
  }

  it("a PASS goes to pass-line with the repo, the number and the line, and land --check is read again", async () => {
    const r = await land({ verdict: "PASS", engineering: "PASS", looked_at: "the whole diff and its two test files", findings: [] });
    expect(r.out.ok, r.out.reason).toBe(true);
    expect(r.prompt).toContain(`THE COMMIT YOU RULE ON: ${HEAD}`);
    expect(r.passed).toBe("seq23/sample-site\n41\nShip-ready: PASS — fresh reviewer of landing run run_sample looked at the whole diff and its two test files at 3091c0a7bbbb; Engineering: PASS\n");
    expect(r.commented).toBe("");
    // The script read the diff; the model's own program was started held to its list.
    expect(r.git).toContain(`origin/main...${HEAD}`);
    expect(r.diff).toBe(true);
    expect(r.args).toMatch(/--permission-mode\ndontAsk\n/);
    expect(r.args).toContain(`Edit(/${r.jobDir}/result-LAND-review-41.json)`);
    expect(r.args).not.toContain("acceptEdits");
  }, 30_000);

  it("a diff that cannot be read starts no reviewer and posts nothing", async () => {
    const r = await land({ verdict: "PASS", engineering: "PASS", looked_at: "the whole diff and tests", findings: [] }, 0, { gitExit: 1 });
    expect(r.out.reason).toMatch(/LAND_REVIEW_NOT_DONE.*diff of that commit could not be read/);
    expect(r.args).toBe("");
    expect(r.passed).toBe("");
  }, 30_000);

  it("a private job's findings stay on the card; the public pull request says only that it did not pass", async () => {
    const r = await land({ verdict: "FAIL", engineering: "PASS", looked_at: "the whole diff", findings: [{ finding: "The sample fund figure is on the page", blocking: true }] }, 0, { job: { private_model_only: true } });
    expect(r.out.reason).toContain("sample fund figure");
    expect(r.commented).toContain("It does not pass; findings are on the card.");
    expect(r.commented).not.toContain("fund figure");
  }, 30_000);

  it("a private job's pass carries none of the reviewer's notes onto the public pull request", async () => {
    const r = await land({ verdict: "PASS", engineering: "PASS", looked_at: "the sample fund page and its test", findings: [{ finding: "The sample fund figure is rounded", blocking: false }] }, 0, { job: { private_model_only: true } });
    expect(r.out.ok, r.out.reason).toBe(true);
    expect(r.passed).toContain("looked at the whole diff of this commit");
    expect(r.passed).not.toContain("fund");
  }, 30_000);

  const figures = "Show the fund size and the management fee.";
  it.each([
    ["the card title", { card: { id: "wc_sample", title: figures } }],
    ["a partner's answer", { plan: { text: "a sample plan", answers: [figures] } }],
    ["a shared document", { drive_files: [{ title: "Sample notes", url: "https://docs.example/1", shared_by: null, text: figures }] }],
    ["a shared file nobody could read", { drive_files: [{ title: "Sample sheet", url: "https://docs.example/2", shared_by: null, text: null }] }],
    ["a Drive folder that never arrived", { drive: { folder_id: "folder_sample" } }],
  ])("private words or an unread source in %s keep the review notes off the pull request", async (_where, job) => {
    const r = await land({ verdict: "FAIL", engineering: "PASS", looked_at: "the whole diff", findings: [{ finding: "The sample fund figure is on the page", blocking: true }] }, 0, { job });
    expect(r.commented).toContain("It does not pass; findings are on the card.");
    expect(r.commented).not.toContain("fund figure");
  }, 30_000);

  it("a job the script itself routes as private (fund figures in the request) keeps its findings off the pull request too", async () => {
    const r = await land({ verdict: "FAIL", engineering: "PASS", looked_at: "the whole diff", findings: [{ finding: "The sample fund figure is on the page", blocking: true }] }, 0, { job: { request: "Show the fund size and the management fee." } });
    expect(r.commented).toContain("It does not pass; findings are on the card.");
    expect(r.commented).not.toContain("fund figure");
  }, 30_000);

  it("findings go on the pull request as a fail, and pass-line is never called", async () => {
    const r = await land({ verdict: "FAIL", engineering: "PASS", looked_at: "the whole diff", findings: [{ finding: "The form drops the phone number", blocking: true }] });
    expect(r.out.reason).toMatch(/LAND_REVIEW_FAILED/);
    expect(r.commented).toMatch(/VERDICT: fail at 3091c0a7bbbb[\s\S]*drops the phone number/);
    expect(r.passed).toBe("");
  }, 30_000);

  it("a model that exits unsuccessfully cannot sign off with a file it left behind", async () => {
    const r = await land({ verdict: "PASS", engineering: "PASS", looked_at: "the whole diff and tests", findings: [] }, 1);
    expect(r.out.reason).toMatch(/LAND_REVIEW_NOT_DONE/);
    expect(r.passed).toBe("");
    expect(r.commented).toBe("");
  }, 30_000);
});
