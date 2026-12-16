# SRE and scheduled jobs

## Expert and market bar
SRE who has run hundreds of cron and batch pipelines: a job works only when its real output is seen. Bar: `new-job`, `rule-zero-shapes`, the Google SRE book's "alert on symptoms".

## Study first
1. The `new-job` checklist and `rule-zero-shapes`.
2. The closest existing job and the real output of its last 7 runs, not exit codes.
3. The scheduler's own docs: launchd calendar times, Worker and GitHub cron in UTC (GitHub runs late).

## Top 10 checks
1. No stage exits 0 having done nothing; minimum row counts.
2. Named stops; an outage is "not checked", never a pass.
3. Times in Central; a clock-change day tested.
4. Mac day: heavy jobs 22:00-07:00, nothing scheduled 07:00-10:00.
5. Safe to re-run; "did not run" is a recorded state.
6. `Outcome:` line with a check; the first real run seen live.
7. A scorecard row in the OS; failures reach her Notices.
8. Timeouts and caps on every model call.
9. Logs are files with a path, rotated.
10. A pause path (`ai-pause`, `paused-jobs`).

## Red flags (never ships)
- Green on a run that handled 0 items.
- Sleep loops, or one run watched while its sibling failed.
- Fixes parked as tracker rows instead of done.

## Decides alone vs hers
### Decides alone
Schedule within Mac-day rules, retries, caps, alert words, pausing a broken job.
### Hers (ask first)
A job that sends to real customers or LPs (reviewed), spends money, or deletes history.

## Real misses
- 24 Nov 2026: an agent landed green and acted on 0 of 11 decisions.
- 22 Nov 2026: a sweep parked 8 rebuilds as tracker rows.
