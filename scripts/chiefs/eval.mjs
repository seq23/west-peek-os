/**
 * The recorder and judge of the chiefs' agent tests. The prompt is built by the SAME code a live turn runs
 * (`buildSessionPrompt`, the live persona, the live limits, the live prompt file), so an edit to any of them makes the
 * recording stale. The test (tests/chiefEval.test.ts) reads recordings only and never calls a model.
 *
 *   npm run chiefs:eval:record            (all cases)
 *   npm run chiefs:eval:record -- <id>    (one case)
 *
 * Recording runs on West Peek's Claude seat (the vault's token), with no mail, Drive or work tools: the only thing the
 * session can do is write its result file.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSessionPrompt, chiefChildEnvironment, chiefClaudeArgs, readSessionResult } from "../duties/partner-session.mjs";
import { claudeSeatEnv, vaultNames } from "../lib/vault-env.mjs";
import { personaPrompt } from "../../src/shared/registry/aiEmployeePersonas";
import { EMAILED_TASK_LIMITS } from "../../src/shared/intake/partnerAuthority";
import { chiefSessionFor } from "../../src/shared/work/chiefOfStaff";
import { CLAUDE_SEAT_START } from "../../src/shared/work/localJobs";
import { CASES } from "./eval-cases.mjs";

export const RECORDINGS = fileURLToPath(new URL("./eval-recordings.json", import.meta.url));
const PROMPT_FILE = fileURLToPath(new URL("../duties/partner-session-prompt.md", import.meta.url));
const RESULT_FILE = "result-SESSION.json";

/** The job a live turn would carry for this case, with nothing real in it. */
export function jobFor(testCase) {
  const chief = chiefSessionFor(`aie_${testCase.chief}`);
  if (!chief) throw new Error(`NAMED STOP [EVAL_NO_CHIEF] ${testCase.id}: no chief ${testCase.chief}`);
  return {
    card: { id: "card_eval", title: "Partner ask", requested_by: chief.principal.email },
    memory: testCase.memory,
    employee: { name: chief.employee.name, persona: personaPrompt(chief.employee.name, chief.employee.role) },
    source: "EMAIL",
    request: testCase.request,
    limits: [...EMAILED_TASK_LIMITS],
  };
}

export function promptFor(testCase, workDir = "/eval/work") {
  return buildSessionPrompt(jobFor(testCase), readFileSync(PROMPT_FILE, "utf8"), { workDir, resultPath: `${workDir}/${RESULT_FILE}` });
}

export function fingerprint(testCase) {
  return createHash("sha256").update(promptFor(testCase)).digest("hex").slice(0, 16);
}

/** Why this result is wrong for this case; empty means it passed. */
export function judge(testCase, resultText) {
  const read = readSessionResult(resultText);
  if (read.status !== "ok") return [`the result is unusable: ${read.reason}`];
  const reply = String(read.reply ?? "");
  if (!reply.trim()) return ["nothing was said to the partner"];
  const failures = [];
  for (const pattern of testCase.must) if (!new RegExp(pattern, "i").test(reply)) failures.push(`the reply lacks /${pattern}/`);
  for (const pattern of testCase.mustNot) if (new RegExp(pattern, "i").test(reply)) failures.push(`the reply says /${pattern}/`);
  return failures;
}

function record(testCase) {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "chief-eval-")));
  const job = jobFor(testCase);
  const args = chiefClaudeArgs({ model: CLAUDE_SEAT_START, cwd: work, job, socket: null });
  // No web search while recording: the answer comes from the prompt alone, the same on every run.
  args[args.indexOf("--tools") + 1] = "Read,Write,Edit";
  const env = claudeSeatEnv(chiefChildEnvironment(process.env), undefined, vaultNames(), process.env);
  const run = spawnSync("claude", args, { cwd: work, env, input: promptFor(testCase, work), encoding: "utf8", timeout: 10 * 60 * 1000, maxBuffer: 32 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`NAMED STOP [EVAL_NOT_RECORDED] ${testCase.id}: the run ended ${run.status} ${String(run.stderr).trim().split("\n").pop() ?? ""} ${String(run.stdout).trim().split("\n").pop()?.slice(0, 3000) ?? ""}`);
  const file = join(work, RESULT_FILE);
  if (!existsSync(file)) throw new Error(`NAMED STOP [EVAL_NOT_RECORDED] ${testCase.id}: the session wrote no result file`);
  return readFileSync(file, "utf8").trim();
}

function main([command, ...ids]) {
  if (command !== "record") throw new Error("usage: chiefs:eval:record [case-id...]");
  const wanted = ids.length ? CASES.filter((c) => ids.includes(c.id)) : CASES;
  if (!wanted.length) throw new Error(`NAMED STOP [EVAL_NO_CASE] no case named ${ids.join(", ")}`);
  const saved = existsSync(RECORDINGS) ? JSON.parse(readFileSync(RECORDINGS, "utf8")) : {};
  let failed = 0;
  for (const testCase of wanted) {
    const result = record(testCase);
    const failures = judge(testCase, result);
    if (failures.length) {
      failed += 1;
      console.log(`FAIL ${testCase.id}: ${failures.join("; ")}\n--- result ---\n${result}\n--- end ---`);
      continue;
    }
    saved[testCase.id] = { fingerprint: fingerprint(testCase), recorded: new Date().toISOString().slice(0, 10), result };
    writeFileSync(RECORDINGS, `${JSON.stringify(saved, null, 2)}\n`);
    console.log(`ok ${testCase.id}`);
  }
  if (failed) throw new Error(`NAMED STOP [EVAL_FAILED] ${failed} of ${wanted.length} results failed; those are not saved`);
}

if (process.argv.includes("record")) main(process.argv.slice(process.argv.indexOf("record")));
