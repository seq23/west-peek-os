# Operations — how West Peek OS behaves in production

Repo how-tos that are not obvious from the code, each with the file that owns it. Deploying is
[DEPLOYING.md](DEPLOYING.md); Meet and calendars are [GOOGLE_MEET.md](GOOGLE_MEET.md); outbound mail
is [OUTBOUND_EMAIL_MAP.md](OUTBOUND_EMAIL_MAP.md). Business facts (who the firm sells to, deadlines,
rulings) are not kept here: they live in the West Peek Ventures company brain in Boss OS.

## The Mac's identity

- The Mac (Meet listener and seat claimer) has its own Cloudflare Access service token,
  `WP_OS_MAC_ACCESS_CLIENT_ID` / `_SECRET`. Its id is synced to the Worker as
  `WP_OS_CLAIMER_CLIENT_ID` through `scripts/vault/cloudflare-mapping.json`.
- `auth.ts` resolves `CF_ACCESS_CLIENT_ID` to the browser agent first, so one token can never be
  both. **If the listener heartbeat returns 403, check those three places before the code.** The
  listener runs on the Mac as the launchd job `ventures.westpeek.os.meet-listener`.
- The three Mac pieces (`local-jobs`, `seat-claimer`, `meet-listener`) are always on (KeepAlive).
  When the Mac is offline they log `fetch failed` cycles: that means running without a network,
  not dead. Check `launchctl list | grep westpeek` before treating them as down.
- **A planned restart is one per merge to main, never a loop.** Each piece, when idle, fast-forwards
  the Mac checkout to `origin/main` and exits so launchd starts it on the new code, logged with a time
  as "the repo moved … exiting <code>". The seat claimer and the Meet listener exit 0
  (`EXIT_PLANNED_RESTART`; their plists are KeepAlive true, which restarts on any exit), so a non-zero
  last exit in `launchctl list` for either is a real failure: read `/tmp/westpeek-os-<piece>.err.log`.
  local-jobs exits 75 (`EXIT_NEW_CODE`) because its KeepAlive restarts only on a failed exit, and 78
  (`MAC_WINDOW_MISSING`) when `~/bin/mac-window` cannot answer. A loop is restarts with no merge between
  them: compare the log's restart times with `git log --first-parent origin/main --format='%h %cI'`
  (11 Dec 2026: 9 merges since 10 Dec 11:46 CT, 9 restarts each, each within a minute of its merge).

- **How landed code reaches the Mac (#355).** When idle, `local-job-claimer.mjs` (`pullMainIfClean`)
  puts a clean checkout back on `main` and fast-forwards it; all three pieces then restart
  themselves on the new HEAD (the listener only with no call open). A checkout it cannot update
  (uncommitted changes, a diverged main) rides on its heartbeat as `code-stuck:<why>` and shows as
  the `mac_code` health check, DOWN, which the escalation sends to both partners.

## How work moves

- **The sweep.** `employee_work_sweep` (every 5 minutes, `src/worker/services/workSweep.ts`) claims
  a waiting AI-owned card (the lease is the lock) and ends it DONE or BLOCKED; three failed
  attempts end it BLOCKED. A partner's email session goes first (URGENT ahead), then other URGENT cards, then the
  oldest; every second claim in a tick is the oldest card whatever it is, so batch work never starves. The cron runs one due job per tick (`runDueJobs`, `limit` 1).
- **Stops on our side** (`OUR_SIDE_REASONS`, `src/shared/work/blocks.ts`): `tried_and_could_not_finish`,
  `stopped_part_way`, `nothing_good_enough_to_send`, `the_brief_is_missing` block `who=ENGINEER` whatever the caller
  says and offer a plain retry only. The diagnosis stays in `block_raw` on the Work page, never in a partner's mail.
- **The status line for a fault** (`tellFaultStatus`, `src/worker/services/blocks.ts`): a partner whose emailed ask
  stopped on our side (`STATUS_FAULT_REASONS`: the four above, a refused or busy lane, a refused save, a file that
  would not build) gets one mail: what broke, who has it, the next update time, nothing to answer. One follow-up 24 h
  later, then no more (none when that chief's reminders are off). A lane fault on Scooter's card counts as ours. A
  spend-setting stop, and a stop only the asker can clear, keep their own mail. A status line the mail service refused
  goes on the next sweep (`work_card_notice`, causes `status:<reason>` and `followup:<reason>`).
- **The day-1 note to Scooter** (`src/worker/services/dayOneReask.ts`): a card blocked `who=SCOOTER` for 24 to 36 h,
  with no reminder sent yet, gets one note from Wren in the card's thread; the day-2, 7 and 14 reminders are unchanged.
  A card the system blocks again gets no second note: that needs a person to have answered since the first.
  None when Wren's reminders are off, he gave a date he is back, the card is held or answered, or the stop is ours.
  TLC and Rooms cards get none unless money or a lock-in turns on his answer. Wren's model reads that; unread means no
  note (asked again after 3 h), except on a sponsor decision or the spend setting. A plain card may carry "If you'd
  like, I'll go with X", written on the card too; nothing acts on it until he answers. A failure shows as
  `work_card.reask_not_emailed` on the card.
- **A fault another try cannot change** (`deterministicFault`, `src/shared/work/stuckAlarm.ts`): a failed git or
  worktree command, a missing file or program (ENOENT) and a schema error block on the first try. A 429, a 5xx, a
  timeout, a lost connection and a held git lock are still tried three times. A push the repository refused also
  blocks on the first try, and so does a landing `~/bin/land` stopped because the pull request conflicts with main
  (`FIXED_REFUSALS`): no landing merges main into the branch, so another try meets the same conflict.
- **After a deploy, one try, only if the failing part changed** (`retryFaultBlocksAfterDeploy`,
  `src/worker/services/blocks.ts`). A block records `work_card.failing_side` (`mac`, `worker`, `lane`, `partner`),
  `failing_step` and `failing_code`. `scripts/deploy/production.mjs` tells the Worker what it carries:
  `WP_OS_MAC_CODE` (the git tree of `scripts/`) and `WP_OS_WORKER_CODE` (`src/`, `migrations/`, `wrangler.toml`,
  `package-lock.json`). A `mac` fault waits for new `scripts/`, a `worker` fault for new Worker code, a `lane` fault
  for either; once per card. No code recorded or none deployed is unknown, and unknown is not retried. A card with no
  recorded side keeps the older rule (any newer build). A card the chief was handed, or one held for the developer,
  since it was blocked is never retried this way. Limits: the hash is of what was deployed, not of what the Mac has
  pulled; a fix only in `src/shared/` does not count as a Mac change.
- **Porter's repair record**: one `work_card.porter_repair_opened` event per fault signature while the card that
  opened it is not DONE or CANCELLED (`{repair_id, signature, card, side, step}`); a second card with the same fault joins
  it, and the chief's stuck turn names the id. It is an event, not a card: it is worked only once a chief files it
  (next bullet). If it cannot be written the card still stops once and no id is named.
- **The chief's card tools** (`src/worker/services/chiefCards.ts`): `retry_card`, `reopen_card`, `answer_block`,
  `abandon_run`, `close_card`, `read_eml`. Each change writes a `chief.*` event under the chief's own id with
  `actor_role: "CHIEF"` and what the card held before (that is how a change is undone, by hand: there is no undo
  button). Wren changes any card on any turn (25 Dec 2026). Walker changes on email, page and schedule turns, and on a
  stuck turn only the card it was handed. In a browser Walker still needs Scooter's own ask for each action, and his
  scheduled turns cannot act there (`chiefMayActInBrowser`). Walker is kept to Scooter's cards. Never changed: a held card, a partner decision card. `answer_block` answers an
  engineer's question or the developer's own, and only with a quote found in words she recorded herself (her answer
  on a card, her page message, her authenticated email), and only when a model reads that quote as answering this
  card's question (no reading refuses); it never answers the other partner's question or grants a permission to open
  a page. A website job is not reopened or answered this way. `read_eml` reaches only the cards that chief may
  change. A refused `retry_card`, `read_eml`, `tell_partner` (reminders off) or `read_workspace` (Google refused) carries
  a `reason` naming what to do instead (27 Dec 2026).
- **Closing a card** (`close_card`, 27 Dec 2026): `DONE` with a reason and proof, or `CANCELLED` as a duplicate that
  names the card carrying the work. Wren closes any agent's card, Walker only his own. Refused: a partner's own card, a
  card waiting on a partner, a card with an approval, a live run, a held card, and a partner's ask until the proof names
  a delivery the OS recorded to them (the refusal lists them). A website job only as a duplicate, and not while it is on
  its way live. Nothing is sent or deleted; the event is `chief.card_closed`.
- **A reply on a finished note** (27 Dec 2026): a partner's authenticated reply on a `DONE` or `CANCELLED` daily or
  emailed session card opens ONE new session for that chief (`openReplySession`), tied to the old card and thread, with
  the words in full, one per email. A thanks or a stop opens nothing. A reader that cannot run means act. The other
  partner's reply reaches the chief as a hand-off mark with no power to change anything. The "question after done"
  email is not sent for these.
- **Filing a repair** (`file_repair`): for a card `retry_card` cannot clear. The chief gives the repo file at fault,
  what was seen, what was expected and the proof. The Worker saves one `chief_asks` follow-up per card; the Mac then
  runs `night-repair enqueue-partner` (never `partner-now`), starts a builder for a new note, and records the
  night-repair key on the card (`work_card.porter_repair_opened` and `_claimed`). The card keeps its owner. The work
  sweep (`followChiefRepairs`) gives that chief one turn a day until the card is DONE or CANCELLED, unless a stuck
  turn is already open or was handed in the last day. On the GitHub runner it is refused (`REPAIR_MAC_ONLY`): nothing
  is filed there. It is a card verb like the others: Wren on any turn, Walker on email, page and schedule turns or
  for the stuck card he was handed.
- **Stuck cards are Wren's (25 Dec 2026).** A stuck card goes to a chief in the same sweep cycle. What Wren clears is
  logged `cleared_by: aie_wren`; a fault of ours she cannot clear gets a Porter repair id. A stop that is a question
  for a partner waits for the partner and gets neither.
- **A chief's new words on a stuck card (26 Dec 2026).** `hand_to_chief` from a stuck turn adds them to the other
  chief's open turn and queues a session with them (`added`). While that chief's session is running, or its turn has
  used its sessions or is on hold, nothing is stored and the answer is `NOT_DELIVERED` with the reason. With a chief's
  reminders off, a stuck turn may still `tell_partner` the developer, never the chief's own partner.
- **Both partners (25 Dec 2026).** A calendar invite, RSVP or Google Workspace write by a chief or Walker is read by a
  model first (`services/bothPartners.ts`, called in `effects/executor.ts`): money, a lock-in or the fund deck is
  refused `NEEDS_BOTH_PARTNERS`, and no model answer is a refusal. Mail (replies and new mail) takes two approvals instead
  (`outboundGate.ts`). Not covered: browser actions, and words inside an uploaded PDF or image.
- **A scheduled duty** is a `scheduled_job` row of kind `EMPLOYEE_TASK` targeting an employee, plus a
  `job.job_key === "…"` branch in `services/jobs.ts` that opens the period's card (title-unique per
  week or month); the sweep works the card. Seed it with `INSERT … SELECT … WHERE NOT EXISTS`
  (`tests/seededJobs.test.ts`) and describe it in `JOB_FACTS` (`src/shared/work/scheduledWork.ts`).
- **A duty on her clock.** A `scheduled_job` row with `daily_at_tz = 'America/Chicago'` reads
  `daily_at_utc` as a Chicago wall clock (and `day_of_week` as the Chicago weekday), so the clock
  change never moves it (`computeNextRun` → `nextInZone`, 0193). Use it for anything she chose by her
  clock; a bare UTC hour is 08:00 in winter and 09:00 in summer.
- **The Monday/Tuesday schedule (rebalanced 1 Nov 2026, migration 0288):** Wynn's TLC brand batch
  Monday 08:00 Central; Wynn's Monday roundup from 08:30 Central (`ROUNDUP_LOCAL` in
  `services/tlcRoundup.ts`, sent by the first drip tick after it); Walker's West Peek Productions hire
  search Tuesday 09:00 Central. All three on the Chicago clock.
