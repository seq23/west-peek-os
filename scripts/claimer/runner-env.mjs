#!/usr/bin/env node
/**
 * GitHub runner start-up: turn the one JSON secret WP_RUNNER_ENV (written by `npm run vault:sync:github`)
 * into the environment `vault.mjs run --` gives the claimer on the Mac — every secret plus
 * WP_OS_VAULT_INJECTED (names only), so model children are stripped of them exactly as on the Mac —
 * then run the claimer once. Values are never printed.
 *
 *   node scripts/claimer/runner-env.mjs [claimer args...]   (default: --once)
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { vaultRunEnv } from "../lib/vault-env.mjs";

/** Pure: the child environment, or `{ error }` when the secret is missing or not a JSON map of strings. */
export function runnerEnv(base) {
  const raw = base?.WP_RUNNER_ENV;
  if (!raw) return { error: "RUNNER_ENV_MISSING: WP_RUNNER_ENV is not set (npm run vault:sync:github on the Mac)." };
  let map;
  try { map = JSON.parse(raw); } catch { return { error: "RUNNER_ENV_INVALID: WP_RUNNER_ENV is not JSON." }; }
  if (!map || typeof map !== "object" || Array.isArray(map)) return { error: "RUNNER_ENV_INVALID: WP_RUNNER_ENV is not a JSON map." };
  const injected = {};
  for (const [k, v] of Object.entries(map)) if (typeof v === "string") injected[k] = v;
  const { WP_RUNNER_ENV: _drop, ...rest } = base;
  const env = vaultRunEnv(rest, injected);
  // gh and git push on the runner: the Mac uses its keyring login; here the same account's token.
  if (!env.GH_TOKEN && injected.GITHUB_SEQ23_PAT) env.GH_TOKEN = injected.GITHUB_SEQ23_PAT;
  return { env, count: Object.keys(injected).length, values: Object.values(injected) };
}

if (process.argv.includes("--self-test")) {
  const checks = [
    ["missing secret is a named stop", () => runnerEnv({}).error?.startsWith("RUNNER_ENV_MISSING")],
    ["bad JSON is a named stop", () => runnerEnv({ WP_RUNNER_ENV: "{" }).error?.startsWith("RUNNER_ENV_INVALID")],
    ["secrets land in env with their names recorded, the bundle itself dropped", () => {
      const r = runnerEnv({ PATH: "/bin", WP_RUNNER_ENV: '{"B":"2","A":"1"}' });
      return r.env.A === "1" && r.env.B === "2" && r.env.WP_OS_VAULT_INJECTED === "A,B" && !("WP_RUNNER_ENV" in r.env) && r.env.PATH === "/bin";
    }],
  ];
  let ok = true;
  for (const [n, f] of checks) { const p = Boolean(f()); ok &&= p; console.log(`${p ? "PASS" : "FAIL"} ${n}`); }
  process.exit(ok ? 0 : 1);
}

if (import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const r = runnerEnv(process.env);
  if (r.error) { console.error(r.error); process.exit(2); }
  // Each value masked in the Actions log, not only the whole bundle (a workflow command, never shown).
  if (process.env.GITHUB_ACTIONS === "true") for (const v of r.values) for (const line of v.split("\n")) if (line.trim().length >= 6) process.stdout.write(`::add-mask::${line.trim()}\n`);
  console.log(`runner-env: ${r.count} vault names loaded (values never shown).`);
  const args = process.argv.slice(2);
  const claimer = fileURLToPath(new URL("./local-job-claimer.mjs", import.meta.url));
  const c = spawnSync(process.execPath, [claimer, ...(args.length ? args : ["--once"])], { env: r.env, stdio: "inherit" });
  process.exit(c.status ?? 1);
}
