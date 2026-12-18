/**
 * Copy the vault to the GitHub jobs runner as ONE secret, WP_RUNNER_ENV (a JSON map), in the
 * `local-jobs` environment of this repo. The runner's shim (scripts/claimer/runner-env.mjs) turns it
 * back into the environment `vault.mjs run` would give the claimer on the Mac.
 *
 * Security invariants:
 * - Values go ONLY to `gh secret set` on stdin, never argv, never logged, never echoed.
 * - The environment `local-jobs` is limited to main by its deployment rule, so a PR branch never sees it.
 * - Fail closed: an empty vault, a map over the size cap aborts before anything is sent; a failed gh call is a named stop.
 * - Only the names in scripts/claimer/runner-allowlist.json are sent (the github-lane jobs' own reads); every
 *   other vault name stays on the Mac.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const SECRET_NAME = "WP_RUNNER_ENV";
export const ENVIRONMENT = "local-jobs";
export const REPO = "seq23/west-peek-os";
/** GitHub's limit is 48 KB a secret; stay well inside it. */
export const MAX_BYTES = 40 * 1024;
/**
 * ALLOWLIST, NOT DENYLIST (hostile review 18 Dec 2026, finding 1). The old four-pattern denylist copied
 * ~368 vault names into one secret on a public repo. Only the names in scripts/claimer/runner-allowlist.json
 * go now, each with its reason. A REQUIRED name that is missing or empty is a named stop and nothing is sent.
 */
const ALLOWLIST_FILE = new URL("../claimer/runner-allowlist.json", import.meta.url);
export function loadAllowlist(file = ALLOWLIST_FILE) {
  const list = JSON.parse(readFileSync(file, "utf8"));
  return { required: list.required.map((e) => e.name), optional: list.optional.map((e) => e.name) };
}

/** Pure: which names go, which are left out, and the JSON to send — or `{ error }`. */
export function planGithubSync(secrets, allow = loadAllowlist()) {
  const names = Object.keys(secrets ?? {}).sort();
  if (names.length === 0) return { error: "the vault is empty; nothing to sync." };
  const has = (n) => typeof secrets[n] === "string" && secrets[n].length > 0;
  const missing = allow.required.filter((n) => !has(n));
  if (missing.length) return { error: `RUNNER_NAMES_MISSING: the runner needs ${missing.join(", ")} and the vault has no value for it; nothing was sent.` };
  const allowed = new Set([...allow.required, ...allow.optional]);
  const kept = {};
  const left = [];
  for (const n of names) {
    if (allowed.has(n) && has(n)) kept[n] = secrets[n];
    else left.push(n);
  }
  const json = JSON.stringify(kept);
  const bytes = Buffer.byteLength(json, "utf8");
  if (bytes > MAX_BYTES) return { error: `WP_RUNNER_ENV would be ${bytes} bytes, over the ${MAX_BYTES}-byte cap.` };
  return { names: Object.keys(kept), left: left.length, json, bytes };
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
    ["only allowlisted names are kept, the rest left out", () => {
      const allow = { required: ["A"], optional: ["B"] };
      const p = planGithubSync({ A: "1", B: "2", C: "3", EMPTY: "" }, allow);
      return p.names.join() === "A,B" && p.left === 2 && !p.json.includes('"C"');
    }],
    ["a missing required name is a named stop and nothing is planned", () => {
      const p = planGithubSync({ B: "2", C: "3" }, { required: ["A"], optional: ["B"] });
      return String(p.error).startsWith("RUNNER_NAMES_MISSING") && !p.json;
    }],
    ["over the size cap refuses before sending", () => Boolean(planGithubSync({ A: "x".repeat(MAX_BYTES + 1) }, { required: ["A"], optional: [] }).error)],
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
