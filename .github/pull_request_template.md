<!-- West Peek OS copy of seq-bin pr-body-template.md as of seq-bin commit 431add6, copied by hand (the methods sync pins an older seq-bin commit, so it cannot carry this file yet). Change it in seq-bin first, then copy it here word for word. -->
<!-- pr-body-template.md (seq-bin). Every line `land` can ask of a PR description, in the one form it accepts. Copy this into the PR body, fill each placeholder, and delete what a "delete if" note allows. A line still holding its placeholder counts as missing. `land --check PR` lists everything still missing in ONE run. -->

## What changed
<one or two plain sentences: what this does for the person who uses it>

<!-- land:REVIEW_CLASS_UNDECLARED — keep ONE of the two lines. Delete both only if the diff touches no payments, data, store or email path and the repo holds no data store: land then reads the paths itself. A class waits on a fresh reviewer's PASS; none lands on green CI. -->
Review class: none — <why this is in no review class, 3+ words>
Review class: <money | private-data | delete | store | launch | outreach> — <why>

<!-- five-lines (16 Dec 2026) — never delete. The merge check every repo runs (seq-bin five-lines.yml, `pov-gates.mjs pr-lines`) reads these three lines, the Review class line above and a quoted row under "## Asked for → done". The same lines as the brief: EXPERT POV names a role and its field, 4+ words; CUSTOMER POV a real person in a real moment, or none — <why, 4+ words>; ENTAILS 2+ parts split by ; -->
EXPERT POV: <the veteran this work is judged by, a role and its field, 4+ words>
CUSTOMER POV: <a real person in a real moment, 4+ words> (or: CUSTOMER POV: none — <why no customer sees this, 4+ words>)
ENTAILS: <every part the ask really includes, as that expert sees it; 2+ parts split by ;>

<!-- land:FORMS_UNDECLARED — keep ONE of the two lines. Delete both if the diff touches no form page and no form server path. -->
Forms: none — <why no form page or server path is touched, 3+ words>
Forms: <which form(s)> — preview: <the marked TEST submission you made on the preview and what received it>

<!-- land:OUTCOME_UNDECLARED,OUTCOME_CHECK_NOT_READ_ONLY,OUTCOME_CHECK_NOT_THIS_REPO — keep ONE of the two lines; never delete both. none is accepted in exactly two forms (5 Dec 2026): `Outcome: none — docs-only` or `Outcome: none — test-only` (`tests-only`, `docs only` and a reason after it, like `Outcome: none — test-only: new cases`, are the same form), and only when EVERY changed file is docs or tests: docs = README/CHANGELOG/LICENSE/NOTICE/CONTRIBUTING, docs/, or a .md/.mdx/.txt/.rst that is not a prompt, template, skill, CLAUDE.md or under .claude/ or .github/; tests = tests/, __tests__/, e2e/, fixtures/, *.test.*, *.spec.*, test_*.py, *_test.*. Any other none (`none — a helper change runs nothing`, `none — internal tooling`) is refused, as is none on a diff with any other file: name the real output and its check instead. A PR touching a schedule, plist, workflow cron, sender or agent script may never say none. The check is ONE read and its pipes, run with no shell and no sign-in: first `gh api <path> [--jq <filter>]` (public, no token), `curl -fsS[L] <https url>`, `curl -s -o /dev/null -w '%{http_code}' <https url>`, or cat/grep/wc/head/tail/ls on a file under ~/Work/tasks, ~/Library/Logs, ~/bin or ~/HANDOFF.md; then after each | grep, jq, wc, head, tail, sort, uniq, cut or tr. Nothing behind a sign-in (no D1 query, admin page or script). `outcome-read --explain '<check>'` says whether yours can run. Read the PR repo's own output or an integration identified in committed source. Read what the change produces when it runs: a check that only finds the code on main, a task sheet or a green test run gets `warn [OUTCOME_PROOF_WEAK]` (a model judges it), and one that reads a private repo gets `warn [OUTCOME_CHECK_PRIVATE_REPO]` (the check has no login, so it could never be proven); both warn, never stop. by: same day for anything that works on request (a page, an API, a form, a fix): land checks it right after the deploy, with one retry 10 minutes on. A scheduled job gives the day of its first real run (YYYY-MM-DD or N days); before that day only a PASS is posted, on that day the verdict is final. by: may be left off (the next day). Outcome: none still gets ONE verdict on her Notices line: COULDN'T CHECK, with your reason. -->
Outcome: none — <write docs-only or test-only: land refuses every other reason>
Outcome: <the real output that proves it works> — check: <one read and its pipes> — expect: >= <N> — by: <same day | YYYY-MM-DD | next day | N days>

