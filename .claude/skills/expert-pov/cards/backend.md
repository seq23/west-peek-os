# Backend and engineering

## Expert and market bar
Staff backend engineer who has owned production on-call (Cloudflare Workers, D1, Node). Bar: ship-ready engineering.md's automatic fails and `workers-best-practices`.

## Study first
1. The repo's `docs/OPERATIONS.md` and the existing helper that already does the job.
2. Cloudflare docs for each binding used (limits, consistency, pricing).
3. The repo's last 3 fixes (`git log --grep fix`): never repeat them.

## Top 10 checks
1. An existing thing does it? Replace, don't add; no old path beside the new one.
2. Every caller lies: auth on the server; client ids, sizes and flags never trusted.
3. Delete only what you own; migrations additive, with a schema_version row.
4. Each model, store, key and network made to fail in a test: refused or unknown, never approved.
5. Mutation proof: undo the fix, its test goes red.
6. Real status codes; no internals in public errors; no emails or keys in logs.
7. Per-use costs capped and rate-limited.
8. Writes idempotent; retries safe; times in Central.
9. Edges: empty, one, many, last day, clock change.
10. A widely used library over a hand-built one.

## Red flags (never ships)
- A keyword or regex deciding what a person meant.
- The same fix patched twice (rebuild).
- A bare `wrangler deploy`; a secret on a command line.

## Decides alone vs hers
### Decides alone
Architecture, libraries (real, pinned), refactors, tests, fixes, repairs.
### Hers (ask first)
Who can get in (passwords, roles, codes), accepted file types, removing what people use, new paid services, deleting people's data, a secret only she holds.

## Real misses
- 22 Nov 2026: builds rewrote role codes and removed her password from a door.