- **Retiring an employee** is removing them from `src/shared/registry/aiEmployees.ts`, changing
  `EXPECTED_ROSTER_SIZE`, and running `node scripts/seed/generate-ai-employee-seed.mjs`, which
  writes the `NNNN_ai_employee_retire.sql` migration. Rows are set RETIRED, never deleted.
- **"Employee, tell a partner …"** is the `PARTNER_MESSAGE` card kind
  (`src/shared/intake/partnerMessage.ts`, `src/worker/services/partnerMessage.ts`): "Porter, tell
  Scooter: …". Never a hand-written Resend script. Search `git log --all` before deciding a
  mechanism does not exist. **From the Mac** (her ask, 20 Nov 2026): `npm run -s vault:run -- node
  scripts/ops/tell-partner.mjs "Wesley, tell Scooter: …" [--card wc_…] [--private]` opens the same card
  through `POST /api/work-cards` (`partner_message`, read by `parsePartnerMessageAsk`); `--card` sends
  it on that job's thread. It prints the card id, then the subject once the sweep has worked it.
- **A job the Mac opens** (`POST /api/work-cards` as the claimer) is asked for by the one active
  developer (Sequoia), so its employee's replies, questions and finished email reach her.
- **The developer's exact email on any job** (`scripts/ops/developer-email.mjs`, `POST
  /api/work-cards/:id/developer-email`, every card kind since 20 Nov 2026): sent as the card's own
  employee, on the job's thread, to the partner who asked, else the partner the card names; a
  non-partner address, a card naming nobody, or the same words twice is refused. Since 9 Dec 2026:
  `--to <who>` and `--cc <who>` (repeatable; a partner's first name, an address, or `requester`) must
  be a partner already on the card's thread (who asked, the partner it names or copies, who wrote a
  message filed on it, or whom it has emailed), else `not_on_thread` / `not_a_partner`;
  `--thread inm_…` answers that message filed on the card (In-Reply-To its Message-ID), else
  `thread_not_on_card` / `thread_cannot_be_answered`; with `--thread` a file with no `Subject:` line is
  all body and goes under `Re: <his subject>` (Gmail keeps one conversation only when the subject
  matches); `--attach <file|folder>` (repeatable; a folder sends its plain files, not dot files or
  subfolders, and an empty folder is a stop) is capped at 10 MB decoded in total
  (`attachments_too_large`). A card that holds its email for a preview refuses files and the
  in-thread reply (`preview_would_drop`). A send the mail service refused can be sent again.
- **Porter's website cards.** A partner's new-subject email about a site joins their open
  WEB_PROPERTY_CHANGE card for that property (`openSiteCardFor`: one open card per partner per
  property), and a follow-up answers any block. A closed-lid Mac is a wait, never "Blocked". A
  CHANGES rebuild must move the branch head (`changed: true`) or it counts as a failed attempt, so
  the same preview is never sent twice.
- **A branch already checked out is moved, never added again (25 Dec 2026; `claimHeldBranch` in
  `scripts/duties/web-property-change.mjs`).** A card re-planned onto more repos asks for new folder names while the
  old folder still holds the branch, and git refuses a second checkout. The Mac script now prunes deleted folders,
  commits unsaved work as `WIP:` on the branch (never `node_modules`, `.env*` or `.dev.vars`) and `git worktree
  move`s the folder to the new name. A folder that holds the branch outside `~/GitHub/wpos-jobs` is left untouched
  and the run fails with `WORKTREE_BRANCH_HELD`.
- **The plan's yes and its repos are read by a model before any keyword (25 Dec 2026; `planReadAgain` in
  `services/firstReadDecides.ts`).** When the first read says nothing about "wait for my yes" (`waitForHim`) or
  which sites are asked about (`sites`), a model reads the partner's email once more for both, and the answer is kept
  on the card (`partner_reply.plan_read`). A request naming two sites plans both repos. The decision event records
  `used`: `FIRST_READ`, `READ_AGAIN` or `KEYWORD`; `KEYWORD` happens only when no model answered.
- **A partner's email is one session** (14 Nov 2026, `services/partnerSession.ts`). An email no fixed
  door claims (not a relay, a named site or repo, a build, a named employee, blog help or "nothing to
  do") becomes a `PARTNER_SESSION` card on the chief's desk: one `claude -p` session on the Mac
  (`scripts/duties/partner-session.mjs`, a LOCAL_JOB with a 2 h ceiling). The Mac takes it at once; when the GitHub
  runner takes it instead is "When an agent is woken", below. The session uses the chief
  ladder below. Its report accounts for each ask.
  a `QUESTION` ask emails once with 2-3 options while `IN_PROGRESS` asks are parked again at once; his
  reply abandons a live run and parks one new run with his words above the brief ("Changed course:
  …"). The partner's holds and profile (`practicesForCard`) open every prompt; "remember" lines go
  through `recordProfileNotes`, which refuses LP names. Each attempt uses its own private working folder.
- **A chief’s browser lane** (`scripts/chiefs/browser.mjs`, the West Peek OS twin of Simone’s browser in
  Boss OS). Each chief has its own headless Chrome profile at `~/.west-peek-os/chiefs/<chief>/chrome`, driven
  only through `browser_open`, `browser_read` and `browser_act` from the locked session above (dontAsk, no
  settings, no connectors, no Claude in Chrome). It opens a listed site, or a public https page with
  `public_venue: true`. It never types a password or a verification code, never goes past a CAPTCHA, never
  pays, never changes an account without the partner’s tap, and never downloads. A press that sends, posts or accepts
  terms goes through the outgoing gate (`docs/AUTHORITY_MODEL.md`): it reads the words from the page, and today
  Auto-send is off, so each one waits for a tap. If a chief reports it "couldn't" read the page or the gate, nothing
  was pressed.
  `browser_act` is offered when a listed site allows actions or the turn may change things. Every open,
  read and act is one line in `~/.west-peek-os/chiefs/<chief>/browser.log`: where (origin and path, never
  the query) and how it ended. The line never holds page text or a typed value. If the log cannot be
  written, the page is refused. Proof of the lane:
  `node scripts/vault/vault.mjs run -- node scripts/chiefs/browser-proof.mjs --chief wren|walker --url <public https page>`
  runs one marked TEST session through `partner-session.mjs` with a TEST door in place of the Worker (no
  listed sites; mail, Drive, GitHub, approvals and cards refused). Its verdict is the last line of that
  chief’s log. No page read is `NAMED STOP [NO_PAGE_READ]` and no action is `NAMED STOP [NO_ACTION_DONE]`,
  both exit 3.
- **A chief never asks a partner to turn brand emails on** (owner, 25 Dec 2026; `services/brandSendAsk.ts`). A
  `QUESTION` ask and a `tell_partner` note are read by a model first; with no model answering, a structure check on the
  switch's name stands in. A refused ask is dropped with `BRAND_EMAILS_ARE_ON_BY_DEFAULT` and, when the switch is off,
  replaced by one line saying who switched it off. Free text in a session's reply is not filtered.
- **Wren’s team evidence.** With the chief tool broker enabled, Wren can read her West Peek OS
  reports’ aims, latest scorecards, recent AI and scheduled job receipts and active jobs without
  an employee assigned. Public output excerpts appear for completed, accepted runs outside
  Walker’s office. The broker checks the active lease and uses the existing workforce and jobs records.
- **What a chief may add to the records (25 Dec 2026; `services/chiefWrites.ts`).** Both tools run on a partner's
  turn only (`PARTNER_TASK_REQUIRED` otherwise) and only insert.
  - `remember_fact` keeps one company fact for `west-peek` or `west-peek-ventures` in `company_fact`
    (migration 0356). The database refuses an update or a delete (`COMPANY_FACT_ADD_ONLY`), and a repeat keeps the
    first row. Both chiefs get the facts in every later session. The facts stay in West Peek OS: the company brains
    live in Boss OS and this door does not write to them.
  - `live_data_add` adds one kind of row, a sponsor lead. A company already listed (case aside) is left as it is.
    A new kind goes in `LIVE_DATA_KINDS`.
  - Refused: a secret (`SECRET_IN_TEXT`), a name on the LP list (`LP_NAMED`), words about money, lock-ins or the
    fund deck (`NEEDS_BOTH_PARTNERS`) or about an investor (`ABOUT_AN_INVESTOR`). A model reads the words on the
    first-read lanes (never a free model); with no reading nothing is saved (`NOT_READ`), and an unreadable LP list
    saves nothing (`LP_LIST_UNREADABLE`).
- **A chief lands a green pull request (26 Dec 2026; `services/chiefLand.ts`, `scripts/chiefs/land.mjs`).** `land_pr`
  takes a PR number, a repo (this one by default, or a West Peek site in `LAND_REPOS`) and at least three words the
  partner wrote in the current message, which go to `~/bin/land <pr> --owner=<words>`.
  - Wren and Walker hold it. The Worker refuses a turn no partner asked for (`LAND_NEEDS_PARTNER_TURN`, a schedule
    included), Walker on anyone's turn but Scooter's (`LAND_NEEDS_SCOOTERS_TURN`), and words that partner did not
    write (`LAND_WORDS_NOT_THEIRS`): quoted earlier mail and the system's own lines do not count. Each yes is a
    `chief.land_requested` event.
  - The Mac then refuses a PR that is closed, a draft, has no checks or a check not green, or whose body is not
    `Review class: none` or `outreach` (money, private data, delete, store and launch wait for a partner). A change
    under `.github/`, a `noelle/` branch, or a file list it cannot read waits for a partner too. It runs
    `land --check` first and lands only if that passes, detached, one at a time, from
    `~/GitHub/.wt-chief-land-<repo>`, never the main checkout. A checkout holding changes is left alone.
  - `land_status` reads `~/Work/tasks/logs/chief-land-<repo>-<pr>.log`: landed, failed, running or unknown.
  - Limits: it works only on the turn that carries the words, so a PR still running its checks is landed on a later
    turn of the same card. Mac only. The helper's shell is told not to run `~/bin/land` (a command-name deny list,
    not a sandbox; the Codex helper seat does not read it). Not yet proven by a real land.
- **Wren lands her own repair (26 Dec 2026; `scripts/chiefs/own-repair.mjs`, `own-repair-paths.mjs`, `land.mjs`).**
  `land_pr` with `own_repair: true` and no words, on any turn of hers but a hand-off. Refusals: `NOT_HER_OWN_REPAIR`
  (not a `night-repair/` or `wren-repair/` branch into `main`), `OWN_REPAIR_PROTECTED` (a partner lands it),
  `NEEDS_SECOND_READ` (private-data routing: `ask_simone` about that exact head), `OWN_REPAIR_TOO_LARGE`,
  `OWN_REPAIR_UNJUDGED` (no model answered: try later), `OWN_REPAIR_NOT_PLAIN`, `OWN_REPAIR_HELD`.
  - `land` wants three reads (expert, buyer, lawyer) and gets no `--owner` here, so the model that judges the diff
    writes them with its yes. They go to `land --reads`, each marked `model reader:`, and into `own-repairs.log`. A yes
    without three usable reads counts as not judged.
  - **Still a hand land:** a private-data change, even after Simone's PASS (`land` wants a reviewer's line, which
    nothing here writes), and a change to a screen people operate with no true `Clicked through:` line (`land`'s
    click-through stop).
  - Each landing is one line in `~/Work/tasks/logs/own-repairs.log` and a comment on the PR: what changed and how to
    undo it (`gh pr revert <n> -R seq23/<repo>`, then land that).
  - A fix that merged and did not finish clean gets a draft undo, which never lands by itself, and no other own repair
    lands in that repo for a day (`own-repair-hold-<repo>.json` beside the logs).
  - Not built: a chief's fork pull request (`open_pull_request`) cannot land this way, and Walker has no own repair.
    Not yet proven by a real landing.
- **The line to Simone (26 Dec 2026; `services/simoneAsk.ts`, table `chief_simone_ask`).** `ask_simone` sends
  `repair` or `second_read` to Boss OS `/api/boss/agent-requests/tech` over `WP_OS_BOSS_LEDGER`. The row is written
  first; the tick sends an unsent one again with the same id and reads answers back every 15 minutes. The same finding
  inside a day returns the earlier ask. A second read counts only for the exact commit it was asked about. The text is
  masked and refused on doubt; no check reads it for deal terms beyond the sum-of-money refusal.
- **Reply matching.** Gmail replies carry only the SES Message-ID, so the `Re:`-subject fallback is
  the path that actually matches them.
- **The weekly brand finder looks past the open months (25 Dec 2026; `runBrandBatch` in `services/learningClub.ts`).**
  Every club with a topic up to `TLC_SEARCH_MONTHS_AHEAD` (6) months ahead is searched, nearest first, up to
  `TLC_BRANDS_PER_CLUB` (10) picks a week, one short search per tick. A club not yet open for selling gets its brands
  on Parker's list (`tlc_prospect`), never a deal; `promoteProspects` pitches them once it opens. Each pick needs a
  size (big or medium) and a public fact with a live page that it can afford $10,000; the fact is kept in `why_fit`
  for partners and is never put in a brand email. Must-pitch brands need neither. A listed brand remembers the topic
  it was found for (`found_topic`, migration 0352): after a topic change it is not counted or pitched until a search
  finds it again.
- **Wynn never drops a brand's thread** (13 Nov 2026; `services/tlcBrandThread.ts`). Every brand
  email after the first is a reply on that brand's conversation in her mailbox: an answer on the
  thread of the brand message it answers, a follow-up on the thread of the last email we sent that
  address (answering the Message-ID Gmail really gave it; Gmail replaces the one we supply). No
  conversation found means `NAMED STOP [TLC_BRAND_THREAD_NOT_FOUND]` and nothing goes out; the last
  door (`brandMailAsOwner` in `effects/executor.ts`) refuses any such email without Gmail's thread
  id and an In-Reply-To (`TLC_BRAND_THREAD_REQUIRED`).
- **Seats and categories on a 2027-plan reply (`services/tlcSeatHold.ts`):** a category is a seat. A brand whose seat
  is taken (a signed competing product, or three sponsors signed for the evening) gets a short no drafted; so does a
  peptide brand or a sportsbook. The no goes only on a partner's yes, with no sheet. Alcohol, prediction markets and
  financial promotion, an unsure reading or no reading at all are held and marked "For her: category call". A model names
  the category from our own record of the brand, never from their mail. The signing door reads the latest call: a refused
  category never signs, and any other category but NONE signs only on her. A follow-up to a brand whose seat is taken
  is stopped (`SEAT_TAKEN_NO_FOLLOW_UP`).
- **Wren writes the answer (`services/tlcWrenAnswer.ts`):** a 2027-plan reply opens one card and one Wren turn per
  brand. The turn is draft only: the Mac's duty (`scripts/duties/partner-session.mjs`, `draft_only`) asks West Peek's
  Claude for words and nothing else, with no tools, no workspace and no free lane. It reads the whole thread, the company
  note, the stored plan words, price and sheet, and her standing rules; the brand's words are fenced as data. Its answer
  goes through the same final locks as any words. A refused draft gets one redraft, then is held with the reason. Lane
  down: it waits 30 minutes, up to 8 times. A failed or empty turn: 3 tries, then the card is BLOCKED by name. In every
  case the reply stays in the queue with why, and nothing sends. A newer message before the answer is written gets one
  answer covering both. Words a partner writes on the row while the turn runs are kept. An answer written before the
  seat was taken is refused at the door. A reply with no card yet is picked up by the reply sweep. Words Wren wrote
  never go on their own, whatever the first-of-each-kind record says: each waits for a partner's yes.
- **Wynn writes only to a named person (13 Dec 2026, migration 0331, `services/tlcNamedPerson.ts`):** a contact's name
  is read by a model once (`tlc_person_check`), and a first email also needs a live source page to show the name with a
  partnership, brand, marketing, community or events role beside it (15 Dec 2026, migration 0337: "Loosen the rule"). The
  address may come from elsewhere; NeverBounce must call it valid before email 1. A shared inbox (press@, hello@, info@,
  partnerships@ …) is never a person, for any email. When no address is printed anywhere, Wynn works one out from the
  name and the brand's email domain (`services/tlcAddressGuess.ts`, owner 15 Dec 2026): first.last@, first@, flast@ and
  so on, one NeverBounce check at a time, and only the first valid one is used. On a catch-all domain it is the single
  usual pattern for that domain (else first.last), kept in `tlc_address_guess`; a bounce stops that deal and no other
  guess is tried. Never several guesses at once. No answer yet means waiting. An unnamed deal has `tlc_deal.hold_reason = 'NEEDS_NAME'` and a HELD row saying
  why; an unnamed prospect stays listed and goes back to research. Contacts she gives, and addresses a brand's own reply
  sends us to, need no name.
- **Loading the sponsor plan (25 Dec 2026):** `npx vite-node scripts/ops/load-sponsor-plan.mjs --event <evening id>
  --list <list.md> --evening <1-4> --contacts <contacts.json> --apart <apart.json>` (or `--plan <plan.md>` instead of
  `--list` and `--evening`; `node` works too). A dry run unless `--apply`; `--local` uses the local database. `--apart`
  is required: `{"keep_apart": [["Brand A","Brand B"]]}`, no two brands of one group on the same evening, `[]` if there
  are none. A list must carry one `Pairs to keep apart:` line (clauses end at `;`, brackets are side notes, `none` if
  there are none): a brand named in a clause must share an `--apart` group with another brand of that clause, or the load
  stops (`PAIRS_LINE_MISSING`, `PAIR_NOT_READ`, `KEEP_APART_INCOMPLETE`). The check reads names only, so "any two of
  three" is not told apart from a chain; no other prose is read.
  It stops and writes nothing on a cancelled or past evening (the day is the Central one), on a pair kept apart (brands
  already on the evening count) and, in list mode, on a kept-apart name that is neither on the list nor seated on any evening (a real
  brand not loaded yet goes in the same file under `"elsewhere": ["Brand C"]`). In both modes an address
  without a stored NeverBounce "valid" answer is left out. A run that finds nothing to load and nothing already loaded
  exits 2. `compare-sponsor-plan.mjs` compares what is stored with the plan or list, reads only. The two files of those
  names are the commands and always run (a "run directly?" guard printed nothing under vite-node); the logic is in
  `sponsor-plan-load.mjs` and `sponsor-plan-compare.mjs`.
- **Checking the sponsor addresses before the plan is loaded (25 Dec 2026):** `load-sponsor-plan.mjs` loads only an
  address with a stored NeverBounce "valid" answer, and the send pass (the other place one is bought) is off. From the
  repository root: `npm run vault:run -- npx vite-node scripts/ops/check-sponsor-addresses.mjs --contacts <contacts.json>
  --list <list.md>` counts what it would ask and spend; add `--apply` to ask NeverBounce and store the answers. It asks
  only about people the loader could load (never a shared inbox, never a row with no published source), never about an
  address already stored, sends nothing, makes no deal, and prints counts only. Exit 2 means something is not stored
  yet; run it again.
- **Putting researched contacts on deals held for no named person (25 Dec 2026):** from the repository root,
  `npm run vault:run -- npx vite-node scripts/ops/apply-sponsor-names.mjs [<contacts.json>]` is a dry run: it opens each
  source page, checks it shows the name with a fitting role, and prints per brand the address it would try; NeverBounce
  is not asked and nothing is written. Add `--apply` to check the addresses (one at a time, the app's guess rules) and
  write. An address the source page prints for the person (the input's own, or one that fits a name pattern; never a
  shared inbox) is the address: no guess takes its place. It is written when NeverBounce answers valid, catch-all or
  unknown; refused, the brand stays held. The send gate (`sendable` in `services/tlcVolume.ts`) still stops an
  unknown, and a catch-all off the domain's usual pattern, at send. The input file is private (real people): it lives
  outside the repo, each entry
  `{brand, name, source_url, domain, guess_email, pattern}`. It fills deals held `NEEDS_NAME` that have no stop reason
  and were never emailed, and it sends nothing. It also corrects its own earlier write when the page prints another
  address (the one the input file carries, or one that fits a name pattern): only on a deal still at `PROSPECT`, never
  emailed, whose name, source page and name-pattern address match what it would have written (no column records who
  wrote a contact, so a hand entry or the weekly search with the same three is read as its own). The old address's
  unsent emails lose their yes and are filed again with the new one. Exit 2 means a brand is not settled (a page or
  NeverBounce could not be reached, or no deal carries that brand); run it again.
- **When a brand email may leave (24 Dec 2026, `services/tlcSendGuard.ts`, asked in `effects/executor.ts`):** `brand_send`
  is exactly `on` (the only switch; the panel button, or `node scripts/ops/brand-email-off.mjs` to stop), the later of 8:00 AM Central
  on 5 Jan 2027 (`src/shared/tlc/sendFloor.ts`, fixed in code) and the restart date `brand_send_resume_at` (one
  `tlc_setting` row, an ISO instant; a missing or unreadable one holds; an earlier one cannot open sending early) has passed, the
  club is still on, a first approach or follow-up is not to a shared inbox, and the words do not repeat our research
  note (`why_fit`, which is never put in a brand email). No sponsor email leaves either until the running code has
  passed the six-brand recorded-reply test (owner, 24 Dec 2026): the deploy runs `tests/tlcSixBrands.test.ts` and sets
  `WP_OS_SIX_BRANDS_PASSED` to the code's hash only on a pass, and a missing or different value refuses every sponsor
  send with that reason. A deploy whose test fails still ships, and says `SPONSOR EMAIL STAYS HELD` in its log.
- **One attempt per send, and a lost answer is parked (28 Dec 2026, `effects/executor.ts`):** a request is marked
  `FAILED` before the send and `EXECUTED` when the mail service answers, so a pass killed mid-send is never run again. A
  request can be run again only after one of our own refusals, made before the send step started: a missing partner
  approval, a missing brand thread or an address outside the firm with no approval. Once the send step has started
  (the mailbox sign-in included), the attempt is used, whether the service refused or did not answer. When the
  answer is lost (a dropped connection, a timeout, 408, 409 or 5xx) the first email or follow-up is held as
  `Send unconfirmed: check the Sent mail`: it is not sent again, no new approval card is filed, the Monday roundup says
  it may or may not have gone, and that brand's sequence stays paused. A clear refusal (another 4xx) is drafted again
  for a new yes. There is no button yet to mark a parked email sent or not sent.
  A checkout with any uncommitted or untracked file, or one that changes while the test runs, deploys unstamped too:
  only committed code can be stamped.
  Brand emails are ON by default (owner, 25 Dec 2026): a partner
  who wants them off emails Wren, whose session turns the switch off with `brand_emails` (`{op:"off"}`, a partner's own
  email only; there is no "on"). That is a rule about what a chief asks, not a second way for mail to leave: the
  switch, the restart date and every other check here are as before. `tlc_setting` refuses a key that is not in `TLC_SETTING_KEYS` /
  `TLC_SETTING_PREFIXES` (`NAMED STOP [TLC_UNKNOWN_SETTING]`, migration 0344): a new key needs both the list and a
  migration.
- **A free pilot club is `tlc_event.pilot = 1`:** no topic switch, go/no-go, swap, pace check, booking pack or brand
  pitching; Parker gets one free-room card (`shared/tlc/pilot.ts`).
- **The same email again after 7 quiet days** (`resendUnanswered` in `services/tlcBrandReply.ts`).
  Armed one answer at a time, on her word only: one `tlc_setting` row, key
  `brand_reply_resend:<tlc_brand_reply id>`, value `{"state":"ARMED","due":"<ISO>","note":"<her
  words>"}`. Each drip pass: any message from the brand cancels it; never before 7 full days after
  the answer went; then once, the sent request's own subject, words, copies and PDF, on the brand's
  thread. The run summary carries `pricing follow-ups: OUTPUT <n> resend_sent (...)`; the row keeps
  what happened; a stop only a person can clear is `STOPPED` there and emailed to her.
- **"Show me first"** preview is off firm-wide (migration 0258). A held email on Home means a
  per-card tick, not the firm setting.
- **A chief on cc is an assignment** (25 Dec 2026, `services/chiefCcAsks.ts`, `services/chiefAskReminders.ts`). A
  partner's mail with `wren@` or `walker@` on To or Cc, or tagged `#wren` / `#walker`, opens one card and one open ask
  (`chief_asks`) per thread, and the sender gets the private acknowledgement. Mail from a chief address is never acted
  on. The `_chief_ask_reminders` tick emails the chief's own partner on day 3, 7, 14, then weekly (Wren) or no further
  (Walker stops at day 14: owner ruling, 25 Dec 2026), with a first step done, from 9 am Central, not at weekends unless the ask is urgent, until the partner replies or marks the card Done
  in the app (a card the OS closed itself does not count). A reply on any
  thread counts (`services/chiefAskReplies.ts`): before each reminder the chief's model reads the partner's mail, the
  cards they asked for and their Sent folder since the ask was opened, and a stop is written on the ask's card. A
  source or model that cannot be read leaves the reminders on, and the email and card say so. These reminders go even
  with that partner's reminders off; the switch still stops anything nobody assigned. There is no daily list of open
  asks. To add an ask by hand: `node scripts/ops/seed-chief-asks.mjs --partner <address> --asked-by <address>` shows what it would
  write; `--apply` writes it.
- **A chief never stands down on a partner wait** (26 Dec 2026). A chief's turn handed a preview waiting on a partner
  cannot finish while that card still sits on the partner (`watchedPreviewCard`, `services/partnerSession.ts` `finish`):
  it is held open for a day, and each new ring of the same wait starts a fresh session on it
  (`services/workSweep.ts` `handStuckToChief`). Every STUCK alert to the developer also gives Wren a full turn
  (`stuckAlarmReachesWren`), except about a turn of Wren's own.
- **A preview email that never left is sent once, before the chief is rung** (26 Dec 2026; `resendMissingPreview`,
  `services/webPropertyChange.ts`). For a blocked, unheld preview card about to be handed over: nothing is sent when
  the send record has one (`previewSendOnRecord`) or when the card is listed in
  `src/shared/hand-sent-previews.json` for that build. A green check younger than 10 minutes waits for the normal send,
  and a pull request that is merged, closed or unreadable gets no email. Otherwise the preview email goes to the
  requester through the usual route (which refuses a second copy). The partner's other open cards (10 at most) go in
  the chief's own turn (`otherOpenAsks`), not in that email.
  A send that fails leaves the card to the chief. **Add a preview sent by hand to that JSON file** (card id and the
  time sent), or the sweep cannot know it left.
- **A merged pull request releases its blocked card in any phase** (26 Dec 2026; `releaseMergedLandings`,
  `services/webPropertyChange.ts`). Every work sweep asks GitHub about up to 50 blocked, unheld, green web-change
  cards: cards in the landing step first, then a random draw of the rest, so a long queue of preview waits never
  hides a merged one for ever. A card whose record can take the merge (a partner's yes or force, or a publish-ready change with no preview
  step, `recordCanTakeMerge`) is re-opened and finished. A card without one is never given a made-up yes: the chief of
  staff is handed it once (event `web_property_change.merged_without_yes`) to check it is live. A chief cannot close
  it: her own `hand_back` records no merge. She tells the developer, who closes it with
  `scripts/ops/developer-takeover.mjs` (`take`, then `hand-back` with `--pr`, `--merge-sha`, `--check-green-at` and
  `--approved-by`). The partner who asked is emailed that it is live; when they already know, add
  `--already-told "how they know"`: no email goes, and the card records why. A card outside the
  landing step with a partner's change still to be built is left alone.
- **The chiefs' daily check (`prepareChiefWatch`, `src/worker/services/chiefWatch.ts`).** Before Wren's and Walker's daily session, code reads the records and puts them in the session input: sponsor emails owed and unsent with the true cause (`judgeSponsor`, `src/shared/work/chiefWatch.ts`), every paused job with its reason, who and since when (none on record is a fault to fix that day), whether Walker ran on the last working day, the partners' open asks, and on the first session of the month the hostile review of every running plan. A read that fails is a named stop (`[SPONSOR_STATE_UNREAD]`, `[ASKS_UNREAD]`), never "fine". Once a week, on Wren's first wake after Friday 16:00 Central, the input also names each chief tool that had no good run in the week before and the date of its last one, or "never" since the action log began, and asks her to try or repair the ones that should be working and leave the rest (`toolUseLine`, `src/worker/services/agentActions.ts`). It is in her session only, never in a note or an email. A refused or failed call is not use; a log that cannot be read is said, never counted as used, and asked again at her next wake.
- **Sponsor emails stopped.** Due brand emails that are not going raise the developer alarm (`docs/OUTBOUND_EMAIL_MAP.md`, `developer-alarm`) the day it starts, and again after two working days unless a partner answered. A switch a partner set is stated every day and never alarmed. The check sends nothing to a brand and turns nothing on.
- **Walker's daily check runs with reminders off.** Migration `0346` switches the job on; the reminder switch is separate and stays off.
- **The hourly look at Wren and Walker themselves** (27 Dec 2026; `sweepChiefHealth`, `src/worker/services/chiefHealth.ts`; limits in `src/shared/work/chiefHealth.ts`). Once an hour, for a chief whose daily wake job is `ACTIVE`: **quiet** (a turn queued over 6 hours, or a daily wake over 6 hours old that filed a turn and no turn has reported since), **stuck** (the last 3 finished turns all failed, the newest within 24 hours; a session that failed is stored `REPORTED`, so its report decides, and a turn that only waited on a spent plan is passed over), **costly** (model spend in 24 hours over both $2 and 3 times its 14-day daily average, or turns over both 150 and 3 times theirs; a plan seat costs $0, so the turn count is what catches a loop), **grader** (the outside grader's last TEST left a power this door could not do, 30 minutes after it was asked; the next TEST that passes closes it). A fault is one blocked card of kind `CHIEF_HEALTH` on that chief, which the ladder carries (Walker's to Wren; Wren's to Simone or the developer). It names no partner and mails none. It closes by itself when the fault is gone, a card a person holds is left alone, the same fault is raised at most every 12 hours, and a fact that cannot be read is "not checked" (the tick reports `_chief_health` as `ERROR`). To see them: `SELECT title, state, blocked_at FROM work_card WHERE kind = 'CHIEF_HEALTH' ORDER BY updated_at DESC`.

## When an agent is woken (1 Jan 2027)

Every number is in `WAKE` (`src/shared/work/agentWake.ts`).

- **The free check** (`services/agentWake.ts`, every cron minute, no model): an unclaimed or blocked card, or a
  failed job, pulls the work sweep forward once per state of that item. A queued session GitHub has not been told
  about is rung from the same tick. A read that fails is reported, and the check's own stamp is left old. It moves no
  other job's clock, never wakes the sweep for the sweep's own failed run, and stops pulling once the sweep has run
  30 times in an hour (12 are its own schedule).
- **What it costs**: it reads open rows through the indexes of migration 0400. With 5,000 closed rows in each table
  it read 24 rows on an idle tick (35 when it files looks), about 35,000 a day and 1 million a month, and writes one
  stamp a minute (1,440 a day). D1 on Workers Paid includes 25 billion rows read and 50 million written a month, so $0
  (https://developers.cloudflare.com/d1/platform/pricing/, read 1 Jan 2027).
- **Handoff** (`services/runnerKick.ts`): an urgent ask the Mac has not started in 2 minutes goes to GitHub, routine
  work in 10; a Mac silent for 2 minutes counts as away. A start GitHub accepts and never runs is sent again every
  10 minutes until a runner is heard, three times at most; the silent-lane alarm has emailed the developer at 20
  minutes, and the run stays queued for the Mac. Cloudflare as a third place would plug in above `startForSession`.
- **The look**: Wren or Walker with no finished turn for 4 hours, day or night, gets one short turn from a digest of
  ids and titles (at most 6 a day each, never two waiting, claimed last, not retried within the hour). A chief whose
  reminders are off gets none (Walker, until Scooter turns them back on; his daily check still runs). It ends DONE
  or CANCELLED: no retry, no block, no email to a partner.
- **Alarm**: the minute check silent 15 minutes, or looks filed and no finished turn for 8 hours, files the chief
  health card "is not being woken". It is read by the hourly check, so it can be up to an hour later than those.
- **Switches** (`agent_wake_setting`, set through the chief settings route): `fast_pickup_off` goes back to a
  3-minute silent Mac and 10 minutes for everything; `looks_off` files no looks.
- **While West Peek's Claude is out** (a `claude_code` row of `subscription_seat_device` with `exhausted_until` ahead):
  the GitHub runner is never rung for, and never claims, a chief session, because Claude is the only model it has. A
  partner's ask, a high card, an alert or a deadline goes to the Mac at once, which takes it with Codex or
  Antigravity; with the Mac asleep it waits there and the card says so. A routine session (a daily check, a look)
  waits on every lane, its card saying until when, and no look is filed. A waiting session is not closed as unclaimed,
  and raises no "not being woken" or "has gone quiet" card for the wait. A GitHub run that finds no model hands the
  session back to the Mac in a minute. A report from another engine no longer clears the spent mark.
- **Judging it** (8 Jan 2027): `event_record` rows `agent.wake` (reason `event` or `check`) and `agent.look`.

## What reaches the owner's inbox (26 Dec 2026)

Her words: "i do not want all these emails i want wren and walker to take care of things themselves and not get my
permission for all these typs of things".

- **One list.** `src/shared/email/ownerMail.ts` names every kind of note and where it goes: `inbox`, `page` (the
  Notifications page only) or `friday`. A send door cannot be called without a kind, and a kind nobody listed stays on
  the page and rings Wren.
- **One gate.** `gateOwnerMail` (`src/worker/services/ownerMailGate.ts`) runs inside every door in `execEmail.ts` but
  the copy a signed-in person asks for. It only ever takes her addresses off a send; a partner copied on it still gets
  it, word for word (`tests/scooterMail.test.ts`).
- **Still emailed to her:** a money decision, the fund deck, a brand lock-in, a sign-in or code, a change to the
  agents' limits, an approval to send something outside, a security problem, a site or app that is down, her own
  request she could not be placed for, the finished result of something she asked for by email, and a stuck alarm.
- **Held notes** are on the Notifications page marked "not emailed", written once per note. If the page cannot be
  written, the note is emailed instead. A chief's own words are read by a model on the private lane: only she can act
  means email; no readable answer means the page and a turn for Wren, never an email asking permission.
- **The ladder before a stuck email** (26 Dec 2026; `services/workSweep.ts` `climbLadder`, `services/stuckLadder.ts`).
  A blocked card's alarm is held, not sent. Walker is the first step only on Scooter's work, then Wren (three hours,
  sooner if her own turn stops), then Simone (three hours) through `services/simoneAsk.ts`, and only for a technical
  fault: a failure another try cannot change, a wrong repo, or a fault on our side. Simone is sent the fault's name or
  codes, the card id and the card's own error text (`block_raw`, in the proof), never a title. The sender's rules mask
  names and addresses in it; if they will not carry it (an LP, a sum, a secret, too long) the report goes without it
  and names the refusal (27 Dec 2026). One `stuck_after_ladder` email goes, once per block, when the
  last step failed or its time passed, and never later than nine hours. A step that cannot run (no line to Boss OS, a
  refusal, CANNOT, a half-made step) is recorded and passed over. Wren is never rung about her own card. A security
  problem and a site or app that is down never enter the ladder.
- **One card per stopped job** (28 Dec 2026; `ringChiefs`, `openJobStop`, `services/workSweep.ts`). A failed
  scheduled job whose "Job stopped" card is still open opens no new one: the repeat is recorded on that card as a
  `work_card.stopped_again` event (run id, status, error; not a `work_card_note`, which only a person writes, and
  not shown on the card's page) and `job_run.chief_rung` records `joined: true`. Once the card is `DONE` or
  `CANCELLED`, the next failure opens a new one.
- **The partner tail hands Wren a finding** instead of emailing the owner: `POST /api/chiefs/tail-finding
  { id, line, report, card_id? }` (the Mac's own identity only; `line` 300 characters at most, `report` 12,000; unknown
  or oversize fields refused, never cut; the same id files once). It becomes a turn for Wren, with the report quoted as
  data. **Not built:** the tail's own prompt and scripts do not call it yet.
- **TEST first.** An alarm about a card whose title starts with `TEST` or `[TEST]` has a subject that starts `TEST`.
- **The Friday note** (`sendFridayNote`, on every work sweep): from Friday 16:00 Central, one note with the number of
  finished pieces of work that were not emailed in the week; no note when there are none. A failed send is tried again
  each hour, five times at most; 48 hours after Friday 16:00 it is not sent.

## Wren's daily round-up of the firm inbox (1 Jan 2027)

Scooter leads info@. At 8 am Central on a working day he gets one email from Wren if somebody outside is waiting there, and
none if nobody is. Each numbered item is a finished reply; he answers in his own words and only what he says yes to is sent.

- **The TEST comes first.** `POST /api/inbox-roundup/test {"from":["<her side address>"]}` (Sequoia only) sends her the same email, subject "ACTION REQUIRED: TEST:", about mail
  from those addresses whose subject starts TEST. Nothing goes to Scooter until one TEST has gone all the way to a sent reply, and his never includes those addresses.
- **Gathered live from Gmail** (`waitingOnInfo`), never from stored rows, so a reply somebody sent by hand counts. 7 am:
  gather, then one tool-less model read for each person. 8 am: the email. Two people in one thread are two entries. Not ready by 11: the day is FAILED,
  Scooter is told once an outage, Sequoia sees it on the Notifications page, and everyone waiting comes first on the next working day. One
  email that still cannot be turned into a reply after three tries is told to Sequoia by name.
- **Never offered:** sales, LP or brokerage mail, The Learning Club and Rooms, notices, sign-in codes, anyone who asked us to
  stop, anyone already answered. An LP list or a check that cannot be read never counts as "no".
- **Once each.** The same person writing again may be shown once more, never a third time. He can answer for 14 days.
- **His reply** comes through the ordinary thread door (`emailThread.ts` checks who he is and cuts the quote), is kept in
  `inbox_roundup_reply`, and the next tick works it. A model down means it waits; nothing is guessed.
- **The send** is `fileRoundupReply`: his typed yes is recorded on those exact words, then the ordinary outside sender takes
  them (stop list, daily limit, send once, AI line). Money, a lock-in or the fund deck asks the other partner too; he is told once how that
  ended, and an answer by hand meanwhile withdraws it. A refusal that passes (daily limit, mail switched off for a while) keeps his yes and tries again every half hour for 14 days.
- **To stop it:** he replies "stop"; "start" on the same email brings it back (`chief_look_ahead_switch`, kind `inbox_roundup`).
- **To see it:** `SELECT central_day, state, reason FROM inbox_roundup` and `SELECT n, state, outcome FROM inbox_offer`.

## The Monday update and the afternoon bundle (26 Dec 2026)

Her words: "can walker and wren anticipate our needs? like duet does for claude".

- **One note each partner did not ask for.** `src/worker/services/chiefLookAhead.ts`, on every cron tick, the first
  working day of the week between 8 am and 5 pm Central: Walker's Monday update to Scooter and Wren's to Sequoia
  (27 Dec): what changed, what is waiting on them, what is due. One code path; `LOOK_AHEAD_CHIEFS` holds what differs.
  The facts come from this database only (mail already sent to that partner, their chief's asks, previews, work
  cards): sender, subject and title, never a mail body. The partner's own chief writes it, or finds nothing worth
  their time; **the other chief reads it** before it goes (Wren reads Walker's, Walker reads Wren's), and a chief
  never passes its own. No read means held and tried again an hour later, three times, then the owner is told on
  Notifications; the next working day of the same week tries again. One chief's tick failing does not stop the
  other's.
- **Wren's note only:** the writer and the reader are told to leave out bank and card alerts, anything there only for
  information, and whatever the private setting `WP_OS_WREN_NOTE_LEAVE_OUT` names (who and what she does not want in
  it, in plain words; a model judges it, no word list). Without the setting the note is held, never sent. It ends with one line counting Walker's open cards nothing has touched for the past week,
  never their titles; that line is counted in code, not written by a model, and by itself does not make a note.
- **Waiting on him means it.** A stopped card is shown as his only while its preview email to him still stands and its
  pull requests are all open; a card with any of them merged or closed is left out and the owner is told on
  Notifications that it still asks, one stopped on our side is left out, and a pull request that cannot be read holds
  the note. Each such line keeps its preview link whole.
- **Finished means proven.** A finished card is listed only with its live link or merged pull request beside it, and a
  finished ask only when its proof carries a link; anything else is left out.
- **A refusal gets one rewrite.** When the reader refuses with a reason, the writer writes once more with that reason,
  in the same tick and inside the three tries; a second refusal, or one with no reason, ends the day. A note that may
  already have gone is never written or sent again.
- **The limits are on the server.** `chief_look_ahead` holds one row per chief per Central day, claimed before any
  send. A send that broke part way is marked `UNKNOWN`, never sent again, and the owner is told.
- **Its own switch, one per chief.** `chief_look_ahead_switch`, on from migration 0368. Both rows store the same words:
  the owner's go of 26 Dec for Walker's note to Scooter; they do not name Wren's. A reply on a note is read for the chief who sent it. General reminders
  (`reminders_off`) are a different switch and stay as they are. "Stop" in any wording ends the note at once, with one
  line back (by email to Scooter; the owner's own shows on her Notifications page) and a notice to the owner (a reply that is only "stop" or "unsubscribe" ends it in code, whatever
  a model reads); "less of this" stops that kind; "more of this" or "start" brings it back.
  A reply no model can read holds every later note from that chief until one has read it. Only the partner it is for, or the owner,
  can change it.
- **Non-urgent mail waits for 4 pm.** For the partner who is not the owner, `chiefMailBundle.ts` holds a progress
  note, daily note, check-in or chief's note raised before 3 pm Central, only when a model answers LATER. It is on his
  Notifications page at once, and goes in one email at 4 pm, or by itself if it is alone or the bundle does not send.
  Answers, approvals, reminders, alarms, replies on his threads, brand mail and anything on a card he asked for are
  never held. A held note sent by itself goes as plain text on its own thread.
- **To see it:** `SELECT central_day, state, reason FROM chief_look_ahead` and
  `SELECT state, attempts, subject FROM chief_mail_hold WHERE state <> 'BUNDLED'`.
- **Not built:** any kind of note after the Monday update. A stopped card that is not waiting on a preview or a
  carry-on answer is not listed in either chief's note.

## The health board

- Willow's "X is down" comes from `/api/diagnostics/health` (`services/health.ts`,
  `services/healthEscalation.ts`). Read the check's query and its rule before the machine: the fault
  may be in the judgement. Partner briefs are on demand only, never scheduled.

## Forms on the West Peek sites

- Forms on joinwestpeek.com and westpeek.ventures post to `/api/lead` with a `lead_type`. Each
  submission goes to Network OS `/api/intake/site-form` and lands in the master network sheet's
  `contacts` tab, deduped by email. The register and its check live in the site repo
  (`join-west-peek-main`: `shared/forms-register.json`, rule FORM-10 in `scripts/validate_forms.mjs`).
  Client-service properties (West Peek Productions, westpeek.live) never feed it.
- The community Pages project is `join-west-peek-main` (alias `west-peek-community.pages.dev`);
  only its production environment carries the Network OS intake variables. Network OS health is
  `https://network.joinwestpeek.com/api/health` (`siteFormIntake.ready`).
- **Founder forms reach Deal flow** (`founder_apply`, `founder_pitch`). The site's forms Worker calls this Worker's
  `FounderDoor` entrypoint over a Cloudflare service binding: there is no URL, no Access path and no key, and the door
  takes only a submission the form server marked `lane: checked` and `test: false`. One `founder_submission` row per
  form submission id; the deal is made by the same funnel as every other arrival (`services/founderDoor.ts`).
  A second submission for a company is added to its open deal. Nothing moves a website deal off New but a person.
  Decks are in `west-peek-os-documents` under `founder-decks/`. Founder text is private-model-only.
  Count what has arrived: `SELECT status, COUNT(*) FROM founder_submission GROUP BY status`
  (a row left at `RECEIVED` is a filing that failed and is waiting for the form server's retry).
- **Removing a founder (delete-my-info).** First the form server's removal (join-west-peek-main,
  `node scripts/ops/held_remove.mjs --email <address>`), or a waiting hand-off files them again. Then here:
  `node scripts/ops/founder-remove.mjs --email <address>` lists, `--confirm <address>` removes the
  `founder_submission` rows with that `founder_email`, their decks and the queued copy of each deck. A queued copy
  goes only when it has the same bytes and file name and nobody else could have sent it (another person's submission
  holding the same file, or a deck that arrived another way on that company or card); otherwise it is kept and printed,
  and a person decides.
  The company, deal, card, deck reader's notes, event log and team email stay (ids are printed; remove by hand if
  asked). `NAMED STOP` and exit 2 mean it is not finished.
- This Worker deploys before the site's forms Worker: the binding names the entrypoint and will not deploy without it.

## Calendars and Meet

- West Peek OS impersonates only the West Peek mailbox and calendar and never reads the spry.vc
  calendar; LP and broker meetings never join the live Meet media stream. Both are guarded in code;
  the detail and the validators are in [GOOGLE_MEET.md](GOOGLE_MEET.md).

## Seat files in R2

- Files handed to a subscription seat live under `seat-attachments/<run id>/` in `west-peek-os-documents` and are
  deleted when the run ends (`clearRunAttachments`, then the minute sweep `clearEndedAttachments`).
- **Backstop:** the bucket's lifecycle rule `seat-attachments-expire` expires that prefix after 2 days (runs end
  within minutes), so a file whose run list went unreadable, or a delete that never happened, is gone within 2 days.
  The rule is `scripts/deploy/seat-attachments-lifecycle.json`, applied (only that rule, by id) by `npm run deploy:production`
  step 4/5; a refused call shows as UNVERIFIED in the deploy summary.
  Check: `npx wrangler r2 bucket lifecycle list west-peek-os-documents`. Re-add:
  `npx wrangler r2 bucket lifecycle add west-peek-os-documents seat-attachments-expire seat-attachments/ --expire-days 2 --force`.
- A run whose `attachments_json` cannot be read is UNKNOWN: never stamped cleared, never offered to a device, skipped
  by the sweep; the lifecycle rule removes its files.

- **A chief's new email** (`docs/AUTHORITY_MODEL.md`): held or sent by the outgoing check, logged in the partner's daily
  "email sent today" note, and stopped by turning off Auto-send replies on the chief's page. It reuses the
  `chief_reply` effect kind in the gate's records; the gate's answer is kept on `chief_correspondence`
  (`migrations/0357_chief_new_mail_gate.sql`). `state` stays `PREPARED` while it waits.
- **The same words go to one outside person once per card**, from either chief, by a new email or a reply
  (`services/outsideOnce.ts`, table `outside_email_once`, `migrations/0360_outside_email_once.sql`). The key is the
  card, the recipient and the words the chief wrote, without the "I am ..., an AI member" line. A second send is
  refused as `ALREADY_SENT`; a list that cannot be read or written sends nothing (`SENT_LIST_UNREADABLE`). The key is
  given back only when the send certainly did not leave. Partners are not keyed. Not covered: a send made by a click
  in a browser, and brand mail that goes as Wynn.
- **Every email a chief sends outside carries who wrote it, how to stop and where we are**
  (`services/outsideFooter.ts`), new mail and replies, Wren and Walker: one AI line (the "I am ..., an AI member" line,
  or the "sent this for" line when no partner saw it, never both), "Reply stop and we will not write again.", an
  unsubscribe link, and the postal address in `BRAND_MAILING_ADDRESS` (`src/shared/tlc/brandFooter.ts`). Partners and
  os@ get none of it. The footer is written with the draft, so the words a partner approves are the words that go.
  A draft or answer with no footer yet (one filed before it shipped) gets it as it sends (`footerAtSend`), once, and a
  chief's draft with no AI line of its own gets that chief's line then (`src/shared/email/aiLine.ts`); the approval
  preview of such a draft does not show the added lines.
  The link is `/api/tlc-pitch/leave/<token>` (no sign-in; opening it changes nothing, pressing the button or a mail
  app's one-click POST stops it), also sent as `List-Unsubscribe` and `List-Unsubscribe-Post` headers
  (`migrations/0361_outside_email_unsubscribe.sql`). One link stops every outside recipient of that message. A stop is
  read at draft and again at send. Whether a written reply asks us to stop is a model's reading (a plain "stop" or
  "unsubscribe" needs none; the word patterns answer only when no model can, logged `outside_stop.read_by_words`). A
  link that cannot be saved drafts or sends nothing
  (`UNSUBSCRIBE_LINK_UNAVAILABLE`). Brand mail that goes as Wynn gets the one-click link and both headers as it
  sends, on a line before the postal address, with no "reply stop" line and no AI line. A stop holds Wynn's brand
  mail where it leaves (`services/tlcSendGuard.ts`, `tlc_unsubscribed`, the `cc` included; an unreadable stop list
  holds it). Not covered: no live check yet that the DKIM signature covers the two headers (RFC 8058).
- **The one-click proof send** (`npm run -s vault:run -- node scripts/ops/outside-mail-proof.mjs email`, the Mac's own
  identity only): one marked TEST email through the brand lane to the developer's own outside inbox, a fixed recipient.
  Read the received message's raw source and check that `DKIM-Signature` `h=` names `list-unsubscribe` and
  `list-unsubscribe-post`. Pressing unsubscribe on it puts that inbox on the outside stop list. It does not exercise the
  Resend fallback lane. `... outside-mail-proof.mjs alarm` trips a TEST gate alarm: one stuck email to the developer in
  24 hours, no turn for Wren.
- **A send gate that cannot be read says so** (`services/gateAlarm.ts`). Four gates an outside email depends on refuse
  when they cannot be read: the outside-email switch and allow list (a missing switch row counts), the check every
  chief's outgoing email passes, the list of people who asked us to stop, and the unsubscribe link. Each refusal now
  also files a "Stuck: ... cannot be read" turn for Wren and sends the developer the stuck alarm, each at most once in
  24 hours per gate; an alarm email that did not go is tried again on the next refusal. The gate's answer does not
  change. Not covered: with the whole database down, the once-a-day memory lasts only as long as the Worker instance.

## Tests

- **Wall-clock fixtures.** `inQuietHours` (`services/notifications.ts`) treats `end` as exclusive,
  so a "whole clock" `{ start: 0, end: 23 }` fixture goes red only between 23:00 and 23:59 UTC.
  Check the fixture before blaming whatever merged that hour.
- **Test that the product has content, not only behaviour.** In August 2026, 959 green tests sat
  beside zero rows in production.

## Model routing

- Chief sessions start on Claude Code. When it cannot serve a text turn and her backup switch is on (it is off by
  default), Codex on the ChatGPT subscription takes over, including fund turns (`chief_session` in
  `src/shared/ai/modelOrder.json`). After the seats are unavailable, the free lanes
  (Gemini, then Workers AI, then OpenRouter free; `chiefDraftLanes` in `services/partnerSession.ts`) are tried in
  that order for a draft, subject to the router's zero-cost check; the capped Claude API comes last. The
  next subscription-seat turn verifies the draft before it can count as work. The session stays
  open through an outage and records the model choices and reasons in the scheduled note.
- **No chief session starts without its tools.** Before the first model turn the session's tool server is asked
  (`scripts/chiefs/tools-probe.mjs`); a seat that cannot have it is skipped by name (`CHIEF_TOOL_SERVER_UNAVAILABLE`),
  which spends none of the card's runs.
- **A chief on agy runs walled** (`scripts/chiefs/agy-lane.mjs`): its own HOME with the one chief tool server, a
  macOS sandbox around the whole process, and a tool gate that allows the chief tools, reads in the work folder and the
  one result file. No shell, no web search, no other MCP server, never the person's own `~/.gemini`. It needs its own
  sign-in once per Mac, `npm run chiefs:agy-signin`; until then the lane is skipped as `AGY_SIGNIN_NEEDED`. It has no
  turn or token ceiling of its own, only the session's time limit. The GitHub runner (Linux) never runs it.
- **The chiefs' agy seat reads its own long tool answers** (agy saves them under the turn's HOME, in
  `brain/<conversation>/.system_generated/steps/<n>/output.txt`; only that shape). It has no shell, like the Claude
  chief lane. A worker answer in a code fence is read; one that is not JSON comes back in the worker's own words.
