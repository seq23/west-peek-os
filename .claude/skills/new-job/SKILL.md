---
name: new-job
description: Checklist for any new or changed scheduled job, duty, sender, agent loop or pipeline (launchd, Worker cron, an OS's scheduled duty, GitHub Action, outreach sender), including a change to an existing job's days or times such as the What's broken jobs (her Mac and repo jobs, not cloud scheduled tasks). Use before building or landing one, in any repo.
---
<!-- methods-sync: copied from the shared methods library (seq23/seq-bin methods/new-job at f8b0652d16b6). Do not edit here: change the method in seq-bin, or this repo's add-on in skills/addons/. --># New job
Rules: follow the repo's `AGENTS.md` and the OS's own rules file (proving: Rule 0, see `rule-zero-shapes`; merging: no email to her on tests alone); this skill is only the how-to. Enforcement lives in the OS's own code (its add-on below says where); this is the checklist so a job is born right. WHY: 2–5 Nov 2026 a corporate outreach job ran green 4 days and sent 0; 2–6 Nov an agent's emails to her failed 236 times silently; 6 Nov a research task sat "running" 2½ h on a spent seat.
1. **Name the result and its floor**: what counts (emails sent, pages published, rows written) and the minimum per run. Check-only jobs say floor 0 and why.
2. **Print `OUTPUT <n> <metric>` as the census line** every run (`rule-zero-shapes`).
3. **Zero is a NAMED STOP, never a green exit**: `NAMED STOP [<REASON>]` with the counts that explain it.
4. **Every model step names a KIND from the OS's one model order file, never a model or a ladder of its own** (`repo-conventions` → Model routing). The order file holds each kind's full ladder; the job ends in a named stop when every lane is spent, never on one seat. A job that reads her mail, calendar or chat names a paid kind (paid lanes only; LP search and brokerage mail always, her words 17 Dec 2026: "for LP search and brokerage i do care and want private"; `private-data-routing`).
5. **Every send to her or an outsider has a failure path she or the OS's monitoring agent sees** (not just a log line).
6. **First-run row**: on the OS's open-items list, "Check <job> produced <metric> by <created + 2 days>", owner the OS's monitoring agent.
7. **Read one REAL output before calling it done** (the real email, page, row), as the person who receives it.
8. **Cite it in the Schedule/Email Map manifest** (`living-map`); times in Central (`repo-conventions`).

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

## West Peek OS add-on: new-job

These are the West Peek OS specifics for this method.

- The OS's own rules file here is `AGENTS.md`, the repo-local written authority for any agent working in this repo.
- How production actually behaves here (scheduled duties, the work sweep, the health board) is `docs/OPERATIONS.md`; a new scheduled duty follows it.
