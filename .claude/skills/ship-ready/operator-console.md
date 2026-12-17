> Section of the `ship-ready` skill (was the `operator-console` skill). When: Patterns for a console a non-technical operator runs every day (bookings, jobs, requests, invoices, payments, a morning to-do email). Use when designing or changing an admin page, job/customer cards, step tracking, cancel/done flows, money screens, quick texts or an operator's morning email, in any repo. Load make-it-calm with it.

# Operator console

Learned on a party-rental /admin console: an operator about
60, on an iPhone, opening it from a Home Screen icon. Every rule below is a correction she had to ask
for. make-it-calm holds the look (colour, type, nav); this holds the working parts.
Rules: follow the repo's `AGENTS.md` and the OS's own rules file (merging and deploying: live records) and the business brain's Voice + Settled decisions; this skill is only the how-to.

## Mock-ups: "Now vs Reimagined"
- **Two phone columns at 390 px: "Now (what <operator> sees)" with red margin notes on the pain, and "Reimagined".** WHY: she approves differences, not designs.
- **End with "What changed, and why"**, one bullet per change naming the pain ("Today it's two taps deep").
- **Add "How it behaves"**: when each button shows, undo, what the email does, ordering. WHY: those are the questions she'd ask after the build.
- **The PR body quotes the mock-up's name and its trigger**; the doc gains a dated section and one named validator, proven negatively (e.g. `validate:admin-endings` 251 → 351 checks).

## The card (one card = one job)
- **Header = who, what, when, and how long they've waited**: "Customer 4 · service", then "Asked Sun 25 Oct, 12:06 PM · 2 hours ago". WHY: she triages by age. (`functions/_lib/card-told.mjs askedWords`)
- **Call / Text top right at every step**, as `tel:` and free `sms:` links.
- **The step bar shows only the current step and settled ✓ chips**: "Step 1 of 6: call back". WHY: six chips read as six jobs.
- **ONE "Next step" box: one sentence, one big button.** Everything else sits under ONE "More about <first name>" with its contents in brackets "(contact & ID · money · notes · everything they wrote)".
- **The tool needed DURING the step is that step's big button**, on the first phone screen (#139: the walk-through checklist had been below the fold).
- **What the customer already told you is always visible; blank and "Not sure yet" answers hide.** WHY: hidden answers got asked again on the phone.
- **Decisions are inline buttons, never a dropdown**: "Yes, book it" · "Not yet" · "No, put it away", date pre-filled with a small "change".
- **Bottom row = the money action + the exit**: "📄 Invoice draft: $X · Check and send" beside "✕ Cancel this job" (grey outline, confirms first).
- **Stable orientation numbers**: "Customer N", oldest 1, newest highest, across ALL active cards so a filter never renumbers.

## "Still to ask"
- **The unanswered questions show as chips, and the same list fills a ready text**: "💬 Text <first name> the questions (3 still to ask)" → an `sms:` body with only the missing questions, numbered 1, 2, 3, in the operator's voice. One source, two surfaces (`functions/_lib/quick-texts.mjs smsHref`).
- **Quick texts**: a blank first, then "Best right now" (3 picked by step), then "All texts for this job ▾" folded. Unknown values read "__" with "Fill in the blank before you send." Sending logs "Texted: <title>" on the card.
- **Every operator-voice text ends with a fixed sign-off on its own line.**

## Steps are worked out from what happened
- **Derive each step from facts on read (invoice sent, payment row, booking made); store only human answers** ("Called back", "Yes, book it"). WHY: doing it anywhere ticks it everywhere. (`functions/_lib/steps.mjs`, `progress.mjs`)
- **A later fact ticks earlier steps, and undoing it brings them back**, because nothing was written. Guard: `validate:admin-step-tick`.

