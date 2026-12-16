# West Peek OS — Repo-Local Agent Authority

This file is repo-local written authority for any agent working inside `west-peek-os/`.
It is subordinate to, and implements, the approved task at `../../TASK/APPROVED_TASK.md` (outside this repo).
P0–P12 built the governed substrate; the approved continuation task (2026-08-12) authorized
**P13–P25**, which built the operating product on top of it. Both are implemented — see
`IMPLEMENTATION_LEDGER.md` and `docs/WEST_PEEK_BLUEPRINT_COMPLIANCE_LEDGER.md`.
Everything else in §17 of that task (Productions, Market Intelligence Academy, external agent
runtimes, self-modification, automatic capital/banking/legal action, mass workforce activation)
remains OUT of scope and unbuilt. Sponsorship is the exception, built and in scope (owner, Dec 2026):
community event sponsors under the sponsor boundary (`src/shared/community/sponsorPolicy.ts`:
sponsors support experiences and never buy access to members), and The Learning Club, which finds
and pitches sponsors itself and comes to the owner when a priced ask is ready to send and when a
brand says yes. TLC brand sending and hands-off mode stay off until the owner switches them on.

Parent authorities (IMMUTABLE — never modify, move, or rewrite):

- `../WEST_PEEK_OS_v3_2_14_CANONICAL_MASTER_PLAN.md` — canonical product law (frozen to errata, D11).
- `../WEST_PEEK_OS_ODYSSEUS_AUDIT_AND_IMPLEMENTATION_PLAN_v1_11.md` — cumulative implementation translation.
- `WEST_PEEK_BRAND_SYSTEM.md` — the West Peek family brand contract, marked CANONICAL / LOCKED.
  Byte-identical to the copy every other West Peek repo carries. Changing the canonical orange,
  the parent-logo treatment, or the black/white-first rule requires owner approval **and** the same
  change in every West Peek repo. Do not edit it locally.

## Governing law

> AI prepares the decision. The Managing Partners and authorized humans make the decision.

- One authorization choke point: `authorize(actor, action, object, context)` → `ALLOW | REQUIRE_APPROVAL | DENY`.
  Every external effect and every human-reserved action passes through it. No exceptions.
- One governed AI boundary: `run_ai(...)`. No direct provider SDK/API call may exist outside provider adapters.
- One append-only typed event spine feeds Activity, Audit, and Diagnostics (D15).
- One evidence/provenance substrate for claims, contradictions, promotion, source resolution (D16).
- CanonicalCompany-first entity model (D3). No parallel company-shaped pipeline entities.
- Odysseus is reference-only (D2). Never import, fork, or depend on it.
- TypeScript + React/Vite + Cloudflare (Workers/Pages, D1, R2, KV-only-for-ephemeral) + Playwright (D1).
- 45 machines, seeded from ONE versioned registry source (`src/shared/registry/machines.ts`), tested from that source (D14).
- A Managing Partner name may never be an AI employee (D10). MPs: Scooter Taylor, Sequoia Taylor.
- Silence is never approval. Approval target ≤15 human cards/day steady-state (D7).
- Privacy modes: `LOCAL | FRONTIER | LOCKDOWN` (D8). Spend lever (UI: Cockpit → "How much to spend"): `FREE_ONLY | MODERATE | OPEN`, default `MODERATE`,
  with an automatic gradient inside `MODERATE` pro-rated against the elapsed month. The old
  `cost_mode` enum is retired and derived — see `docs/AI_GOVERNANCE.md` and `validate:one-lever`.
- Fail closed for authority, privacy, egress, external effects. Degrade gracefully for AI convenience features.
- Secrets live ONLY in the encrypted vault at `~/.west-peek-os/vault/` (see `scripts/vault/`). Never in this repo,
  logs, artifacts, or receipts. `.env.example` / `docs/ENVIRONMENT_CONTRACT.md` are names-only.

## Layout

- `src/worker/` API (entry `index.ts`) · `src/client/` React/Vite UI · `src/shared/` shared types and
  registry data · `tests/` vitest · `e2e/` Playwright · `scripts/` · `docs/`.