- **An agy seat that runs commands is guarded and walled** (`runAgyWorker`, the helper and web changes): agy's own
  `PreToolUse` hook (`scripts/chiefs/agy-guard.mjs`) puts every command to the same command guard the Claude and Codex
  seats use, plus the helper's refused shapes (and, for a web change, the model's refused tools); a guard that cannot
  judge, or has not answered in 20 s, refuses (agy itself lets a call through when its hook
  fails or times out). The walls let the turn write only its job folders, read the runner's checkout, and reach no key file,
  Keychain tool, git data or the guard's own files. The seat is narrower than Claude's and Codex's (no `gh`, no
  sign-ins, no worktree or PR; on a web build the runner does the git steps). No guard, no walls, no sign-in, or a work
  folder with its own agy hooks file: skipped by name (`AGY_GUARD_MISSING`, `AGY_WALLS_UNAVAILABLE`,
  `AGY_SIGNIN_NEEDED`, `AGY_WORKSPACE_HOOKS`, `AGY_GUARD_DOWN`). One limit: its shell shares the sandbox with agy, so
  the walls cannot hide the lane's own sign-in from a command; only the guard's refused text does.
- The shared mail masker stands in known committed-LP names and marked deal figures on the draft
  routes and restores them for the next seat. Everyday text keeps its wording. A failed LP lookup,
  unreadable material or a privacy hold keeps the draft on the subscription seats. The Workers AI
  rung requires the platform's Workers Free cap. Gemini requires West Peek OS's no-billing project key.
