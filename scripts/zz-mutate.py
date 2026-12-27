"""Throwaway mutation matrix. Each row undoes one fix; a test must go red. Never merged."""
import pathlib
import subprocess
import sys

BASE = "93071f58"
TESTS = [t for t in subprocess.run(["git", "diff", "--name-only", BASE, "HEAD", "--", "tests"], capture_output=True, text=True, check=True).stdout.split() if t.endswith(".test.ts")]
ONE = {
    "hand-cancel": ("src/worker/services/learningClub.ts", "e.dropped_reason = ?2", "?2 IS NOT NULL", "tests/tlcDropHandOver.test.ts"),
    "no-decision": ("src/worker/services/partnerUnderstood.ts", "understood.brief.decision && !understood.brief.decision.landNow", "!understood.brief.decision?.landNow", "tests/oneChiefRead.test.ts"),
    "backstop-record": ("src/worker/services/workSweep.ts", "work_sweep.quiet_backstop_failed", "work_sweep.other", "tests/stuckLadder.test.ts"),
}
row = sys.argv[1]
if row.startswith("revert:"):
    path = row.split(":", 1)[1]
    old = subprocess.run(["git", "show", BASE + ":" + path], capture_output=True, check=True).stdout
    pathlib.Path(path).write_bytes(old)
    tests = TESTS
else:
    path, a, b, test = ONE[row]
    f = pathlib.Path(path)
    s = f.read_text()
    assert s.count(a) == 1, (path, a)
    f.write_text(s.replace(a, b))
    tests = [test]
run = subprocess.run(["npx", "vitest", "run", "--no-file-parallelism", *tests], capture_output=True, text=True)
import re
out = re.sub(r"\x1b\[[0-9;]*m", "", run.stdout + run.stderr)
failed = sorted({l.strip()[:200] for l in out.splitlines() if (l.strip().startswith("FAIL ") or l.strip().startswith("× "))})
print("\n".join(failed[:8]))
print("RED" if run.returncode else "STILL GREEN", row, len(failed))
sys.exit(0 if run.returncode and failed else 1)
