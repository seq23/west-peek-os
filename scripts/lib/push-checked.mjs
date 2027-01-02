/**
 * THE ONE DOOR A JOB'S BRANCH LEAVES THIS MACHINE BY (2 Jan 2027).
 *
 * The site repos are public, so a check that runs after `git push` runs after the file is already public. Here the
 * privacy check reads exactly what is about to be published — every commit the remote does not hold, one at a time
 * (a file added and later removed is still in the history), with its message, its files byte for byte, and the PR's
 * title and body — and the push sends exactly the commit that was read. A stop pushes nothing. A check that could
 * not run pushes nothing.
 *
 * What it does not see: a document turned into something else (a screenshot, a re-saved or converted copy).
 *
 * git: https://git-scm.com/docs/git-log (--diff-merges=remerge, --no-walk, --stdin),
 *      https://git-scm.com/docs/git-rev-list (--stdin, --ignore-missing, --objects),
 *      https://git-scm.com/docs/git-config (url.<base>.pushInsteadOf, include.path, GIT_CONFIG_GLOBAL)
 */
import { spawn } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const PRIVATE_HELD = "NAMED STOP [PRIVATE_HELD]";
export const CHECK_NOT_RUN = "NAMED STOP [PRIVACY_CHECK_NOT_RUN]";

const PROTECTED = new Set(["", "main", "master", "HEAD"]);

/** git with optional stdin; resolves with stdout, rejects with git's own words. `env` is the whole environment. */
function git(cwd, args, input = null, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["--no-replace-objects", "-c", "core.quotepath=false", ...args], { cwd, stdio: ["pipe", "pipe", "pipe"], env });
    const out = [];
    const err = [];
    let size = 0;
    child.stdout.on("data", (d) => {
      size += d.length;
      // Too much to read is not "nothing private": the run is stopped, and so is the push.
      if (size > 400 * 1024 * 1024) child.kill();
      else out.push(d);
    });
    child.stderr.on("data", (d) => err.push(d));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve(Buffer.concat(out).toString("utf8")) : reject(new Error(`git ${args[0]} failed: ${Buffer.concat(err).toString("utf8").trim().slice(0, 300) || `exit ${code}`}`)),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

/** Text that will be published but is not a file (a commit message, a PR body), in the shape the check reads. */
export function asAdded(name, text) {
  const lines = String(text ?? "").split("\n");
  return `diff --git a/(${name}) b/(${name})\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}\n`;
}

/** "This head, minus everything any branch of the remote already holds", as git reads it, and the remote's branch names. */
async function unpublished(run, head, alreadyPublic = []) {
  await run(["fetch", "-q", "--prune", "origin"]);
  const heads = (await run(["ls-remote", "--heads", "origin"])).split("\n").map((l) => l.trim().split("\t")).filter((p) => p.length === 2);
  return { revs: [head, ...[...heads.map(([sha]) => sha), ...alreadyPublic].map((sha) => `^${sha}`), ""].join("\n"), refs: new Set(heads.map(([, ref]) => ref)) };
}

/** Everything the push would publish: { diff, blobs } — the added text of every commit, and every new file by its sha. */
async function outgoing(run, revs, extraText) {
  const commits = (await run(["rev-list", "--ignore-missing", "--reverse", "--topo-order", "--parents", "--stdin"], revs)).split("\n").filter(Boolean).map((l) => l.split(" "));
  // A merge of three or more has no two-sided automatic result to compare with, so its own edits cannot be read.
  if (commits.some((c) => c.length > 3)) throw new Error("a commit merges three or more branches, and what it adds cannot be read");
  let diff = "";
  const blobs = new Map();
  if (commits.length) {
    const list = `${commits.map((c) => c[0]).join("\n")}\n`;
    const walk = ["log", "--no-walk=unsorted", "--stdin"];
    diff = await run([...walk, "-p", "-M", "--no-ext-diff", "--no-textconv", "--text", "--diff-merges=remerge", "--no-color", "--no-show-signature", "--src-prefix=a/", "--dst-prefix=b/", "--format="], list);
    // A photo's bytes hold no words and are compared whole by their sha, so its block is not read as text. The NUL test
    // keeps a text file that only carries a picture's name.
    diff = diff
      .split(/^(?=diff --git )/m)
      .filter((block) => !(/^diff --git .*\.(?:jpe?g|png|gif|webp|heic|heif|avif)\n/i.test(block) && block.includes("\0")))
      .join("");
    const messages = await run([...walk, "--no-patch", "--no-show-signature", "--format=%B"], list);
    diff = `${diff}\n${asAdded("commit message", messages)}`;
    for (const line of (await run(["rev-list", "--ignore-missing", "--objects", "--stdin"], revs)).split("\n")) {
      const at = line.indexOf(" ");
      if (at > 0 && line.slice(at + 1)) blobs.set(line.slice(0, at), line.slice(at + 1));
    }
  }
  for (const [i, text] of extraText.entries()) if (String(text ?? "").trim()) diff = `${diff}\n${asAdded(i === 0 ? "pull request title" : "pull request text", text)}`;
  return { diff, blobs, commits: commits.length };
}

