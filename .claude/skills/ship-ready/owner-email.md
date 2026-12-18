> Section of the `ship-ready` skill (was the `owner-email` skill). When: How to build any email sent to the owner or to an operator by a job, agent or app (morning emails, weekly roundups, problem/repair reports, decision cards, operator to-do lists). Use when writing, changing or reviewing a sender, its template, subject, layout, size, plain-text part or dedupe — in any repo. Not for outreach to outsiders (that is outreach-voice).

# Owner email

Origin, her words (22 Oct 2026): "U need to fix the massive problem of all the emails from the [OS]
agents being confusing hard to read hard to understand. Lots of jargon not formatted well." Nine emails
in two days: raw Gmail ids, shell commands, /api paths, PR numbers, UTC times, "Needs a look" next to
"Nothing needed", one bounce line three times, a "Stopped" email three hours after the fix.

The one layout and gate: one shared mail module per OS, used by the morning email and every operator
email. Approving by reply: load `reply-to-approve`.
Rules: follow the repo's `AGENTS.md` and the OS's own rules file (proving: Rule 0) and the `personal` brain's Voice + Settled decisions; this skill is only the how-to.

## One email per rhythm
- **Write a section into the existing rhythm email; never start a new email.** WHY: "ONE morning email from the [agent] (06:40)". Mondays add "This week" to the same email.
- **Section files**: one JSON per section in the morning folder on the Mac = `{ section, at, decide[], rows[], lines[], link, credits }`. A stale (`STALE_MS`) or unparsable file is skipped AND named in the run log, never shown half-read.
- **Problem and repair news is one line in "Done for you"**, not its own email, unless she alone can act.

## Order and subject
- **Line 1 says what happened in everyday words.**
- **Line 3 is exactly "Decide (N)" or "Nothing to decide — this is just so you know."** `plainProblems` holds the email otherwise.
- **Then: new since yesterday → briefing (top five) → Done for you → the operator's list → the sender's name once → a tiny postscript at most.**
- **The subject is a count summary**: `Saturday: 3 decisions, 5 new deals, the operator's list` or `Saturday: nothing to decide`. No brackets, ids, shouting capitals, repeated names or long subjects (the gate refuses them).

## Decisions
- **The morning email shows EVERY decision; others show three and say "And N more on your Today page."** WHY: 24 Oct, "6 decisions" in the subject, 3 shown.
- **The heading count equals what is shown.** Decisions are pooled across senders, highest `priority` first, and never cut for size.
- **A decision card carries the whole context**: a question as title · who, with full address · what they said, quoted · the history · the outgoing words verbatim · one-tap buttons · a link to its own screen · `Reply "N: …" to this email to answer this one.` Her words: "I should see all in email and a copy of those emails that are to be sent and the full email address of the person and context".
- **A match or a lead is never a decision**; Decide holds her own moves only.

## One record, three doors
- **POST the whole morning to the app before sending; each item links to `/?morning=<day>&item=<id>`** with a stable id (`itemId(kind,key)`, sha256 → 10 chars). WHY: "The email, Today and the item screen read one record and cannot disagree."
- **If the post fails, open a fix job** ("The morning email's screens were not saved"); never send dead links.

## Size: the 80 KB cap
- **Budget 80,000 bytes of HTML** (`EMAIL_HTML_BUDGET`, pinned by a test). WHY: Gmail clips at ~102 KB and hides the bottom half ("never risk the size limit", 24 Oct).
- **Long reads show a top five and a link**: "Read the full briefing →". Long lists cap (deals 10, found 8) with "See all N on <screen> →".
- **Over budget, cut in a fixed `CUT_ORDER`** (prospect email words → helper lines to three → deal rows to five). Decisions are never cut.
- **Styles go on the wrapper, not on every `<p>` and `<a>`** (bytes).
- **Comparable things are one grid** (Company | From → To | Fit | Open ›), best first, capped, "(+N more)". A ⭐ only when every star test in the grid's `STAR` list holds.

