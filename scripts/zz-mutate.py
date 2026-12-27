"""THROWAWAY, never merged: undo one fix, run its tests, and pass only when they go red."""
import subprocess
import sys

WPC = "src/worker/services/webPropertyChange.ts"
LAND = "scripts/chiefs/land.mjs"
DUTY = "scripts/duties/web-property-change.mjs"
SWEEP = "src/worker/services/workSweep.ts"
WORDS = "src/worker/services/landWords.ts"
TOOLS = "src/worker/services/chiefTools.ts"
NOTICE = "src/shared/work/porterNotices.ts"

MERGED = ["tests/landAlreadyMerged.test.ts"]
GATE = ["tests/chiefLand.test.ts"]
STUCK = ["tests/stuckLadder.test.ts"]

ROWS = {
    "revert-worker-landing": ([("REVERT", WPC)], MERGED),
    "finish-without-live-proof": ([(WPC, "if (!report.live_proof?.trim()) return { finished: false", "if (false) return { finished: false")], MERGED),
    "reopen-every-tick": ([(WPC, "IN ('web_property_change.merged_reopened', ", "IN ('web_property_change.never', ")], MERGED),
    "unread-notice-says-live": ([(NOTICE, "const unread = input.proven === false || Boolean(input.merged?.length);", "const unread = false;")], ["tests/porterNotices.test.ts"]),
    "thin-reading-accepted": ([(DUTY, "if (readWords(na ? na[1] : line) < 4)", "if (false)"), (DUTY, 'if (na && who !== "lawyer")', "if (false)")], MERGED),
    "land-runs-without-a-reading": ([(DUTY, "  if (!reading.ok) {\n", "  if (false) {\n")], MERGED),
    "unjudged-class-lands": ([(LAND, 'if (held === null) return refused("LAND_CLASS_UNJUDGED"', 'if (held === null) held = [];\n    if (held === null) return refused("LAND_CLASS_UNJUDGED"')], GATE),
    "review-label-ignored": ([(LAND, "if (labelled) return gate(labelled);", "")], GATE),
    "judged-class-ignored": ([(LAND, "if (classed) return gate(classed);", "")], GATE),
    "words-tied-to-anything": ([(WORDS, 'if (yes === null) return { ok: false, code: "LAND_WORDS_NOT_READ", status: 409 };\n  return yes ? { ok: true }', "return true ? { ok: true }")], GATE),
    "tie-answer-ignored": ([(TOOLS, "if (!tie.ok) return refused(tie.code, tie.status);", "")], GATE),
    "chief-stop-not-laddered": ([(SWEEP, "await ladderChiefsOwnStops(env, now).catch(", "await Promise.resolve().catch(")], STUCK),
    "chief-stop-no-age-limit": ([(SWEEP, "AND c.owner_id IN ('aie_wren', 'aie_walker') AND c.blocked_at > ?1", "AND c.owner_id IN ('aie_wren', 'aie_walker') AND ?1 IS NOT NULL")], STUCK),
    "chief-stop-rung-every-tick": ([(SWEEP, "((e.event_type IN ('work_card.stuck_developer_held', 'work_card.stuck_developer_emailed') AND e.created_at >= c.blocked_at)", "((e.event_type = 'never' AND e.created_at >= c.blocked_at)")], STUCK),
}

name = sys.argv[1]
edits, tests = ROWS[name]
for edit in edits:
    if edit[0] == "REVERT":
        subprocess.run(["git", "checkout", "origin/main", "--", edit[1]], check=True)
        continue
    path, old, new = edit
    text = open(path).read()
    if old not in text:
        sys.exit(f"ROW BROKEN: {name}: the line to undo is not in {path}: {old!r}")
    open(path, "w").write(text.replace(old, new))

run = subprocess.run(["npx", "vitest", "run", *tests], capture_output=True, text=True)
tail = (run.stdout + run.stderr)[-6000:]
print(tail)
if run.returncode == 0:
    sys.exit(f"SURVIVED: {name}: the tests stayed green with the fix undone")
if " failed" not in run.stdout + run.stderr:
    sys.exit(f"ROW BROKEN: {name}: the run stopped without a failing test")
print(f"KILLED: {name}")
