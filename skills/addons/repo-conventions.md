## West Peek OS add-on: repo-conventions

These are the West Peek OS specifics for this method: its own pin test, migrations test, migrations convention, vault and model order file.

- The OS's own rules file here is `AGENTS.md`, the repo-local written authority for any agent working in this repo.
- **The pin test**: the newest `schema_version` row equals the newest migration file name, so a forgotten row fails CI. west-peek-os `tests/policy.test.ts:41-50` (`latestMigrationName()`).
- **And re-applying every migration is a tracked no-op** (west-peek-os `tests/migrations.test.ts`).
- **Note**: no validator yet rejects `DROP` in a new migration in west-peek-os; "additive only" is convention there.
- The migrations convention (additive-first, applied migrations never rewritten, compensating `INSERT OR IGNORE`) is in `AGENTS.md`, Layout → `migrations/`.
- The vault is the encrypted vault at `~/.west-peek-os/vault/` (`scripts/vault/`, `npm run vault:*`; values never printed).
- The model order file is `src/shared/ai/modelOrder.json`; its `$comment` says what reads it.
- Privacy: only real LP data is limited: it takes the `LP` row in `src/shared/ai/modelOrder.json`, decided by `src/shared/ai/lpFence.mjs`, whose free lanes see masked text only (`private-data-routing`).