- `perplexity/sonar` needs a pricing row before it is routable, and `liveSearch` refuses an answer
  from a model that cannot search (`tests/modelRegistry.test.ts`).

## Her emergency Claude key switch (26 Dec 2026)

- Settings shows it to the developer only (anyone else gets a 404 from `/api/developer/emergency-key`). One press turns
  it on for 24 hours at most, or off. Boss OS holds the switch (`claude_api_emergency_her_key_until`), sets the end and
  keeps the cap on her key; West Peek OS sends on or off, never a time.
- West Peek OS records each run in `emergency_key_log` and emails the developer once on and once off, with what was
  spent. The minute tick closes a run at its end time, or when Boss OS says it was turned off there.
- Both presses go through `authorize()` (`emergency_key.turn_on`, held to the developer role; `emergency_key.turn_off`).
  The row is written before Boss OS is asked: if it will not write, nothing is sent.
- A turn-on or turn-off that Boss OS does not confirm leaves the row `unsure`. The developer gets one alarm
  ("your Claude key may still be on"), the minute tick asks for off until Boss OS says off (a turn-on still waiting
  for its answer is left alone for one minute), and such a row is never closed by time alone. No new switch-on is sent
  until an unconfirmed off is confirmed.
- A switch or a spend that cannot be read shows as not known, never off and never $0. An email that fails to send is retried for
  15 minutes (from turn-on, or from the end of the run), then left as recorded.
