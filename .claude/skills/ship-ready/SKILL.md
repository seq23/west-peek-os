---
name: ship-ready
description: The ONE master skill for quality — the veteran's bar for anything a person will see, hear, use or receive (app, website, page, screen, dashboard, admin console, video, thumbnail, image, social profile or post, YouTube channel, email, PDF, deck, store listing, pin, cover), plus launch-ready for anything new, design ("make it calm"), hostile review, mock-ups, security, speed, SEO / AEO / GEO search readiness and page shape, owner emails and operator consoles. Use before building, before calling it done, before land, before anything goes public, and when she says "make it calm", "hostile review", "security check", "search readiness", "the grid" audit or "launch".
---
<!-- methods-sync: copied from the shared methods library (seq23/seq-bin methods/ship-ready at 44afcd58f6cc). Do not edit here: change the method in seq-bin, or this repo's add-on in skills/addons/. --># Ship-ready (the veteran's bar)
Rules: the repo's `AGENTS.md` and the OS's own rules file (the bar) and her ruling in her own brain (named in the add-on below) → Settled decisions, 19 Nov 2026 "VETERAN QUALITY BAR, HANDS-OFF". This skill is the how-to.

## How we keep quality (the grid — her ask 6 Dec 2026: "all the things we do to keep our quality top notch consolidated")
The Products & Quality page is built from this table by `~/bin/products-quality.mjs`, which FAILS if a row marked `code` has no check at its Proof (file::pattern). Change a check → change its row here, same PR.
<!-- quality-grid:start -->
| Mechanism | What it checks | Enforced | When | Catches "not worth the price"? | Proof |
|---|---|---|---|---|---|
| BUYER BAR | a brief for anything sold names its price, buyer, what they compare it to and the hand-made sample | code | before build | yes, at the start | ~/bin/quality-gates.mjs::buyerBarProblem |
| ASKED FOR | the brief quotes her words | code | before build | no | ~/bin/brief-gate.mjs::ASKED FOR: |
| EXPERT POV | the brief names the field's veteran | code (line only) | before build | partly | ~/bin/brief-gate.mjs::povProblem |
| CUSTOMER POV | the brief names a real buyer in a real moment | code (line only) | before build | partly | ~/bin/brief-gate.mjs::customerPovProblem |
| ENTAILS | everything the ask fully means, 2+ parts | code | before build | no | ~/bin/brief-gate.mjs::entailsProblem |
| SCOPE and REVIEW CLASS | what is in, and whether a reviewer is needed | code | before build | no | ~/bin/brief-gate.mjs::REVIEW CLASS |
| Fresh review | money, private-data, store, launch, outreach and delete work is read as expert, customer and lawyer: by a fresh helper or reviewer agent, beside CI (28 Dec 2026); the coordinator lands it | code (by class; land --owner clears it after the review) | before merge | partly | ~/bin/land::REVIEW_REQUIRED |
| ship-ready skill | the veteran's bar for anything people see | habit (I load it) | build and review | partly | - |
| Tests and CI | the code does what it should; land never merges on red | code | every change | no | ~/bin/land::NOTGREEN |
| Self-review proof | a PR that changes live behaviour has a `## Self-review` section with real lines (each claim and the command that proves it) | code (that the section has real lines) | before merge | no | ~/bin/land::SELF_REVIEW_MISSING |
| Asked for → done | every part of her exact words is ✅, ❌ or not built, quotes matched to her messages | code | merge | partly | ~/bin/quality-gates.mjs::ASKED_FOR_NOT_HER_WORDS |
| Buyer read at merge | a PR to a repo that sells carries a fresh buyer read (14 days) | code | merge | yes | ~/bin/quality-gates.mjs::BUYER_READ_MISSING |
| Outcome and Not built | what the change should produce live, and what was cut | code | merge | no | ~/bin/land::NOT_BUILT_UNDECLARED |
| Clicked through | a changed screen was clicked in a real browser | code | merge | no | ~/bin/land::NOT_CLICKED_THROUGH |
| Finished means finished | every left-out item says why; a job with an open step or phase is never marked finished | code | merge and after | no | ~/bin/job-steps::def status_line |
| post-land-check | it works live the next day | code | after merge | no | ~/bin/post-land-check::. |
| The paid-report product structure checks | each Blueprint: sections, wording, sources cited | in that product's own repo (its code; not checkable from this grid) | every change | no | - |
| The paid-report product BUYER READ | "worth its price?" on the rendered PDF | in that product's own repo (its code; not checkable from this grid) | each test batch | yes | - |
| Read every output before paying again | every output of the last paid batch read, every finding fixed in one commit | in that product's own repo (its code; not checkable from this grid) | before the next paid batch | no | - |
| Checkout off until 5/5 yes | nothing is sold before readers say yes | manual switch | launch | yes | - |
<!-- quality-grid:end -->

