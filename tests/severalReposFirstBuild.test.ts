import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * A CARD RE-PLANNED FROM ONE REPO TO TWO BUILDS FIRST TRY (25 Dec 2026). Scooter's /nye card crashed three times on
 * the several-repo BUILD ("changeNames is not defined", fixed in #844) and no test drove a card down that road. This
 * one runs the real `run()` of the duty over real git repos; only `claude` and `gh` are stand-ins, and PATH holds
 * nothing else, so no model, GitHub or network can be reached.
 */
const REPOS = ["join-west-peek-main", "west-peek-network-os"];
const CARD = { id: "wc_f1x7ur3000000000", created_at: "2026-12-25T00:00:00Z" };

const root = mkdtempSync(path.join(tmpdir(), "wpos-several-"));
const home = path.join(root, "home");
const bin = path.join(root, "bin");
const turnsLog = path.join(root, "turns.log");
const unknownLog = path.join(root, "unknown.log");
const savedEnv = { ...process.env };

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

const FAKE_CLAUDE = `
const { execFileSync } = require("node:child_process");
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const prompt = readFileSync(0, "utf8");
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const repo = path.basename(git("remote", "get-url", "origin"), ".git");
const review = prompt.match(/^REVIEW_PATH: (.+)$/m);
appendFileSync(process.env.FIXTURE_TURNS, (review ? "REVIEW " : "BUILD ") + repo + "\\n");
if (review) {
  writeFileSync(review[1].trim(), JSON.stringify({ findings: [], holds: [], summary: "nothing to fix" }));
} else {
  const resultPath = prompt.match(/RESULT_PATH: (.+)$/m)[1].trim();
  writeFileSync("nye.html", "<h1>New Year's Eve</h1>\\n");
  git("add", "nye.html");
  git("commit", "-m", "Add the /nye page");
  git("push", "origin", "HEAD");
  const checks = JSON.parse(process.env.FIXTURE_CHECKS);
  writeFileSync(resultPath, JSON.stringify({
    phase: "BUILD",
    status: "ok",
    pr_url: "https://github.com/seq23/" + repo + "/pull/7",
    change_name: "NYE page",
    self_review: checks.map((check) => ({ check, found: "Opened the built page on this branch and checked it for " + check + "." })),
    mutation_proof: [{ fix: "the /nye page", mutation: "deleted nye.html", test: "the page test", went_red: true }],
  }));
}
process.stdout.write(JSON.stringify({ type: "result", result: "done", total_cost_usd: 0 }));
`;

const FAKE_GH = `
const { execFileSync } = require("node:child_process");
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const say = (v) => process.stdout.write(JSON.stringify(v));
const verb = args[0] + " " + args[1];
const repo = path.basename(git("remote", "get-url", "origin"), ".git");
const bodyFile = path.join(process.env.FIXTURE_ROOT, repo + ".body.md");
if (verb === "pr view") {
  say({
    url: "https://github.com/seq23/" + repo + "/pull/7",
    number: 7,
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    headRefName: git("branch", "--show-current"),
    headRefOid: git("rev-parse", "HEAD"),
    body: existsSync(bodyFile) ? readFileSync(bodyFile, "utf8") : "The /nye page.",
    files: [{ path: "nye.html" }],
  });
} else if (verb === "repo view") {
  say({ nameWithOwner: "seq23/" + repo });
} else if (args[0] === "api" && args[1].includes("/check-runs?")) {
  say({ check_runs: [] });
} else if (args[0] === "api" && args[1].includes("/deployments?")) {
  say([]);
} else if (verb === "pr list") {
  say([]);
} else if (verb === "pr checks") {
  say([{ name: "ci", state: "SUCCESS", link: "https://github.com/seq23/" + repo + "/actions/runs/1" }]);
} else if (verb === "pr edit" && args.includes("--body-file")) {
  writeFileSync(bodyFile, readFileSync(args[args.indexOf("--body-file") + 1], "utf8"));
} else {
  appendFileSync(path.join(process.env.FIXTURE_ROOT, "unknown.log"), "gh " + args.join(" ") + "\\n");
  process.exit(1);
}
`;

function fake(name: string, body: string) {
  writeFileSync(path.join(bin, name), `#!${process.execPath}\n${body}`);
  chmodSync(path.join(bin, name), 0o755);
}

/** A bare remote and the Mac's checkout of it under the temporary HOME. */
function repoUnderHome(name: string) {
  const remote = path.join(root, "remotes", `${name}.git`);
  const checkout = path.join(home, "GitHub", name);
  mkdirSync(remote, { recursive: true });
  execFileSync("git", ["init", "--bare", "-b", "main", remote]);
  execFileSync("git", ["clone", "-q", remote, checkout], { stdio: "pipe" });
  writeFileSync(path.join(checkout, "README.md"), `# ${name}\n`);
  git(checkout, "add", "README.md");
  git(checkout, "commit", "-m", "first");
  git(checkout, "push", "-q", "origin", "HEAD:main");
  git(checkout, "fetch", "-q", "origin");
  return checkout;
}

beforeAll(() => {
  mkdirSync(bin, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, ".gitconfig"), "[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n[init]\n\tdefaultBranch = main\n");
  fake("claude", FAKE_CLAUDE);
  fake("gh", FAKE_GH);
  // The other model CLIs exist only to fail: a fallback must never reach a real one.
  fake("codex", "process.exit(1);");
  fake("agy", "process.exit(1);");
  for (const key of Object.keys(process.env)) if (/^(GIT_|WP_|GH_|GITHUB_|ANTHROPIC_|CLAUDE|CLOUDFLARE_|CF_|GEMINI_|GOOGLE_|OPENAI_|OPENROUTER_)/.test(key)) delete process.env[key];
  process.env.HOME = home;
  process.env.PATH = [bin, "/usr/bin", "/bin"].join(path.delimiter);
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.WP_CLAUDE_CODE_OAUTH_TOKEN = "fixture-not-a-token";
  process.env.FIXTURE_ROOT = root;
  process.env.FIXTURE_TURNS = turnsLog;
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
  rmSync(root, { recursive: true, force: true });
});

