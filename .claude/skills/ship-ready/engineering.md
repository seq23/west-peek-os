# Engineering: how it is built (her ruling 19 Nov 2026)

Her question: "would a 20 yr veteran do this?" The rest of `ship-ready` judges what a person sees; this file judges how the system is built. It applies to every change of any size, by any builder (Claude, Codex, an OS's agents, the partner tail).

## The one question (every reviewer, every PR, no size threshold)
**"If we built this from scratch today with the tools we have (models, platform features, libraries), would it look like this? If not, what's different?"**
- Yes → pass.
- No → the PR does the rebuild, or names it as a dated row on the OS's open-items list with a finish line. Never "noted".

## Automatic fails
1. Code that decides what a person MEANT from keywords or regex (approval, intent, hand-off, holds, which thing they mean). A model reads meaning; keywords are only the logged last resort when no model answers, and then judge the whole sentence (negation, condition, quote, question).
2. Hand-built versions of what a platform, library or model already does well (dates, email parsing, retries, queues, auth, search, image work, structured output).
3. A new store, queue, cron, service or job where an existing one does it.
4. An old path kept beside its replacement with no written reason.
5. A fix to logic already fixed in the last 30 days, with no answer to "why patch, not rebuild?" (`land` asks).
6. Anything that stores, deletes, caps, charges or holds someone's data with no test for each of: the abuse case (a client that lies about size, count or identity; limits enforced on real bytes at the server, never on what the client declares), the data-loss case (deletes only what it owns, keeps every promise such as Keep and warning days) and the outage case (a failed key, list or read is "unknown", never "deleted"). Her ruling 21 Nov 2026.
7. A pipeline (audio, video, image, render, document) that DELETES output failing a check, or rejects a near-miss a post-process could fix. Repair first (loudness normalise, trim, limit), apply the margin rule (a near-miss ships with a logged note; only broken output fails; exact-wording checks on scripture, legal or money text stay strict), and HOLD a real fail in a held folder with its reason so a rule change can rescue it without re-making it. WHY: 21 Nov 2026, an app's library fill deleted 63 files, one a 6-minute Bible chapter 0.1 LU under target; her words: "we need a margin of error for this so tiny misses dont throw away good audio".

## Debt
- Signs: two ways of doing one job; dead code or flags nobody reads; a comment describing a bug; the same code in 3+ places; a test pinning wording; a stage that exits 0 having done nothing.
- Every PR leaves what it touches no worse: removes the path it replaced, deletes dead code nearby, merges a duplicate it touches.
- Found → fixed now, in its own PR if it is big. Size is never a reason to park it (her ruling 22 Nov 2026, after a sweep parked 8 rebuilds as open-items rows: "why... instead of asking me if i wanted u to fix them now asap?"). Only a finding that needs her decision, money, or an account only she holds becomes a row on the OS's open-items list (date, owner, finish line), and the report says that is why. Never a TODO.

## Building efficiently
- Reuse first: `git grep` the repo and her other repos, and `git log --all`, before writing a helper.
- Fewest moving parts; no abstraction with one user.
- The platform before home-made (Cloudflare queues, crons, D1, KV, Workers AI); a model's structured output before parsing its prose.
- Cheapest model route that does the job well; never repeat a call a saved result answers; long jobs resume, never restart.
- Settle the design before code: one round, not rebuilt in rounds.

## Before any fix (partner tail, `fix-and-report`, every agent)
`git log -L` or `git log -S` the code you are about to change. If it was fixed for the same kind of problem before, the fix is a rebuild of that design, not another patch.

## Monthly
On the 1st, beside the rules review: per main system (each OS, each business system, each app), "would we build it this way today?" Rebuilds it names are started that day as their own PRs; only her-decision items go on the OS's open-items list.
