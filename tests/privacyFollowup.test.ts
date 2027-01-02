import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inertRebuild, landLinesFirst, privateProofFor, publishedHeadOf, rebuildHead, shipBuildTurn, shownHeadFor } from "../scripts/duties/web-property-change.mjs";
import { freshReview } from "../scripts/lib/pr-fresh-review.mjs";
import { parseLandCheck } from "../scripts/lib/pr-land-lines.mjs";
import { HELD_STUCK, holdBack, holdLeftOver, pushChecked } from "../scripts/lib/push-checked.mjs";
import { HELD_STUCK_STOP, privateHeldWhy } from "../src/shared/work/porterWaits";

/**
 * THE #1004 REVIEW'S FIVE FOLLOW-UPS (2 Jan 2027): a Drive outage is "could not check", no model's words reach a public
 * PR unread, each message says what was pushed, a retry counts unpushed work, a hold that fails is finished later.
 * Real git and the real proof. Every word is invented.
 */

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
const temp = () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "followup-")));
  roots.push(root);
  return root;
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();

function repo() {
  const root = temp();
  const origin = path.join(root, "origin.git");
  const wt = path.join(root, "wt");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, wt], { stdio: "pipe" });
  git(wt, "config", "user.email", "t@example.com");
  git(wt, "config", "user.name", "t");
  git(wt, "config", "commit.gpgsign", "false");
  git(wt, "config", "tag.gpgsign", "false");
  const commit = (file: string, text: string) => {
    writeFileSync(path.join(wt, file), text);
    git(wt, "add", file);
    git(wt, "commit", "-qm", `change ${file}`);
    return git(wt, "rev-parse", "HEAD");
  };
  git(wt, "checkout", "-q", "-b", "main");
  commit("index.html", "<main></main>\n");
  git(wt, "push", "-q", "origin", "main");
  git(wt, "checkout", "-q", "-b", "work/job");
  return { root, origin, wt, commit };
}

const SECRET = "Money and targets\nThe cellar should hold 90 barrels and the shop price moves to twelve dollars a bottle by spring.";
const READING = { privacy: "The orchard ledger is for you two only, so please don't copy it.", live: "unstated" };
const NOWHERE = { env: { PATH: "/nonexistent" } };

describe("a Drive outage is 'could not check', never a privacy stop", () => {
  const job = { reading: READING, drive: { folder_id: "folder_sample" }, attachments: [] };
  const proof = (manifest: string | null) => {
    const root = temp();
    const drive = path.join(root, "package", "drive");
    mkdirSync(drive, { recursive: true });
    if (manifest !== null) writeFileSync(path.join(drive, "DRIVE_MANIFEST.json"), manifest);
    return privateProofFor(job, drive, root, NOWHERE, root, () => {}, { diff: "+clean", blobs: new Map() });
  };

  it.each([
    ["the folder cannot be listed", null],
    ["the listing cannot be read", "not json"],
    ["the listing holds no file list", "{}"],
    ["the named file cannot be fetched", JSON.stringify({ files: [{ path: "Orchard ledger.txt" }] })],
  ])("%s", async (_name, manifest) => {
    const out = await proof(manifest);
    expect(out).toMatchObject({ ok: false, unknown: true });
    expect(out.reason).toMatch(/Google Drive could not be read/);
  });
});

