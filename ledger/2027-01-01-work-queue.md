# Work queue: owner, boss, deadline and a late read on work cards (held)

Plan step 5, queue half. Held on its own branch: no pull request, no review, not deployed.

## Built

- `migrations/0390_work_queue_fields.sql` (number is provisional): `work_card` gains `boss_id`, `deadline_at`,
  `deadline_basis`, `reach_her_at`, `proven_at`; `owner_operating_control` gains `queue_enabled`, default off.
- `src/worker/services/workQueue.ts`: the door's stamp, the switch, the deadline read (a model reads the date the
  ask names, quoting its words), the boss, and the late read.
- `src/worker/services/workCards.ts`: the stamp is batched with the card's INSERT.

`work_card.due_at` keeps its meaning ("not owed before then") and is never written by the queue.

## Proven

- `tests/workQueue.test.ts` (13 tests) against the real migrations and the real card door, with the model's answer
  stubbed. Undoing each of 13 pieces of the queue in turn turns the file red.

## Unproven or not built

- No typecheck, no full test run, no review.
- No real model has read a real ask.
- Nothing calls `readQueue` yet; no late alert or email is sent.
- `reach_her_at` and `proven_at` are added and never written.
- The switch has no button or command.
- `src/worker/services/chiefHealth.ts` files cards without going through the door, so those are not stamped.
