# West Peek OS — Repo-Local Agent Authority

This file is repo-local written authority for any agent working inside `west-peek-os/`.
It is subordinate to, and implements, the approved task `TASK/APPROVED_TASK.md`. That file is not in this repo:
it stays in the Repo Operator package, and `IMPLEMENTATION_LEDGER.md` records each pass against it (SHA-256
`e323bce3…`). Its section numbers (§17, §12.4, §7.2 below) are that task's, not the master plan's.
P0–P12 built the governed substrate; the approved continuation task (2026-08-12) authorized
**P13–P25**, which built the operating product on top of it. Both are implemented — see
`IMPLEMENTATION_LEDGER.md` and `docs/WEST_PEEK_BLUEPRINT_COMPLIANCE_LEDGER.md`.
Everything else in §17 of that task (Productions, Market Intelligence Academy, external agent
runtimes, self-modification, automatic capital/banking/legal action, mass workforce activation)
remains OUT of scope and unbuilt. Sponsorship is the exception, built and in scope (owner, Dec 2026):
community event sponsors under the sponsor boundary (`src/shared/community/sponsorPolicy.ts`:
sponsors support experiences and never buy access to members), and The Learning Club, which finds
and pitches sponsors itself and comes to the owner when a priced ask is ready to send and when a
brand says yes. TLC brand emails are on by default, and a partner turns them off by emailing Wren; hands-off mode
stays off until the owner switches it on.

Parent authorities (frozen — never rewrite; a correction is an ADR in `ARCHITECTURAL_DECISIONS.md`, D11). The
working copies are in `docs/plans/` (its `README.md` says why); the frozen originals stay in the Repo Operator package:

- `docs/plans/WEST_PEEK_OS_v3_2_14_CANONICAL_MASTER_PLAN.md` — canonical product law (frozen to errata, D11).
- `docs/plans/WEST_PEEK_OS_ODYSSEUS_AUDIT_AND_IMPLEMENTATION_PLAN_v1_11.md` — cumulative implementation translation.
- `WEST_PEEK_BRAND_SYSTEM.md` — the West Peek family brand contract, marked CANONICAL / LOCKED.
  Byte-identical to the copy every other West Peek repo carries. Changing the canonical orange,
  the parent-logo treatment, or the black/white-first rule requires owner approval **and** the same
  change in every West Peek repo. Do not edit it locally.

## Company brains