/**
 * Push `branch` to origin, only after `check({ diff, blobs })` has passed on exactly what would be published.
 * `check` answers as `privateProof` does: { ok, reason, unknown? }.
 * Returns { ok: true, head, line } or { ok: false, tag, reason, head }. Never pushes main.
 * `env` is the whole environment git runs in (a caller with its own token passes nothing of this machine's);
 * `alreadyPublic` names commits public elsewhere (a fork's upstream main), which are not read as new.
 */
export async function pushChecked({ cwd, branch, check, extraText = [], env = process.env, alreadyPublic = [] }) {
  const run = (args, input = null) => git(cwd, args, input, env);
  // A branch already on GitHub keeps what it had: only this round is said to be unpushed.
  let already = false;
  const refused = (tag, reason, head = null) => ({ ok: false, tag, head, reason: `${tag} Nothing was pushed${already ? " from this round (what the branch already had on GitHub is still there)" : ""}: ${reason}` });
  if (PROTECTED.has(String(branch ?? ""))) return refused("NAMED STOP [PUSH_REFUSED]", `"${branch}" is not a job's branch`);
  let head = null;
  let source;
  let verdict;
  let nothingNew = false;
  try {
    const on = (await run(["symbolic-ref", "--quiet", "--short", "HEAD"])).trim();
    if (on !== branch) return refused("NAMED STOP [PUSH_REFUSED]", `the worktree is on "${on}", not the job's branch "${branch}"`);
    head = (await run(["rev-parse", "HEAD"])).trim();
    const { revs, refs } = await unpublished(run, head, alreadyPublic);
    already = refs.has(`refs/heads/${branch}`);
    const { commits, ...read } = await outgoing(run, revs, extraText);
    source = read;
    // No new commit and the branch is already there (it may have moved on without us): there is nothing to send.
    nothingNew = commits === 0 && already;
    verdict = await check(source);
  } catch (err) {
    return refused(CHECK_NOT_RUN, `the privacy check could not run (${String(err instanceof Error ? err.message : err).slice(0, 300)})`, head);
  }
  if (!verdict?.ok) return refused(verdict && !verdict.unknown ? PRIVATE_HELD : CHECK_NOT_RUN, String(verdict?.reason ?? "the privacy check gave no answer"), head);
  if (nothingNew) return { ok: true, head, line: verdict.line ?? null };
  try {
    // Exactly the commit that was read, never whatever the branch has become since.
    // No tags go with it: an annotated tag's words were never read.
    await run(["push", "-q", "--no-follow-tags", "origin", `${head}:refs/heads/${branch}`]);
  } catch (err) {
    return { ok: false, tag: "NAMED STOP [PUSH_REFUSED]", head, reason: `NAMED STOP [PUSH_REFUSED] git could not push ${branch}: ${String(err instanceof Error ? err.message : err).slice(0, 300)}` };
  }
  await run(["branch", "-q", `--set-upstream-to=origin/${branch}`, branch]).catch(() => {});
  return { ok: true, head, line: verdict.line ?? null };
}

/**
 * THE WORKING FOLDER AS ONE COMMIT, UNTRACKED FILES TOO (`stash create` leaves them out, and `reset --hard` then
 * writes over one the older commit tracks). `ignored` names the ignored ones the older commit tracks, which `add -A`
 * passes by. Through its own index: nothing is moved or taken out of the folder.
 */