**One skill, section files.** Read this page always; open a section file only when the work touches it (each load re-sends its text, so never open them all):
| File | When | Was |
|---|---|---|
| `design.md` (+ `design-references/`) | any screen, page, dashboard, console, owner email | `make-it-calm` |
| `search.md` | any page, content, schema, sitemap, indexing, "the grid", the Monday audit, "why isn't X ranking" | `search-readiness` + `page-shape`, word for word |
| `engineering.md` | EVERY code change, any size, any builder: the "build it today?" question, automatic fails, debt, efficiency, patch history | (new 19 Nov 2026) |
| `security-traps.md` (scanners in the seq-bin repo, `security-scan/`, weekly workflow `security-scan`) | every security or legal check; a new trap found anywhere (add a row the same day, it only grows) | — |
| `security.md` | server code, paid endpoints, login/admin, keys, webhooks, "security check" | `app-security` |
| `speed.md` | page speed, Core Web Vitals | `web-perf` |
| `launch.md` | a new business, product, app, channel or site line | `new-business` |
| `app-review.md` | any iOS/Android app before a submit or resubmit (the 13 App Review rejection checks) | — |
| `owner-email.md` | any email sent to her or an operator by a job or app | `owner-email` |
| `operator-console.md` | admin pages, job cards, money screens, an operator's morning email | `operator-console` |
| `absorbed-notes.md` | reference only | `accessibility-ui-review`, `security-review`, `verification-e2e`, `design-router` |
Old skills archived (not deleted) at `~/.claude/skills-archive/2026-11-19/`. Separate on purpose: `brand` and `design-<slug>` (each brand's tokens), `outreach-voice`, `search-loop` (the engine), `repo-conventions`, `new-job`, `fix-and-report`, `growth-director`, `private-data-routing`, `rule-zero-shapes`.

**Her bar, in her words:** "the veteran of 20 years where nothing looks and feels and sounds like AI created it" and "99.99% handsoff". Done means a 20-year veteran would ship it. She never reviews quality, never picks references, never sees a first sample to approve it.

## 1. How it runs
- **The expert, not the checklist, decides "good"** (her words 29 Nov 2026: "i dont want to have to micromanage u. u r supposed to enact the correct POV everytime u do a job so it gives a veteran's touch"; the store screenshots had passed "real screenshots at every required size" with 3–4 per store and a price screen first). Every job names its expert in the brief (`EXPERT POV:`, brief-gate refuses without it): app-store marketer, direct-response copywriter, product designer, tech lawyer, growth lead. The builder studies the top 5 competitors' real output first; the reviewer puts ours beside theirs and fails anything a buyer would pick theirs over. A checklist line is the floor, never the pass. Beside the expert, the brief names its buyer (`CUSTOMER POV:`, brief-gate refuses without it) and the reviewer runs the customer read (§5).
- **Every live public surface gets the same side-by-side read once**, starting with every store listing (5 apps), then the grid's home pages; anything below the top competitors is redone without asking.
1. **The builder never grades its own work.** A fresh helper or reviewer agent reads risky work and anything the coordinator wrote; the coordinator hand-reads small low-risk fixes (28 Dec 2026: "YES make this split perma"). (Exception, her ruling 5 Dec 2026: "its too much to have a reviewer look at each post. she uses her POV and quality bar and POV as a laywer on top too": a content agent's posts, reels, carousels, pins and emails are checked by that agent itself against §6, with no reviewer per post. Code, pages and apps still get the fresh reviewer.) A fresh reviewer (a new agent or a model call with no stake, given only the output, the brand note and this checklist) does the review. The route is the coordinator's choice (CLAUDE.md: no standing rule ties a job to a model); Claude for the first of any kind (first video in a lane, first page template, first app screen set, first post on a channel).
2. **It reviews the REAL output, the way a person meets it:** video frames sampled every few seconds plus the thumbnail at phone size; the live page at 390 px and 1280 px, light and dark; the app preview build clicked through; the email as rendered (HTML and plain text); the social profile as a stranger sees it, logged out.
3. **Verdict:** PASS, or FAIL with each failed item and what a real person would feel ("looks cheap here", "I don't know what to tap"). FAIL → the builder redoes it → review again → second FAIL is a NAMED STOP an agent fixes. Never shipped on a FAIL; never escalated to her unless the fix needs money, her account, a legal call or a public step that can't be quietly undone.
4. **The report says what was looked at** (which frames, which screens, which widths). "CI green" alone is not done.
5. **Every catch she makes becomes a check here the same day,** applied to every brand and pipeline, logged in `~/.claude/rules-history.md` with the date and what she saw.
6. **"Just send it" never skips the review of something going to another person** (her words 22 Nov 2026, after a CLAUDE.md template was emailed to a friend before its review). Her bypass ("ship it / land it") covers code landing; a file, email or page that reaches someone outside gets its fresh review first, even a 5-minute one, and goes out only on PASS. If she wants it skipped, she says "skip the review".
7. **A report or post-mortem answers every part of her ask, each word she used** (her catch 22 Nov 2026: she asked why the weekend was "expensive and slow"; the post-mortem measured only cost and never timed PR-to-live, so the speed fixes surfaced hours later: "what did i say wrong?"). Before writing, list each thing she named (cost, slow, fixed?, gaps, never again) as its own section with its own measurement; the fresh reviewer fails a report missing one.

8. **An agent she talks to (any agent with a persona, any new one) passes "does it feel like talking to Claude" before it lands** (her catch 24 Nov 2026: a content agent was built as a locked form-filler with a fixed list of moves; she cannot build, so the drama carousels approved 22 Nov had no way to exist; her point: the agent should feel like talking to Claude itself, and a persona is only a name, a face and a single aim). Two checks, both judged by a fresh reviewer against HER words, never the brief's:
   - **Before the build:** the brief opens with a plain paragraph, "what talking to <agent> is like" (where she reaches it, what it can do alone, what it brings her), and she confirms it. An agent's design that reads as a menu of allowed moves, a JSON plan for code to carry out, or "say so in a proposal" for anything new is an automatic FAIL: it is Claude Code with its tools plus a persona (name, face, voice, aim), under the same rules and code gates as the coordinator.
   - **Before it lands:** it takes one of her REAL pending asks from idea to done alone (for a content agent: a drama carousel built, reviewed and posted), reached the way she reaches it (the OS's email address or the agent's page in the OS), and its reply reads like Claude, not a template. A reviewer PASS on ledger rows, exit codes or tests alone is not a PASS here.

## 2. Taste references (Claude picks; she never sees them)
- Per brand, once: 5–8 real top-end examples of its genre (shipped apps, leading channels, premium sites), free no-account sources only, structure and mood only. Saved as a link in the brand note's **Bar** line, with one plain sentence of what "good" means for that audience (e.g. a money brand: real old-money luxury: marble, gold, yachts, linen, warm light; never stock-office, never plastic AI skin).
- For money or retention screens (first screen, onboarding, paywall, main list, payments): 3–5 shipped examples of that screen first (Adapty paywall library, Mobbin/Screensdesign/Refero free tiers, top-3 store screenshots). Never a paid plan or a card trial. Structure only; our brand on top; no dark patterns; name the examples in the build notes.

## 3. Launch-ready (before anything NEW goes public)
Nothing new posts, deploys, submits or sends until its launch record passes. Posters, deployers and senders check that record.
The order of a whole launch is in `launch-anything`; this section is the bar its launch review checks.

**Finished means every phase** (parts and rounds too): each one built and walked end to end as each kind of user. List them all as task-sheet steps from the start. "Waiting on someone" counts only when there is no free way round it.

**Social channel** (Instagram, Facebook, TikTok, Pinterest, X, LinkedIn, Threads, Bluesky)
- Profile picture and banner at each platform's exact size, from the brand's logo files.
- Display name, the same handle everywhere, bio in voice, website link, contact email/button, category, location if relevant.
- **The bio link is checked logged-out on EVERY platform, not assumed** (her catch 21 Nov 2026: an app's TikTok had no domain). It names the brand's preferred domain(s) from its brain (or the app store link once live); a profile with no working link is a launch FAIL, for every brand.

**Every social post** (her catch 21 Nov 2026: "are the features that make us better highlighted… with a clear CTA?")
- The plan as a whole features what makes us better (from the brand's research file; the umbrella brain links the research library) where it fits the post: a feature, comparison or launch post makes it plain; a verse, story or tip post doesn't force it in. Judgement, not a rule on every post.
- Where a post asks people to act, the CTA is clear and goes to the site page or app download, matching the bio link.
- Fail only when the plan never shows why we're better, or posts that ask for action have no working destination.
- Business/creator account where it matters; website claimed or verified (Pinterest, Meta).
- Pinned post, highlight covers, or boards with covers and descriptions, or playlists.
- 3–6 starter posts so a first visitor never lands on an empty grid.
- Who answers comments and messages, and a saved first reply.

**YouTube channel**
- Icon, banner (safe area checked for phone, TV, desktop), about text, links, contact email.
- Trailer or featured video, channel sections, playlists.
- Default description and tags template, end screen and cards template, watermark.

**Website**
- Custom 404 and error pages on brand with a way back; favicon set, touch icon, manifest where needed.
- Link-share image and text on every page (checked as iMessage, Slack, LinkedIn, X would show it).
- Header/footer: logo, menu, contact, privacy, terms, disclaimer where needed, current year.
- **Legal basics before launch** (from the saved-links sweep, 16 Dec 2026; the checks are `expert-pov` → `legal-counsel-panel`, items 2–4): an age check where a child could sign up; auto-renewal price, term and how to cancel shown next to the pay button; session recording or replay disclosed before it starts; unsubscribe link and postal address in every commercial email; where users can upload or post, a copyright (DMCA) agent registered with the US Copyright Office and named on the site. The registration is a filing, so it is hers. Fail: any of these missing on a site that needs it.
- Contact route tested end to end (the reply really arrives).
- Analytics recording real visits; Search Console verified; sitemap and robots; IndexNow.
- www → bare domain, http → https, old addresses redirected, no loops.
- **One clear call to action per selling page** (home, landing, product, pricing; gap from her screenshots, 22 Nov 2026): one main action, styled as the only loud one, above the fold at 390 px, going to a working destination; other links visibly secondary. Content and question pages follow page shape (answer first, one next step in the conversion block). Fail: two equal "primary" buttons, or a selling page with no next step.
- **Images compressed at build**: WebP/AVIF (SVG for logos), served near display size (srcset), below-the-fold lazy, the hero never lazy. Targets: hero ~200 KB, others ~100 KB. Fail: a hero over ~250 KB or any other image over ~125 KB, or an image sent at more than ~1.25× its display width.
- **Errors after launch reach us** (no new vendor): Workers have `observability.enabled` set (on by default only for new Workers); every page sends uncaught JS errors and failed fetches to one existing Worker endpoint (small `window.onerror` beacon, rate-capped, no personal data per §4H), which logs them; the daily ops check turns a spike or any new 5xx into a fix-and-report item. GitHub Pages and static Pages sites rely on the beacon plus the uptime check (§4K). Fail: a live site where a 500 or a JS error leaves no record anywhere. These three are standing checks on every live site, not only at launch.

**Phone app**
- Icon at every size, launch screen, name not cut off on the home screen.
- Sign up, sign in, forgot password, sign out, delete account, restore purchases.
- Settings with privacy, terms, support, version.
- Store listing: real screenshots at every required size, description, keywords, age rating, privacy answers that match what the BUILT app and its libraries collect.
- **Screenshots fill every slot the store allows** (her rule 29 Nov 2026: "make as many screenshots as the app store allows for all apps fill it up to max and put our best foot forward -----always use the POV of an expert marketer"): App Store 10 per device size (iPhone + iPad), Google Play 8 phone (+ tablet when supported). Judged as an expert app-store marketer would: the first 3 sell on their own (full, real-looking content, never an empty state or a warning banner), one benefit headline per shot, every main feature shown, one "why us" shot vs the alternatives (claims checked against the risk brain), every language listed. Fewer than the max, or a weak first 3, fails the listing.
- Reviewer notes with a test account and steps to reach paid features; digital goods through the store's own payments; real native value, not a wrapped website; AI disclosure where AI is used.
- Crash reporting on.

**Email sender**
- Real from-name, working reply address, SPF/DKIM/DMARC passing, unsubscribe where the law needs it.
- Branded, readable on a phone and in dark mode, image fallbacks, plain-text part.
- For products: welcome, receipt, password reset, payment failed, cancellation, account deleted — each exists and was sent once for real.

## 4. The bar (every surface, every change)

**A. Every surface**
- Looks like a real company made it: on-brand colour, type and logo; nothing template-default.
- No placeholder text, dummy data, lorem ipsum, TODO, test names, broken or default images.
- Every button and link goes somewhere real; every form submits; one clear next step per screen.
- Phone first, then tablet and laptop; light and dark where the brand has both.
- Names, prices, numbers and claims match across site, app, store, social and email.
- The whole journey walked as a first-timer (section 5).

**B. Images, video, thumbnails, audio**
- Imagery meets the brand's Bar line (luxury means luxury) against its references.
- No AI tells: extra or fused fingers, warped text, melted faces, plastic skin, impossible light, repeated subjects, wrong objects for the topic.
- Subjects fit the topic and audience (people, setting, season, culture).
- Story or scene images show the story's key things (her catch 21 Nov 2026, an app's art: "no donkey no fishes"): the generator names the must-show animals and objects per scene, and the check fails any image missing one.
- People's body language matches their real relationship: parent and child, elder and young, friends, crowd, never couple-like closeness or gazes between people who aren't spouses (her catch 21 Nov 2026: "all the people look like romantic partners").
- No image or subject repeats within a video or across neighbouring videos.
- Right resolution and aspect for the platform; no stretching, cut-off faces or watermarks.
- Thumbnail readable at phone size; text short and big.
- Audio steady, no clipping, hiss, clicks or abrupt cuts; natural pacing; names said right; music licensed.
- Captions present and accurate; every image's source and licence recorded.
- Video: strong first frames, no dead air, ending leads somewhere; title + thumbnail pair, chapters, category, made-for-kids set right, AI disclosure where needed, pinned comment.

**C. Words**
- None of the AI tells: "delve", "elevate", "unlock", "seamless", "game-changer", "in today's fast-paced world", "it's not just X, it's Y", triplets for rhythm, empty hype, the same sentence shape over and over, emoji bullets.
- **Hype hooks are allowed** (her ruling 23 Nov 2026). A bold, attention-grabbing hook on a post, pin, video or ad is never a fail for tone alone; fail it only when it makes a false or unprovable claim (risk brain) or breaks a brand's banned-words list. "Empty hype" above means filler in body copy, never the hook. Taste notes on hooks are logged, never blocking.
- Real specifics (numbers, places, examples), in the brand's voice, short sentences, the audience's reading level.
- Spelling, grammar, one spelling of every name.
- No claim we can't back; health, money, legal and results claims through `~/Brains/risk.md`.
- Error, empty and help text says what happened and what to do next.
- Dates and times in the right zone; prices with currency.

**D. AI-look design tells (ban, with the fix)**
- Default AI fonts everywhere → the brand's own faces.
- Gradient headline text → solid brand colour.
- Indigo/purple tech-startup palette or cream-and-serif template look → the brand's palette.
- Bouncy or elastic motion → short, calm easing.
- Generic stock scenes and glossy 3D blobs → real, specific imagery.
- Identical card grids with an icon on top of every card → content shaped by what it is.

**E. Websites**
- Loading, empty, no-results and offline states.
- Forms: plain-word errors, required fields marked, success message, spam protection, nothing lost on a mistake.
- Cookie banner only where the law requires it; decline as easy as accept.
- Fast on a phone connection: images per §3 Website, nothing jumps while loading.
- Accessibility: contrast, image descriptions, keyboard use, visible focus, big tap targets, readable sizes, headings in order.
- Search shape per `search.md`.

**F. Phone apps**
- Every screen has loading, empty, error and offline versions; a fallback error screen, never a blank or a crash.
- First launch: what it is in one screen; permissions asked only when needed, with a reason; nothing pre-picked.
- Paywall honest; prices right; failed and cancelled payments handled; confirmation shown.
- Notifications opt-in and useful; deep links open the right screen.
- Works on a small old phone, a big phone, a tablet and with large text.

**G. Documents, PDFs, decks, covers, pins, store images**
- Professional cover and first page; fonts embedded; no overflow or orphan lines.
- Page numbers, contents, working links, human file names.
- Print size and bleed right (print-on-demand book covers); pins 2:3.

**H. Security** (fix recipes: `security.md`; the weekly scan and its traps: `security-traps.md`; a hit is cleared by a fix or an allowlist row with a reason, never by a quieter check)
- Security headers on every site (HSTS, CSP, frame, content-type, referrer, permissions).
- No keys in any repo, site bundle or app build; a database a browser can reach has per-user rules (Supabase RLS); third-party keys only server-side.
- Admin behind a real login; never a "hidden URL" as security.
- Anything that costs per use (AI, voice, email, SMS, images) has caps and rate limits.
- Webhooks verify their sender; forms protected against cross-site forgery; any server fetch of a user-given URL restricted (SSRF).
- Inputs checked; uploads limited by type and size.
- New packages checked (real, widely used, not a look-alike name); versions pinned; dependency alerts on.
- Login: attempt limits, safe reset, sessions expire, sign-out ends them, password change signs out other devices.
- Real error status codes (never "OK" with an error inside); public errors show no internals; logs hold no emails, keys, payment data or children's names.
- AI features: outside text (emails, web pages, uploads) is data, never instructions; nothing sends, pays or deletes because of what it read; one test plants an instruction and proves it is ignored.

**I. Privacy, legal**
- Privacy policy and terms match what the product really does; disclaimers where the topic needs them.
- Children's data rules where kids could use it; AI disclosure where a platform or law needs it.
- A working "delete my data" / "send me my data" path; how long we keep what.
- Affiliate links disclosed (FTC); image, music and font licences recorded; trademark check before a name launches.
- Everything risky through `~/Brains/risk.md`.

**J. Money paths**
- Price shown is price charged (tax, currency, trial terms, renewal date).
- Test-mode checkout: success, decline, cancel, refund; receipt arrives; failed renewals handled kindly.

**K. Reliability and the business**
- Uptime check on every live site and app backend; failures reach someone (named stop), never silence.
- Every deploy can be undone in one step, tried once per site.
- Domains and certificates renew automatically; every account has a named owner (her or the company login) noted in the brain.
- Free-tier limits listed per service, with a warning at 70%.
- Outcome alarms: visits, clicks, sign-ups, sales, replies against the last 28 days.
- Agents never run raw bulk deletes or overwrites on live data; work goes through each system's own front door or on a copy, with a backup first.
- Backups restore, proven by a drill.
- Support loop per business: where customer email lands, who answers, how fast, saved first reply, refund handling.

## 5. The reviewer's walk
- **The customer read first** (her yes 4 Dec 2026: "YES: add the customer POV"): be the brief's `CUSTOMER POV` (a real buyer in a real moment), plus 1–2 others the brain names (e.g. a church grandmother on an old iPhone, a teen on Android), and answer `expert-pov` → Customer POV's six questions: stop scrolling, understood in 5 seconds on a phone, what makes them leave or distrust it, would they pay or act, would they tell a friend, their words not ours. **A failed customer read fails the work, even when the expert check passes.**
- Do the real tasks: find us from a search or a post → land → understand in 5 seconds → sign up → pay in test mode → use the main thing → get the email → come back tomorrow → try to cancel or delete.
- Try to break it: wrong input, no internet, back button, double tap, slow connection, a very long name, an empty account.
- At each step write what that person feels. FAIL anything that would make them leave, distrust it, or need help.
- Where an approved mock-up or sample exists, compare each screen side by side (steps, wording, fields, order, logo) on every surface that got it; "it works" is not "it matches". (13 Nov 2026: an app's preview worked but didn't match the approved blend; she found it, not us.)
- Anything people operate that changed is clicked through in a real browser at 390 px with the console open; a script error is a FAIL. (5 Nov 2026: the party-rental request form shipped with a script that never ran.)

## 6. The content bar (posts, reels, carousels, pins, emails)
Her ask 5 Dec 2026: "maybe the quality bar can compare competitors stuff thats out there for quality?" The bar for content is the best work rivals are posting now, not a checklist. Whoever makes the piece (the agent that makes her own posts) runs this before it goes out; §4B and §4C still apply.
1. **Side by side with the rivals' best.** Before making a kind of piece, pull the 3 best-performing recent pieces of that kind from the business's rivals on that channel (the brain's rival map; Meta Ad Library, TikTok Creative Center, the rival's own profile, most views or shares in the last 90 days). Save the links in the run notes. Put ours beside them at phone size: if a viewer would stop for theirs and scroll past ours, it fails. Copy the craft (hook shape, pacing, format, length, captions), never their words, images, music or marks.
2. **Hook in the first 1–2 seconds** (or the first slide or subject line): a person, a problem or a question the viewer recognises. A hype hook is fine (§4C).
3. **Understood with the sound off.** Captions on every spoken line, and the story readable on a phone without audio.
4. **The product is visibly used** when the piece sells the product (her catch 5 Dec 2026, an app's clips: viewers must see the person open the app and talk to their coach). Show the step a person really takes: phone, the app icon, the app open, typing or tapping, the answer. Hold each beat long enough to read, about 5–7 seconds in all. Only what the app really does.
5. **Pacing a first-time viewer can follow.** No beat that matters shorter than it takes to read it; cut filler, not the moment that explains.
6. **Made for the platform.** The platform's own size and safe zones (9:16 video, 4:5 or 1:1 feed, 2:3 pins), its normal length for that format, the platform's licensed music library only.
7. **The right person on screen.** The audience the brain names (founders, not athletes, for an app, her catch 5 Dec 2026), cast and culture as the brain says, real life, never stereotypes.
8. **Labels.** "AI-generated" where a platform or the law needs it, "Dramatized story" on dramatized stories, the persona disclosed as AI.
9. **The lawyer read.** Every claim checked against `~/Brains/risk.md`; no health, money or results promise; no real person's likeness or name without a release; no rival's name or mark in ads or store keywords; affiliate links disclosed.
10. **One idea and one next step.** One message per piece. Where it asks for action, the CTA goes to a working page or store link tagged by channel.
11. **The customer read** (§5's six questions, as the brain's real customer). A failed customer read fails the piece.
12. **After it posts, the numbers judge it.** A kind that loses to the rivals' benchmark on its first real numbers (holds, saves, shares, clicks) gets one changed version, then the format is dropped. That is the growth card's rule, not a new one.

## Working rules
The working rules (her rulings) live in ONE place: the OS's own rules list, shown on its rules page. This skill holds only its own craft. The text that used to be copied here is archived in `~/.claude/skills-archive/2026-12-06/`.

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

## West Peek OS add-on: ship-ready

These are the West Peek OS specifics for this method and its section files.

### From SKILL.md

- Her own brain, which holds the 19 Nov 2026 quality-bar ruling, is kept in Boss OS and read on the Mac under `~/Brains/`; this repo has no copy.
- An agent she talks to here (Wren, her chief of staff; Walker, Scooter's; any new one) passes "does it feel like talking to Claude" before it lands, reached the way she reaches it (os@ email or the fund's OS page).

### From design-references/tokens-and-wording.md

- Live tokens here: the `:root` block of `src/client/styles.css`, the only place a colour, type size, space, radius, duration or easing is declared; read `docs/WEST_PEEK_DESIGN_SYSTEM.md` before changing any UI.

### From engineering.md

- The monthly "would we build it this way today?" review counts the fund's OS as one of the main systems.

### From owner-email.md

- This method covers senders in west-peek-os.
