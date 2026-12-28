---
name: expert-pov
description: The expert's card for a kind of work (UI, web/SEO, store/ASO, copy/outreach, pricing, legal/IP, payments, mobile release, backend, SRE/jobs, data/privacy, AI prompts/agent rules, video/image, growth) - who judges it, what to study first, their top 10 checks, red flags, and what they decide alone versus what is hers. Use before writing any brief's EXPERT POV or CUSTOMER POV line, before building or reviewing that kind of work, and whenever she sends a link, post or idea that needs a veteran's read and recommendations.
---
<!-- methods-sync: copied from the shared methods library (seq23/seq-bin methods/expert-pov at 44afcd58f6cc). Do not edit here: change the method in seq-bin, or this repo's add-on in skills/addons/. -->
# Expert POV (the veteran's card for each kind of work)

Made 4 Dec 2026 at her ask: "we need to make sure we have a system for instilling POVs when u do work to make sure it is good the first time". Her words 29 Nov 2026: "u r supposed to enact the correct POV everytime u do a job so it gives a veteran's touch"; "do not jump into asking me about things when u r supposed to be able to assume the role of expert for anything". History: `~/.claude/rules-history.md` [[expert-pov-not-menus]].

## How it runs
1. **Pick the card**: `pov --list` shows the kinds; `pov <kind>` prints the card (aliases work: `pov ui`, `pov stripe`, `pov aso`). Work that spans two kinds takes both cards (a paywall = `product-ui` + `pricing` + `payments-stripe`).
2. **Brief**: paste the card's "Expert and market bar" line as the brief's `EXPERT POV:`, write the brief's `CUSTOMER POV:` from [Customer POV](#customer-pov-every-card) below, its "Study first" list as the builder's first step, and its "Top 10 checks" and "Red flags" into THE REVIEW YOU WILL FACE (`agent-brief`).
3. **Build**: the builder studies the 3 references BEFORE building and names in the PR body what it took from them.
4. **Review** (by a fresh helper or `reviewer` agent for risky work and anything the coordinator wrote; by hand by the coordinator for small low-risk fixes, 28 Dec 2026): the reviewer judges side by side with the same references, the card's checks are the floor (`ship-ready` is still the bar), and each red flag is a fail. Then it runs the **customer read** below as the brief's CUSTOMER POV; a failed customer read fails the work even when every expert check passes. It wears every hat the work needs in one read, always including the brief's `LAWYER POV:` (always written on a reviewer brief; no code checks it), and writes one line per hat (PASS, FAIL or n/a); the lawyer says `n/a — <why>` when nothing legal is touched and FAILs only on a real legal issue.
5. **No card fits** (the 15 are a head start, never the list of allowed experts; her question 4 Dec 2026): name the real veteran for this exact job anyway (e.g. "senior wedding-industry SEO lead", "children's-book editor", "fund administrator"), with the 3 references they would study, their checks and their red flags, written into the brief from scratch, borrowing from the nearest card. A new kind used a 2nd time becomes a card the same day (`pov --check` must still pass).
6. **Answering her**: when she sends a link, post or idea, read it as that card's expert and give decided recommendations (⭐), never a menu. Only the card's "Hers" list is ever asked, and every 🟡 line states the expert's recommendation.

## The kinds
| kind | expert |
|---|---|
| product-ui | senior product designer |
| web-seo | technical SEO and AEO lead |
| store-aso | senior app-store marketer |
| copy-outreach | direct-response copywriter and outbound lead |
| pricing | pricing lead with a cost-sensitive founder's lens |
| legal-ip | tech and IP lawyer |
| legal-counsel-panel | general counsel reading as the full counsel panel, last as her personal counsel (the legal agent) |
| payments-stripe | payments engineer |
| mobile-release | release manager who verifies live |
| backend | staff backend engineer |
| sre-jobs | SRE for scheduled jobs |
| data-privacy | privacy engineer |
| ai-prompts | agent-ops lead |
| video-image | creative director and video producer |
| growth | bootstrapped growth lead |

