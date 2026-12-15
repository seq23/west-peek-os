/**
 * Copy the vault to the GitHub jobs runner as ONE secret, WP_RUNNER_ENV (a JSON map), in the
 * `local-jobs` environment of this repo. The runner's shim (scripts/claimer/runner-env.mjs) turns it
 * back into the environment `vault.mjs run` would give the claimer on the Mac.
 *
 * Security invariants:
 * - Values go ONLY to `gh secret set` on stdin, never argv, never logged, never echoed.
 * - The environment `local-jobs` is limited to main by its deployment rule, so a PR branch never sees it.
 * - Fail closed: an empty vault, a map over the size cap aborts before anything is sent; a failed gh call is a named stop.
 * - Big keys the claimer never uses (store service accounts, backup keys, cloud API keys) are left out
 *   so the one secret stays under GitHub's 48 KB limit with a margin.
 */
import { spawnSync } from "node:child_process";

export const SECRET_NAME = "WP_RUNNER_ENV";
export const ENVIRONMENT = "local-jobs";
export const REPO = "seq23/west-peek-os";
/** GitHub's limit is 48 KB a secret; stay well inside it. */
export const MAX_BYTES = 40 * 1024;
/** Names never copied to the runner: large, and no job on the runner uses them. */
export const EXCLUDED = [
  /^GOOGLE_PLAY_.*_SA_JSON$/,
  /^WKYS_DB_BACKUP_AGE_/,
  /^GOOGLE_APPROVALPREP_SERVICE_ACCOUNT_JSON$/,
  /^ORACLE_OCI_API_KEY$/,
];

/** Pure: which names go, which are left out, and the JSON to send — or `{ error }`. */
export function planGithubSync(secrets) {
  const names = Object.keys(secrets ?? {}).sort();
  if (names.length === 0) return { error: "the vault is empty; nothing to sync." };
  const kept = {};
  const left = [];
  for (const n of names) {
    if (EXCLUDED.some((re) => re.test(n))) left.push(n);
    else if (typeof secrets[n] === "string" && secrets[n].length > 0) kept[n] = secrets[n];
    else left.push(n);
  }
  const json = JSON.stringify(kept);
  const bytes = Buffer.byteLength(json, "utf8");
  if (bytes > MAX_BYTES) return { error: `WP_RUNNER_ENV would be ${bytes} bytes, over the ${MAX_BYTES}-byte cap; add the largest unused names to EXCLUDED.` };
  return { names: Object.keys(kept), left, json, bytes };
}

/**
 * Send the plan with this machine's own gh login (the vault's GitHub PAT cannot write environment
 * secrets). `token`, when given, is used instead — in env, never argv.
 */
export function sendGithubSync(plan, token, run = spawnSync) {
  const env = { ...process.env };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  if (token) env.GH_TOKEN = token;
  const r = run("gh", ["secret", "set", SECRET_NAME, "--env", ENVIRONMENT, "--repo", REPO], {
    input: plan.json,
    env,
    stdio: ["pipe", "ignore", "pipe"],
    encoding: "utf8",
  });
  if (r.status !== 0) return { error: `gh secret set failed (exit ${r.status}): ${String(r.stderr ?? "").slice(0, 300)}` };
  return { ok: true };
}

export function selfTest() {
  const checks = [
    ["an empty vault refuses", () => Boolean(planGithubSync({}).error)],
    ["big unused keys are left out, the rest kept", () => {
      const p = planGithubSync({ A: "1", GOOGLE_PLAY_WKYS_SA_JSON: "x", WKYS_DB_BACKUP_AGE_KEY: "y", ORACLE_OCI_API_KEY: "z", EMPTY: "" });
      return p.names.join() === "A" && p.left.join() === "EMPTY,GOOGLE_PLAY_WKYS_SA_JSON,ORACLE_OCI_API_KEY,WKYS_DB_BACKUP_AGE_KEY" && JSON.parse(p.json).A === "1";
    }],
    ["over the size cap refuses before sending", () => Boolean(planGithubSync({ BIG: "x".repeat(MAX_BYTES + 1) }).error)],
    ["the value goes on stdin, never argv, and the token in env", () => {
      let seen;
      const r = sendGithubSync({ json: '{"A":"secret-v"}' }, "tok", (cmd, args, opts) => { seen = { cmd, args, opts }; return { status: 0 }; });
      return r.ok && !seen.args.join(" ").includes("secret-v") && !seen.args.join(" ").includes("tok") && seen.opts.input.includes("secret-v") && seen.opts.env.GH_TOKEN === "tok";
    }],
    ["no token: the machine's own gh login, with no stray token in env", () => {
      let seen;
      const had = process.env.GH_TOKEN; process.env.GH_TOKEN = "stray";
      try { sendGithubSync({ json: "{}" }, "", (c, a, o) => { seen = o; return { status: 0 }; }); } finally { if (had === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = had; }
      return !("GH_TOKEN" in seen.env);
    }],
  ];
  let ok = true;
  for (const [name, fn] of checks) {
    const pass = fn();
    ok &&= pass;
    console.log(`${pass ? "PASS" : "FAIL"} ${name}`);
  }
  return ok;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()) && process.argv.includes("--self-test")) {
  process.exit(selfTest() ? 0 : 1);
}
