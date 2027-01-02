// Copied from: seq23/boss-os tests/chiefSignoff.test.ts @ 6d62771ea6b2b60637295bd38eef335bad9f97fa
import { Buffer } from "node:buffer";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { prepareChiefDraft } from "../scripts/chiefs/github.mjs";
import { chiefSignoff } from "../scripts/chiefs/chief-signoff.mjs";
import { pushChecked, type Outgoing, type Verdict } from "../scripts/lib/push-checked.mjs";
import { privateProof } from "../scripts/lib/private-proof.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const base = {
  repo: "fixture/work", number: 19, head: "a".repeat(40), branch: "fixture/calendar", isolatedFork: false,
  messages: ["Fix calendar\n\nCo-Authored-By: Fixture Agent <fixture@joinwestpeek.com>"], paths: ["src/client/pages/CalendarPage.tsx"], body: "", comments: [] as string[],
  publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
};
const line = `Ship-ready: PASS — Wren looked at the fixture at ${base.head}; Engineering: PASS`;
function approval(overrides: Record<string, unknown> = {}, key = privateKey) {
  const record = Buffer.from(JSON.stringify({
    repo: base.repo, number: base.number, head: base.head, approver: "wren", agent: "aie_fixture",
    stamp: "Fixture Agent <fixture@joinwestpeek.com>", branch: "fixture", priorMergedPull: 7, pass: line, ...overrides,
  }));
  return `${line}\n<!-- westpeek-approval: ${record.toString("base64url")}.${Buffer.from(sign(null, record, key)).toString("base64url")} -->`;
}
const independent = `Ship-ready: PASS — Independent fixture review at ${base.head}; Engineering: PASS`;
const commissioned = {
  ...base, isolatedFork: true, branch: "wren/fix-calendar",
  messages: ["Fix calendar\n\nCo-Authored-By: Wren <wren@joinwestpeek.com>"],
};

describe("trusted chief sign-off", () => {
  it("accepts an authenticated approval for a managed agent's current head", () => {
    expect(chiefSignoff({ ...base, comments: [approval()] })).toBeNull();
  });

  it("rejects a forged, copied, edited, self-signed or first-PR record", () => {
    const unrelatedKey = generateKeyPairSync("ed25519").privateKey;
    for (const comment of [line, approval({}, unrelatedKey), approval().replace("looked at", "reviewed"), approval({ number: 42 }),
      approval({ head: "b".repeat(40) }), approval({ agent: "aie_wren" }), approval({ agent: "aie_walker" }), approval({ priorMergedPull: 0 }),
      approval({ priorMergedPull: base.number }), approval({ stamp: "Someone Else <else@joinwestpeek.com>" }), approval({ branch: "builder" }),
      approval({ stamp: undefined }), approval({ branch: "fix" })]) {
      expect(chiefSignoff({ ...base, comments: [comment] })).toBe("CHIEF_APPROVAL_RECORD_REQUIRED");
    }
    expect(chiefSignoff({ ...base, body: approval() })).toBe("CHIEF_APPROVAL_RECORD_REQUIRED");
    // A valid record does not travel to a PR that is not the agent's own: another branch or an unstamped commit.
    expect(chiefSignoff({ ...base, branch: "builder/calendar", comments: [approval()] })).toBe("CHIEF_APPROVAL_RECORD_REQUIRED");
    expect(chiefSignoff({ ...base, messages: [...base.messages, "Unstamped edit"], comments: [approval()] })).toBe("CHIEF_APPROVAL_RECORD_REQUIRED");
  });

  it("blocks chief PASS on protected paths or commissioned changes, even with a signed receipt", () => {
    for (const path of ["src/worker/ai/runAi.ts", "src/client/pages/EmployeesPage.tsx", "scripts/duties/web-property-change.mjs"]) {
      expect(chiefSignoff({ ...base, paths: [path], comments: [approval()] })).toBe("PROTECTED_PATH");
    }
    expect(chiefSignoff({ ...commissioned, comments: [approval(), independent] })).toBe("INDEPENDENT_REVIEW_REQUIRED");
    expect(chiefSignoff({ ...commissioned, comments: [independent] })).toBeNull();
    expect(chiefSignoff({ ...commissioned, comments: [independent, "VERDICT: fail"] })).toBe("INDEPENDENT_REVIEW_REQUIRED");
  });

  it("requires both an isolated fork and the correct parsed trailer on each commit", () => {
    expect(chiefSignoff({ ...commissioned, isolatedFork: false, comments: [independent] })).toBe("CHIEF_FORK_REQUIRED");
    expect(chiefSignoff({ ...commissioned, messages: [...commissioned.messages, "Unstamped edit"], comments: [independent] })).toBe("CHIEF_TRAILER_REQUIRED");
    expect(chiefSignoff({ ...commissioned, branch: "fix/calendar", comments: [independent] })).toBe("CHIEF_TRAILER_REQUIRED");
  });
});