## Customer POV (every card)
Added 4 Dec 2026 at her ask: "what if the POV i want is that of a consumer or someone who consumes the things i sell?" (her yes: "YES: add the customer POV"). The expert judges the craft; the customer judges whether it works on them. Every card carries it through this section; no card repeats it.

**The brief line** (code: `brief-gate` on builder briefs; a reviewer brief carries it too, unchecked): `CUSTOMER POV: <a real buyer in a real moment>`, e.g. "a bride 6 months out, on her phone at 11pm, comparing free checklists", or `CUSTOMER POV: none — <why no customer sees it, 4+ words>` for code, jobs and backups. Never "the user", "customers" or "our target audience".

**Where the customer comes from**, in this order; never an invented persona when real words exist:
1. The customer the business's brain (`~/Brains/<slug>.md`) and the `growth-director` playbook name for it.
2. Real voice of customer: store reviews (ours and competitors', the 1-3 star ones first), Reddit and Quora threads, the search queries that bring people in (Search Console), and replies to her emails.
3. Their exact words go into the brief beside the line, quoted, so the builder writes in them.

**The customer read** (the reviewer does it on anything a person sees, hears, uses or receives, at phone width, as that person in that moment):
1. Would they stop scrolling?
2. Do they understand it in 5 seconds on a phone?
3. What would make them leave or distrust it?
4. Would they pay or act?
5. Would they tell a friend?
6. Is it in their words, not ours?

**Precedence**: failing the customer read fails the work, even when the expert check passes. Each "no" is written as a fail with what that customer would do instead (scroll past, close the tab, not trust the price).

## Decides alone versus hers (applies to every card)
The expert decides everything reversible and free, does it, and tells her after as a ⭐ (the ask-first rule in the OS's rules file). Hers, and only hers: **money** (any spend, price, refund, paid plan or tool), **her accounts or sign-ins**, **legal or licensing**, **publishing what can't be quietly undone** (a first public launch, a store submission, a first send to real customers or LPs), **a new agent, seat, persona name or business, or a build after a "discuss" or a diagnosis** (code: `brief-gate` ASK_FIRST), and anything that changes who can get in or takes away what people use today (builder STOP rule, 22 Nov 2026). Each card lists that kind's own items.

## Card shape (`pov --check` enforces it)
Every card has these five headings, in order: `## Expert and market bar`, `## Study first` (3 numbered real references), `## Top 10 checks` (10 numbered), `## Red flags (never ships)`, `## Decides alone vs hers` (with `### Decides alone` and `### Hers (ask first)`). Then `## Real misses` (dated, her words where she gave them) and `## Links`. Link to `ship-ready`, the risk brain and other skills; never copy their text here.

## Adding a miss (the same day)
A miss she catches goes into the right card's `## Real misses` with the date, and, when it is a check a non-expert would not think of, into that card's Top 10 or Red flags (replacing the weakest line: still 10). Run `pov --check` after editing.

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

## West Peek OS add-on: expert-pov

These are the West Peek OS specifics for this method's cards: the fund lines.

- The OS's own rules file here is `AGENTS.md`, the repo-local written authority for any agent working in this repo.

### From cards/data-privacy.md
- Here "the OS that holds it" is West Peek OS: LP data going anywhere outside it is hers to decide.

### From cards/legal-ip.md
9. Fund I never offered publicly; no issuer named (SEC).

### From cards/legal-counsel-panel.md
- Red flags: a cold drip naming Fund I terms.

### From cards/sre-jobs.md
- Check 4 (the Mac day, 22:00-07:00, nothing at 07:00-10:00) is Boss OS's. West Peek OS keeps no job quiet hours (her words, 14 Dec 2026: "i feel like west peek OS should not adhere to quiet hours for my mac"): the Mac's local jobs run at any hour, and Worker duties run at the time their own `scheduled_job` row names. Quiet hours here are only each person's notification setting.
