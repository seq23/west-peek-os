> Section of the `ship-ready` skill (was the `make-it-calm` skill). When: the owner's design standard for every screen, page, dashboard, admin console, operator tool, mock-up and owner email, in every project (built on the approved Today v4 page, 31 Oct 2026). Load whenever she says "make it calm", and before designing, mocking up, restyling or reviewing any UI anyone will operate — especially a non-technical person on a phone.

Before designing, pick the hero method, layout move and effects from the `design-arsenal` skill (shared bag of named tricks); the brand comes from the business design skill.


# Make it calm

Her standard, drawn from the approved Today v4 page and the party-rental /admin console. She had to ask for
every rule below one at a time. Apply them BEFORE showing her anything, so she never asks again.
Token values and the button word list: `design-references/tokens-and-wording.md`.
Screens a non-technical operator runs (cards, steps, money): also read `operator-console.md`.
Rules: follow the repo's `AGENTS.md` and the OS's own rules file (deciding; answering: mock-ups, discussion mode) and the business brain's Voice + Settled decisions (coaching copy: the `personal` brain); this skill is only the how-to.

## Process (required)
1. **Discussion first, mock-up second, build after her yes.**
2. **Mock-up at 390 px first (draw the first 390 × 844 screen exactly), then laptop.** Real data from today; outside names replaced ("an LP"); anything not built yet tagged "planned".
3. **A redesign mock carries a "Nothing-lost checklist"** (built from the live screen, every section expanded) so no field or button silently disappears.
4. **Operator walkthrough before she sees it.** Act as a 60-year-old on an iPhone who has never seen it; tap through each daily task; fix whatever makes them stop, guess or scroll; list the fixes in one line.
5. **Run the checklist below on the mock, and again on the built page at 390 px.** The first live read always finds copy and count defects (#192, #193): fix them the same day.
6. **Her rulings go on the mock as a numbered, dated box** ("Your rulings, 31 Oct") so the build quotes them.

## The "looks expensive" pass (every public page, before it is shown)
Her yes 23 Dec 2026, from a saved reel on what makes an AI-built site look cheap. Look at the real page at 390 px and on a laptop, and answer each:
1. **Say what you sell**: a stranger can name it from the first line alone.
2. **One real photo or the real product** on the first screen. Never invented people shown as customers.
3. **One accent colour, taken from that picture** or from the brand. The brand wins.
4. **One main button per screen**, named for what happens next ("Get my plan", never "Learn more").
5. **None of these**: a background or text gradient, a glow, an "AI-powered" badge, emoji cards, a row of identical icon cards.
6. **Glass or blur once at most.** The logo can simply be the name, set well.
7. **No orphan word** alone on a headline's last line, at both sizes.
8. **One made-by-hand detail**: words behind the subject, a fine corner detail, or one scroll moment that switches off with reduced motion.
9. **Real numbers only**: one we can source, or none. "Spots left", timers and counts appear only when they are true and live.
Lines 1, 2 and 4 are for selling pages (home, landing, product, pricing); question and article pages follow the page shape in `search.md`, and legal pages skip them. A brand's approved design and its locked headings win over any line here, except three that nothing overrides: no invented people shown as customers (2), motion off under reduced motion (8), and real numbers only (9). If a locked heading fails line 1, fix it in the line under it and tell the owner; never change the heading.

## 1. What comes first
- **Line 1 answers "does anything need me?"**: `Sat 31 Oct · 6 need you · 1 of 6 done`. WHY: the old page "contradicts itself four times".
- **One count, computed once, read everywhere** (summary, tab badge, email).
- **Her work first, reading second, reflection last**: summary → alarm banner (only if real) → the tickable list → reading excerpts → "Coming up" / "Done for you" folded to one line each.
- **Excerpts, never the whole thing**: headline + a 1-minute summary + "Show full briefing ▾" or "Open the app for more ›". WHY: the full briefing was 3½ phone screens.
- **Reality first, context second**; a calm "nothing is waiting" line never leads.
- **Anything the team can fix stays off the owner's screen** ("anything an employee can fix is theirs"); it lives on a Systems/Alerts page with every button kept.

## 2. One list you can tick
- **Things to do are ONE list, never tiles**: circle · title + one grey sub line · one action on the right ("Open ›", "Edit ✎", or Call / Text on a contact card).
- **Tick = circle turns ✓ and stamps the time; the row never moves.**
- **Sub-items sit indented inside their parent**, each with its own small circle.
- **A row that ticks itself says how**: "Ticks itself when you agree the day."
- **Every recommendation carries "Why: …" in one line**; a row that cannot say why comes off (a validator checks it; "id rather the capital tab just not list buyers like this").
- **Comparing like things is a table on a laptop and one labelled card per row on a phone** (`table.phone-cards`, `td[data-label]::before`). Cards are for reading blocks only.
- **Unhandled items carry until answered**, with a true age ("waiting 17 days"); handled ones never carry.

## 3. Colour means one thing
| Colour | Means | Never |
|---|---|---|
| Red | a real alarm that is hers and nobody else can clear; thin banner at the top, one line, "Open ›" | housekeeping, a team problem, a budget note, an unticked box, a cancelled job |
| Gold | encouragement, a nudge, "this is yours, go"; links are gold-deep text | an alarm |
| Green | done, safe to send, all clear ("✓ 8:12", "✓ Send as is") | decoration |
| Plain empty circle | not done yet | any colour |
| Yellow | a gap to fill ("Fill this in") or a "Did this happen?" with a one-tap answer | an alarm, an email subject |
| Grey / muted | the quiet option, inactive, cancelled ("Not now", "Default") | anything urgent |
- **Escalation is gold → red by time, never by mood** (e.g. gold while days are left, red on the last day).
- **No streaks, scores or red numbers on personal pages.**
- **Every colour is a token in one `:root` block; no hard-coded hex after it** (guards `design-tokens.mjs`, `css-variables.mjs`).

## 4. Type: four sizes, three faces
- **Four ordered levels; a heading is never quieter than what it introduces**: 1 = 21px/600 (the block's own answer) · 2 = 18px/600 (section) · 3 = 16px/600 (sub-heading) · 4 = 15px/400 (body). Her words: "headings should be bold and have diff visual weight than the normal text". Guard: a type-scale validator.
- **Supporting sizes only**: sub lines 13px muted; small uppercase section labels 12px, letter-spacing .12em.
- **Hierarchy from weight, size and space alone** — no colour, rules, boxes or badges to rank text.
- **No bold inside body sentences on a screen.** Her words: "some bold stuff that i feel like should not be".
- **Faces, one job each**: serif for headings and spoken lines; sans for body and every control (Karla / Inter); mono for numbers and the small uppercase labels (IBM Plex Mono). A script face is wordmark only, ≥32px.
- **Ink is never pure black on cream** ("reads as a printing error").

## 5. Words
- **Every action says what it does, with a direction glyph**: "Open ›" leaves, "Show more ▾" / "Show less ▴" expands here, "← Back to Today", "✕ Close", "+ Add to today". No bare chevrons or icons.
- **Outcome words, not system words**: "Look at 9 buyer leads the research agent found", not "Review 9 candidates".
- **Names, not roles or code names** ("the research agent found", never "your analyst").
- **Primary buttons are calm** (plain green outline), never uppercase mono.
- **Money and maths in words, identical on every surface**: "180 due (130 + 50 refundable deposit)", with the currency sign in the real copy.
- **Dates in her clock and plain**: "Wed 4 Nov, 8:00", "waiting 17 days"; label the zone when it differs.
- **Banned on her screens**: file paths, repo or workflow words, PR numbers, "§5.3", UTC stamps, ids, index numbers, "UNKNOWN", `[object Object]`, glossary links ("needing a glossary is the problem").

## 6. Empty, zero and loading
- **No empty cards**: a section with nothing in it is not drawn; one green "All clear today: nothing is waiting on you." when the count is 0.
- **A list part that stays says one plain line in place**: "Nothing new needs you here this morning."
- **Didn't load ≠ empty**: a missing report says why on its own card, with the button to fix it there ("Run now").
- **Lists speak while loading** (a reviewer check: the old validator found 0 lists and retires with the chassis); a missing value is named ("not tracked yet"), never guessed.
- **No guilt lines with nothing to do; counts never claim days before tracking began.**

## 7. Moving around
- **Bottom tab bar: at most four primary tabs + "☰ More"** opening a labelled panel above the nav. WHY: "Nine tabs in two rows took ~250 of the phone's 844px".
- **"← Back to <home>" on every other screen; "← Back" inside sub-pages; "✕ Close" on every overlay; Escape closes.** Home is named ("Main page: Customers"), because a Home Screen icon has no browser Back.
- **Overlays are bottom sheets** (18px top radius, 35% scrim, max 92vh), not new pages.
- **After any action or overlay, land on the same row, same scroll.** Results show in place; nothing jumps.
- **Alarms are a thin banner linking to the item, several at once** ("⚠ 3 to check first: … Open ›"), never a card moved to the top.
- **The one thing she does from anywhere is a floating pill above the nav** ("✎ Tell <agent>"), never a box pushing the list down.
- **Pickers and filters are pull-downs**, not bubble rows. **Deep links for every detail** (`/?tab=<tab>&item=<id>`).

## 8. Editable defaults
- **Fill in a sensible default labelled "Default"; she edits only if she wants.** Grey-filled text is the default; typing over it makes it hers; empty keeps the default.
- **Edit screen**: ▲ ▼ to move · "Remove" asks once ("Yes, remove" / "Keep") · "+ Add an item" · "Save as my default" (primary) · "Just for today" · "Reset to default" apart at the bottom.
- **Every setting has a reader**: an edit on screen must change what the job actually does.
- **Destructive actions sit apart, labelled, and confirm in-page first.**

## 9. Phone, laptop, dark
- **390 px first; the laptop is the same single column centred (~560px).**
- **Nothing scrolls sideways**: labels `min-width: 8rem`, values wrap under them, `overflow-wrap: anywhere` on user text. Guard: a phone-layout e2e spec.
- **Tap targets ≥ 44 px** (fail under ~36 px).
- **Dark mode is required on artifact and mock-up pages**: warm near-black ground, cream ink, brighter gold, soft red on a dark red wash, via `prefers-color-scheme` plus `[data-theme]` (block in references).
- **On app screens dark mode is optional, unless the project already has it** (then every new screen keeps it).

## 10. UX laws (her ask 22 Nov 2026: "add the ux laws"; source lawsofux.com, all 30, tested or folded)
Each is a pass/fail on the REAL screen at 390 px, never a style note. Measured targets keep the ~25% margin: inside it, ship with a note.
- **Fitts**: the main action is the largest target near it, in easy thumb reach; size per §9. Fail: a primary button smaller than a secondary one.
- **Hick**: the screen's next step offers ≤ 4 equal choices (our number; the tab bar's 4 + More counts as 4; rows of a list with their own action do not count), with the recommended one marked. Fail: 6+ same-weight choices for one decision with none recommended.
- **Miller / Chunking / Working memory**: long content is chunked into labelled groups; nobody has to remember something from one screen to use it on the next (the code, choice or total is shown where it is needed). Fail: a long unlabelled list, or "note this number" before moving on. No item count is a limit by itself.
- **Jakob / Mental model**: patterns work like the apps people already use (tabs bottom, back top-left, search icon); words and order match how the buyer thinks of the task. Fail: an invented control for a common job, or an internal term shown to a customer.
- **Doherty**: every tap answers in ≤ 400 ms: the real result, or a pressed state plus skeleton/spinner. Fail: no visible response by ~500 ms.
- **Proximity / Common region / Similarity / Uniform connectedness**: things that belong together sit together, in one card, styled alike, or connected (a line, one frame); unrelated things are apart. Fail: a price label nearer the wrong item.
- **Prägnanz**: shapes and icons read at a glance as the simplest form; nothing ambiguous. Fail: an icon people must guess.
- **Aesthetic-usability**: the screen looks finished and on-brand (SKILL.md §4A), and the review still walks every task, because a pretty screen hides usability faults. Fail: a pass given on looks with a task not walked.
- **Von Restorff**: at most one main action stands out, plus the alarm banner when one is real; emphasis never relies on colour alone. Fail: two loud buttons, or a state shown only by colour.
- **Serial position**: the most important items sit first and last in a list or nav. Fail: the money action buried mid-list.
- **Peak-end**: after pay, book, finish or submit, a real ending screen says what happened and what next. Fail: a bare "Success" or a silent return.
- **Goal-gradient / Zeigarnik**: forms or flows over 3 steps show progress and how much is left; unfinished work is shown on return. Fail: a long form with no step count.
- **Tesler / Postel / Parkinson**: the complexity lives in our code: defaults filled, typing accepted loosely (spaces, dashes, caps, pasted text), nothing we already know asked again (saved details only where the product keeps accounts); output exact. Fail: a phone number rejected for its dashes, or "enter date as MM/DD/YYYY".
- **Cognitive load / Choice overload**: one job per screen (one list counts as one job); three or more options are compared side by side as in §2 (table on laptop, labelled cards on phone), with the recommended one marked. Fail: plans or prices described in paragraphs.
- **Selective attention / Banner blindness**: nothing that matters looks like an ad or a promo, or sits beside one; the alarm banner (§3, §7) is the only banner. Fail: the key notice styled as a promo strip or placed next to an ad.
- **Flow**: nothing interrupts a task in progress (no popup, upsell, rating ask or modal mid-flow). Fail: a prompt that breaks a checkout or a form.
- **Paradox of the active user**: it works with no reading: no tour, manual or tooltip needed for the first job. Fail: a first screen that needs instructions.
- **Pareto**: the 20% of actions used most get the first, biggest spots. Fail: settings above the daily action.
- **Occam**: no element without a job. Fail: a control or block nobody needs for the task.
- **Cognitive bias**: never used against the person (no fake scarcity, pre-ticked boxes, confirmshaming, hidden costs; risk.md). Fail: any dark pattern.
- **Folded, not separate lines**: Postel/Parkinson into Tesler, Working memory and Chunking into Miller, Mental model into Jakob; the rest of the site's 30 (Peak-end, Zeigarnik, etc.) each have a line above.

## Checklist (mock-up, then built page)
- [ ] Line 1 answers "does anything need me", one count everywhere
- [ ] Work list first, one list, every row tickable with one action and a why
- [ ] Red only for her real alarm; gold nudges; plain circle for not done
- [ ] Four type sizes, three faces, no bold inside sentences
- [ ] Every button says its outcome; no jargon from the banned list
- [ ] No empty cards; "did not load" said, never shown as all clear
- [ ] Bottom tabs + ☰ More; Back/Close everywhere; lands on the same spot
- [ ] Defaults labelled and editable; destructive actions apart and confirmed
- [ ] 390 px, no sideways scroll, 44 px targets; dark mode on mock-ups (and on app screens if the project has it)
- [ ] §10 UX laws walked on the real screen: each law pass/fail, the fails fixed

- **Shipped examples first (10 Nov 2026):** before any app screen that earns money or keeps people is drawn or built, first gather 3 to 5 real examples from free, no-account sources, structure only, this business's brand on top. Applies to every app, new or existing.