describe("no model-written line reaches a public PR unread", () => {
  const CHECK = "  1. [OUTCOME_UNDECLARED] PR #41 says nothing about its outcome.\n       add: Outcome: none — <why nothing changes, 3+ words>";
  /** A package holding the emailed private document, and one landing whose builder wrote `outcome`. */
  const landed = async (outcome: string, job: Record<string, unknown> = { reading: READING }) => {
    const root = temp();
    const packageDir = path.join(root, "package");
    mkdirSync(path.join(packageDir, "attachments"), { recursive: true });
    writeFileSync(path.join(packageDir, "attachments", "Orchard ledger.txt"), SECRET);
    const written: unknown[] = [];
    const checks = [{ code: 1, out: CHECK }, { code: 0, out: "" }];
    const out = await landLinesFirst(
      { job: { pr: { number: 41 }, attachments: [{ filename: "Orchard ledger.txt" }], ...job }, names: { worktree: root }, jobDir: root, packageDir, attachments: [], ctx: {}, progress: () => {}, land: "/bin/land" },
      { check: async () => checks.shift()!, turn: async () => ({ status: "ok", land_lines: { outcome } }), write: (l: unknown) => (written.push(l), { ok: true, line: "w" }) },
    );
    return { out, written };
  };

  it("a land line holding a private passage is not written", async () => {
    const r = await landed(`Outcome: none — ${SECRET}`);
    expect(r.out.reason).toMatch(/PRIVATE_NOTES_HELD/);
    expect(r.written).toEqual([]);
    expect((await landed("Outcome: none — a copy change only")).written).toHaveLength(1);
  });

  it("a job with no privacy reading writes nothing, and says the check could not run", async () => {
    const r = await landed("Outcome: none — a copy change only", {});
    expect(r.out.reason).toMatch(/PRIVACY_CHECK_NOT_RUN/);
    expect(r.written).toEqual([]);
  });

  const wants = parseLandCheck("  1. [REVIEW_PASS_MISSING] PR #41 needs a review (money).\n       add: Ship-ready: PASS — <reviewer>").codes;
  const HEAD = "3091c0a7".padEnd(40, "b");
  it.each([
    ["its notes do not pass the check", { mayPublish: async () => ({ ok: false }) }],
    ["nothing can check them", {}],
  ])("a fresh reviewer's words stay off the PR when %s", async (_name, gate) => {
    const posted: string[] = [];
    await freshReview({ number: 41, runId: "run_sample", reviewer: wants }, {
      view: async () => ({ head: HEAD, comments: [] }),
      turn: async () => ({ text: JSON.stringify({ verdict: "PASS", engineering: "PASS", looked_at: "the orchard barrel figure page and its test", findings: [] }) }),
      postPass: async (line: string) => (posted.push(line), { ok: true }),
      postFail: async (body: string) => (posted.push(body), { ok: true }),
      ...gate,
    });
    expect(posted.join("")).toContain("the whole diff of this commit");
    expect(posted.join("")).not.toContain("barrel");
  });

  it("the model's own shell may not write on GitHub, and the late stops say the change is already pushed", () => {
    const src = readFileSync(path.join(__dirname, "../scripts/duties/web-property-change.mjs"), "utf8");
    const denied = src.split("\n").find((l) => l.startsWith("const MODEL_DENIED_TOOLS"))!;
    for (const tool of ["git push", "gh pr create", "gh pr edit", "gh pr comment", "gh pr review", "gh issue", "gh gist", "gh release", "gh api"]) expect(denied).toContain(`Bash(${tool}:*)`);
    expect(src).toContain('"NAMED STOP [PRIVATE_ON_PR]"} The site change is pushed and up at ${pr.url}; it was not sent on');
    expect(src).toContain('"NAMED STOP [PRIVATE_NOTES_HELD]"} The site change is pushed and up at ${pr.url}; its notes were not written');
  });

  // runPhase needs a real clone, a model and GitHub: these three call sites are pinned in the source instead.
  it("the runner's own steps use the three guards", () => {
    const src = readFileSync(path.join(__dirname, "../scripts/duties/web-property-change.mjs"), "utf8");
    expect(src).toContain("mayPublish: publicWords({ job, names, jobDir, packageDir, ctx, progress }),");
    expect(src).toContain('const headBefore = phase === "BUILD" ? await rebuildHead(names.worktree, job, [names.branch, names.stagedFrom]) : null;');
    expect(src).toContain('if (phase === "BUILD") await holdLeftOver(names.worktree, names.branch);');
  });
});

describe("each message says what was really pushed", () => {
  it("a second round says only this round stayed, and the partner's line drops that opening", async () => {
    const r = repo();
    r.commit("index.html", "<main>Pears</main>\n");
    await pushChecked({ cwd: r.wt, branch: "work/job", check: () => ({ ok: true }) });
    r.commit("notes.md", "more\n");
    const res = await pushChecked({ cwd: r.wt, branch: "work/job", check: () => ({ ok: false, reason: "the file notes.md is private" }) });
    const reason = res.ok ? "" : res.reason;
    expect(reason).toContain("Nothing was pushed from this round (what the branch already had on GitHub is still there)");
    expect(privateHeldWhy(reason)).toBe("the file notes.md is private");
  });

  it("no tag goes out with a push: nothing read its words", async () => {
    const r = repo();
    git(r.wt, "config", "push.followTags", "true");
    r.commit("index.html", "<main>Pears</main>\n");
    git(r.wt, "tag", "-a", "note", "-m", SECRET);
    expect(await pushChecked({ cwd: r.wt, branch: "work/job", check: () => ({ ok: true }) })).toMatchObject({ ok: true });
    expect(git(r.wt, "ls-remote", "--tags", "origin")).toBe("");
  });
});

