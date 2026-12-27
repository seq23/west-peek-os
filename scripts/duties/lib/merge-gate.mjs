#!/usr/bin/env node
/**
 * THE YES IS ASKED FOR AGAIN IN THE SECOND BEFORE THE MERGE (13 Dec 2026, either partner approves).
 *
 * `~/bin/land` works for minutes before it merges (checks, the line at main, the migrations), and a partner's stop can
 * arrive in any of them. `land` is shared by every repo and knows nothing of a card, so the landing runs with this
 * folder's `gh` in front of the real one: every command passes straight through, and `gh pr merge` first asks West Peek
 * OS whether the yes still stands. Anything but a plain YES refuses the merge: a stop, a closed card, an answer that
 * cannot be read, no answer at all. WAIT (a partner's words are on the card, unread) is asked again for eight minutes.
 *
 *   node merge-gate.mjs   the question itself, run by the `gh` front; exit 0 = merge, 1 = do not
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Longer than the sweep's hold on a card the Mac has (HELD_MINUTES, 6), so a partner's words are read inside it. */
const WAIT_MS = 8 * 60_000;
const ASK_EVERY_MS = 10_000;

/**
 * Ask once. `{ may, why, taken }`: `taken` is true only when the OS itself said the yes no longer stands, which is a
 * different fact from "could not ask", and the report says which.
 */
export async function askMayMerge({ baseUrl, runId, deviceId, headers, fetchImpl = fetch }) {
  if (!baseUrl || !runId || !deviceId || !headers) return { may: false, taken: false, why: "this landing does not say which job it is, so the yes could not be checked" };
  let res, body;
  try {
    res = await fetchImpl(`${baseUrl}/api/subscription-seats/progress`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ run_id: runId, device_id: deviceId, note: "asking whether the yes still stands before the merge", before_merge: true }),
      signal: AbortSignal.timeout(30_000),
    });
    body = await res.json();
  } catch (err) {
    return { may: false, taken: false, why: `West Peek OS did not answer whether the yes still stands (${err instanceof Error ? err.message : String(err)})` };
  }
  if (res.status === 409) return { may: false, taken: true, why: String(body?.detail ?? "this run is no longer the card's") };
  if (res.status !== 200) return { may: false, taken: false, why: `West Peek OS answered ${res.status} when asked whether the yes still stands` };
  if (body?.may_merge === "YES") return { may: true, taken: false, why: String(body.why ?? "") };
  if (body?.may_merge === "WAIT") return { may: false, taken: false, wait: true, why: String(body.why ?? "a partner's words are unread") };
  if (body?.may_merge === "NO") return { may: false, taken: true, why: String(body.why ?? "the yes no longer stands") };
  return { may: false, taken: false, why: "West Peek OS did not say whether the yes still stands" };
}

/** Ask until it is a yes or a no; unread words are waited for, never past. */
export async function settleMayMerge(ask, { waitMs = WAIT_MS, everyMs = ASK_EVERY_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const until = now() + waitMs;
  for (;;) {
    const a = await ask();
    if (a.may || !a.wait) return a;
    if (now() + everyMs > until) return { may: false, taken: false, why: `${a.why}, and it was still unread after ${Math.round(waitMs / 60_000)} minutes` };
    await sleep(everyMs);
  }
}

/** What the landing hands this script through the environment. */
export const gateEnv = (ctx, answerFile) => ({ WP_OS_MERGE_RUN: ctx.run_id ?? "", WP_OS_MERGE_DEVICE: ctx.device_id ?? "", WP_OS_MERGE_BASE: ctx.base_url ?? "", WP_OS_MERGE_ANSWER: answerFile });

const fromEnv = (env) => ({
  baseUrl: env.WP_OS_MERGE_BASE,
  runId: env.WP_OS_MERGE_RUN,
  deviceId: env.WP_OS_MERGE_DEVICE,
  headers: env.WP_OS_MAC_ACCESS_CLIENT_ID && env.WP_OS_MAC_ACCESS_CLIENT_SECRET ? { "CF-Access-Client-Id": env.WP_OS_MAC_ACCESS_CLIENT_ID, "CF-Access-Client-Secret": env.WP_OS_MAC_ACCESS_CLIENT_SECRET } : null,
});

/** The question as the landing asks it itself, before it spends anything. */
export const askNow = (env, land) => settleMayMerge(() => askMayMerge(fromEnv({ ...env, ...gateEnv(land ?? {}, "") })));

/**
 * The environment `land` runs in: a folder with one `gh` in it, first on the PATH. The front takes itself off the PATH
 * before it hands on, so the real `gh` (itself a wrapper on this Mac) is found as it always was.
 */
export function landEnv(env, jobDir, ctx, { node = process.execPath, script = fileURLToPath(import.meta.url) } = {}) {
  const dir = path.join(jobDir, "merge-gate");
  const answerFile = path.join(dir, "answer.json");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const sq = (x) => `'${String(x).replace(/'/g, `'\\''`)}'`;
  writeFileSync(
    path.join(dir, "gh"),
    `#!/bin/bash\n# The yes is asked for again right before a merge (scripts/duties/lib/merge-gate.mjs). Everything else passes through.\nexport PATH="\${PATH#${sq(dir)}:}"\nif [ "$1" = pr ] && [ "$2" = merge ]; then\n  ${sq(node)} ${sq(script)} >&2 || exit 1\nfi\nexec gh "$@"\n`,
  );
  chmodSync(path.join(dir, "gh"), 0o755);
  return { env: { ...env, ...gateEnv(ctx, answerFile), PATH: `${dir}:${env.PATH ?? ""}` }, answer: () => readAnswer(answerFile) };
}

