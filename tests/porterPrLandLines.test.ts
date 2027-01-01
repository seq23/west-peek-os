import { afterEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NOT_BUILT_HEADING, landLinesProblem, parseLandCheck, prBodyWithLandLines, sortCodes, writeLandLines } from "../scripts/lib/pr-land-lines.mjs";
import { freshReview, freshReviewPrompt, onlyNeedsFreshReview, readFreshReview, standingFail } from "../scripts/lib/pr-fresh-review.mjs";
import { landLinesFirst } from "../scripts/duties/web-property-change.mjs";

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
  const base = () => ({ job: { pr: { number: 41 } }, names: { worktree: "/tmp" }, jobDir: mkdtempSync(path.join(tmpdir(), "landlines-")), packageDir: "/nope", attachments: [], ctx: {}, progress: () => {}, land: "/bin/land" });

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

/**
 * THE LANDING ARRANGES THE REVIEW IT WAITS FOR (1 Jan 2027). An approved publish stopped on REVIEW_REQUIRED and nothing
 * on the landing path asked anyone to review it, so it sat until someone did it by hand.
 */
describe("a missing fresh review is arranged, and only an honest PASS lands", () => {
  const HEAD = "3091c0a7".padEnd(40, "b");
  const REQUIRED = REVIEWER_LEFT.replace("REVIEW_PASS_MISSING", "REVIEW_REQUIRED");
  const wants = parseLandCheck(REQUIRED).codes;
  const ruling = (o = {}) => JSON.stringify({ verdict: "PASS", engineering: "PASS", looked_at: "the full diff, the form handler and its two test files", findings: [], ...o });
  const landing = (url: string | null = "https://github.com/seq23/sample-site/pull/41") => ({ job: { pr: { number: 41, url } }, names: { worktree: "/tmp" }, jobDir: mkdtempSync(path.join(tmpdir(), "landreview-")), packageDir: "/nope", attachments: [], ctx: {}, progress: () => {}, land: "/bin/land" });
  /** A pull request: its commit, its comments, and a reviewer that answers `said`. */
  const world = (said: string | null, o: { heads?: string[]; comments?: unknown[]; refuses?: boolean } = {}) => {
    const heads = [...(o.heads ?? [])];
    const posted: string[] = [];
    let turns = 0;
    const deps = {
      view: async () => ({ head: heads.length > 1 ? heads.shift()! : (heads[0] ?? HEAD), comments: o.comments ?? [] }),
      turn: async () => ((turns += 1), { text: said }),
      postPass: async (line: string) => (o.refuses ? { ok: false, out: "REFUSED, nothing posted" } : (posted.push(line), { ok: true })),
      postFail: async (body: string) => (posted.push(body), { ok: true }),
    };
    return { posted, turns: () => turns, review: () => freshReview({ number: 41, runId: "run_sample", reviewer: wants }, deps) };
  };

  it("REVIEW_REQUIRED is the only stop: a reviewer is started, its PASS is posted for that commit, and the landing goes on", async () => {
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
    const said = freshReviewPrompt({ number: 41, url: "https://github.com/seq23/sample-site/pull/41", head: HEAD, why: "money", request: "a sample request", outPath: "/tmp/r.json", checklist: "/tmp/engineering.md", readPage: "/tmp/read-page.mjs" });
    expect(said).toContain(`git diff origin/main...${HEAD}`);
    expect(said).toMatch(/You did not build this change/);
    expect(said).toMatch(/builder's claims, not proof/);
  });
});

/** The same road with nothing injected: the runner's own gh, model and pass-line calls, each a stand-in program. */
describe("the landing's review through the real programs' doors", () => {
  afterEach(() => vi.unstubAllEnvs());
  const HEAD = "3091c0a7".padEnd(40, "b");

  async function land(verdict: object, modelExit = 0) {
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
    tool("claude", `cat > "${home}/prompt"\ncp "${home}/verdict.json" "${jobDir}/result-LAND-review-41.json"\necho '{}'\nexit ${modelExit}`);
    vi.stubEnv("HOME", home);
    vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
    vi.stubEnv("WP_CLAUDE_CODE_OAUTH_TOKEN", "fixture");
    const out = await landLinesFirst({
      job: { phase: "LAND", card_kind: "WEB_PROPERTY_CHANGE", model: "opus", request: "a sample request", pr: { number: 41, url: "https://github.com/seq23/sample-site/pull/41" } },
      names: { worktree: home }, jobDir, packageDir: path.join(home, "none"), attachments: [], ctx: { land: { run_id: "run_sample" } }, progress: () => {}, land: path.join(bin, "land"),
    });
    return { out, prompt: said("prompt"), passed: said("passed"), commented: said("commented") };
  }

  it("a PASS goes to pass-line with the repo, the number and the line, and land --check is read again", async () => {
    const r = await land({ verdict: "PASS", engineering: "PASS", looked_at: "the whole diff and its two test files", findings: [] });
    expect(r.out.ok, r.out.reason).toBe(true);
    expect(r.prompt).toContain(`THE COMMIT YOU RULE ON: ${HEAD}`);
    expect(r.passed).toBe("seq23/sample-site\n41\nShip-ready: PASS — fresh reviewer of landing run run_sample looked at the whole diff and its two test files at 3091c0a7bbbb; Engineering: PASS\n");
    expect(r.commented).toBe("");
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