describe("a retry counts work that was committed and never pushed", () => {
  it("reads the branch as GitHub has it, and as it stands here when GitHub has none", async () => {
    const r = repo();
    const first = r.commit("index.html", "<main>Pears</main>\n");
    expect(await publishedHeadOf(r.wt, ["work/job", null])).toBe(first);
    git(r.wt, "push", "-q", "origin", "work/job");
    r.commit("index.html", "<main>Plums</main>\n");
    expect(await publishedHeadOf(r.wt, ["work/job", null])).toBe(first);
  });
});

describe("a rebuild is measured from the preview he holds", () => {
  const job = (shown_head: string | null) => ({ phase: "BUILD", target_repo: "join-site", rebuild: { intent: "CHANGES", changes: "Move the plums up.", shown_head } });

  it("a retry counts commits a stopped round already pushed", async () => {
    const r = repo();
    const shown = r.commit("index.html", "<main>Plums</main>\n");
    git(r.wt, "push", "-q", "origin", "work/job");
    const pushed = r.commit("index.html", "<main>Plums first</main>\n");
    git(r.wt, "push", "-q", "origin", "work/job");
    const before = await rebuildHead(r.wt, job(shown), ["work/job", null]);
    expect(before).toBe(shown);
    expect(inertRebuild(job(shown), before, pushed)).toBe(false);
  });

  /** A commit made at a set time on 1 Jan 2027, UTC. */
  const at = (r: ReturnType<typeof repo>, hour: string, file: string) => {
    writeFileSync(path.join(r.wt, file), `made at ${hour}\n`);
    git(r.wt, "add", file);
    execFileSync("git", ["commit", "-qm", hour], { cwd: r.wt, env: { ...process.env, GIT_COMMITTER_DATE: `2027-01-01T${hour}:00:00Z` } });
    return git(r.wt, "rev-parse", "HEAD");
  };
  const asked = (shown: string, hour: string) => ({ ...job(shown), rebuild: { ...job(shown).rebuild, asked_at: `2027-01-01T${hour}:00:00.000Z` } });

  it("a run that did nothing fails when a stopped round left work made before his new words", async () => {
    const r = repo();
    const shown = at(r, "08", "index.html");
    git(r.wt, "push", "-q", "origin", "work/job");
    const leftover = at(r, "10", "notes.md");
    const newWords = asked(shown, "11");
    const before = await rebuildHead(r.wt, newWords, ["work/job", null]);
    expect(before).toBe(leftover);
    expect(inertRebuild(newWords, before, leftover)).toBe(true);
    const done = at(r, "12", "index.html");
    expect(inertRebuild(newWords, before, done)).toBe(false);
  });

  it("a retry counts what the stopped round committed after the words arrived", async () => {
    const r = repo();
    const shown = at(r, "08", "index.html");
    git(r.wt, "push", "-q", "origin", "work/job");
    const stopped = at(r, "12", "index.html");
    const before = await rebuildHead(r.wt, asked(shown, "11"), ["work/job", null]);
    expect(before).toBe(shown);
    expect(inertRebuild(asked(shown, "11"), before, stopped)).toBe(false);
  });

  it("falls back to the branch on GitHub when the shown head is not this branch's, or is already on main", async () => {
    const r = repo();
    const onMain = git(r.wt, "rev-parse", "origin/main");
    const pushed = r.commit("index.html", "<main>Plums</main>\n");
    git(r.wt, "push", "-q", "origin", "work/job");
    expect(await rebuildHead(r.wt, job(onMain), ["work/job", null])).toBe(pushed);
    expect(await rebuildHead(r.wt, job("0123456789abcdef0123456789abcdef01234567"), ["work/job", null])).toBe(pushed);
    expect(await rebuildHead(r.wt, job(null), ["work/job", null])).toBe(pushed);
  });

  it("takes this repo's head from a job of several repos, and nothing else that is not a commit", () => {
    expect(shownHeadFor(job("os-site@aaaaaaa1,join-site@bbbbbbb2"))).toBe("bbbbbbb2");
    expect(shownHeadFor(job("os-site@aaaaaaa1"))).toBeNull();
    expect(shownHeadFor(job("join-site@2027-01-02T10:00:00.000Z"))).toBeNull();
    expect(shownHeadFor(job("--upload-pack=x"))).toBeNull();
  });
});