/** What the gate answered during this landing, or null when `land` never got as far as the merge. */
function readAnswer(file) {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  } catch {
    return null;
  }
}

/** What may be said about the merge after a refusal, from the PR as GitHub showed it. */
export const mergeFact = (pr) => (pr?.state === "OPEN" || pr?.state === "CLOSED" ? "nothing was merged" : "whether it merged is not known (GitHub could not be read)");

/**
 * LAND ONE PR. The yes is asked for before anything is spent and again at the merge. Already merged (an earlier try)
 * means nothing to ask: `land` finishes main and the deploy. "Nothing was merged" is said only when GitHub shows the PR
 * open or closed: an unreadable state is not a no.
 */
export async function landWithTheYes({ run, state, ask, gate, stopLine = "NAMED STOP [YES_TAKEN_BACK]" }) {
  const before = await state();
  if (before?.state !== "MERGED") {
    const a = await ask();
    if (!a.may) return { ok: false, reason: `${a.taken ? stopLine : "NAMED STOP [YES_NOT_CONFIRMED]"} ${mergeFact(before)}: ${a.why}` };
  }
  const out = await run();
  // A merge cannot be undone: one seen before `land` ran stands, even when GitHub cannot be read afterwards.
  const after = before?.state === "MERGED" && before.sha ? before : await state();
  const said = gate();
  if (out.ok && after?.state === "MERGED" && after.sha) return { ok: true, output: out.output, merge_sha: after.sha };
  // A MERGE IS NEVER REPORTED AS A FAILED LANDING (note 7037693b). `land` still runs on a merged PR, because it deploys
  // where the repo needs it; when it stops after the merge, the live check decides and is told what land did not finish.
  if (after?.state === "MERGED" && after.sha) {
    return { ok: true, merge_sha: after.sha, output: `${out.output ?? ""}\nTHE PR IS MERGED, BUT ~/bin/land DID NOT FINISH: ${out.tail ?? "no reason printed"}\nThe change may not be deployed. Report ok only if the live pages show it; otherwise say what is missing.` };
  }
  const refused = said && said.may === false && after?.state !== "MERGED";
  const why = refused ? `${said.taken ? stopLine : "NAMED STOP [YES_NOT_CONFIRMED]"} ${mergeFact(after)}: ${said.why}` : out.ok ? `after land, GitHub says the PR is ${after?.state ?? "unreadable"} with no merge commit` : `~/bin/land stopped: ${out.tail}`;
  return { ok: false, reason: why };
}

/**
 * A LANDING THAT DID NOT END WELL SAYS WHAT GITHUB SHOWS, for every PR of the job (13 Dec 2026). A failed landing may
 * still have merged, and a partner who said stop is told by this and nothing else. `states` is one entry per PR,
 * `{ repo, state, sha }`; one that could not be read leaves the report without an answer, which is never a no.
 */
export function withMergedFacts(report, states, several) {
  const live = states.filter((s) => s.state === "MERGED" && s.sha);
  const none = states.length > 0 && states.every((s) => s.state === "OPEN" || s.state === "CLOSED");
  if (several) return { ...report, ...(live.length ? { parts: live.map((s) => ({ ...(report.parts ?? []).find((p) => p.repo === s.repo), repo: s.repo, merge_sha: s.sha })) } : {}), ...(none ? { merged: "NO" } : {}) };
  return { ...report, ...(live.length ? { merged: "YES", merge_sha: live[0].sha } : {}), ...(none ? { merged: "NO" } : {}) };
}

async function main() {
  const a = await settleMayMerge(() => askMayMerge(fromEnv(process.env)));
  if (process.env.WP_OS_MERGE_ANSWER) writeFileSync(process.env.WP_OS_MERGE_ANSWER, JSON.stringify(a));
  console.log(a.may ? `the yes still stands: ${a.why}` : `NOT MERGED. ${a.why}`);
  return a.may ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main());
}
