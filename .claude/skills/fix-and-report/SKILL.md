---
name: fix-and-report
description: Anything found broken — failing job, red check, dead link, bounce, stale validator, wrong data. Use whenever a defect is found, in any repo or agent output.
---
<!-- methods-sync: copied from the shared methods library (seq23/seq-bin methods/fix-and-report at 347a9a511668). Do not edit here: change the method in seq-bin, or this repo's add-on in skills/addons/. --># Fix and report
Rules: follow `~/.claude/CLAUDE.md` (Working with her → Deciding: Repairs need no yes · Working in the repos → Deciding · Proving · Merging and deploying); this skill is only the how-to.
0. Before the fix: `git log -L`/`git log -S` the code. Fixed before for the same kind of problem → rebuild that design, not another patch (`ship-ready` engineering.md: "built from scratch today, would it look like this?").
1. Root-cause, fix at source, add the guard (validator/test), break it once to watch it fail, restore.
2. Check green yourself: `gh pr checks <pr>` / `gh run list -b main --limit 5`.
3. Report in plain English, three lines: **What broke** · **What we did** · **Status** (verified how).
4. A named stop (secret/account only she holds): one paste-ready line on what she must do and why only she can.

<!-- methods-sync: this repo's add-on starts here (skills/addons/). Everything above is the shared method. -->

## West Peek OS add-on

- This is West Peek OS. Its agents work only on West Peek business. Her personal life and her other businesses run
  in Boss OS, and nothing from Boss OS is copied in here.
- Facts come from `~/Brains/west-peek-ventures.md`, and `~/Brains/team.md` for who's who. A new business fact is
  saved in the brain through Boss OS, never in this repo, in memory or in a shared method.
- Keys live only in the vault. Never write one into a file, a skill or a log.
- This repo is public. What goes into a commit is visible to anyone.
