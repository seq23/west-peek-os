"""Throwaway mutation matrix for PR 890. Each row undoes one fix; its test must go red. Never merged."""
import pathlib
import re
import subprocess
import sys

VITEST = ["npx", "vitest", "run", "--no-file-parallelism"]
READ_PAGE = ["node", "scripts/lib/read-page.mjs", "--self-test"]
DUTY = "scripts/duties/web-property-change.mjs"
CHANGE = "src/worker/services/webPropertyChange.ts"
DIRECTION = "src/worker/services/developerDirection.ts"
UNDERSTOOD = "src/worker/services/partnerUnderstood.ts"

# name: (file, old, new, command)
ROWS = {
    "handback-kept-reply": (DIRECTION, "covered.length) + keptOwed;", "covered.length);", VITEST + ["tests/developerTakeover.test.ts"]),
    "done-card-follow-up": (DIRECTION, 'card.state === "DONE" && card.kind === WEB_PROPERTY_CHANGE_KIND', "false", VITEST + ["tests/webPropertyChange.test.ts"]),
    "first-run-429-wait": (DUTY, "if (!lines.slice(-3).some(capped)) return null;", "return null;", VITEST + ["tests/finishedBar.test.ts"]),
    "land-merged-but-land-failed": ("scripts/duties/lib/merge-gate.mjs", 'if (after?.state === "MERGED" && after.sha) {', "if (false) {", VITEST + ["tests/mergeGate.test.ts"]),
    "placeholder-other-repo": ("src/shared/work/everyAsk.ts", "placeholdersInOtherRepos(input.placeholders, input.otherRepos ?? [])", "placeholdersInOtherRepos([], [])", VITEST + ["tests/webPropertyChangeRules.test.ts"]),
    "page-reader-redirected-frame": ("scripts/lib/read-page.mjs", "page.frames().filter((f) => readable(f.url()))", "page.frames()", READ_PAGE),
    "page-reader-get-only": ("scripts/lib/read-page.mjs", 'request.method() === "GET" &&', "", READ_PAGE),
    "replies-only-we-keep": ("src/shared/work/approvalReply.ts", 'return promises && readApprovalReply(phrase).kind === "ANSWERS";', "return false;", VITEST + ["tests/previewAnswersHisQuestions.test.ts"]),
    "question-where-it-stands": (CHANGE, "routed.asksWhereItStands === true", "false", VITEST + ["tests/webPropertyChangeReplies.test.ts"]),
    "heading-kept": (UNDERSTOOD, ".flatMap((s) => underHeading(s, words))", "", VITEST + ["tests/partnerUnderstood.test.ts"]),
    "list-never-cut": (UNDERSTOOD, "return { decision, asks, next:", "return { decision, asks: asks.slice(0, 12), next:", VITEST + ["tests/partnerUnderstood.test.ts"]),
    "chief-landing-yes": (CHANGE, "if (!yes || !approvingPartner(yes.partner)) return false;", "return false;", VITEST + ["tests/landAlreadyMerged.test.ts"]),
    "close-needs-a-yes": (CHANGE, 'if (!recordCanTakeMerge(row)) return { ok: false, detail: "this job previews', 'if (false) return { ok: false, detail: "this job previews', VITEST + ["tests/landAlreadyMerged.test.ts"]),
    "flag-read-false": ("src/worker/services/questionRouting.ts", "...(read ? { asksWhereItStands: read.asks_where_it_stands } : {}),", "...(read?.asks_where_it_stands ? { asksWhereItStands: true } : {}),", VITEST + ["tests/intakeActionability.test.ts"]),
    "open-question-no-build": (CHANGE, "const noBuild = open && !changesRide && !(await buildStillComing(env, row));", "const noBuild = false;", VITEST + ["tests/webPropertyChangeReplies.test.ts"]),
    "open-question-changes-ride": (CHANGE, "open && !changesRide && ", "open && ", VITEST + ["tests/webPropertyChangeReplies.test.ts"]),
    "open-question-fallback": (CHANGE, "(!open || (noBuild && !handed))", "!open", VITEST + ["tests/webPropertyChangeReplies.test.ts"]),
    "open-question-once": (CHANGE, "if (had) return true;", "if (false) return true;", VITEST + ["tests/webPropertyChangeReplies.test.ts"]),
}

name = sys.argv[1]
path, old, new, command = ROWS[name]
file = pathlib.Path(path)
text = file.read_text()
if text.count(old) != 1:
    sys.exit(f"MUTATION NOT APPLIED [{name}]: the line is there {text.count(old)} times")
file.write_text(text.replace(old, new, 1))
ran = subprocess.run(command, capture_output=True, text=True)
out = re.sub(r"\x1b\[[0-9;]*m", "", ran.stdout + ran.stderr)
print(out[-6000:])
red = ran.returncode != 0 and ("SELF-TEST FAILED" in out or re.search(r"Tests\s+\d+ failed", out) is not None)
for line in re.findall(r"^\s*(?:FAIL|×)\s.*$", out, re.M)[:4]:
    print(f"RED-BY {name}: {line.strip()[:220]}")
print(f"MUTATION {name}: {'RED (the test catches it)' if red else 'STAYED GREEN OR DID NOT RUN'}")
sys.exit(0 if red else 1)
