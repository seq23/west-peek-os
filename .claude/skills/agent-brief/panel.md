# The pre-build expert panel (her ruling 11 Dec 2026)

Her words: "i really dont want to give my opiion i want an expert POV for all constitutents to tell me". Then: "ok yes build it".

Her words that night, on a sold product: "ur supposed to have an expert POV aobut [the product's] design from someone from each buyer industry and buyer type....like hostile reviews from each of these 11 + how ever many industries we are going after".

Why: the paid-report product's intake was designed, and nearly built, with only one-line EXPERT POV and CUSTOMER POV lines that the designer wrote and graded itself. Nobody independent read it from every buyer type, and nobody checked it against what the live system already did. The panel that ran afterwards claimed there was "no retention period" and proposed 24 months, while the live system already deletes intake answers at 90 days.

**Rule:** before any NEW page, feature, product, app screen or paid deliverable is built, an independent panel agent writes a panel file. The builder brief names that file with `PANEL: <absolute path>`, and the brief gate (`~/bin/brief-gate.mjs`) reads it. It refuses the brief with `PANEL_MISSING` (no file) or `PANEL_INCOMPLETE` (the refusal names each missing part). A repair or small fix to something that already exists needs no panel: the brief says `NEW: no — <why>`.

## When a brief needs a panel
The gate goes by what the brief declares. It never guesses from the prose:
- `NEW: <what is new>`: any value except no, none or n/a;
- `PANEL: <path>`: once a file is named, it is always read;
- `REVIEW CLASS: launch`: a first public launch is always new.

## Briefing the panel agent
- **Who:** use `subagent_type: "claude"` or `"general-purpose"`. A `reviewer` also runs, but only when its brief starts with `PANEL REVIEW:` and names no PR (PR reviewers are refused until 1 Jan 2027 and run again from 2 Jan 2027). It is never the agent that designed the thing, and never you, the coordinator.
- **The brief starts with** `PANEL REVIEW: <the thing, in one line>`, then gives:
  - the design, or the plan, to judge;
  - the business's brain (`~/Brains/<slug>.md`, Settled decisions first);
  - the offer's buyer types, copied from the business map's `offers[].buyers`;
  - for a sold product, its target industries: `offers[].industries` on the map, or else the "Target industries:" line in the brain;
  - the repo paths and live URLs that exist today.
- **Its orders:**
  1. **Check the live system first.** Read the existing code, the brain's Settled decisions and the live pages. List each one in the file. Never propose something the system already does, and never propose changing a settled ruling. If a ruling looks wrong, write it under Decisions as "for her: <ruling> — <why>", never as a change.
  2. **Judge from every constituent,** each as a veteran who has shipped this exact kind of thing. Every buyer type on the map gets its own **hostile review**: what they must find, what makes them leave, and what makes them ask for a refund.
  For a sold product, every target industry gets its own hostile review too, written as a veteran from that industry: a practice manager for dental, a law-firm COO for legal, and so on. If the map and the brain list no industries, stop and say so: the list goes on the map first.
  3. **Benchmark real competitors,** with real links: what each one asks, shows and charges.
  4. **Personal counsel comes last:** her downside, her liability caps and her litigation exposure. Legal sets the FLOOR and never writes the headline: it hands back limits (see "Legal floor" below).
  5. **For anything that sells, a growth marketer seat is required** (her words 19 Dec 2026, after a "<rival> promo code" page led with "We don't have one": "we are using this hack to sell our stuff and we have to be crafty and play in bounds"). Its job is the business goal: win the click and the switch, inside the legal floor. When legal and growth disagree on copy, **growth wins inside the legal floor**. **Her reference example (a screenshot, an ad, a link she sent) is the spec**: the panel names what it does that we copy, and never swaps it for a cautious layout.
  6. **Hand back decisions, not options.** The experts decide design. She gives a yes only for money, legal and launch, and the file says which decisions those are.
- **Writes** one markdown file, for example `panel-<date>.md` in the job's work folder, and reports its path.

## The panel file's required sections
Headings are matched by meaning. Each one needs content under it, because an empty heading does not count. The H1 title never counts as a section.