## Ways a job ends
| Ending | Means | Shown | Undo, same spot |
|---|---|---|---|
| ✓ Done | it happened, settled | "✓ Done (N)" group, faint ✓ | "Not done after all (undo)" |
| ✕ Cancelled | not happening | "✕ Cancelled (N)" group, folded, grey ("a cancelled job is not an alarm") | "↩ Not cancelled after all" |
| Put away | out of the way, changes nothing | bottom section | "Bring back" |
- **Keep `prev_status` so undo restores exactly** (`functions/_lib/admin-endings.mjs`).
- **Every ending is available on EVERY card state**, guarded with a negative test (#132: a put-away card had no cancel; "no cancel on put-away → 16 failures").
- **Done is quiet**: it drops out of the morning email, callback list and alarms.
- **After any action, land on the same card with a banner and "Show me ↓"**: "✓ <first name> is done. She moved to the Done group. Show me ↓". (`cardAnchorFor` in `functions/_lib/admin.mjs`)

## Money confirm screens
- **A cancel asks what really happened to the money, in-page, no pop-up.** Nothing paid: "Cancel <first name>'s job? Invoice N is voided, so nothing is owed. <first name> is not told. You can undo this." Money in: "They paid $X. What happens to it?" → "I refunded the $X" · "I'm keeping the $X" · "I refunded part of it…" · "No, keep the job".
- **Recording a payment from a reminder is confirm-first**: "✓ They paid the deposit" is the first button; the screen pre-fills the amount still owed, today's date and the payment method; "Opening the screen saves nothing"; only "Yes, record it" writes.
- **Email links open GET confirm screens that change nothing; only the POST acts** (mail scanners prefetch). (`/admin/confirm-done`)
- **Undo never deletes money**: a removed payment gets `voided_at` and shows "removed".
- **Auto-draft, never auto-send**: "Made from <first name>'s request. Nothing has been sent. Check the price, then send."
- **Lines she typed are never overwritten** by a rebuild; a sent or void invoice is never touched.
- **Presets are previews**: lines, what comes out, new total → "Use these lines" / "Cancel"; prices live in one data file.
- **A pasted list reconciles**: "Your list said $X. The lines add up to $Y ✓".
- **Show the plan numbered, not "$X due now"**: "① Deposit · now $X, ② The rest · by Wed 28 Oct $Y"; paid steps turn green with the date.

## One balance function for every surface
- **One function computes the balance and one function words it**; the card, invoice page, email, text, PDF, morning email and money tab all call them (`ledger.mjs balanceOf / dueWords`).
- **Guard renders every invoice shape on every surface and fails if any two disagree** or anything says "Paid in full" with money left (`validate:admin-balance-one`). WHY: #131, "Still owed" read zero beside a sent unpaid invoice.
- **One view model for every rendering of a document** (page, HTML email, text email, PDF, SMS) so no surface drops a field (`functions/_lib/invoice-view.mjs`; #140 lost line notes).
- **Keep an exact copy of what was sent** ("What we sent ✉"), in an additive table.

## Lists and navigation
- **One thin week line instead of a stats panel**: "This week: N new · last week M", names tappable.
- **"NEW" clears on any touch** (open, any button, the email link) and is stored, not guessed.
- **Phone folds secondary panels ("· Tap to open ▾"); laptop opens them.**
- **Expandables look like buttons**: full width, 48 px, "Show more about <first name> ▾". WHY (#107): the operator could not tell it opened.
- **Filters are a labelled pull-down with counts, and the choice is remembered.**

## The operator's morning email
Order, sections shown only when non-empty, numbered 1..N with no gaps:
1. "Good morning, <name>" + "Here is what needs you today, in order."
2. **⚠ CHECK THESE FIRST** (red box): each a question with one-tap answers — "Are <first name>'s games back?" → "✓ Yes, they're back" · 📞 Call · Open card. Only red reaches the subject ("⚠ 2 not back yet · ").
3. Today's jobs → Call these people back → Set a time → Book it or decide → Money → Tomorrow → Your week (Mondays).
4. One quiet "Tidy up: N steps to tick off" line, never in the subject; then calm FYI boxes.
- **Each section opens with a one-sentence why**: "They sent a request and have not heard from you yet."
- **Never say the same thing twice across sections.** Empty day: "All clear today", never while a red item exists.
- **Send once per local day** (claim the day before sending, release on failure). Mechanics: `owner-email.md`. Example: `functions/_lib/todo-email.mjs`.

## Safety
- **Raw timestamps become local words on screen only; stored rows never change.**
- **Mock-ups use real data shapes; names, notes and house numbers blurred in anything committed.**
