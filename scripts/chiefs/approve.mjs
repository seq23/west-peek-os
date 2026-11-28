// WREN APPROVES A MANAGED AGENT'S WORK (the owner, 26 Nov 2026: "she can widen and change and approve other agents's
// work /limits bc she is over them!! maybe not widen her own"). The dispatcher half of chief-signoff.mjs: it checks the
// PR, signs the approval record that chief-signoff verifies with the public key, and posts her PASS as the owner's
// comment. The model supplies only the PR number, the agent, the agent's earlier merged PR and what she looked at.
// Refused: her own or Walker's work (a chief branch or a chief trailer), protected paths (chief files, limits, checks,
// registry, workflows), a new agent's first PR (no earlier merged PR by the same author), and a head that moved.
import { execFile } from "node:child_process";
import { createPrivateKey, sign } from "node:crypto";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { CHIEF_TRAILERS, protectedChiefPath, stampedBy } from "./chief-signoff.mjs";

const exec = promisify(execFile);
const SHA = /^[0-9a-f]{40}$/;
const failure = (code) => ({ ok: false, code });

async function gh(token, args, input) {
  const child = exec("gh", args, { encoding: "utf8", maxBuffer: 30_000_000, timeout: 30_000,
    env: { HOME: homedir(), PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", GH_TOKEN: token, GH_PROMPT_DISABLED: "1" } });
  child.child.stdin.on("error", () => {});
  child.child.stdin.end(input ?? "");
  return (await child).stdout;
}

/** The comment chief-signoff accepts: her PASS line at the head, then the signed record. Pure. */
export function approvalComment({ repo, number, head, agent, priorMergedPull, lookedAt }, privateKey) {
  const pass = `Ship-ready: PASS — Wren looked at ${lookedAt} at ${head}; Engineering: PASS`;
  const payload = Buffer.from(JSON.stringify({ repo, number, head, pass, approver: "wren", agent, priorMergedPull }));
  const signature = sign(null, payload, createPrivateKey(privateKey));
  return `${pass}\n<!-- westpeek-approval: ${payload.toString("base64url")}.${signature.toString("base64url")} -->`;
}

export async function approveManagedWork(change, config, dependencies = {}) {
  const { number, agent, prior_merged_pull: prior, looked_at: lookedAt } = change ?? {};
  const { project, pullsToken, privateKey } = config ?? {};
  if (!project || !pullsToken || !privateKey) return failure("REPO_SETTINGS");
  if (!Number.isSafeInteger(number) || number < 1 || !Number.isSafeInteger(prior) || prior < 1 || prior === number ||
    typeof agent !== "string" || !/^aie_[a-z0-9_]+$/.test(agent) || agent === "aie_wren" || agent === "aie_walker" ||
    typeof lookedAt !== "string" || !lookedAt.trim() || lookedAt.length > 200 || /[\x00-\x1f\x7f<>]|PASS|VERDICT/i.test(lookedAt)) {
    return failure("APPROVAL_REQUEST_REQUIRED");
  }
  const run = dependencies.gh ?? gh;
  const read = async (endpoint) => JSON.parse(await run(pullsToken, ["api", endpoint, "--method", "GET", ...(endpoint.includes("per_page") ? ["--paginate", "--slurp"] : [])]));
  try {
    if (!await dependencies.currentLease?.()) return failure("STALE_CHIEF_RUN");
    const pr = await read(`repos/${project}/pulls/${number}`);
    if (pr.state !== "open" || pr.base?.ref !== "main" || !SHA.test(pr.head?.sha ?? "")) return failure("PR_NOT_OPEN");
    const head = pr.head.sha;
    if (Object.keys(CHIEF_TRAILERS).some((chief) => String(pr.head.ref).startsWith(`${chief}/`))) return failure("OWN_WORK");
    const commits = (await read(`repos/${project}/pulls/${number}/commits?per_page=100`)).flat();
    if (commits.length !== pr.commits || commits.some(({ commit }) => stampedBy(commit.message).length)) return failure("OWN_WORK");
    const files = (await read(`repos/${project}/pulls/${number}/files?per_page=100`)).flat();
    if (files.length !== pr.changed_files || files.some(({ filename, previous_filename }) => protectedChiefPath(filename) ||
      (previous_filename && protectedChiefPath(previous_filename)))) return failure("PROTECTED_PATH");
    const earlier = await read(`repos/${project}/pulls/${prior}`);
    if (!earlier.merged_at || earlier.user?.login !== pr.user?.login) return failure("FIRST_PR_NEEDS_REVIEW");
    const body = approvalComment({ repo: project, number, head, agent, priorMergedPull: prior, lookedAt: lookedAt.trim() }, privateKey);
    if ((await read(`repos/${project}/pulls/${number}`)).head?.sha !== head) return failure("HEAD_CHANGED");
    if (!await dependencies.currentLease?.()) return failure("STALE_CHIEF_RUN");
    await run(pullsToken, ["api", `repos/${project}/issues/${number}/comments`, "--method", "POST", "--input", "-"], JSON.stringify({ body }));
    return { ok: true, receipt: `https://github.com/${project}/pull/${number}`, head };
  } catch {
    return failure("GITHUB_UNAVAILABLE");
  }
}
