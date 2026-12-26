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
| PARTNER_SESSION (and CHIEF_WORKER inside it) | mac, then github | a chief does repo, shell and browser work, which needs the Mac (owner, 25 Dec 2026: "simone and noelle should also work on maca nd github with failover"; Wren and Walker too). On GitHub a repo or sign-in step is a named stop |
| Codex seat runs | mac | the ChatGPT login is on the Mac |
| Meet listener | mac | needs the Mac's mic and screen |

On GitHub the Codex and agy rungs of a model ladder are skipped (not usable there), so the ladder
falls to the next rung, as it already does on the Mac when a seat is away.

## Fallback

The Mac claims a github-lane kind only after it has waited 30 minutes (`GITHUB_FALLBACK_SECONDS`), so
a stopped runner never strands a card. The other way round, the GitHub runner claims a PARTNER_SESSION only
once the Mac has left it waiting 10 minutes (`MAC_FALLBACK_SECONDS`), so a Mac that is asleep or off never
strands one; its five-minute schedule is what picks it up, with no start-on-queue call. A claimer that sends
no lane claims everything (old behaviour).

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
