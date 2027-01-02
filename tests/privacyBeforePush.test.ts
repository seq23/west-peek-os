import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CHECK_NOT_RUN, PRIVATE_HELD, holdBack, noPushEnv, pushChecked, type Outgoing } from "../scripts/lib/push-checked.mjs";
import { privateProof } from "../scripts/lib/private-proof.mjs";
import { PRIVATE_HELD_STOP, privateHeldWhy, waitDetail } from "../src/shared/work/porterWaits";

/**
 * THE PRIVACY CHECK RUNS BEFORE ANYTHING LEAVES THE MACHINE (2 Jan 2027). The site repos can be public, so a stop after
 * the push is a stop after the file is already out. Real git, a real bare origin, the real proof. Every word is invented.
 */

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();

function repo() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "prepush-")));
  roots.push(root);
  const origin = path.join(root, "origin.git");
  const wt = path.join(root, "wt");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, wt], { stdio: "pipe" });
  git(wt, "config", "user.email", "t@example.com");
  git(wt, "config", "user.name", "t");
  git(wt, "config", "commit.gpgsign", "false");
  const commit = (file: string, text: string | null) => {
    if (text === null) git(wt, "rm", "-q", file);
    else {
      writeFileSync(path.join(wt, file), text);
      git(wt, "add", file);
    }
    git(wt, "commit", "-qm", `change ${file}`);
  };
  git(wt, "checkout", "-q", "-b", "main");
  commit("index.html", "<main></main>\n");
  git(wt, "push", "-q", "origin", "main");
  git(wt, "checkout", "-q", "-b", "work/job");
  const onOrigin = () => git(wt, "ls-remote", origin, "refs/heads/work/job").split("\t")[0];
  return { root, origin, wt, commit, onOrigin };
}

const DOC = "00-start/Orchard ledger v3";
const SECRET = "Money and targets\nThe cellar should hold 90 barrels and the shop price moves to twelve dollars a bottle by spring.";
const READING = { privacy: "The ledger doc is for you two only, so please don't copy it.", live: "unstated" };
const check = (source: Outgoing) => privateProof({ reading: READING, paths: [DOC], docs: [{ path: DOC, text: SECRET }], diff: source.diff });

describe("nothing private leaves the machine", () => {
  it("a passage added in one commit and removed in the next still stops the push: every commit is published", async () => {
    const r = repo();
    r.commit("notes.md", `${SECRET}\n`);
    r.commit("notes.md", null);
    const res = await pushChecked({ cwd: r.wt, branch: "work/job", check });
    expect(res).toMatchObject({ ok: false, tag: PRIVATE_HELD });
    expect(res.ok === false && res.reason).toContain("notes.md");
    expect(r.onOrigin()).toBe("");
  });

  it("a passage in a commit message or in the PR text stops it too", async () => {
    const r = repo();
    r.commit("index.html", "<main>Pears</main>\n");
    expect(await pushChecked({ cwd: r.wt, branch: "work/job", check, extraText: ["Pears", SECRET] })).toMatchObject({ tag: PRIVATE_HELD });
    git(r.wt, "commit", "-q", "--allow-empty", "-m", SECRET);
    expect(await pushChecked({ cwd: r.wt, branch: "work/job", check })).toMatchObject({ tag: PRIVATE_HELD });
    expect(r.onOrigin()).toBe("");
  });

  it("a clean job is pushed, and a retry with nothing new sends nothing", async () => {
    const r = repo();
    r.commit("index.html", "<main>Pears and cider</main>\n");
    const res = await pushChecked({ cwd: r.wt, branch: "work/job", check });
    expect(res.ok).toBe(true);
    expect(r.onOrigin()).toBe(git(r.wt, "rev-parse", "HEAD"));
    expect(await pushChecked({ cwd: r.wt, branch: "work/job", check })).toMatchObject({ ok: true });
  });

  it("a check that fails, is unknown, or a remote that cannot be read pushes nothing", async () => {
    const r = repo();
    r.commit("index.html", "<main>Pears</main>\n");
    const thrown = await pushChecked({ cwd: r.wt, branch: "work/job", check: () => Promise.reject(new Error("reader down")) });
    expect(thrown).toMatchObject({ ok: false, tag: CHECK_NOT_RUN });
    const unknown = await pushChecked({ cwd: r.wt, branch: "work/job", check: () => privateProof({ reading: undefined, paths: [], docs: [], diff: null }) });
    expect(unknown).toMatchObject({ ok: false, tag: CHECK_NOT_RUN });
    expect(r.onOrigin()).toBe("");
    git(r.wt, "remote", "set-url", "origin", path.join(r.root, "gone.git"));
    expect(await pushChecked({ cwd: r.wt, branch: "work/job", check: () => ({ ok: true }) })).toMatchObject({ ok: false, tag: CHECK_NOT_RUN });
  });

  it("held work stays on the machine, off the branch, so a clean rebuild can pass", async () => {
    const r = repo();
    r.commit("notes.md", `${SECRET}\n`);
    const res = await pushChecked({ cwd: r.wt, branch: "work/job", check });
    expect(res.ok).toBe(false);
    const ref = await holdBack(r.wt, "work/job", res.head);
    expect(ref).toMatch(/^refs\/held\/work\/job\//);
    expect(git(r.wt, "rev-parse", String(ref))).toBe(res.head);
    r.commit("index.html", "<main>Pears</main>\n");
    expect(await pushChecked({ cwd: r.wt, branch: "work/job", check })).toMatchObject({ ok: true });
  });

  it("the model's own git cannot push to GitHub", () => {
    const r = repo();
    const env = noPushEnv({ PATH: process.env.PATH, HOME: r.root }, r.root) as NodeJS.ProcessEnv;
    git(r.wt, "remote", "set-url", "origin", "https://github.com/seq23/probe.git");
    expect(execFileSync("git", ["remote", "get-url", "--push", "origin"], { cwd: r.wt, env, encoding: "utf8" })).toContain("porter-no-push");
  });

  it("the Worker reads the Mac's tag and tells the partner which file, without the tag", () => {
    expect(PRIVATE_HELD_STOP).toBe(PRIVATE_HELD);
    const said = privateHeldWhy(`BUILD refused: ${PRIVATE_HELD} Nothing was pushed: the file public/ledger.docx is private. What you can do: reply "drop it"`);
    expect(said).toBe("the file public/ledger.docx is private");
    expect(waitDetail("PRIVATE_HELD", { why: said })).toContain("public/ledger.docx");
  });
});