<!-- land:PATCH_OR_REBUILD_MISSING — delete if the PR changes no function a fix commit changed in the last 30 days (pr-patch-check says so when the PR opens). -->
Patch or rebuild: <why a patch and not a rebuild of that design, 5+ words> (<each fix ref land names, like #41>)

<!-- land:NOT_CLICKED_THROUGH — delete if the PR changes no screen people operate (src/client, .tsx, .jsx, .vue, .svelte). -->
Clicked through: <what you clicked, at 390 px, console clean>

<!-- land:ASKED_FOR_UNDECLARED,ASKED_FOR_NOT_HER_WORDS,ASKED_FOR_UNREAD — never delete. One row per part of her request, her exact words in "…" (typos and all: land matches them against her messages), marked ✅, ❌ or not built; a ❌ is listed under Not built. A repair nobody asked for: `n/a — <why, 4+ words>` under the heading. -->
## Asked for → done
| Her words | Done? | Where |
|---|---|---|
| "<her exact words, part 1>" | ✅ | <file or live URL that shows it> |

<!-- land:BUYER_READ_MISSING,BUYER_READ_UNREAD — only for a repo that sells something (business map offers[].repos). A fresh reader opens the real output as the paying buyer; or n/a for a change no buyer sees. -->
Buyer read: <yes|no> — <YYYY-MM-DD> — <why, as the buyer>   (or: Buyer read: n/a — <why no buyer sees this change>)

<!-- land:SELF_REVIEW_MISSING — the builder's own proof, one line per check and per claim; the reviewer re-runs each command. land stops a PR that changes live behaviour (anything but docs or tests) without it. -->
## Self-review
- <what is true>: `<the command you ran>` → <what it printed>
- <check>: n/a — <why, 4+ words>

<!-- land:MUTATION_PROOF_MISSING — keep the table (one row per fix), or only the one-line none. Delete both if the PR changes no code (docs, data or media only). -->
## Mutation proof
| Fix | Mutation made | Test that went red |
|---|---|---|
| <the fix> | <what you undid or broke> | <the test that went red> |
Mutation proof: none — <why there is no behaviour to break, 6+ words>

<!-- land:NOT_BUILT_UNDECLARED — never delete. Each item from the plan or brief this PR does not build, word for word; or the two words Nothing cut. -->
## Not built
<each item not built, word for word; or: Nothing cut.>

## Reviewer lines
<!-- The lines under this heading are never written by the builder: delete the heading and them from the body. A fresh reviewer posts them as a PR comment from the repo's owner account, naming the head it looked at. `Owner override:` is written only by `land --owner`, on her words. -->
<!-- land:REVIEW_PASS_MISSING,REVIEW_REQUIRED,STALE_PASS — only for a PR in a review class (money, private-data, delete, store, launch, outreach, a review-required label, a change to live-repos.json), or a protected PR (a noelle/ branch, or any change under .github/): there only a PR comment by the owner account counts, never the body, it must name the current head, and no Owner override line in the body clears it. Until 1 Jan 2027 no reviewer agents run (her ruling 10 Dec 2026): the coordinator hand-reviews the diff and lands with `land <pr> --owner="<her words>"`, which clears these on every PR, protected included. From 2 Jan 2027 a fresh reviewer agent posts this line again (brief-gate REVIEWERS_FROM). -->
Ship-ready: PASS — <fresh reviewer, its session or run id> looked at <the real output> at <head sha>; Engineering: PASS

<!-- land:LAUNCH_PASS_MISSING — only for something new going public (a first site, app, channel or listing). -->
Launch-ready: PASS — <fresh reviewer, its session or run id> looked at <logo, banner, bio, links, starter posts, 404, store assets> at <head sha>
