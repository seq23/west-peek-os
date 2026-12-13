# RUNBOOK — west-peek-os

The Cloudflare Worker + D1 fund OS at `os.joinwestpeek.com`. `AGENTS.md` is the repo-local authority
for anyone changing code; this file is the operator's: what a partner does by email, what the Mac
does for them, and the three doors opened on 6 Oct 2026. Deploys: a green `main` self-deploys
(`.github/workflows/deploy.yml`); never a bare `wrangler deploy`.

## The three doors (owner, 6 Oct 2026)

### 1 · Any repo she names

- **What a partner does.** Email os@joinwestpeek.com naming the GitHub repo once — `seq23/topbarz-voting`
  or `https://github.com/seq23/topbarz-voting` — with the ask. A host beside it (`https://voting.topbarz.xyz`)
  is recorded too. After that the host or the repo name is enough.
- **What happens.** The door registers the repo in `web_property_registry` (`requested_by` = the
  authenticated address) and the job proceeds — registration is a step inside the job, never a block,
  never "not a West Peek property". The eight seeded hosts (`src/shared/intake/webPropertyChange.ts`)
  cannot be re-pointed by email: a trigger on the table refuses it.
- **On the Mac.** The duty (`scripts/duties/web-property-change.mjs`) clones a missing checkout to
  `~/GitHub/<repo>` with `gh repo clone`; a repo with no `RUNBOOK.md` gets one generated from its own
  `package.json` and wrangler config (`scripts/duties/lib/runbook.mjs` — deploy route READ from the
  config, never guessed) and committed on the job's branch, so the PR carries it.
- **Data-ops.** The scripts a repo's RUNBOOK lists under `## Porter may run` — or, when a hand-written
  RUNBOOK has no such section, the list DERIVED from package.json by the one rule
  (`scripts/duties/lib/runbook.mjs#admittedScripts`: load-/import-/export-/promote-/migrate-/seed-/
  sync-/pull-/publish-/backfill-/booth-/moderate-/smoke- and the check scripts; never a deploy or a
  dev server) and WRITTEN BACK into that RUNBOOK on the job's branch — may run on the model's request.
  A data-op the job needs and the repo lacks is written in the job's PR, named under the section, run
  on preview in the same job and on production once landed; never a wait for "no script". Preview
  runs are free; a production run needs the partner's own words (their email asked, or they replied
  yes on the thread — `productionAsked`). The model writes `status: "needs_runs"` and the SCRIPT runs
  `npm run <script> -- <args>` with the firm's credentials and records each run (script, env, exit, one
  line) in the card's proof. A `wrangler d1 execute` happens only inside such a script. Never a bare
  `wrangler deploy`; schema changes only through migrations in the deploy.
- **Files for the partner.** The job writes exports, QR codes and reports under `JOB_DIR/out/` and
  names them in `deliverables`; the DONE / preview email attaches them (≤ 10 MB in total) or links
  them (Drive viewer share to the requesting partner for anything larger or marked `private`).
- **A host outside her Cloudflare zones** (voting.topbarz.xyz on a registrar she does not hold): the
  duty attaches the custom domain to the Pages project through the API, reads back the record
  Cloudflare requires (CNAME `<label>` → `<project>.pages.dev`, plus any TXT) and the partner is emailed
  it in three parts — not a block: the site is live on pages.dev meanwhile, the Mac re-checks every
  15 minutes for 7 days and emails "live at https://<host>" when Cloudflare says active.

### 2 · A key by email, hands off

- **What a partner does.** In an authenticated email to os@, on its own line:
  `SECRET GIPHY_API_KEY=<value>`. Several lines, several keys. Nothing else is needed; the reply says
  "Stored GIPHY_API_KEY for <repo>; it is never shown again."