async function snapshot(cwd, ignored) {
  const index = path.join((await git(cwd, ["rev-parse", "--absolute-git-dir"])).trim(), "held-index");
  const own = { ...process.env, GIT_INDEX_FILE: index };
  try {
    await git(cwd, ["read-tree", "HEAD"], null, own);
    await git(cwd, ["add", "-A"], null, own);
    if (ignored.length) await git(cwd, ["--literal-pathspecs", "add", "-f", "--", ...ignored], null, own);
    const tree = (await git(cwd, ["write-tree"], null, own)).trim();
    return (await git(cwd, ["commit-tree", tree, "-p", "HEAD", "-m", "uncommitted work, held"])).trim();
  } finally {
    rmSync(index, { force: true });
  }
}

/**
 * AFTER A PRIVATE STOP THE WORK STAYS HERE. The commits are kept under refs/held/, which no push sends, and the
 * branch goes back to before them: left on the branch they would be in the history of every later push, so no
 * rebuild could ever pass. Answers the ref, or null when the branch could not be moved back (`HELD_STUCK`).
 */
export async function holdBack(cwd, branch, head) {
  if (!head) return null;
  try {
    const ref = `refs/held/${branch}/${head.slice(0, 12)}`;
    await git(cwd, ["update-ref", ref, head]);
    const mine = (await git(cwd, ["rev-list", "--ignore-missing", "--first-parent", "--reverse", "--stdin"], (await unpublished((args) => git(cwd, args), head)).revs)).split("\n").filter(Boolean);
    if (mine.length) {
      const base = `${mine[0]}^`;
      // Files the older commit tracks, the branch does not, and the folder holds. An ignored one is written over
      // without a word, by --keep too.
      const inTheWay = (await git(cwd, ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=D", base, "HEAD"])).split("\0").filter((f) => f && existsSync(path.join(cwd, f)));
      const moved = !inTheWay.length && (await git(cwd, ["reset", "-q", "--keep", base]).then(() => true, () => false));
      if (!moved) {
        // --keep refuses over an uncommitted edit of the same file. What would be lost is saved beside the held
        // commits first, then the branch moves, or every later rebuild would stop on the same commits.
        await git(cwd, ["update-ref", `${ref}-uncommitted`, await snapshot(cwd, inTheWay)]);
        await git(cwd, ["reset", "-q", "--hard", base]);
      }
    }
    return ref;
  } catch {
    return null;
  }
}

/** The stop that says held work is still on its branch: the Worker tells the chief of staff (`HELD_STUCK_STOP`). */
export const HELD_STUCK = "NAMED STOP [HELD_WORK_STUCK]";

/** A HOLD THAT COULD NOT MOVE THE BRANCH IS FINISHED BEFORE THE NEXT ROUND, so it does not stop that round too. */
export async function holdLeftOver(cwd, branch) {
  const held = (await git(cwd, ["for-each-ref", "--format=%(objectname)", `refs/held/${branch}/`]).catch(() => "")).split("\n").filter(Boolean);
  for (const sha of held) {
    // merge-base answers "no" by exiting non-zero; the saved uncommitted edits are never ancestors.
    const onBranch = await git(cwd, ["merge-base", "--is-ancestor", sha, "HEAD"]).then(() => true, () => false);
    // One GitHub already has was let through since it was held: nothing above it is moved off for it.
    const published = onBranch && (await git(cwd, ["branch", "-r", "--contains", sha]).catch(() => "")).trim() !== "";
    if (onBranch && !published) return holdBack(cwd, branch, (await git(cwd, ["rev-parse", "HEAD"])).trim());
  }
  return null;
}

/**
 * THE MODEL COMMITS; ONLY THE SCRIPT PUSHES. A git config for the model's own processes that turns every GitHub
 * push address into a path that does not exist, over the user's own config (name, credentials). A fence, not a
 * sandbox: a process that unsets GIT_CONFIG_GLOBAL, or writes through the GitHub API, is not stopped by it.
 */
export function noPushEnv(env, dir) {
  const file = path.join(dir, "model-gitconfig");
  const home = env.HOME || os.homedir();
  const theirs = env.GIT_CONFIG_GLOBAL ? [env.GIT_CONFIG_GLOBAL] : [path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "git", "config"), path.join(home, ".gitconfig")];
  const quoted = (p) => `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  writeFileSync(
    file,
    [
      ...theirs.filter((p) => p !== file).map((p) => `[include]\n\tpath = ${quoted(p)}`),
      `[url "/dev/null/porter-no-push/"]\n\tpushInsteadOf = https://github.com/\n\tpushInsteadOf = git@github.com:\n\tpushInsteadOf = ssh://git@github.com/`,
      "",
    ].join("\n"),
  );
  return { ...env, GIT_CONFIG_GLOBAL: file };
}
