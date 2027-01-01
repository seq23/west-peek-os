# Where a West Peek OS job runs: GitHub or the Mac

Decided 14 Dec 2026 ("go github"). The code is the rule: `LOCAL_JOB_LANES` and each kind's `runsOn` in
`src/shared/work/localJobs.ts`, and a phase's own `runsOn` where it differs (`jobLane()`); the claim filter is
`laneCondition()`.

## The test

A job kind runs on **GitHub** when all four hold:

1. It needs no Mac-only step: no sign-in window, mic, screen or file that exists only on the Mac.
2. It ends within GitHub's 6-hour job limit.
3. Every key it reads can be a GitHub secret (it is in the vault and fits `WP_RUNNER_ENV`), and every key it
   WRITES with can too. 15 Dec 2026 (wc_540eb071): no key in `WP_RUNNER_ENV` can push to a repo or merge a PR,
   so a build proven on GitHub was refused at `git push` three times. A phase that pushes stays `mac` until one can.
4. Its model runs on West Peek's plan token (`WP_CLAUDE_CODE_OAUTH_TOKEN`), or on a free model.

Anything else stays on the **Mac**.

## Today

| Kind | Lane | Why |
|---|---|---|
| WEB_PROPERTY_CHANGE PLAN | github | reads the repo, the plan token |
| WEB_PROPERTY_CHANGE BUILD, LAND | mac | they push and merge; the runner's keys cannot write to any repo (fails test 3) |
| PARTNER_SESSION (and CHIEF_WORKER inside it) | mac, then github | a chief does repo, shell and browser work, which needs the Mac (owner, 25 Dec 2026: "simone and noelle should also work on maca nd github with failover"; Wren and Walker too). On GitHub a landing or browser step is a named stop |
| Codex seat runs | mac | the ChatGPT login is on the Mac |
| Meet listener | mac | needs the Mac's mic and screen |

On GitHub the Codex and agy rungs of a model ladder are skipped (not usable there), so the ladder
falls to the next rung, as it already does on the Mac when a seat is away.

## Fallback

The Mac claims a github-lane kind only after it has waited 30 minutes (`GITHUB_FALLBACK_SECONDS`), so
a stopped runner never strands a card. A claimer that sends no lane claims everything (old behaviour).

## A landing beside another job

The Mac runs one job at a time, with one exception. While it runs any job but a LAND (a build or a chief's session,
either of which can hold it for hours) it also asks for a queued LAND (claim lane `mac-land`, every 30 seconds, one at
a time), so a publish a partner approved never waits behind it, and a session waiting for a pull request to merge never
holds back the LAND that merges it. That lane hands out nothing but a LAND. On the ordinary claim a LAND goes first too
(`LANDING_FIRST`, `src/worker/ai/subscriptionSeats.ts`).

## Mac away: the GitHub lane for the chiefs

A PARTNER_SESSION is the Mac's first. GitHub may take one when the Mac is **away** (it has polled before and nothing
of it has been heard for `MAC_AWAY_SECONDS`, three minutes; a long job's progress counts as heard) or once the run
has waited `MAC_FALLBACK_SECONDS` (10 minutes). A Mac never seen, or a heartbeat that cannot be read, is **unknown,
not away**: the 10-minute wait still covers it.

- **One lease per card.** The database holds one live run per card (the partial unique index from migration 0219),
  and a claim is one conditional write (`status = 'QUEUED'`), so whichever lane writes first has it. A lane whose run
  was handed back to the queue can no longer report or ping it.
- **The doorbell.** The Worker starts `local-jobs-runner.yml` on `main` when such a run is queued and on its minute
  tick (`services/githubDoorbell.ts`). One start per queued run, however many ticks arrive; a refused start is kept on
  the row and tried again after `RING_AGAIN_SECONDS`. Key: `WP_OS_WAKE_DISPATCH_TOKEN`, else
  `WP_OS_RUNNER_DISPATCH_TOKEN`. The workflow's five-minute schedule is the backstop.
- **When the lane does not answer** (start refused, no key, or a started run not heard from for 20 minutes) the
  developer is emailed once through the stuck alarm. The card stays queued.
- **What stays on the Mac:** landing a pull request (own repairs included), filing an own repair that only the Mac may,
  and anything needing the signed-in browser. A GitHub run answers those with a named stop
  (`LAND_MAC_ONLY`, `REPAIR_MAC_ONLY`, `BROWSER_MAC_ONLY`), reports `needs_mac`, and what is left is queued
  `mac_only`: GitHub never claims or rings it. A partner's new words start fresh on either lane.
- **Model:** the same order as on the Mac (`chief_session` in `src/shared/ai/modelOrder.json`), on West Peek's plan
  token only.
- **The public log.** The claimer's output goes through `runBehindWall` in `scripts/claimer/runner-env.mjs`: only
  fixed lines made of ids, statuses, stop codes and tool names are printed; any other line is counted, never shown.
  The workflow takes no card text as an input, uploads no artifact and writes no step summary.
- **Dry run:** `gh workflow run local-jobs-runner.yml --ref <branch> -f dry_run=true` installs the same pinned tools
  and prints `LANE_READY` or `LANE_NOT_READY`. It reads no secret, so it does not prove the sign-ins; only a run on
  `main` does.

## Running it

- Workflow: `.github/workflows/local-jobs-runner.yml`, every five minutes, one claim cycle a run.
- Secrets: `npm run vault:sync:github` on the Mac writes the one secret `WP_RUNNER_ENV` to the
  `local-jobs` environment (values on stdin only; `--dry-run` shows names and size). Run it after
  any vault change the jobs need. It sends ONLY the names in `scripts/claimer/runner-allowlist.json` (each with
  its reason); a required name the vault lacks is the named stop `RUNNER_NAMES_MISSING` and nothing is sent. A kind
  that starts reading a new vault name adds it there in the same PR (`tests/runnerAllowlist.test.ts` greps for it).
- Pins: `scripts/claimer/runner.pin` holds the seq-bin commit and the claude CLI version the runner installs.
  The repo is public, so the runner's log carries a job id and a stop code only, never a note or error body.
- Start-up: `scripts/claimer/runner-env.mjs` loads that secret as the vault would and runs the claimer once.

## Adding a kind

Set its `runsOn` by the test above. A kind that fails any of the four stays `mac`.