describe("a web property change re-planned from one repo to two", () => {
  it("builds both repos first try and reports one GREEN job", async () => {
    // Imported after HOME is set: the duty's libraries read it when they load.
    // Its .d.mts declares the pieces other code calls, not these two.
    const duty = (await import("../scripts/duties/web-property-change.mjs")) as unknown as {
      namesFor: (cardId: string, repo: string | null, createdAt: string) => { worktree: string; branch: string };
      run: (job: unknown, ctx: { env: NodeJS.ProcessEnv | Record<string, string>; jobDir: string; progress: (line: string) => void }) => Promise<Record<string, any>>;
    };
    const { SELF_REVIEW_CHECKS } = await import("../scripts/lib/pr-self-review.mjs");
    process.env.FIXTURE_CHECKS = JSON.stringify(SELF_REVIEW_CHECKS.map((c: { key: string }) => c.key));

    const [first] = REPOS.map(repoUnderHome);
    // What the one-repo plan left behind: the job's branch in the folder with no repo suffix, pushed, with a PR.
    const before = duty.namesFor(CARD.id, null, CARD.created_at);
    mkdirSync(path.dirname(before.worktree), { recursive: true });
    git(first!, "worktree", "add", "-q", "-b", before.branch, before.worktree, "origin/main");
    writeFileSync(path.join(before.worktree, "one-repo.txt"), "built while the card was one repo\n");
    git(before.worktree, "add", "one-repo.txt");
    git(before.worktree, "commit", "-m", "one-repo build");
    git(before.worktree, "push", "-q", "origin", before.branch);
    writeFileSync(path.join(before.worktree, "half-done.txt"), "a turn that stopped before it committed\n");

    const job = {
      card: CARD,
      card_kind: "web_property_change",
      phase: "BUILD",
      model: "fixture-model",
      request: "Make a /nye page on the join site and the network site.",
      rebuild: { intent: "CHANGES", changes: "Put /nye on both sites." },
      reading: { privacy: null },
      target_repo: REPOS[0],
      parts: [
        { repo: REPOS[0], github_repo: `seq23/${REPOS[0]}`, property_host: "joinwestpeek.com", sites: ["."], ask: "the community site", pr: { url: `https://github.com/seq23/${REPOS[0]}/pull/7`, number: 7 } },
        { repo: REPOS[1], github_repo: `seq23/${REPOS[1]}`, property_host: "network.joinwestpeek.com", sites: ["."], ask: "Network OS", pr: null },
      ],
    };
    const said: string[] = [];
    const report = await duty.run(job, { env: {}, jobDir: path.join(root, "job"), progress: (line: string) => said.push(line) });

    const unknown = existsSync(unknownLog) ? readFileSync(unknownLog, "utf8") : "";
    expect(report, `${unknown}\n${said.slice(-15).join("\n")}`).toMatchObject({ phase: "BUILD", status: "ok", check_state: "GREEN", change_name: "NYE page", changed: true });
    expect(report.reason).toBeUndefined();
    expect(report.parts.map((p: { repo: string; check_state: string }) => [p.repo, p.check_state])).toEqual(REPOS.map((r) => [r, "GREEN"]));
    expect(report.pr_url).toBe(REPOS.map((r) => `https://github.com/seq23/${r}/pull/7`).join(" · "));
    // First try: one build and one review turn for each repo, none repeated.
    expect(readFileSync(turnsLog, "utf8").trim().split("\n")).toEqual(REPOS.flatMap((r) => [`BUILD ${r}`, `REVIEW ${r}`]));
    // The one-repo folder moved to its several-repo name, and everything in it, unsaved too, went out with the build.
    expect(existsSync(before.worktree)).toBe(false);
    const after = duty.namesFor(CARD.id, REPOS[0]!, CARD.created_at);
    const pushed = git(after.worktree, "log", "--name-only", "--format=%s", `origin/${after.branch}`);
    for (const kept of ["Add the /nye page", "one-repo.txt", "half-done.txt"]) expect(pushed).toContain(kept);
    expect(unknown, "a gh call the stand-in does not answer").toBe("");
  });
});
