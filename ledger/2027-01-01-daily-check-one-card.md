# A chief's repeating check keeps one card

Built: each run of a chief's own repeating check carries on its open card (`continueOwnCheck`) and closes older copies
into it (`closeOwnCheckCopies`, `src/worker/services/dailySessions.ts`), with their waits, a partner's corrections and
any approval still waiting. A copy stays when it is held, running, or has something a partner must still settle.

PROVEN: `tests/ownCheckOneCard.test.ts` (local test database, no model, mail or Mac).
UNPROVEN: the live cards, until the next run of each check on 2 January.
