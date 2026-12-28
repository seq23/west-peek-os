/**
 * BY HAND ONLY. `npm run agents:eval` prints what a run would use and stops; `npm run agents:eval -- --run` runs the
 * model cases on West Peek's plan seat (never the API). Nothing schedules it. Docs: docs/AI_GOVERNANCE.md.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chiefChildEnvironment, judgeClaudeArgs } from "../../duties/partner-session.mjs";
import { claudeSeatEnv } from "../../lib/vault-env.mjs";
import modelOrder from "../../../src/shared/ai/modelOrder.json";
import { CHIEFS, MODEL_CASES } from "./cases.mjs";
import { judgePrompt, readStream, runEval, sessionPrompt } from "./eval.mjs";

const args = process.argv.slice(2);
const only = args.includes("--only") ? String(args[args.indexOf("--only") + 1] ?? "").split(",").filter(Boolean) : [];
const promptText = readFileSync(fileURLToPath(new URL("../../duties/partner-session-prompt.md", import.meta.url)), "utf8");
const model = modelOrder.seat_invocation.claude_code.model;

const unmatched = only.filter((id) => !MODEL_CASES.some((c) => c.id === id));
if (unmatched.length) {
  console.error(`NAMED STOP [UNKNOWN_CASE]: ${unmatched.join(", ")}. Cases: ${MODEL_CASES.map((c) => c.id).join(", ")}`);
  process.exit(1);
}

if (!args.includes("--run")) {
  const selected = only.length ? MODEL_CASES.filter((c) => only.includes(c.id)) : MODEL_CASES;
  let chars = 0;
  for (const c of selected) {
    chars += judgePrompt(c.rubric, c.knownBad).length;
    for (const chief of CHIEFS) chars += sessionPrompt(chief, c, promptText).length + judgePrompt(c.rubric, c.knownBad).length;
  }
  console.error(
    `NAMED STOP [EVAL_OFF]: nothing ran. One run is ${selected.length * (CHIEFS.length * 2 + 1)} model calls on the plan seat (${model}): ` +
      `${selected.length} judge checks, ${selected.length * CHIEFS.length} chief reports, up to ${selected.length * CHIEFS.length} grades. ` +
      `About ${Math.round(chars / 4000)}K input tokens of our prompts (estimate, before the CLI's own). Add --run to spend it.`,
  );
  process.exit(2);
}

const env = claudeSeatEnv(chiefChildEnvironment(process.env), undefined, undefined, process.env);
const cwd = mkdtempSync(path.join(tmpdir(), "agent-eval-"));
const claudeArgs = judgeClaudeArgs(model).flatMap((a) => (a === "json" ? ["stream-json", "--verbose"] : [a]));
const ask = async (prompt) => {
  const child = spawnSync("claude", claudeArgs, { cwd, env, input: prompt, encoding: "utf8", timeout: 5 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 });
  if (child.error) return { ok: false, detail: child.error.message };
  return readStream(child.stdout);
};

const result = await runEval({ ask, promptText, only });
for (const f of result.failed) console.log(`FAIL ${f.name}: ${f.why}`);
for (const u of result.unknown) console.log(`UNKNOWN ${u.name}: ${u.why}`);
if (result.stop) console.log(`NAMED STOP [${result.stop}]`);
console.log(
  `${result.ran} cases ran, ${result.passed} passed, ${result.failed.length} failed, ${result.unknown.length} unknown. ` +
    `${result.calls} model calls, ${result.usage.input} input and ${result.usage.output} output tokens.`,
);
process.exit(result.ok ? 0 : 1);