- **Names.** Vendor-prefixed (`VENDOR_THING`). Reserved names are refused by name and never stored:
  `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `PATH`, `LD_PRELOAD`, `NODE_OPTIONS`, anything starting
  `ANTHROPIC_`, `CLAUDE_`, `DYLD_`, `LD_`, `NODE_`, `GIT_`, `SSH_` (`src/worker/services/secretHandoff.ts`).
- **Where it goes.** Encrypted (AES-256-GCM) into `secret_handoff` under the Worker secret
  `WP_OS_SECRET_HANDOFF_KEY`; scrubbed from the stored `.eml` in R2 and from the text every door reads;
  never in `work_card`, `event_record`, `inbound_message`, a card, a log line or an email. The Mac's
  claimer (`scripts/claimer/local-job-claimer.mjs`, every heartbeat) pulls pending rows over the
  Access-authenticated channel, writes each with `vault.mjs set <NAME>` reading the value from stdin,
  and the Worker deletes the row. Unclaimed rows expire after 7 days.
- **The Worker secret.** `WP_OS_SECRET_HANDOFF_KEY` is base64 of 32 random bytes, generated on the Mac
  on 6 Oct 2026 and set from the vault: `npm run vault:set WP_OS_SECRET_HANDOFF_KEY < key.txt` then
  `npm run vault:sync:cloudflare` (it is in `scripts/vault/cloudflare-mapping.json`). Unset, the door
  fails closed: nothing is stored, the partner is told, the value is still scrubbed.
- **Use.** The vault is checked FIRST, by exact name then by vendor prefix, before any job asks a
  partner for a key (`scripts/lib/vault-env.mjs#vaultLookup`). The duty injects the repo's allowed
  names (its RUNBOOK's `## Secrets` plus vault vendor matches, recorded on the registry row) into the
  repo's runs and Pages secrets by name; the value never reaches the model. A key the vault lacks is
  never a block: everything else is built, and the next partner email says
  `Still missing: GIPHY_API_KEY — create one at <vendor page>, then email "SECRET GIPHY_API_KEY=<value>" to os@joinwestpeek.com`.
  When it arrives, every card that waited for it rebuilds by itself.

### 3 · Every wait in three parts, cleared by email

- `src/shared/work/porterWaits.ts` is the only way a partner-facing wait is written: **Waiting on**
  …, **Why** …, **To clear it by email** … The kinds: the preview before landing (reply "approved" /
  "changes: …" / "stop"), a plan approval (only when a partner turned plans-wait on), "land it" when
  land-on-green is off, which site (reply with the site or `owner/name`), the partner's own stop,
  a question that is not a job, a missing key (the SECRET line), the Mac asleep (nothing — it
  resumes), a subscription reset (nothing), one email after three failed tries (reply "try again"),
  and a DNS record at the registrar (nothing to email — add the record; re-checked for 7 days).
- **A stop by button** ("Stop this work", "Hold for me", "Drop it", "Merge into…") is the same stop as the word
  (`pressStop`, 13 Dec 2026). While the Mac is landing the job the card is not closed yet: the Mac is refused at the merge,
  or it finishes, and both partners hear which. A landing a machine was handed is never cut off, whoever closed the card.
- Nothing else is a stop. A missing asset is a placeholder plus a "Still missing" line; a RUNBOOK
  "never" rule is obeyed and recorded as a decision; an odd ask is built as its nearest sensible
  reading. `validate:open-repo-door` fails the build on any other wait.

## Standing partner practices

`scripts/duties/web-property-change-prompt.md` § "Standing partner practices" — a forwarded voice
note is the ask; the repo's constraints register (from its README/PRD, on the registry row) is obeyed
without restating; a deadline in their words sets priority and is stated in every wait; "what's
realistic" gets an estimate first; one done-line per item; defaults said once; a partner-controlled
redirect is flipped on their say; an owner's key used in their place is said so; deferred work is its
own dated card; copy verbatim; honest limits; post-event scripts are jobs on request; a personal-data
export goes to the partner's Drive only. The full numbered list with code anchors is
`docs/PARTNER_SERVICE_RULES.md`.

## Where things run

- **Worker**: `src/worker/`; D1 `WP_OS_DB`; R2 `WP_OS_DOCUMENTS` (inbound `.eml`, job files).
- **Mac**: `scripts/claimer/local-job-claimer.mjs` (launchd, under `vault.mjs run --`) claims
  `LOCAL_JOB` runs, vaults emailed secrets, re-checks DNS waits; `scripts/duties/web-property-change.mjs`
  runs PLAN / BUILD / LAND; `scripts/drive/pull.mjs` maps a Drive package, `scripts/drive/push.mjs`
  shares a file with a partner.
- **Packages on the Mac install themselves (13 Dec 2026)**: before each claim the local-job claimer compares
  `package-lock.json` with what is installed and, when they differ, runs `npm ci` in `.package-install/next` and swaps the
  finished `node_modules` in (`scripts/claimer/packages.mjs`, log `~/Library/Logs/west-peek-os-packages.log`). If that fails it
  logs `NAMED STOP [PACKAGES_NOT_INSTALLED]`, claims nothing, tries again every 5 minutes, and the health board's "Code updates on the Mac" goes down.
- **Has each chief done a first read on Claude?** `npm run chiefs:first-read` on the Mac: Wren and Walker counted apart.
- **Vault**: `~/.west-peek-os/vault/` (`npm run vault:*`); names only in this repo.
- **Which Claude account the Mac's `claude` runs bill (9 Dec 2026)**: West Peek's own plan, never
  whoever the Mac is signed into. Every `claude` child (the seat claimer's `claude_code` seat, Porter's
  PLAN / BUILD, partner sessions, the attachments probe) gets `claudeSeatEnv` (`scripts/lib/vault-env.mjs`):
  the usual strip plus vault `WP_CLAUDE_CODE_OAUTH_TOKEN` (made with `claude setup-token` on
  info@westpeek.ventures) as `CLAUDE_CODE_OAUTH_TOKEN`, and no other credential. Token absent or blank
  (9 Dec 2026, her words "the work needs to all flow via the info@westpeek usage"): no `claude` child
  starts; the run fails with the named stop `WP_SEAT_TOKEN_MISSING` (never the Mac's own seq.taylor
  login). Each seat run logs `claude seat account: …` (names the account, never
  the value). After `vault:set WP_CLAUDE_CODE_OAUTH_TOKEN`, restart the seat claimer so it reads it:
  `launchctl kickstart -k gui/$(id -u)/ventures.westpeek.os.seat-claimer`. Codex children never get it.
  The direct API lane uses the Worker secret `WP_ANTHROPIC_API_KEY` (same West Peek account).
- **Two keys on the direct Claude lane (9 Dec 2026)**: `WP_ANTHROPIC_API_KEY` (info@westpeek, $100/month)
  answers first; `WP_ANTHROPIC_API_KEY_SEQ` (seq.taylor, $200/month) only when the first is refused for
  credit or a usage limit (`isCreditError`, `src/worker/ai/providers/anthropic.ts`), never on a rate
  limit or an outage, never when the West Peek key is missing. The $75 monthly `firm_spend_budget` cap
  applies whichever key answers. Set the backup only through THIS repo's vault (boss-os `vault:run`
  strips `WP_` names): `npm run -s vault:run -- sh -c '…wrangler secret put WP_ANTHROPIC_API_KEY_SEQ --env production'`
  after checking the value's length, never printing it.
