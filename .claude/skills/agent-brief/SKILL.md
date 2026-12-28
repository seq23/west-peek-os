---
name: agent-brief
description: Writing the brief for any agent that builds, fixes or reviews something (Claude subagent, build-phases, an OS's own builder), in any repo or project. Use BEFORE launching a build agent (and a review agent). The brief is written from the fresh reviewer's point of view, so the builder works to the exact checks it will be failed on.
---
<!-- methods-sync: copied from the shared methods library (seq23/seq-bin methods/agent-brief at 44afcd58f6cc). Do not edit here: change the method in seq-bin, or this repo's add-on in skills/addons/. -->
# Agent brief: built from the reviewer's point of view (her ruling 21 Nov 2026)

Her words: "if the point of each brief is to get ready for review, we should use the reviewer's POV to build the brief."
Why: a storage PR (21 Nov) built every listed feature and still failed review on abuse, data loss and pictures, because the brief said WHAT to build, never what the reviewer would fail.

**Rule: write the reviewer's verdict first, then the build brief from it.** The builder gets the same checklist the reviewer will use. It runs that checklist on its own real output before handing off. The reviewer still judges independently; the builder never signs its own pass.

**Who reviews (the owner, 28 Dec 2026: "YES make this split perma").** A fresh `helper` or `reviewer` agent, read-only and never the builder, reads anything touching money, private data, deleting, a store, a launch or outside email, and anything the coordinator wrote itself. The coordinator hand-reads the small low-risk rest and lands everything with `land <pr> --reads="…" --owner="<the owner's words>"`; a must-fix stops the landing. The review starts at the first push and runs beside CI. After it lands, a helper checks the live result.

## Step 1: write the review first (`REVIEW.md` or the reviewer section)
Pick every check the fresh reviewer will run on this work:
- `ship-ready` SKILL.md plus each section the work touches: design.md, engineering.md (automatic fails 1–7), security.md, app-review.md (all 13 checks for apps, including **13: every promise is built**), launch.md (new surfaces), owner-email.md, search.md, speed.md, operator-console.md.
- **Apps: the tap-through** (app-review.md, required for any app PR that changes a screen): the reviewer judges the GitHub tap-through run of the PR's preview (`ship-review --kind tap-through`), so the build brief says which journeys, promises and preview flags `tap-through.json` must gain, and the proof is the run id with its videos.
- The brand's design skill (`design-<brand>`), and `outreach-voice`, `new-job`, `rule-zero-shapes`, `private-data-routing` where they apply.
- The repo's own QUALITY.md, CLAUDE.md and docs/.

Write them as **pass/fail lines judged on the real output**: "at 390 px light and dark, EN and ES, the archive screen shows…", never "code looks right".

## Step 0: a NEW thing gets an independent expert panel first (her ruling 11 Dec 2026)
Her words: "i really dont want to give my opiion i want an expert POV for all constitutents to tell me". Before you brief a builder for any new page, feature, product, app screen or paid deliverable, launch a panel agent. It is never the designer and never you. Its brief starts `PANEL REVIEW:`. It checks the live system first, then judges from every constituent: the domain expert, a hostile review for every buyer type on the map and, for a sold product, for every target industry (each by a veteran from that industry), a competitor benchmark with links, designer/UX, the operator, and legal/privacy with personal counsel last. It hands back decisions, not options. The builder brief then names its file with `PANEL: <absolute path>`. The brief gate refuses a new-thing brief without that file (`PANEL_MISSING`) or with an incomplete one (`PANEL_INCOMPLETE`). A repair says `NEW: no — <why>`. The full template, the required headings and how to brief the panel are in **`panel.md`** beside this file.

## Step 2: the build brief (template)
**Design work needs a full designer POV, never a one-line role** (her catch 30 Nov 2026: "u probably need a strong propmt about the expert designer POV"): any brief touching a pin, screen, page, thumbnail, cover or store asset opens with a paragraph naming the senior designer, their track record in that exact medium, what makes work in it succeed (read at real size, focal point, hierarchy, what the platform punishes), what they would be embarrassed to ship, and the brand tokens and Do-nots inline; plus a "look first, render, compare at real size, redesign if not clearly better" step before any test. Every such brief also allows competitor research (her words 30 Nov 2026: "these bbriefs should allow competitor research"): the expert looks at the top competitors' real work in that medium first (public pages, listings, pins, read-only), names what wins there, and beats it; never copies their words, art or layout.

The lines marked `code: brief-gate` are the ones the gate refuses a builder brief without (`BRIEF_INCOMPLETE`, all named in one refusal). Write each one, filled, or the launch stops.

```
GOAL: one sentence of the outcome a person will notice.
ASKED FOR: "<her own words, verbatim, in quotes, 8+ characters>". REQUIRED (code: brief-gate). What she asked for, never your summary.
SCOPE: numbered items, what this builds (a `BUILD:` list counts). REQUIRED (code: brief-gate).
REVIEW CLASS: none — <why> (or money | private-data | delete | store | launch | outreach — <why>). REQUIRED (code: brief-gate; the words are land's REVIEW_CLASSES). The builder copies it into the PR body as `Review class: …`.
ENTAILS: every part her ask really includes, as the expert sees it, 2+ parts split by `;`. REQUIRED (code: brief-gate, her ask 5 Dec 2026).
CARD: the `expert-pov` card(s) the work is judged by, by file name (e.g. `CARD: sre-jobs`). REQUIRED (code: brief-gate; a name with no card file is refused).
VIEWS: <kind of job> — <card>, <card>. REQUIRED (code: brief-gate, her plan 15 Dec 2026). Saved per kind of job; a later brief of the same kind may add a view, never drop one.
BUYER BAR / MUST FIND / WILL PAY: only when the brief names a product sold on the business map (code: brief-gate); otherwise leave them out. The forms are in brief-gate's refusal and the `expert-pov` skill.
HER YES: "<her words>" naming the thing, only when the brief creates a new agent, seat, persona name or business, or builds after a discussion or diagnosis (code: brief-gate ASK_FIRST).
PANEL: <absolute path> for a new thing (Step 0), or `NEW: no — <why>` for a repair.
EXPERT POV: REQUIRED (code: brief-gate on builder briefs, her ask 4 Dec 2026: 4+ words, a role and its field; the card comes from the `expert-pov` skill). The named expert whose judgement decides "good" for this work and the market bar they compare against (store listing / screenshots → senior app-store marketer vs the top 5 apps in the category; email or post → direct-response copywriter; page or screen → senior product designer; legal page → tech lawyer; pricing → growth lead). The builder works as that expert, studies the top competitors' real output first, and the reviewer judges side by side with them. A reviewer brief also carries `LAWYER POV: <a lawyer or counsel for this work, 4+ words>`, never none (her rule 5 Dec 2026; advice, no code checks it). A floor like "every required size" never stands in for this (her words 29 Nov 2026: "u r supposed to enact the correct POV everytime u do a job so it gives a veteran's touch", after the store screenshots shipped at 3–4 per store with a price screen first).
CUSTOMER POV: REQUIRED (code: brief-gate on builder briefs, her yes 4 Dec 2026: "YES: add the customer POV"; a reviewer brief carries it too, unchecked). A real buyer in a real moment, 4+ words: who they are and where they meet the work ("a bride 6 months out, on her phone at 11pm, comparing free checklists"), or `none — <why no customer sees it, 4+ words>` for code, jobs, backups. How to fill it: take the customer from the business's brain and real voice of customer (reviews, Reddit, Search Console queries, her email replies), never an invented persona; quote their words under it. Never "the user", "customers" or "our target audience". The reviewer runs the customer read on it (`expert-pov` → Customer POV), and failing it fails the work.
CUSTOMER-FACING LINES: any brief that touches words a customer reads says: write and read them as a top direct-response closer working right up to the legal line, never over it (her words 24 Dec 2026: "we need to put our best foot forward and stop sabatging ourselves"). Never cut or soften a true strength for caution; volunteer no caveat that no law, store or settled ruling requires; a required limit is the shortest true wording, after the benefit. Always: true and provable, no fake urgency or reviews, price and renewal clear, no promised results.
DOCS: REQUIRED in builder briefs (code: brief-gate, task 30, her go 12 Dec 2026). Before writing the brief, read the CURRENT docs of every library, API or CLI the build writes code against and name each as something openable (URL, file path, or `<cli> --help`); the builder codes from those docs, never from memory. No library code: `DOCS: n/a — <why, 4+ words>`.
HER WORDS: the owner's rulings, verbatim, with dates, INCLUDING every Settled decision in the business's brain that the work touches (the coordinator greps the brain for the area; a PR failed because her owner-password ruling was not in the brief).
HER CALLS: anything that changes who gets in, codes, passwords, accepted file types, prices, new spend, or removes something people use today is listed here as "ask her first" and is NOT built until she says yes.
CONTEXT: repo, files to read first, what exists already (reuse; replace, don't add).
HOW IT BREAKS (the coordinator writes this; never left to the builder):
  - Abuse: a client that lies (size, count, identity, paid status); limits enforced at the server on real bytes.
  - Data loss: deletes only what it owns; every promise kept (Keep, warning days, "nothing free is taken back").
  - Outage: every external read (key, network, API, DNS, Drive, list, model, store) has an outage test: down is "unknown"/"couldn't check", never "deleted", "free", "pass" or a claim.
  - Promise: every line on a price screen, listing or email is built and reachable (check 13).
  - Real output: what a person sees at 320 and 390 px, and every sentence in copy, PR body or policy true in production.
  - Edges: the boundaries this work has (ages, dates, clock change, empty, one, many), named.
  - CI: each new test file wired into the workflow; review asked only on a green PR.
  - Promise audit: grep every user-facing line (screens, emails, help, docs, seed data) that describes the changed behaviour; each one is made true or reworded in this PR.
  - Safety by taking access away, never by spotting bad input (her anger 24 Nov 2026: seq-bin #168 failed review twice because a hand-built shell parser tried to spot "writes" in a command that ran with her logins). The coordinator picks the design in the brief: no shell, an allowlist of exact tools, no credentials or folders the job does not need. A blocklist, regex or parser that decides what is safe is a design fail before any code is written.
  - Agent chains (saved-links sweep, 16 Dec 2026): small misses multiply (four steps right 80% of the time each end right about 40% of the time). A brief for an agent that runs several steps in a row names a check on each step's output (a test, a schema or a sample read), not only on the end result, and sets how hard each step is checked by how much damage it can do, never by how sure the model sounds. A failed check sends back only the failed piece with a short note (what, why, the evidence), three tries at most, then a named stop.
  - Remove or make it work (her catch 24 Nov 2026: an app's PR #131 removed "Soon" rows whose screens were already built): before any brief says remove, hide or cut a thing people see, check whether the real thing exists or is cheap; if so the brief says make it work, never remove.
  - Same value everywhere: a changed value (password, price, count, name, day) is searched across the whole repo (seed, help, fixtures, comments, docs) and fixed in every copy.
  - Forms: a change to a form's page or server path gets a marked TEST submission on the preview, named in the PR's
    `Forms:` line (land refuses a PR with none); production is proven after deploy by post-land-check.
  Each one gets a test that fails without the fix. (These are the causes of 52 failed reviews, 20–22 Nov 2026; builder.md runs them as its Self-review.)
THE REVIEW YOU WILL FACE: paste Step 1's pass/fail lines. Run every one on your real output before handing off, and fix what fails.
SELF-PROOF (22 Nov 2026: most first reviews failed on tests that could not fail): before handoff, undo each fix and show its test goes red; list each mutation and red test in the PR body under a `## Mutation proof` heading (land refuses a code PR without it).
OUTCOME + NOT BUILT (24 Nov 2026): the PR body carries `Outcome:` (real output, read-only check command, expect, by-date; or `none — <why>`) and `## Not built` (every brief item not done, or `Nothing cut.`); the coordinator quotes Not built to her word for word.
SELF-REVIEW: before asking for review, a `## Self-review` section in the PR body, one line per builder.md check and per claim, each `- <what is true>: `<command run>` → <what it printed>` or `n/a — <why>`; land refuses a live change without it (SELF_REVIEW_MISSING, 24 Nov 2026).
PROOF TO HAND OVER: the real outputs the reviewer will open (preview URL, capture run ids, rendered email, PDF pages), and how to reach every paid or hidden state (preview flags).
AGENT: launch with subagent_type `builder`. Reviews: see Who reviews above. TASK SHEET: `~/Work/tasks/<job-slug>.md` (format in ~/.claude/agents/builder.md); name the slug here.
ENDING: after the review passes, `land-after <pr> --reads="expert: … | buyer: … | lawyer: …" --task <job-slug>` and end (no --reads, it stops: READS_MISSING); never wait on CI or land in the agent (her ruling 22 Nov 2026: waiting agents re-read their whole context, 14-20% of usage).
RULES: own worktree; heavy runs on GitHub (a full test suite: commit, then `ci-run`, which pushes the branch and waits on that commit's runs, green or a named stop; `~/bin/heavy` only for one quick test file); send each usable piece to `main` when it exists; locally only the typecheck and changed-file tests, in one call; one blocking wait only where `land-after` cannot do it (a loop with a hard time limit that checks a PR or run state; never `pgrep -f "<text>"`, which matches the loop's own command line and never ends: 21 Nov 2026 left 12 such loops running); no agents of its own; the same check failing twice is root-caused, never re-run; no money; nothing merged, deployed, sent or submitted unless the brief says so; a found problem is fixed now (its own PR if big), never parked as a row on the OS's open-items list: only her decision, money or her-only accounts become rows (her ruling 22 Nov 2026); a row there waiting on someone else (Apple, a reviewer, a PR) is PARKED with its trigger in the next step, never re-dated to tomorrow (her ruling 22 Nov 2026).
REPORT: ≤10 lines: what is done, the proof, what is not done and why, and a 🔴/✅ last line.
```

## Step 3: hostile-review the brief before launch (build briefs only)
For any build expected to take more than ~30 minutes, or that touches money, data, deletion, a store or public surface: one fresh agent reads the brief plus Step 1 and answers, in ≤8 lines, "as the reviewer, what would I fail that this brief doesn't ask for?" The coordinator folds the answers in, then launches. A small fix or a review brief skips this step.

## The reviewer is never boxed in (her ruling 21 Nov 2026)
The checklist is the FLOOR, never the ceiling. The builder works to the list; the reviewer works to the bar ("would a 20-year veteran ship this?"). So the reviewer brief always:
- says in plain words that the list is a minimum: anything a veteran, a hostile user, App Review, a lawyer or the real person using it would fail is a finding, whether or not it is on the list;
- gives the goal, her words and the real outputs, never the builder's conclusions as truth, and never the coordinator's guess at what is wrong (no "I think the bug is X");
- asks for a **"Beyond the list"** section in every verdict: what the reviewer went looking for on its own, and what it found. "Nothing" is allowed only with the method that proves it;
- never limits time, files or scope to make a pass easier. A reviewer may fail work for something outside the PR when it breaks what the PR promises.

**Learning loop:** every "Beyond the list" finding is added to the Step 1 checks for that kind of work the same day (here, or in the matching `ship-ready` section), so the next builder is briefed on it.

## Reviewer brief (template)
For the reviewing agent. The coordinator runs these same lines by hand on the small changes it reads itself.
```
You are a FRESH, independent reviewer of <PR/output>. You did not build it.
LOAD: the Step 1 skills and files.
CLAIMS TO CHECK: the builder's report, never trusted.
THE LIST IS THE FLOOR: run every check below, then go looking for anything else a 20-year veteran,
  a hostile user, App Review or the real person would fail. You have free rein: any file, any screen, any state.
CHECKS: Step 1's pass/fail lines, plus "how it breaks", each proven from the code and the tests.
ENGINEERING (every review, any size; ship-ready engineering.md automatic fails 1–7, judged on the diff):
  1. no code decides what a person MEANT from keywords or regex (a model reads meaning);
  2. nothing hand-built that a platform, library or model already does well;
  3. no new store, queue, cron, service or job where an existing one does it;
  4. no old path kept beside its replacement without a written reason;
  5. no fix to logic fixed in the last 30 days without "why patch, not rebuild?";
  6. anything that stores, deletes, caps, charges or holds data has abuse, data-loss and outage tests;
  7. no pipeline deletes output that fails a check: it repairs first, applies the margin rule and holds a real fail.
  Plus the one question: "built from scratch today with our tools, would it look like this?"
CUSTOMER-FACING LINES (advice, warns only, never a fail): what true strength did this cut, and what caveat did nobody ask for?
BEYOND THE LIST: a required verdict section with what you looked for on your own and what you found.
LOOK AT: the real outputs (captures on GitHub, live reads with GET only).
RULES: read-only, own worktree removed after, no agents, no money.
VERDICT: file path; first line VERDICT: pass|fail; CONFIRMED/SUSPECTED with file:line and a fix;
  on pass the exact line `Ship-ready: PASS — <id> looked at <outputs> at <head sha>; Engineering: PASS`, posted with
  `pass-line <owner/repo> <pr> "<line>"` (it refuses a line land cannot read) (and `Launch-ready: PASS — …`
  for new surfaces). `land` refuses a Ship-ready line without `Engineering: PASS` on it.
REPORT: ≤8 lines.
```

## Re-checks and her bypass (her ruling 21 Nov 2026)
- A PASS stands through merges of main and conflict resolutions that keep either side's code; re-review only new code in the PR's own files.
- After a fail, the re-check brief lists ONLY the failed items (each as EXPECTED vs SAW) and the diff since, plus the task sheet's Dead ends; ≤15 minutes; never a fresh full review. A fix brief carries the same Dead ends, so attempt two never repeats attempt one (24 Nov 2026).
- When she says ship it / land it, nothing waits on any review: `land <pr> --reads="expert: … | buyer: … | lawyer: …" --owner="<her words>"` (land stops without --reads: READS_MISSING). Once it lands green, `land` writes `ENG-CHECK DUE <repo>#<pr> <sha>` into ~/HANDOFF.md only when it changed 200+ lines; the nightly post-land-check runs it with the next-day live check (her ruling 24 Nov 2026: no separate same-day step). A failed land is fixed that session (`land-after` puts it on line 1 of the job's task sheet: `STATUS: FAIL <pr> …`). Neither ever becomes a row on the OS's open-items list (her ruling 22 Nov 2026).

## Codex briefs (lessons from the 24–26 Nov 2026 queue)
Template: `~/Work/tasks/codex/COMMON.md` is the shared rules file every Codex job reads first; a job brief holds only ASKED FOR / NOT ASKED FOR / HER YES, the BUILD steps, its review rows and its task sheet. A new Codex queue copies COMMON.md, never rewrites it per job. Each lesson below is already a rule there:
- **Her words, never narrower** (#574 failed hostile review: built less than asked, and the PR claimed a sandbox safety it never tested). Scope cut → `## Not built`, word for word.
- **Usage: one BUILD step per session.** One long session re-sent ~250K tokens of context on every call (64M input tokens for 8 commits, 25 Nov). One step per session + a ≤15-line RESUME NOTES block in the task sheet took it to ~14 commits overnight.
- **Quiet output**: only the changed test files, `--reporter=dot`; never whole files or logs; the full suite runs on CI.
- **Tests for real risks only** (her yes 26 Nov 2026: tests were 37% of one agent build's PR). Full abuse/outage/retry tests only where the code touches money, deletes data, sends to someone outside the team or reads private data; everything else gets one happy-path and one failure test. A brief's HOW IT BREAKS rows for non-risk tools are `n/a`. Write the brief's rows the same way; don't ask for proof per retry, per provider error or per tool.
- **Size the job honestly**: a "full agent" that replaces every intake path is a large job (109 files, 85 commits for one agent build), not a step. Split it.
- **REUSE BEFORE BUILD** (her words 25 Nov 2026). Every brief has a `REUSE:` block the coordinator fills before launch, naming the exact code to start from, found by searching (`gh search code`, `git grep` on open branches and PRs), never from memory:
  - **Same repo, unmerged work**: a follow-up job branches off the predecessor's branch, not main.
  - **Another of her repos**: start from the proven code there. Until her Friday call on sharing vs copying, a copy carries a `Copied from: <repo> <path> @ <sha>` comment so it can become shared code later; private-data rules still hold (no LP names or real data cross over).
  - **The builder searches too**: before writing any new module it greps for one that already does the job, and the PR body's `## Decisions I made` names what it reused and anything it rebuilt, with why. The reviewer fails an unexplained rebuild (engineering fail 2/3).
- **Resume, never restart**: `STEP <n> DONE|PARTIAL <sha> <date>` lines; push after every step; the queue reruns after a usage limit (30-min retry).
- **Drafts only, held for Claude's review** (25 Nov 2026); Codex never merges, lands, marks ready, asks her or launches anything.
- **The sandbox reaches live systems**: the brief names its own worktree and forbids the live checkouts, ~/bin, `gh workflow run`, remote D1, secrets and repo settings (those become a `NAMED STOP [REPO_SETTINGS]` runbook in the PR body).
- **What it can't prove on the Mac** (sandbox in sandbox, devices) comes from CI or goes in `## Not built` as `reviewer runs: <command>`.
- **The ONE template** (27 Nov 2026): `~/bin/pr-body-template.md` holds the exact form of every line land asks for; briefs point at it instead of restating the lines, and `land --check <pr>` (read-only) lists everything missing in one run.
- **Agent builds: lessons from a failed agent PR** (failed review 27 Nov 2026; copied into COMMON.md): a switch gates only what it names; one test of the DEFAULT production state (no grants or setup extras); no open web fetch on a runner that reads private data; no regex for meaning; Central times; required checks passable; persona claims only built powers; confirm on one-tap irreversible actions; merge main into stacked branches, never rebase.
- **PR body lines `land` parses exactly**: `Review class: none — <3+ words why>` (an em-dash, not "none of the…"; a bad line made #580 demand a review it didn't need), `Forms:`, `Outcome:`, `Patch or rebuild:`.

## Working rules
The working rules (her rulings) live in ONE place: the OS's own rules file, named in its add-on below. This skill holds only its own craft. The text that used to be copied here is archived in `~/.claude/skills-archive/2026-12-06/`.

<!-- methods-sync: this repo's add-on starts here (skills/addons/). Everything above is the shared method. -->

## West Peek OS add-on

- This is West Peek OS. Its agents work only on West Peek business. Her personal life and her other businesses run
  in Boss OS, and nothing from Boss OS is copied in here.
- Facts come from the company brains, held in Boss OS and pulled read-only to the Mac: `~/Brains/west-peek-ventures.md`
  (the fund), `~/Brains/west-peek.md` (the community, Rooms and The Learning Club) and `~/Brains/team.md` (who's who).
  They exist only on the Mac; this repo keeps no copy, so a cloud session says it could not read them. A new business
  fact is saved in the brain through Boss OS, never in this repo, in memory or in a shared method.
- Keys live only in the vault on the Mac (`~/.west-peek-os/vault/`), pushed from there to the Worker's and GitHub's
  secrets (`npm run vault:sync:cloudflare`, `vault:sync:github`). Never write one into a file, a skill or a log.
- This repo is public. What goes into a commit is visible to anyone.

## West Peek OS add-on: agent-brief

These are the West Peek OS specifics for this method.

- The OS's own rules file here is `AGENTS.md`, the repo-local written authority for any agent working in this repo.
