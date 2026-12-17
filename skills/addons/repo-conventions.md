## West Peek OS add-on: repo-conventions

These are the West Peek OS specifics for this method: its brains, pin test, migrations test, migrations convention, scheduling, validators, vault, model order file and cap ledger.

- The OS's own rules file here is `AGENTS.md`, the repo-local written authority for any agent working in this repo.
- **Brains**: the OS that holds them is Boss OS; the hourly pull, the brains API, the brain helpers and the brain-writing runner are all Boss OS's. This repo has none of them and never writes a brain. It only reads `~/Brains/west-peek.md` on the Mac (`scripts/lib/brain-facts.mjs`, its Partners and Businesses sections, confidential spans removed).
- **Metric writer**: this repo has no brain metric writer.
- The pin test here: `tests/policy.test.ts:41-50` (`latestMigrationName()`). The migrations test: `tests/migrations.test.ts`. `DROP` is checked here, not only convention: `npm run validate:migrations-keep-data` (in CI) fails a new or changed migration that drops a table holding data, drops a column, deletes every row, truncates, or loses a column in a rebuild, unless it carries a `-- destructive-ok: <reason> (backed up: <where>)` line.
- The migrations convention (additive-first, applied migrations never rewritten, compensating `INSERT OR IGNORE`) is in `AGENTS.md`, Layout → `migrations/`.
- **Scheduling here**: one Worker cron (`wrangler.toml`, every minute) runs the `scheduled_job` rows; a row with `daily_at_tz = 'America/Chicago'` keeps her clock (`docs/OPERATIONS.md`, "A duty on her clock"). The Mac's three launchd jobs are in `deployment/launchd/` and run on intervals or KeepAlive, never a clock hour, so there is no plist shifter here; `npm run launchd:install:local-jobs` installs local-jobs.
- **Validators**: each is an `npm run validate:*` script with its own `--self-test`, and the matrix is `REPO_VALIDATION_MATRIX.md`.
- The vault is the encrypted vault at `~/.west-peek-os/vault/` on the Mac (`scripts/vault/`, `npm run vault:*`; values never printed).
- The model order file is `src/shared/ai/modelOrder.json`; its `$comment` says what reads it. Kind 2 here starts on West Peek's Claude plan seat; Codex and agy run only while her backup switch is on.
- Privacy: only real LP data is limited: it takes the `LP` row in `src/shared/ai/modelOrder.json`, decided by `src/shared/ai/lpFence.mjs`, whose free lanes see masked text only (`private-data-routing`).
- **Cap ledger**: not called from here yet. The `claude_api` lane is a named hook (`src/worker/ai/runAi.ts`, `API_HOOK`), so it adds nothing the spend lever did not already allow.