- **Outbound email**: every West Peek sending path, where it runs and how to pause it, is in
  [docs/OUTBOUND_EMAIL_MAP.md](docs/OUTBOUND_EMAIL_MAP.md). A new sender in this repo fails
  `tests/outboundEmailMap.test.ts` until it has a row.

## Guards

`npm run validate:open-repo-door`, `npm run validate:partner-service-rules`, `npm run
validate:delivery-config`, `npm run validate:no-land-without-approval`, `npm run validate:duty-executor`,
and `tests/openRepoDoor.test.ts`. Each pins the doors above; `scripts/validate/README.md` says what.

## One round per change (15 Nov 2026)

- **Practice on the branch before the PR:** `npm run practice -- inm_… [inm_…]` reads stored messages with THIS checkout's code (`wrangler dev` on 127.0.0.1, production D1/R2/KV/AI/brain over remote bindings) and prints the brief (asks, holds, questions, unclear, files) and the Got it.
- It writes nothing but the dry run's own model-run bookkeeping (removed after) and sends nothing: one route, no email binding, no secret, no cron. The Cloudflare token comes from the vault on its own.
- **Before every push:** the pre-push hook runs `npm run check:changed`: typecheck, the tests that import what changed, and the validators those paths can affect (`scripts/ci/check-changed.mjs` says which are scoped). Installed by `npm ci` (`prepare` sets `core.hooksPath`).
- `git push --no-verify` is the human escape hatch only. CI still runs the full suite.

## When Porter builds in this repo (13 Nov 2026)

West Peek OS is one of the repos Porter may build in (migration 0303): an internal dashboard or screen a partner asks for by email is a change here. The same gates as every repo hold: his own worktree, a PR, CI green, the partner's word on the preview, `~/bin/land` to merge and deploy, migrations additive only, no secret in the repo, and no change to live card records.

## Porter may run
- `typecheck`
- `test`
- `build`
- `migrate:local`
