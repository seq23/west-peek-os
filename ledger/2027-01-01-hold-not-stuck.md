# 2027-01-01 — a job waiting on usage or our own repair holds; who West Peek's API credit is for

**Her words:** "he should just hold the job until the credits renew or if its an important job use the api creedits if
available" and "TLC work isnt important os yes it can wait api id prefer for important things like emails from scooter
or me and etc...and repo work can be done on codex antigravity".

## Why a wait became a STUCK email
A session's run was given back only for a wait of an hour or more. A card waiting on our own repair, or cut off by
usage after saving its ask, spent all six runs on short waits, stopped part way, and the block emailed STUCK.

## Built
- A saved wait can name what it waits on (`on: our_work | usage`, or the repair's `card_id`). When every unfinished ask
  waits that way, the session holds at least an hour and keeps its run, at most 72 times in a row; after that the normal
  stuck rules apply, so it cannot loop (`services/partnerSession.ts`).
- Repo work (`HARD_INTERNAL`): Claude seat, Codex, agy, then West Peek's API. With her backup switch off it is the seat
  and then the API, as before; the switch is unchanged.
- Learning Club work never uses the API: `no_paid_api` in `modelOrder.json`, read by `runAi`, the claim and the Mac's
  session runner. A partner's own mail is exempt.

## Not built
- Boss OS keeps a snapshot of the order file for its model plan page; it is refreshed in that repo
  (`npm run docs:model-plan -- --wpos`), not here.

## Proof
`tests/chiefRunsFinish.test.ts`, `tests/tlcNoPaidApi.test.ts` and the model-order tests. Recorded replies only: no
live model or vendor was called.