Business facts come from the company brains, held in Boss OS and pulled read-only to the Mac:
`~/Brains/west-peek-ventures.md` (the fund), `~/Brains/west-peek.md` (the community, Rooms and The Learning Club)
and `~/Brains/team.md` (who's who). Read the one the work is about before starting. They exist only on the Mac and
this repo keeps no copy, so a cloud session works from the repo and the ask and says in its result that it could not
read the brain. New business facts go to the brain through Boss OS, never into this repo or memory.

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
- 46 machines (43 active, 3 retired: retired is a flag, never a deletion), seeded from ONE versioned registry
  source (`src/shared/registry/machines.ts`), tested from that source (D14; `tests/skills.test.ts`).
- A Managing Partner name may never be an AI employee (D10). MPs: Scooter Taylor, Sequoia Taylor.
- Silence is never approval. Approval target ≤15 human cards/day steady-state (D7).
- Privacy modes: `LOCAL | FRONTIER | LOCKDOWN` (D8). Spend lever (UI: Cockpit → "How much to spend"): `FREE_ONLY | MODERATE | OPEN`, default `MODERATE`,
  with an automatic gradient inside `MODERATE` pro-rated against the elapsed month. The old
  `cost_mode` enum is retired and derived — see `docs/AI_GOVERNANCE.md` and `validate:one-lever`.
- Model order: ONE file, `src/shared/ai/modelOrder.json` (the kinds of work, the LP row, the chiefs' order), read by
  `src/shared/ai/seatOrder.ts` and `scripts/lib/model-roles.mjs`; `docs/AI_GOVERNANCE.md` explains it. Every kind
  starts on West Peek's own lanes (code builds on the Claude plan seat). Codex and Antigravity are her own backup
  accounts, used right after West Peek's own Claude (seat, then its API key while it has credit; for repo work before the API) until she flips her backup switch off (owner, 18 Dec 2026). Learning Club work never uses the API, paid OpenRouter search included (owner, 1 Jan 2027). Reading mail that came in, and a partner's own note, still may. Codex is never the default — she hands work
  to it herself (17 Dec 2026).
- Fail closed for authority, privacy, egress, external effects. Degrade gracefully for AI convenience features.
- Secrets are kept in the encrypted vault at `~/.west-peek-os/vault/` on the Mac (`scripts/vault/`), the one place
  they are set, and pushed from there to the Worker's secrets (`npm run vault:sync:cloudflare`) and GitHub's
  (`vault:sync:github`). A cloud session has no vault. Never in this repo, logs, artifacts, or receipts.
  `.env.example` / `docs/ENVIRONMENT_CONTRACT.md` are names-only.

## What goes out, signed LPs, the firm inbox (owner, 17 Dec 2026)

- **The West Peek fund deck needs BOTH Managing Partners to approve** (Sequoia and Scooter).
- **Anything going out for West Peek needs Sequoia's or Scooter's approval** before it goes; one yes from either is
  enough. Her words: "westpeek fund deck (both have to approve) ; anything going out for west peek —needs either mine
  or scooter's approval (new rule. boss os i dont care as much, but for west peek os scooter wants me or him to look at
  anything going out)". Brand emails keep their structure (she approves every draft first; priced ones then go to
  both). Today's code: `src/shared/work/partnerOwnership.ts` (`EITHER-PARTNER-APPROVES`) lets either partner approve
  a card. **TLC and Rooms (her ruling, 25 Dec 2026, over the 16 Dec one):** "he doesnt need to see this rooms stuff - at
  what point do we need mine and scooter's approval? when money is being discussed and we are ready to lock in a brand".
  Scooter gets no TLC or Rooms pitch, follow-up or reply traffic; ordinary mail at the standard terms goes once the gates
  pass (the first of each kind still waits for Sequoia's yes); anything negotiating money or locking a brand in needs
  BOTH partners' recorded yes. **Built so far:** on 2027-plan answers the final-word locks
  (`src/shared/tlc/finalLocks.ts`) let a money or lock-in answer out only with both yeses recorded, and at her yes a
  model reads their email and our answer together (`src/worker/services/tlcTermsRead.ts`): money or a lock-in moves it
  to both, no read means both, and anything else (the sheet at the standard price included) goes on her yes without
  him. An older deal (no 2027 words) still goes to both on any price. An answer the hands-off switch sends with no partner yes ends with one line saying an AI
  assistant sent it for Sequoia (`AUTONOMOUS_SEND_LINE`); one a partner approved carries none. **First of each kind (25
  Dec 2026, `src/worker/services/tlcPlanReply.ts`):** a 2027-plan answer may go without her only with hands-off mode and
  brand sending both on, only when a model names every topic of their email and our answer and she has already approved
  an answer on each, and only when it needs no second partner and passes every other send gate. A yes-or-go-ahead or
  "anything else" topic always waits; no model reading means it waits. **Wren writes the answer (28 Dec 2026,
  `src/worker/services/tlcWrenAnswer.ts`):** a draft-only turn on West Peek's Claude; see docs/OPERATIONS.md.
  **Not built:** pitches or follow-ups without her yes.
  Sponsor email leaves only from code that passed the six-brand recorded-reply test (owner, 24 Dec 2026): the deploy
  runs it and stamps the Worker (`docs/OPERATIONS.md`).
  TLC brand emails are ON by default (owner, 25 Dec 2026): a partner turns them off by emailing Wren. TLC hands-off
  mode (`src/shared/tlc/handsOff.ts`) stays off until the owner switches it on.
- **The AI line is the last line** (owner, 1 Jan 2027: "ai disclosure needs to be a the bottom andnot in the way"): under
  the message, signature and footer, small and quiet, never in the subject or a banner. Outside mail no partner approved
  does not leave without it, and mail signed as Scooter is held until he says yes or has "Send as me instead" on
  (`src/worker/services/agentMailGate.ts`).
- **To stop brand emails:** the switch on the Learning Club page, or `node scripts/ops/brand-email-off.mjs`, which reads
  the switch back before it says "off". Never write `tlc_setting` by hand: a stop typed under a made-up key stopped
  nothing for ten days (14 Dec 2026).
- **Once an LP signs on, that LP and their records belong to West Peek.** LP search runs in Boss OS, and Boss OS jobs,
  code and agents never move into this repo. Today nothing hands a signed LP from Boss OS to West Peek OS.
- **Scooter leads the firm's info inbox; Wren works it for him** (owner, 1 Jan 2027: "wren needs to let scooter take the
  lead on that inbox ---only take direction and offer proactively to do things to scooter"). On that inbox Wren takes
  direction from Scooter only and offers him what she can do in one
  round-up a day at most, none on a day with nothing to offer ("the offers need to be like one round up per day or
  less", Sequoia, 1 Jan 2027), each offer made once and never as a reminder. LP mail still
  needs Sequoia's yes; money, a lock-in or the fund deck still needs both. **Today:** new mail there is worked as it
  arrives by the desk it belongs to (`firmMailbox.ts`), and Wren's round-up offers Scooter a finished reply to whoever is
  waiting, sent only on his yes (`inboxRoundup.ts`, docs/OPERATIONS.md). No answer to an email there goes on its own.
- **Sequoia's own West Peek mailbox is private to Sequoia and Wren.** Wren reads it every day through Sequoia's sign-in
  (`chiefDailyMail.ts`, each read recorded in `chief_mail_read`), drafts, and replies on Sequoia's tap or where Sequoia has
  switched auto-send on (`chiefReplies.ts`). Scooter is never shown it. Boss OS's Simone leaves both inboxes alone
  unless Sequoia gives her a direct, time-limited OK.

## Layout

- `src/worker/` API (entry `index.ts`) · `src/client/` React/Vite UI · `src/shared/` shared types and
  registry data · `tests/` vitest · `e2e/` Playwright · `scripts/` · `docs/`.
- `migrations/` — D1 migrations, numbered from `0001` (the newest is the highest number there). Additive-first; applied migrations are never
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
- Scheduling: ONE Cloudflare Cron Trigger (every minute, `wrangler.toml`) calls `scheduled()` (ADR-017) in
  production; locally the same path is `POST /api/jobs/tick`.
- Deploying: a green `main` deploys itself (`.github/workflows/deploy.yml` runs `npm run deploy:production`); by
  hand, only `npm run deploy:production`. Never a bare `wrangler deploy` (`docs/DEPLOYING.md`).

## Test traps (why each holds: `docs/OPERATIONS.md` § Test traps)

- `vitest.config.ts` caps `maxWorkers` at 4: past ~8 suites the machine runs out of ports (EADDRNOTAVAIL), not a test failure.
- The e2e suite runs on ONE worker against one local D1. `scripts/e2e/prepare-local.mjs` resets it;
  never re-introduce a manual `rm -rf .wrangler` step and never set `reuseExistingServer` back to true.
  `WPOS_E2E_PORT` overrides 8787.
- Below 900px the nav is a sheet: drive it through `e2e/support/nav.ts`, never a nav button directly.
- Read `e2e/d1-design-states.spec.ts` before changing `styles.css`, an empty state, or a reserved control.

## Validation honesty

- Never claim a test/proof ran when it did not. Never weaken a valid failing test to force green.
- Label every provider/external layer PROVEN or UNPROVEN accurately in the change's ledger entry (`ledger/`).
- Forbidden test claims: legal/securities compliance, MNPI sufficiency, LP-marketing permissibility,
  valuation/investment/accounting/fund-performance correctness (approved task §12.4).
- A financial formula enters the system only with independent hand-worked verification
  (`docs/DEAL_MATH_VERIFICATION.md`, `docs/ALLOCATION_VERIFICATION.md`). Writing that verification is
  engineering work; **accepting** it is the operator's, and until they do, live use stays gated (approved task §7.2).
- Live today: the Cloudflare deployment and its cron, the AI providers, the firm's email (os@) and the
  `sequoia@westpeek.ventures` calendar and Meet (`docs/GOOGLE_MEET.md`). Still UNPROVEN until separately gated and
  actually exercised: Network OS writeback, the VDR and fund-admin sources (their credentials are MISSING in
  `docs/ENVIRONMENT_CONTRACT.md`).

## Change rules for agents

- **Fix what you notice** (owner, 29 Dec 2026: "why would we want an issue that is not a good exdperience left
  outstanding?!", for all West Peek OS agents, Porter included): anything you notice that makes a partner's, guest's
  or member's experience worse, even if it was already like that, is fixed in the same PR or job, never left as a
  note. The fix keeps every approval it would normally need: a partner's money, account, sign-in or legal yes,
  a lock-in or the fund deck, or a send that needs a partner or the gates waits for that yes, named with why. Every AI employee
  carries the same line in `VETERAN_STANDARD` (`src/shared/registry/aiEmployeePersonas.ts`).
- Keep changes minimal and scoped. Record what each change built in a new file, `ledger/<yyyy-mm-dd>-<slug>.md` (see `ledger/README.md`).
- Record canon deviations as ADRs in `ARCHITECTURAL_DECISIONS.md` (canon stays frozen).
- Do not add dependencies without checking existing usage first; prefer Node/Worker built-ins.
- Do not add Cloudflare products (Durable Objects, Vectorize, Queues…) without a real requirement.

## Docs first

Before using a library, framework, API or cloud service, read its current official docs for the version in this
repo's lockfile or pins: the vendor's docs site, its `llms.txt` or `--help`. Never write against memory of an API.
Cite the doc URL in the PR body.

## Pull requests

Every PR body carries the five lines the `Five lines` check reads (`.github/workflows/five-lines.yml`, which calls
seq-bin's check and goes red on a PR without them): `Review class:`, `EXPERT POV:`, `CUSTOMER POV:`, `ENTAILS:`, and
a row of her exact words under `## Asked for → done`. `.github/pull_request_template.md` gives the exact form of
each, and of every other line `land` asks for. GitHub's own PR screen starts from it; `gh pr create --body` does
not, so copy the file into the body yourself.
