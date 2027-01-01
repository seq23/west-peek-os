# 2027-01-01: every model lane names its credential and floor; the full-agents list points at the order

Built (step p0-chains, West Peek half): `credential` and `floor` on every lane row of `src/shared/ai/modelOrder.json`,
`lane_order` in `src/shared/chiefs/full-agents.json` pointing at `chief_session`, and its check in
`scripts/validate/every-chief-has-every-capability.mjs` (run by CI as `validate:full-agents`).

PROVEN: the check and its planted cases (self-test and `tests/everyChiefHasEveryCapability.test.ts`).
UNPROVEN: nothing reads `credential` or `floor` at run time yet; the chiefs' order and masking are unchanged.
