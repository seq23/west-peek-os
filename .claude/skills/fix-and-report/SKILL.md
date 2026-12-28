---
name: fix-and-report
description: Anything found broken — failing job, red check, dead link, bounce, stale validator, wrong data. Use whenever a defect is found, in any repo or agent output.
---
<!-- methods-sync: copied from the shared methods library (seq23/seq-bin methods/fix-and-report at 44afcd58f6cc). Do not edit here: change the method in seq-bin, or this repo's add-on in skills/addons/. --># Fix and report
Rules: follow the repo's `AGENTS.md` and the OS's own rules file (repairs need no yes; deciding, proving, merging and deploying); this skill is only the how-to.
0. Before the fix, write three answers for the finding, however small and whoever found it: **why it happened** (the cause, read from the code, log or page, never guessed; write "unknown" when it cannot be read), **fixed before?** (`git log -L` / `git log -S` on the code), **where else** the same cause lives (search the whole repo, and the other repos that share the code). Fixed before for the same kind of problem → rebuild that design, not another patch (`ship-ready` engineering.md: "built from scratch today, would it look like this?").
1. Fix that cause at its source, in every place it lives; a patch over the symptom is not the fix. Add the guard (validator/test), break it once to watch it fail, restore. This adds no approval: the fix still runs without asking.
2. Check green yourself: `gh pr checks <pr>` / `gh run list -b main --limit 5`.
3. Report in plain English, three lines: **What broke, and why** · **What we did** · **Status** (verified how).
4. A named stop (secret/account only she holds): one paste-ready line on what she must do and why only she can.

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