## Plain text and HTML
- **Every email sends HTML and a real plain-text part.** Phone width ≤ 600 px, single column, no JavaScript (Gmail strips it).
- **Every button survives into text as `  <label>: <absolute url>`, `tel:` and `sms:` included.** WHY: the plain text once dropped 📞 Call (20 Oct).
- **HTML may fold a long read in `<details><summary>Show the emails ▾</summary>`; the text part writes everything out.**
- **Operator mail shows first name + last initial; a phone number only inside a Call/Text link.**

## No code words
- **One jargon list (`JARGON`, each entry `ban`, `plain`, `sample`) and one gate for every sender, Mac or Worker.** Refused: Gmail ids/hex, commands, `/api/` links, PR numbers, `#tags`, UTC times, "I could not read", 3+ bare links.
- **Times in her clock**: "9:05 am".
- **Job codes ride in a custom `X-…-Ref` header**, recorded against the Message-ID her reply quotes; never in visible text.
- **"Open the email itself" = a Gmail search link for its subject** (`gmailSearchLink`), never a bare id.
- **A held email becomes a fix job, never a send.** Guard: the email-plain validator runs blurred copies of the bad emails (each must fail) and a sample of every sender (each must pass).

## Problem emails
- **Three labelled parts: "What happened:" (repairs: "What broke:") · "What we did:" · "Status:".** The gate holds one missing a part (`PROBLEM_PARTS`).
- **Send only once the fix is running**; if the generated text fails `ownerTextProblems`, fall back to stock sentences (`repairDoneMail`).
- **A Decide button comes first only when she alone can act.**
- **One fix job per failed job family**, so two failures never become two emails.

## Rule 0 lines
- **A source that failed says so in one plain line and opens a fix job**: "The operator's list did not load this morning; the team is fixing it."
- **"All clear" only when the data loaded and is empty** — never while a red item exists.
- **Check a stale section card against the live record before asking** (a retired template was once put up for approval).
- **A send failure is a named stop**: `NAMED STOP [SEND_REFUSED] "<subject>" was not sent: …`, exit 9.

## Told once
- **Keep a memory of keys and first-shown day** (pinned by a test).
- **Done for you: shown once ever, one sentence each, max three, then "+N more on Today ›".** Her words: "no need to repeat ever and do not use a lot of space i wont focus on that as much".
- **A decision already shown becomes one thin line, kept until answered and not recounted in the subject**: "Still yours to answer: <name> · 4 days · Open ›". Her words: "should be a thin line not taking up much space after the first time".
- **Send once per day**: a `sent-<day>` marker, or claim the day atomically before sending (`ON CONFLICT … WHERE value <> excluded.value`) and release it if the send fails.
- **One suppression list read before any sender sends**; our own DNS (SPF/DKIM/DMARC) failures are never suppressed.

## Personal sections
- **Trim to the approved sample**: a few one-line items, month counters, one link "See the full … →". Tone per the `personal` brain's Voice.

## Checklist before a sender ships
- [ ] Is there a rhythm email already? Write a section into it.
- [ ] Line 1 what happened; line 3 "Decide (N)" or "Nothing to decide — this is just so you know."
- [ ] Every decision shown with who + full address, their words, history, outgoing words verbatim, buttons, own-screen link, reply hint
- [ ] Subject is a count summary that passes the gate
- [ ] HTML + plain text; every button (tel:/sms: too) in the text; ≤ 600 px; no JS
- [ ] Under 80 KB with a cut order that never cuts decisions; long lists end "See all N →"
- [ ] Passes the email-plain validator; a held email opens a fix job
- [ ] Told once: FYI once ever, seen decisions as a thin line, one send per day
- [ ] A failed source is one plain line + fix job; "All clear" only from loaded, empty data; a send failure is a named stop
- [ ] Problem email: What happened / What we did / Status, sent once the fix is running
- [ ] make-it-calm wording and colour meanings hold; hostile-review the real email before she sees it

- **Sent mail is checked for a bounce** (her catch 28 Nov 2026: three kit zips bounced because Gmail blocks archives holding scripts, and nobody looked): after any send with an attachment, search `from:mailer-daemon newer_than:1h`; a zip holding .sh/.js/.mjs goes as a Drive link, never attached.
