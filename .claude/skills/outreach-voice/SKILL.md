---
name: outreach-voice
description: Any outbound email for the owner's businesses — prospects, LPs, sellers, brands, offices, partners. Use when drafting, templating or reviewing outreach or follow-ups.
---
<!-- methods-sync: copied from the shared methods library (seq23/seq-bin methods/outreach-voice at 1c1a137d3210). Do not edit here: change the method in seq-bin, or this repo's add-on in skills/addons/. --># Outreach voice
Rules: follow the repo's `AGENTS.md` and the OS's own rules file (credentials and confidential data, NeverBounce and outreach defaults) and the business brain's Voice + Settled decisions (`~/Brains/<slug>.md`); this skill is only the how-to.
- Where each voice lives: the brain of the business the email is for, as the OS's add-on below maps it.
- Draft order: read that brain's Voice and Settled decisions → draft → check every line against them → NeverBounce the address → show her the exact words before any first send.
- Close on a soft, human line; signature per the brain's sign-off ruling.

## Outreach defaults
- **Outreach**: NeverBounce before a first send, never a guessed address, first email + up to 3 follow-ups (day 0/3/7/14) then never again (any reply, bounce or opt-out stops it; a spam complaint pauses the sequence; her call 6 Nov 2026, research-backed), no money in a first email (risk brain). Agents never suggest a call; if the other person asks for one, say yes and schedule it. Exception: the emails the OS's add-on below names, prospects included, may ask for a call (her call 4 Nov 2026).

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

## West Peek OS add-on: outreach-voice

These are the West Peek OS specifics for this method: which brain holds each voice here, and which emails may ask for a call.

- The OS's own rules file here is `AGENTS.md`, the repo-local written authority for any agent working in this repo.
- Where each voice lives: the community event / Rooms brand emails → `west-peek` (and the `brand-pitch` skill); Fund I LP drip → `west-peek-ventures`.
- Exception: the fund LP emails, prospects included, may ask for a call (her call 4 Nov 2026; risk R-AI-04).
