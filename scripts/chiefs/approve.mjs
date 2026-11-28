// WREN APPROVES A MANAGED AGENT'S WORK (the owner, 26 Nov 2026: "she can widen and change and approve other agents's
// work /limits bc she is over them!! maybe not widen her own"). The dispatcher half of chief-signoff.mjs: it checks the
// PR, signs the approval record that chief-signoff verifies with the public key, and posts her PASS as the owner's
// comment. The model supplies only the PR number, the agent, the agent's earlier merged PR and what she looked at.
// Refused: an agent she does not manage (the Worker says), a PR without that agent's own branch prefix and trailer on every
// commit, her own or Walker's work (a chief branch or a chief trailer), protected paths (chief files, limits, checks,
// registry, model routing, workflows), a new agent's first PR (no earlier merged PR on the agent's branch), and a head
// that moved.
import { execFile } from "node:child_process";
import { createPrivateKey, sign } from "node:crypto";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { CHIEF_TRAILERS, carriesStamp, protectedChiefPath, stampedBy } from "./chief-signoff.mjs";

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
export function approvalComment({ repo, number, head, agent, stamp, branch, priorMergedPull, lookedAt }, privateKey) {
  const pass = `Ship-ready: PASS — Wren looked at ${lookedAt} at ${head}; Engineering: PASS`;
  const payload = Buffer.from(JSON.stringify({ repo, number, head, pass, approver: "wren", agent, stamp, branch, priorMergedPull }));
  const signature = sign(null, payload, createPrivateKey(privateKey));
  return `${pass}\n<!-- westpeek-approval: ${payload.toString("base64url")}.${signature.toString("base64url")} -->`;
}

export async function approveManagedWork(change, config, dependencies = {}) {
  const { number, agent, prior_merged_pull: prior, looked_at: lookedAt } = change ?? {};
  const { project, pullsToken, privateKey, provenance } = config ?? {};
  if (!project || !pullsToken || !privateKey) return failure("REPO_SETTINGS");
  // The Worker's answer for an agent Wren manages (review 3, finding 2): its own branch prefix and commit trailer.
  if (provenance?.agent !== agent || typeof provenance.stamp !== "string" || !/^[a-z0-9]+$/.test(provenance.branch ?? "")) return failure("NOT_A_MANAGED_AGENT");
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
    // Every commit carries the agent's own stamp, on the agent's own branch: the login proves nothing (one login, seq23,
    // opens every PR in this repo).
    if (!String(pr.head.ref).startsWith(`${provenance.branch}/`) || !commits.every(({ commit }) => carriesStamp(commit.message, provenance.stamp))) {
      return failure("NOT_THE_AGENTS_WORK");
    }
    const files = (await read(`repos/${project}/pulls/${number}/files?per_page=100`)).flat();
    if (files.length !== pr.changed_files || files.some(({ filename, previous_filename }) => protectedChiefPath(filename) ||
      (previous_filename && protectedChiefPath(previous_filename)))) return failure("PROTECTED_PATH");
    const earlier = await read(`repos/${project}/pulls/${prior}`);
    if (!earlier.merged_at || !String(earlier.head?.ref).startsWith(`${provenance.branch}/`)) return failure("FIRST_PR_NEEDS_REVIEW");
    const body = approvalComment({ repo: project, number, head, agent, stamp: provenance.stamp, branch: provenance.branch,
      priorMergedPull: prior, lookedAt: lookedAt.trim() }, privateKey);
    if ((await read(`repos/${project}/pulls/${number}`)).head?.sha !== head) return failure("HEAD_CHANGED");
    if (!await dependencies.currentLease?.()) return failure("STALE_CHIEF_RUN");
    await run(pullsToken, ["api", `repos/${project}/issues/${number}/comments`, "--method", "POST", "--input", "-"], JSON.stringify({ body }));
    return { ok: true, receipt: `https://github.com/${project}/pull/${number}`, head };
  } catch {
    return failure("GITHUB_UNAVAILABLE");
  }
}