- Not built yet: the chiefs do not call her key when the switch is on. The Worker's chief turns and the Mac's claimer
  still use the order in `src/shared/ai/modelOrder.json`.

## TLC sponsor emails (the 2027 plan, 24 Dec 2026)

The approved words are private: they live in `tlc_words` (migration `0347`, one row per brand and slot `E1`..`E4`,
`ANS_*`, `SHEET`), never in this repo. `services/tlcWords.ts` is the one reader. A brand with rows there is on the
plan:

- **One approval, four emails.** Email 1's card shows all four in exact words; only the owner's approval counts
  (not the other partner's, not hands-off). The follow-ups go on days 3, 7 and 14 without another tap and stop for
  good at a reply, bounce, opt-out or no. Words or address changed after that approval are held and asked again.
- **What the approval replaces.** A plan email needs no approved pitch page or playbook. Every other brand email still
  does. `brand_send`, the restart date, the spam pause, the outside-email list, NeverBounce and the exact-words guard
  (`tlc_approved_email`) hold both.
- **Pace.** At most 15 new first emails per New York week, counted over all passes; a company emailed in the last 60
  days is held.

Migration `0345` opens with a comment about the words a follow-up takes from the database. It holds no such table: it
holds only `tlc_approved_email`. A merged migration is never edited, so the correction is here.

## Repo conventions

The rules themselves are in `AGENTS.md` § Layout, the one copy. This section holds only the detail behind them.

- `migrations/` runs from `0001_…` to the newest file there (`0339_…` on 17 Dec 2026; numbers have gaps).
  **firm_scope lives on the aggregate ROOT** (`intelligence_run`, `work_packet`, `scheduled_job`, `notification`,
  `research_project`, `capability`, `connector`, `admin_source`, `lp_engagement`, …): child rows inherit it through
  their foreign key rather than duplicating it, so a scope can never disagree with itself. Repeating new action-type
  keys as compensating `INSERT OR IGNORE` in the new migration is the P4 convention.
- `src/client/styles.css`: that components never declare colour is a style rule, not a CI gate, since the 1 Nov 2026
  test cleanup. `docs/WEST_PEEK_DESIGN_REFERENCE_AUDIT.md` says why each design rule exists.

## Test traps

The rules are the one-liners in `AGENTS.md` (§ Commands and § Test traps), the one copy; this is why each holds
(the owner's ask, 16 Dec 2026: the rules file keeps commands, traps and pointers; the detail lives in docs).

- Narrowing a boundary scan: the two P16 refinements in `IMPLEMENTATION_LEDGER.md` show how.
- Scheduling: a Cron Trigger cannot fire in local `wrangler dev`, so `POST /api/jobs/tick` reaches the same path
  and tests call it directly.

`vitest.config.ts` caps `maxWorkers` at 4: each suite stands up its own miniflare instance and binds
a port, and past ~8 in flight the machine runs out of ephemeral ports (EADDRNOTAVAIL — a resource
limit, not a test failure).

`e2e/d1-design-states.spec.ts` is the design system's own regression suite: it measures hover
contrast, the focus ring, and the rule that no surface may render an ambiguous blank for a reader
who lacks the authority to act on it. It provisions its own low-authority identity — read it before
changing `styles.css`, an empty state, or a reserved control.

Below 900px the primary nav is a sheet behind `data-testid="nav-toggle"`, so a Playwright spec that
drives navigation at a phone width must go through `e2e/support/nav.ts` (`gotoSurface` /
`openNavIfCollapsed`) rather than clicking a nav button directly. At laptop widths the rail is always
on screen and every existing selector resolves unchanged.

The e2e suite runs on ONE worker (`playwright.config.ts`): every spec drives the same local D1, so the
isolation boundary is the database, not the file. If specs interleave, journeys corrupt each other's
state.

Several journeys also assume a **clean firm**. That precondition used to be a manual instruction here
("`rm -rf .wrangler` before a full run"), which left `npm run e2e` non-idempotent: running it twice in
a row failed six specs the second time, with assertion errors that look like product defects and are
not. The precondition is now part of the command — `scripts/e2e/prepare-local.mjs` stops any stale
listener on the e2e port and deletes the local D1 before Playwright starts, and
`reuseExistingServer` is `false` so the suite can never attach to a server holding the database it
just reset or serving an older build. Do not re-introduce the manual step, and do not set
`reuseExistingServer` back to true. Override the port with `WPOS_E2E_PORT` if 8787 is taken.

## "Land it now": a partner's reply becomes a tracked job (26 Dec 2026)

`src/worker/services/landNow.ts`. A partner saying "land it now", or "put just X live", used to be answered "Got it"
with nothing able to act on it.

- **Who reads it.** A model reads the email (`decision.landNow`, `partnerUnderstood.ts` and `replyIntent.ts`). The
  word list is used only when no model answers, and then it approves nothing: it opens a card for a chief, which the
  later model read takes over. Quoted older mail is cut before either reads it.
- **All of it.** Approval is written on the card he replied on, else his one open card waiting on him. Two waiting
  cards are never guessed between: a chief gets it.
- **One part.** A new card opens a small pull request holding only that part, approved on his words. The larger card
  is not approved and its preview stays as it was. A part pull request that is not narrower than the one it came from,
  or whose files cannot be read, loses the approval and becomes a preview.
- **Done means live.** A land-now card is not finished until the run reports the live check (`live_proof`), so the
  confirmation email cannot be sent before the change is seen live. A pull request merged by hand goes to that check.
- **A live check that never reports.** Each landing run that ends without it is a failed try: three tries and the card
  blocks and rings a chief of staff (`MAX_WORK_ATTEMPTS`, `workSweep.ts`). If GitHub says the pull request is merged,
  the sweep re-opens a land-now card once (`releaseMergedLandings`); after the second block it stays with the chief.
- **The same email twice** opens one job (`work_card_land_now`, keyed on the message).
- **Nothing of Scooter's goes live without his own words**, and no new kind of email goes to him.

## Partner asks that stalled: the read-only list

`npm run vault:run -- npm run -s asks:stalled > <a file outside this repo>` (`scripts/ops/stalled-asks.mjs`). It reads
production with SELECT only, asks GitHub about each pull request and each changed page for a status, and writes
nothing. It takes no options.

- **It lists** open partner cards (who owes the next step), website previews by whether the partner got one
  (`src/shared/hand-sent-previews.json` counts), and partner messages whose saved reading asked for something that is
  not shown done. A message with no saved reading is listed as needing a read, never guessed from its words.
- **NOT READ, never none.** A query, pull request or site that could not be read is named and the command exits 2.
- **The output is private.** It carries ids, states and ages, no words or addresses, and still stays off GitHub and
  out of CI logs: the repo is public.
- **Two limits.** A page that answers is not proof the change is on it: open it before closing a card. A closed card
  with no landing time and no "done" email is dated by its last update.

## A website card merged by hand

The sweep releases a merged card that carries a partner's recorded yes, or that was already ready to publish. For a
card blocked in BUILD with a green check and no recorded approval, read the live page first, then run
`npm run vault:run -- node scripts/ops/developer-close.mjs <card-id> --verified "<page read, what was seen>"`. It
records the merge and what was seen, marks the card done, records no approval and emails nobody (tell the partner with
the developer-email door). It refuses a held card, an unmerged or unread pull request, and a preview-first card with no
recorded partner yes: those stay open (migrations 0219 and 0220).

## The outside grader's door (1 Jan 2027)

Boss OS's grader, its own Worker on the same Cloudflare account, checks each morning that Wren and Walker can really
act. It reaches this repo through one named entrypoint, `GraderDoor` (`src/worker/graderDoorEntrypoint.ts`), which has
no URL: only a service binding can call it. The logic is `src/worker/services/graderDoor.ts`.

| Call | What it does | What comes back |
|---|---|---|
| `fileTest({agent, day, nonce, word})` | Puts a TEST `.eml` with today's word in an attached file into the document store and opens it with the reader behind the chief's mail-read tool; files one TEST card to an active worker, stowed in the same transaction; sends the ring to `grader@sequoiataylor.com` | `{filed, stopped?, failed?}`: `failed` names the powers (`read`, `card`, `ring`) that did not work |
| `evidence({agent, day, nonce})` | Reads this door's own TEST card back, and whether the chief has finished a turn in the last 26 hours | the word read (or `unread`), and `recent`, `none`, `seat_used_up`, `failing` or `stopped` |
| `stats(from, to)` | Counts the chiefs' subscription seat runs in a range of at most 15 days | counts and a time, per chief |

- No model turn is spent, so no chief's own turn runs, and each TEST proves less than the whole power. **Read:** a
  fixture this door stores, opened by the reader behind the chief's mail-read tool; no mail is received, so receiving
  mail is not tested. **Card:** the filing every card goes through, made by the system, not by the chief's tool.
  **Send:** its own sender to one fixed address, over the same mail transport and chief address; not the partner-mail
  tool.
- Whether the chief can take a turn is read from the turns already run, by the hourly health check's two rules. A turn
  is a `partner-session` run; an answer read carrying a chief's id is not. A failed session is stored `REPORTED`, so
  its report decides. **Failing:** work queued over 6 hours with nothing reported (or a wake left unanswered), or the
  last 3 turns failed, or every turn in 26 hours failed. **Used-up seats:** the newest turn waited on a spent plan; it
  is never read as working, and once the reset is 6 hours past with work still waiting it is failing.
- While a partner's stop is on, `fileTest` stores, files and sends nothing (`stopped: true`) and the turn reads
  `stopped`.
- Asking again with the same test does only what is not done yet, so a power that failed is retried the same morning.
  A send slot is claimed before anything goes: at most 3 rings for each chief in a UTC day, whatever the card store
  does.
- A power this door could not do is recorded (event `grader.tested`: power names and the time), and 30 minutes later
  the hourly health check files it as that chief's own fault. A drill records nothing. A ring that was sent and never
  arrived is known only to the grader.
- Nothing else leaves: no name, card text, mail text or LP data. A card's title is returned only when this door wrote
  it, rebuilt from a 12-character code.
- A chief who is not `ACTIVE` is not tested (`filed: false`). At most 12 TEST cards are filed in 24 hours.
- The counts leave out a turn that only waited on a spent plan.
- The test cards are `CANCELLED` with `NO_ACTION_NEEDED`, so they are on no list and the stowed purge removes them.
- The ring is the one address outside the firm the lane check clears for it, alone and with no attachment.

