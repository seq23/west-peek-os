## West Peek OS add-on: private-data-routing

These are the West Peek OS specifics for this method: the one order file, its limited row, and what here is limited.

- The OS's own rules file here is `AGENTS.md`, the repo-local written authority for any agent working in this repo.
- The one order file here is `src/shared/ai/modelOrder.json`. Real LP data takes its LP row, decided by `src/shared/ai/lpFence.mjs`; that row's free lanes see masked text only, and are skipped when masking fails or the committed-LP list cannot be read.
- **What the LP row covers here** (`lpFence`, `docs/AI_GOVERNANCE.md`): committed LPs' names, deal terms and fund figures, and every run on a fund-side machine (`FUND_SIDE_MACHINE_KEYS`). The row runs West Peek's Claude plan seat first; Codex and agy only while her backup switch is on; then free lanes on masked text only; the capped Claude API last. None of it ever goes in a repo.
- **LP prospects are not LP data here** (her call 4 Nov 2026; the `lp_fundraising` machine in `src/shared/ai/contentClass.ts`): outreach, intro emails, replies before a commitment, meeting prep and research run on their kind of work, unmasked. So a free lane reaches them only in kinds 3 and 4 (reading, bulk writing). Kinds 1 and 2 and the first read never take a free lane, and a call marked important (a partner or outsider reads it) is kind 1. A committed LP's name or a deal-term or fund-figure marker turns the run into LP data. Prospects' names still never go in a repo. Boss OS's routing for its own LP search and outreach is its own and is not read here.
