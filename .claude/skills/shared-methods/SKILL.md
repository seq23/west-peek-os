---
name: shared-methods
description: Use before editing any skill under .claude/skills in this repo, or when a skill seems wrong or a new reusable method is needed. Explains which skills are shared methods copied in from the library, which part is this repo's own add-on, and where each kind of change goes.
---
<!-- methods-sync: copied from the shared methods library (seq23/seq-bin methods/shared-methods at f8b0652d16b6). Do not edit here: change the method in seq-bin, or this repo's add-on in skills/addons/. -->
# Shared methods: what to edit, and where

Some skills in this repo's `.claude/skills/` folder are shared methods. They are copied in from one public library
of plain method text that more than one system uses. Each one ends with an add-on that belongs to this repo alone.

## Tell them apart

- A shared method's `SKILL.md` has a note right under its front matter that says it was copied from the methods
  library. Everything above the add-on marker is the shared method. Everything below it is this repo's add-on.
- A skill without that note belongs to this repo only. Edit it here as usual.

## Where each change goes

1. **A fact, a name, a client, a voice or a rule for this repo only:** write it in this repo's add-on file, named in
   the note under the copied skill's front matter. Never in the shared method.
2. **A better way of working that every system should use:** change the method in the library itself, by a PR
   there. Then run this repo's sync to copy the new version in.
3. **Never edit a copied skill by hand.** The next sync overwrites it, and this repo's check fails until the
   copy matches the library again.

## What the library refuses

The library is public, and its check allows only plain method text. A method holds no names of people, clients,
funds, deals or businesses, no amounts, no contact details, no keys and no links into private systems. If a method
needs any of those to work, the method stays generic and the specific part goes in each repo's add-on.

## Before you call a sync done

- Run the sync's check. It must report every method it copied and every one still waiting for the library.
- A check that reads nothing is never a pass.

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
