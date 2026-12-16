## West Peek OS add-on: private-data-routing

These are the West Peek OS specifics for this method: the one order file, its limited row, and the confidential LP rule.

- The OS's own rules file here is `AGENTS.md`, the repo-local written authority for any agent working in this repo.
- The one order file here is `src/shared/ai/modelOrder.json`. Real LP data takes its LP row, decided by `src/shared/ai/lpFence.mjs`; that row's free lanes see masked text only, and are skipped when masking fails or the committed-LP list cannot be read.
- **Names of committed LPs (in the fund) and deal terms are confidential**: never to a free or training-permitting route or any repo, whatever the cost; Claude first, and Codex on her ChatGPT plan (never an API key) is the one allowed backup (her call 13 Nov 2026); enforced at the router, unknown terms = training, fail closed. LP prospects (outreach, intro emails, prep, research on them) may use free models (her call 4 Nov 2026); their names still never go in a repo.
