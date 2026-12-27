"""PR 888 mutation proof, one case a job: undo one fix, run its test file, the job is green only if a test failed."""
import os
import re
import subprocess
import sys

ROOT = os.getcwd()
LADDER = "tests/stuckLadder.test.ts"
SWEEP = "src/worker/services/workSweep.ts"
STEP = "src/worker/services/stuckLadder.ts"
TAIL = "src/worker/services/tailFinding.ts"
ALARM = "src/shared/work/stuckAlarm.ts"
GATE = "src/worker/services/gateAlarm.ts"

M = [
    ("hold until the ladder is done", SWEEP, 'if (simone.state === "wait" && !tooLong) return false;', "", LADDER),
    ("once per block claim", SWEEP, "  return claimEvent(env, `${prefix}${seen?.n ?? 0}`, {", "  return true || claimEvent(env, `${prefix}${seen?.n ?? 0}`, {", LADDER),
    ("lease read before claiming", SWEEP, "    if (!failed) return false;\n", "", LADDER),
    ("Wren's three hour window", SWEEP, "!hadHerTime && !cannotBeRung", "false && !cannotBeRung", LADDER),
    ("Wren not rung about herself", SWEEP, 'if (card.owner_id !== "aie_wren") {', "if (true) {", LADDER),
    ("block reason read again", SWEEP, "!isFaultOnOurSide(reason) && !deterministicFault", "!isFaultOnOurSide(card.block_reason ?? null) && !deterministicFault", LADDER),
    ("a stuck turn ends her step", SWEEP, "!(turn && (await turnStopped(env, turn)))", "true", LADDER),
    ("a rung sends nothing", SWEEP, "(await turnIsOnlyAStep(env, card.id).catch(() => false))) return;", "false) return;", LADDER),
    ("Simone deadline", STEP, 'if (now < Date.parse(handed.deadline)) return { state: "wait" };', 'return { state: "wait" };', LADDER),
    ("half made step is over after its deadline", STEP, 'now < Date.parse(claimed.deadline) ? { state: "wait" } : over(', 'true ? { state: "wait" } : over(', LADDER),
    ("shut door does not wait", STEP, "if (!handed.ok || !handed.ask_id) return over(", 'if (!handed.ok || !handed.ask_id) return { state: "wait" }; if (0) return over(', LADDER),
    ("only technical faults cross", STEP, "if (!fault && !wrongPlace && !isFaultOnOurSide(card.block_reason)) return null;", "", LADDER),
    ("tail door is the Mac only", TAIL, "if (ctx.identity?.email.toLowerCase() !== SUBSCRIPTION_CLAIMER_EMAIL)", "if (false)", LADDER),
    ("unknown fields refused", TAIL, "}).strict();", "});", LADDER),
    ("same id, other words refused", TAIL, "if (was.hash !== hash)", "if (false)", LADDER),
    ("two filings file once", TAIL, "return busy();\n\n  if (f.card_id", "{}\n\n  if (f.card_id", LADDER),
    ("report is quoted as data", TAIL, 'map((line) => `> ${line}`)', "map((line) => line)", LADDER),
    ("Wren off is said", TAIL, "const off = error instanceof WorkCardError && (error.status === 409 || error.status === 403);", "const off = false;", LADDER),
    ("TEST first on alarms", ALARM, 'const prefix = `${mark ? "TEST " : ""}', 'const prefix = `', LADDER),
    ("Friday by Central clock", STEP, 'const CENTRAL = "America/Chicago";', 'const CENTRAL = "UTC";', LADDER),
    ("no note for an empty week", STEP, "if (!n) return false;", "", LADDER),
    ("one note a week", STEP, "!seen || seen.sent || ", "!seen || ", LADDER),
    ("security alarm stays off the ladder", GATE, 'kind: "security"', 'kind: "finished_work"', "tests/gateAlarm.test.ts"),
]



n = int(sys.argv[1])
# Case 0 is the baseline: nothing is changed and both files must pass.
if n == 0:
    sys.exit(subprocess.run(["npx", "vitest", "run", LADDER, "tests/gateAlarm.test.ts"], cwd=ROOT, timeout=600).returncode)
# A second guard that alone would hide the mutation: broken together with the first one.
ALSO = {22: [(STEP, "    if (!won) return false;\n", "")]}
name, rel, old, new, test = M[n - 1]
for also_rel, also_old, also_new in ALSO.get(n, []):
    also_path = os.path.join(ROOT, also_rel)
    also_src = open(also_path, encoding="utf-8").read()
    if also_src.count(also_old) != 1:
        print(f"::error::case {n} second guard NOT APPLIED, matches: {also_src.count(also_old)}")
        sys.exit(2)
    open(also_path, "w", encoding="utf-8").write(also_src.replace(also_old, also_new))
path = os.path.join(ROOT, rel)
orig = open(path, encoding="utf-8").read()
if orig.count(old) != 1:
    print(f"::error::case {n} ({name}) NOT APPLIED, matches: {orig.count(old)}")
    sys.exit(2)
open(path, "w", encoding="utf-8").write(orig.replace(old, new))
out = subprocess.run(["npx", "vitest", "run", test, "--reporter=verbose"], cwd=ROOT, capture_output=True, text=True, timeout=600)
text = re.sub(r"\x1b\[[0-9;]*m", "", out.stdout + out.stderr)
red = [l.strip()[:220] for l in text.splitlines() if l.strip().startswith("\u00d7")]
tests = [l.strip() for l in text.splitlines() if l.strip().startswith(("Tests ", "Test Files"))]
print("\n".join(tests + red))
if out.returncode == 0 or not red:
    print("\n".join(text.splitlines()[-40:]))
    print(f"::error::case {n} ({name}) STILL GREEN or broke without a failing test")
    sys.exit(1)
print(f"::notice::case {n} ({name}) RED: {red[0]}")