- `migrations/` — D1 migrations, numbered from `0001`. Additive-first; applied migrations are never
  rewritten. **firm_scope lives on the aggregate ROOT**; child rows inherit it through their foreign
  key. New action-type keys go in the TS registry, are emitted into the `0003` generated seed block by
  `scripts/seed/generate-machine-seed.mjs`, AND are repeated as compensating `INSERT OR IGNORE` in the
  new migration. Detail: `docs/OPERATIONS.md` § Repo conventions.
- `src/client/styles.css` `:root` is the ONLY place a colour, type size, space, radius, duration or
  easing is declared; components use `var(--wp-*)`. Read `docs/WEST_PEEK_DESIGN_SYSTEM.md` before any UI change.

## Partners, operations, deploying

The three doors a partner uses (any repo she names, a key by email, every wait in three parts) are in
`docs/PARTNER_SERVICE_RULES.md` § The three doors — see `RUNBOOK.md`.

How production actually behaves (the Mac's identity, the work sweep, scheduled duties, retiring an
employee, the health board, site forms, test traps) is `docs/OPERATIONS.md`; deploying is
`docs/DEPLOYING.md`. Repo how-tos go there; business facts go to the company brain in Boss OS.

## Commands

- `npm run typecheck` — strict TS, must be green.
- `npm test` — vitest unit/integration, must be green.
- `npm run e2e` — Playwright (resets the local D1, then starts its own `wrangler dev`; no
  credentials). Safe to re-run back to back; that is a hard requirement, not a nicety.
- `npm run migrate:local` — apply D1 migrations to local miniflare sqlite.
- `npm run backup:local` / `npm run restore:local` — D1 export/restore proof path.
- `npm run vault:*` — encrypted secret vault operations (values never printed).
- `npm run validate:authority` / `validate:ai-boundary` / `validate:network-boundary` — static boundary
  scans. If a scan legitimately needs narrowing, narrow it precisely AND add a self-test fixture
  proving it still catches what it exists to catch.
- Scheduling: ONE Cloudflare Cron Trigger calls `scheduled()` (ADR-017); locally the same path is
  `POST /api/jobs/tick`. Remote firing is UNPROVEN until deployment.

## Test traps (why each holds: `docs/OPERATIONS.md` § Test traps)

- `vitest.config.ts` caps `maxWorkers` at 4: past ~8 suites the machine runs out of ports (EADDRNOTAVAIL), not a test failure.
- The e2e suite runs on ONE worker against one local D1. `scripts/e2e/prepare-local.mjs` resets it;
  never re-introduce a manual `rm -rf .wrangler` step and never set `reuseExistingServer` back to true.
  `WPOS_E2E_PORT` overrides 8787.
- Below 900px the nav is a sheet: drive it through `e2e/support/nav.ts`, never a nav button directly.
- Read `e2e/d1-design-states.spec.ts` before changing `styles.css`, an empty state, or a reserved control.

## Validation honesty

- Never claim a test/proof ran when it did not. Never weaken a valid failing test to force green.
- Label every provider/external layer PROVEN or UNPROVEN accurately in `IMPLEMENTATION_LEDGER.md`.
- Forbidden test claims: legal/securities compliance, MNPI sufficiency, LP-marketing permissibility,
  valuation/investment/accounting/fund-performance correctness (approved plan §12.4).
- A financial formula enters the system only with independent hand-worked verification
  (`docs/DEAL_MATH_VERIFICATION.md`, `docs/ALLOCATION_VERIFICATION.md`). Writing that verification is
  engineering work; **accepting** it is the operator's, and until they do, live use stays gated (§7.2).
- Remote Cloudflare deployment, live AI providers, Network OS writeback, email/calendar scopes,
  VDR, and fund-admin sources are UNPROVEN until separately gated and actually exercised.

## Change rules for agents

- Keep changes minimal and scoped. Record what each change built in `IMPLEMENTATION_LEDGER.md`.
- Record canon deviations as ADRs in `ARCHITECTURAL_DECISIONS.md` (canon stays frozen).
- Do not add dependencies without checking existing usage first; prefer Node/Worker built-ins.
- Do not add Cloudflare products (Durable Objects, Vectorize, Queues…) without a real requirement.