describe("chief draft broker", () => {
  const config = { project: "fixture/work", fork: "isolated/work", forkToken: "fork-fixture", pullsToken: "pulls-fixture" };
  const call = { chief: "wren" as const, id: "fixture" };
  const branch = `wren/${createHash("sha256").update(call.id).digest("hex").slice(0, 24)}`;
  const roots: string[] = [];
  afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (cwd: string, args: string[], input?: string) =>
    execFileSync("git", args, { cwd, input, encoding: "utf8", env: gitEnv, stdio: ["pipe", "pipe", "pipe"] }).trim();
  const patchAdding = (file: string, line: string) =>
    `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+${line}\n`;

  /** GitHub as two real bare repositories, the project and its fork; only `gh` and the two URLs are stood in for. */
  function githubFixture({ actions = false } = {}) {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "chiefdraft-")));
    roots.push(root);
    const project = path.join(root, "project.git");
    const fork = path.join(root, "fork.git");
    const seed = path.join(root, "seed");
    git(root, ["init", "-q", "--bare", "-b", "main", project]);
    git(root, ["clone", "-q", project, seed]);
    const commit = (file: string, text: string) => {
      writeFileSync(path.join(seed, file), text);
      git(seed, ["add", file]);
      git(seed, ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", `add ${file}`]);
      git(seed, ["push", "-q", "origin", "HEAD:main"]);
      return git(seed, ["rev-parse", "HEAD"]);
    };
    const base = commit("index.html", "<main></main>\n");
    git(root, ["clone", "-q", "--bare", project, fork]);

    const pushTokens: string[] = [];
    const created: Array<{ token: string; args: string[] }> = [];
    const onFork = () => git(fork, ["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`]);
    const run = async (token: string, command: string, args: string[], input?: string, cwd?: string) => {
      if (command === "gh") {
        const endpoint = args[1]!;
        if (endpoint === `repos/${config.project}`) return JSON.stringify({ full_name: config.project, private: false, default_branch: "main" });
        if (endpoint === `repos/${config.fork}`) return JSON.stringify({ full_name: config.fork, fork: true, parent: { full_name: config.project } });
        if (endpoint.endsWith("/actions/permissions")) return JSON.stringify({ enabled: actions });
        if (endpoint.includes("/pulls?")) return JSON.stringify(created.length ? [{
          draft: true, state: "open", number: 9, head: { sha: onFork(), ref: branch, repo: { full_name: config.fork } }, base: { ref: "main" },
        }] : []);
        if (args[0] === "pr") {
          created.push({ token, args });
          return "";
        }
      }
      if (command !== "git") throw new Error("fixture command was unexpected");
      const local = args.map((a) => a === `https://github.com/${config.project}.git` ? project : a === `https://github.com/${config.fork}.git` ? fork : a);
      return git(cwd!, local, input);
    };
    const seen: string[] = [];
    const deps = {
      run, reviewedBase: async () => true, currentLease: async () => true, publicContent: async () => true,
      privacyCheck: (source: Outgoing): Verdict => { seen.push(source.diff); return { ok: true, line: null }; },
      // The real door, with the token it was handed written down.
      push: async (options: Parameters<typeof pushChecked>[0]) => { pushTokens.push(options.env!.GH_TOKEN!); return pushChecked(options); },
    };
    return { base, commit, project, fork, deps, created, pushTokens, seen, onFork };
  }
  const draftOn = (base: string, line = "Calendar notes.", file = "docs/calendar.md") => ({ title: "Calendar fix", base, patch: patchAdding(file, line) });

  it("stamps, pushes only the isolated fork and opens a draft with a separate credential", async () => {
    const f = githubFixture();
    const res = await prepareChiefDraft(call, draftOn(f.base), config, f.deps);
    expect(res).toEqual({ ok: true, receipt: "https://github.com/fixture/work/pull/9", head: f.onFork() });
    expect(git(f.fork, ["log", "-1", "--format=%B", branch])).toMatch(/\nCo-Authored-By: Wren <wren@joinwestpeek.com>$/);
    expect(git(f.project, ["for-each-ref", "--format=%(refname)"])).toBe("refs/heads/main");
    expect(f.pushTokens).toEqual([config.forkToken]);
    expect(f.created.map(({ token }) => token)).toEqual([config.pullsToken]);
    expect(f.created[0]?.args).toContain("--draft");
    // Read before it left: the added line, the title and the PR's own words.
    for (const words of ["Calendar notes.", "Calendar fix", "An independent review is required."]) expect(f.seen.join("\n")).toContain(words);
  });

  it("a passage from a document he asked to keep private never reaches the public fork", async () => {
    const f = githubFixture();
    const secret = "The cellar should hold 90 barrels and the shop price moves to twelve dollars a bottle by spring.";
    const doc = "Orchard ledger v3";
    const reading = { privacy: "The ledger doc is for you two only, so please don't copy it.", live: "unstated" };
    const privacyCheck = (source: Outgoing) => privateProof({ reading, paths: [doc], docs: [{ path: doc, text: `Money and targets\n${secret}` }], diff: source.diff });
    const res = await prepareChiefDraft(call, draftOn(f.base, secret), config, { ...f.deps, privacyCheck });
    expect(res).toMatchObject({ ok: false, code: "PRIVATE_DRAFT" });
    expect(res.ok === false && res.detail).toContain("docs/calendar.md");
    expect(f.onFork()).toBe("");
    expect(f.created).toEqual([]);
  });

  it("a check that is missing, fails or cannot tell sends nothing", async () => {
    for (const privacyCheck of [
      undefined as never,
      () => { throw new Error("no reading"); },
      () => ({ ok: false, unknown: true, reason: "no reading" }),
    ]) {
      const f = githubFixture();
      expect(await prepareChiefDraft(call, draftOn(f.base), config, { ...f.deps, privacyCheck })).toMatchObject({ ok: false, code: "PRIVACY_CHECK_NOT_RUN" });
      expect(f.onFork()).toBe("");
      expect(f.created).toEqual([]);
    }
  });

  it("what the project's main already holds is not read as the draft's own, even when the fork is behind it", async () => {
    const f = githubFixture();
    const main = f.commit("public.md", "ALREADY-PUBLIC-LINE\n");
    expect((await prepareChiefDraft(call, draftOn(main), config, f.deps)).ok).toBe(true);
    expect(f.seen.join("\n")).toContain("Calendar notes.");
    expect(f.seen.join("\n")).not.toContain("ALREADY-PUBLIC-LINE");
  });

  it("a resume pushes nothing new and still has its title read", async () => {
    const f = githubFixture();
    const first = await prepareChiefDraft(call, draftOn(f.base), config, f.deps);
    const head = first.ok ? first.head : "";
    expect(await prepareChiefDraft(call, { action: "resume", base: head, title: "Calendar fix" }, config, f.deps)).toEqual(first);
    const held = { ...f.deps, privacyCheck: () => ({ ok: false, reason: "the title quotes it" }) };
    expect(await prepareChiefDraft(call, { action: "resume", base: head, title: "Calendar fix" }, config, held)).toMatchObject({ ok: false, code: "PRIVATE_DRAFT" });
  });

  it("rejects an unisolated target or protected diff before any publish", async () => {
    const actionsEnabled = githubFixture({ actions: true });
    const protectedDiff = githubFixture();
    const privatePatch = githubFixture();
    expect(await prepareChiefDraft(call, draftOn(actionsEnabled.base), config, actionsEnabled.deps)).toEqual({ ok: false, code: "REPO_SETTINGS" });
    expect(await prepareChiefDraft(call, draftOn(protectedDiff.base, "on: push", ".github/workflows/ci.yml"), config, protectedDiff.deps)).toEqual({ ok: false, code: "PROTECTED_PATH" });
    expect(await prepareChiefDraft(call, draftOn(privatePatch.base), config, { ...privatePatch.deps, publicContent: async () => false })).toEqual({ ok: false, code: "PRIVATE_DRAFT" });
    expect(await prepareChiefDraft(call, draftOn(privatePatch.base), config, { ...privatePatch.deps, reviewedBase: async () => false })).toEqual({ ok: false, code: "REPO_SETTINGS" });
    for (const f of [actionsEnabled, protectedDiff, privatePatch]) {
      expect(f.onFork()).toBe("");
      expect(f.created).toEqual([]);
    }
  });
});

describe("chief-signoff never runs PR code with repo secrets (hard stop 3)", () => {
  it("checks out main only, so a pull_request_target run never executes the PR's own files", async () => {
    const { readFileSync } = await import("node:fs");
    const workflow = readFileSync(new URL("../.github/workflows/chief-signoff.yml", import.meta.url), "utf8");
    const refs = [...workflow.matchAll(/^\s*ref:\s*(\S+)/gm)].map((m) => m[1]);
    expect(refs).toEqual(["refs/heads/main"]);
    expect(workflow).not.toMatch(/github\.event\.pull_request\.head|head_ref|head\.sha/);
  });
});


describe("chief-signoff never cancels itself", () => {
  it("a comment or body edit never leaves a cancelled check on the PR head (land reads cancelled as red, #632)", async () => {
    const { readFileSync } = await import("node:fs");
    const workflow = readFileSync(new URL("../.github/workflows/chief-signoff.yml", import.meta.url), "utf8");
    const block = workflow.slice(workflow.indexOf("\nconcurrency:"), workflow.indexOf("\njobs:"));
    expect(block).toMatch(/cancel-in-progress:\s*false\b/);
    expect(block).not.toMatch(/cancel-in-progress:\s*(?:true|\$\{\{)/);
  });
});