describe("holding work back", () => {
  it("saves a file written again after the held commit deleted it", async () => {
    const r = repo();
    git(r.wt, "rm", "-q", "index.html");
    git(r.wt, "commit", "-qm", "drop the page");
    const head = git(r.wt, "rev-parse", "HEAD");
    writeFileSync(path.join(r.wt, "index.html"), "<main>written again, never added</main>\n");
    writeFileSync(path.join(r.wt, "scratch.txt"), "also never added\n");
    const ref = await holdBack(r.wt, "work/job", head);
    expect(git(r.wt, "show", `${ref}-uncommitted:index.html`)).toContain("written again");
    expect(git(r.wt, "rev-parse", "HEAD")).toBe(git(r.wt, "rev-parse", "origin/main"));
    expect(readFileSync(path.join(r.wt, "scratch.txt"), "utf8"), "a file nothing writes over stays").toContain("never added");
  });

  it("saves an ignored file that the older commit tracks", async () => {
    const r = repo();
    git(r.wt, "rm", "-q", "--cached", "index.html");
    writeFileSync(path.join(r.wt, ".gitignore"), "index.html\n");
    git(r.wt, "add", ".gitignore");
    git(r.wt, "commit", "-qm", "ignore the page");
    writeFileSync(path.join(r.wt, "index.html"), "<main>ignored, and only here</main>\n");
    const ref = await holdBack(r.wt, "work/job", git(r.wt, "rev-parse", "HEAD"));
    expect(git(r.wt, "show", `${ref}-uncommitted:index.html`)).toContain("only here");
    expect(git(r.wt, "rev-parse", "HEAD")).toBe(git(r.wt, "rev-parse", "origin/main"));
  });

  it("saves an uncommitted edit of the same file and still moves the branch", async () => {
    const r = repo();
    const head = r.commit("notes.md", "one\n");
    writeFileSync(path.join(r.wt, "notes.md"), "one\nnot yet committed\n");
    const ref = await holdBack(r.wt, "work/job", head);
    expect(ref).toMatch(/^refs\/held\/work\/job\//);
    expect(git(r.wt, "rev-parse", "HEAD")).toBe(git(r.wt, "rev-parse", "origin/main"));
    expect(git(r.wt, "show", `${ref}-uncommitted:notes.md`)).toContain("not yet committed");
  });

  it("a branch that could not be moved then is moved before the next round, and published work is left alone", async () => {
    const r = repo();
    const head = r.commit("notes.md", "one\n");
    git(r.wt, "update-ref", `refs/held/work/job/${head.slice(0, 12)}`, head);
    expect(await holdLeftOver(r.wt, "work/job")).toMatch(/^refs\/held\//);
    expect(git(r.wt, "rev-parse", "HEAD")).toBe(git(r.wt, "rev-parse", "origin/main"));
    const next = r.commit("index.html", "<main>Plums</main>\n");
    git(r.wt, "update-ref", `refs/held/work/job/${next.slice(0, 12)}`, next);
    git(r.wt, "push", "-q", "origin", "work/job");
    expect(await holdLeftOver(r.wt, "work/job")).toBeNull();
    expect(git(r.wt, "rev-parse", "HEAD")).toBe(next);
  });

  it("when the branch cannot be moved, the stop says so first, under the tag the Worker reads", async () => {
    expect(HELD_STUCK).toBe(HELD_STUCK_STOP);
    const r = repo();
    r.commit("notes.md", "one\n");
    git(r.wt, "update-ref", "refs/held/work", "HEAD"); // a ref where the held folder must go
    const resultPath = path.join(r.root, "result.json");
    writeFileSync(resultPath, JSON.stringify({ phase: "BUILD", status: "ok", pr_title: "Footer" }));
    await shipBuildTurn({ servedBy: "claude" }, { phase: "BUILD", resultPath, worktree: r.wt, branch: "work/job", jobDir: r.root, check: async () => ({ ok: false, reason: "the file notes.md is private" }) });
    expect(JSON.parse(readFileSync(resultPath, "utf8")).reason.startsWith(HELD_STUCK)).toBe(true);
  });
});