```markdown
# Expert panel: <the thing> (<date>)
## Checked against the live system
- code: <repo/path> — <what it already does>
- rulings: ~/Brains/<slug>.md Settled decisions — <the ones that bind this>
- live: https://<page> — <what it shows today>
## Domain expert
<the veteran, their track record, their verdict and fixes>
## Buyers (hostile review per type)
### <buyer type 1, exactly as the map names it>
<must find / leaves when / refund if>
### <buyer type 2> ...
## Industry hostile reviews (a sold product)
### <target industry 1>
<the veteran from that industry, then what fails for their business, what they must see and the fix>
### <target industry 2> ...
## Competitor benchmark
- <name> https://<link> — <what they ask, show, charge; what we take or beat>
## Growth marketer (required for a sold product or any selling page; not for work nobody buys)
<a senior marketer who has run rival-term campaigns. The ONE quantified reason a buyer clicks or switches (a number or a fact, never "better"); the hook as it reads in the H1; what her reference example does that we copy; what we say in the first line, and what we must not lead with. Written to win inside the Legal floor below>
## Designer/UX
<screen by screen, at 320 and 390 px, the first ten seconds>
## Operator
<how she, the founder in her cockpit, approves or acts on it fast>
## Founder (her POV)
Judged as her, from her quoted rulings in the brain and the brief: does it overdeliver, is it smarter than the customer, how much of her time does it take, what would she hate, and which of her asks is missing (her ask 11 Dec 2026: hostile review it again by every view that matters: industry experts, buyer types, her, legal, everyone).

## Legal/privacy (personal counsel last)
Legal floor: <what must appear, the minimum size and placement, what is barred. Limits only: never the headline, the layout or the order of the page; the growth section writes those>
<data, consent, claims, retention: checked against what is live> ... Personal counsel, last: <her downside>
## Decisions
1. <decision> — <who decided: the experts | for her: money/legal/launch>
```

The gate refuses a file when:
- any of these sections is missing or empty;
- for a sold product (the brief's BUYER BAR has a $ price), there is no "Growth marketer" section with content (a heading that starts with growth or marketer; named only inside another heading it does not count). Work nobody buys is never asked for it;
- the live-system section names nothing it read (no path or link);
- the competitor section has no `https://` link;
- The legal section never mentions personal counsel;
- a buyer type on the map has no entry of its own in Buyers (a `###`, a table row's first cell, or a bullet's lead words). A type mentioned only in passing does not count;
- for a sold product, a target industry has no entry under an "Industry" heading, or no industry list exists on the map or in the brain (the refusal says to add `offers[].industries` to the map; `[]` means it sells into no industry);
- matching works by meaning. A short form counts when more than half of the type's words are there: "Combined" plus "business" counts for "combined business and personal". A one-word or two-word type must appear in full, so "technology leader" does not count for "AI leader".

**Example:** the paid-report product's intake hostile review (11 Dec 2026) covers every constituent: veteran consultant, hostile buyer per type, competitor benchmark, product/UX, founder cockpit, data and privacy (personal counsel last), and a verdict per POV. It was written before the live-system rule and before the industry rule. The gate refuses it until it gains a "Checked against the live system" section and the paid-report product's target industries are on the map, each with its own hostile review. Its 24-month retention proposal is exactly the mistake that section prevents.

## Why the growth seat exists (19 Dec 2026)
The panel for a "<rival> promo code" page had a domain expert (SEO honesty), buyers, UX, operator, founder and legal, and no seat whose job was the business goal. Legal's caution set the layout: "We don't have one" became the H1. Her reference (a rival's ad on that same term that won her click with one compelling reason) was not treated as the spec. She corrected it twice: "make it small and obscure ....just check the box for legality" and "the other competitor ... gave a compelling reason to click". The fix: legal returns a floor, growth writes the copy, her example is the spec.

## Then the builder brief
It carries the usual five lines and adds `PANEL: <absolute path>`. The builder builds to the panel's Decisions. Anything the panel marked "for her" waits for her yes, and the build does not.
