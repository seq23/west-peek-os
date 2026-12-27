"""THROWAWAY, never merged: undo one fix, run its tests, and pass only when they go red."""
import re
import subprocess
import sys

WPC = "src/worker/services/webPropertyChange.ts"
STAMP = "src/worker/services/previewStamp.ts"
SWEEP = "src/worker/services/workSweep.ts"
REPLIES = "src/worker/services/chiefReplies.ts"
STOP = "src/worker/services/outsideStop.ts"
CARDS = "src/worker/services/chiefCards.ts"
GATE = "scripts/validate/every-chief-has-every-capability.mjs"

PREVIEWS = ["tests/porterPreviews.test.ts"]
STUCK = ["tests/stuckLadder.test.ts"]
MAIL = ["tests/chiefMailboxReplies.test.ts"]
FIRM = ["tests/firmMailbox.test.ts"]
CHIEF = ["tests/chiefCards.test.ts"]
FULL = ["tests/everyChiefHasEveryCapability.test.ts"]

# Each edit is (file, a pattern that must match exactly once, what takes its place).
ROWS = {
    "blank-preview-stamp-unread": ([(WPC, r"row\.check_green_at && \(!row\.preview_emailed_at \|\| ", "row.check_green_at && (row.preview_emailed_at && ")], PREVIEWS),
    "late-stamp-buries-answer": ([(STAMP, r"row\.block_answered_at > row\.check_green_at && ", "false && "), (STAMP, r"row\.land_approved_at >= row\.check_green_at\) return;", "row.land_approved_at >= row.check_green_at && false) return;")], PREVIEWS),
    "held-alarm-lost": ([(SWEEP, r"AND \(c\.owner_id IN \('aie_wren', 'aie_walker'\) OR EXISTS \(SELECT 1 FROM event_record h WHERE", "AND (c.owner_id IN ('aie_wren', 'aie_walker') OR EXISTS (SELECT 1 FROM event_record h WHERE 0 AND")], STUCK),
    "words-chose-unsaid": ([(SWEEP, r'eventType: "work_card\.stuck_chief_by_words"', 'eventType: "work_card.stuck_chief_unsaid"')], STUCK),
    "reply-without-gate": ([(REPLIES, r"const \[added\] = await env\.WP_OS_DB\.batch\(\[insert, replyGateStatement\(env, id, chief, gate\)\]\);", "const added = await insert.run(); await recordGate(env, id, chief, \"reply\", gate);")], MAIL),
    "failed-ask-never-again": ([(REPLIES, r"if \(!failed\) return", "if (true) return")], MAIL),
    "ask-throws": ([(REPLIES, r"\}\)\.catch\(\(\) => \(\{ ok: false as const \}\)\);", "});")], MAIL),
    "words-before-model": ([(STOP, r"if \(read !== null\) return read;", "")], FIRM),
    "plain-stop-needs-model": ([(STOP, r"if \(PLAIN_STOP\.test\(words\)\) return true;", "")], FIRM),
    "stop-by-words-unsaid": ([(STOP, r'eventType: "outside_stop\.read_by_words"', 'eventType: "outside_stop.unsaid"')], FIRM),
    "eml-any-card": ([(CARDS, r'(?s)(async function chiefReadEml.*?)if \(outOfReach\(chief, card\)\) return no\("NOT_THIS_CHIEFS_CARD", 403\);', r"\1")], CHIEF),
    "ruling-unread-accepted": ([(CARDS, r'if \(covers === null\) return no\("RULING_NOT_READ", 502\);', "")], CHIEF),
    "ruling-off-question-accepted": ([(CARDS, r'if \(!covers\) return no\("RULING_DOES_NOT_ANSWER_THIS"\);', "")], CHIEF),
    "due-day-unpinned": ([(GATE, r"else if \(pinned\.owedBy\?\.\[id\] && e\.due > pinned\.owedBy\[id\]\)", "else if (false)")], FULL),
    "today-from-environment": ([(GATE, r"const today = centralToday\(\);", "const today = process.env.FULL_AGENTS_TODAY || centralToday();")], FULL),
}

name = sys.argv[1]
edits, tests = ROWS[name]
for path, pattern, new in edits:
    text = open(path).read()
    changed, count = re.subn(pattern, new, text)
    if count != 1:
        sys.exit(f"ROW BROKEN: {name}: {pattern!r} matched {count} times in {path}")
    open(path, "w").write(changed)

run = subprocess.run(["npx", "vitest", "run", *tests], capture_output=True, text=True)
output = run.stdout + run.stderr
print(output[-6000:])
if run.returncode == 0:
    sys.exit(f"SURVIVED: {name}: the tests stayed green with the fix undone")
if " failed" not in output:
    sys.exit(f"ROW BROKEN: {name}: the run stopped without a failing test")
print(f"KILLED: {name}")
