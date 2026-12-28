# Environment Contract — West Peek OS (NAMES ONLY — never values)

Secrets live ONLY in the encrypted vault (`~/.west-peek-os/vault/`). Non-secret config may be
supplied via `wrangler.toml [vars]` / `.dev.vars`-style local config. Status values:
PRESENT / MISSING / UNPROVEN (UNPROVEN = cannot be confirmed without credentials or a human gate).

| Variable | Secret? | Phase first required | Consumed by | Status |
|---|---|---|---|---|
| `WP_OS_ENV` | no | P1 | worker runtime (`local`/`preview`/`production`) | PRESENT (wrangler.toml) |
| `CLOUDFLARE_ACCOUNT_ID` | no | P1 (remote only) | wrangler/deploy | MISSING — CREDENTIAL GATE |
| `CLOUDFLARE_API_TOKEN` | yes (vault) | P1 (remote only) / `vault:sync:cloudflare` | wrangler, Cloudflare API | MISSING — CREDENTIAL GATE |
| `OPENAI_API_KEY` | yes (vault) | P4 live proof | AI provider adapter | MISSING — CREDENTIAL GATE |
| `ANTHROPIC_API_KEY` | yes (vault) | P4 live proof | AI provider adapter | MISSING — CREDENTIAL GATE |
| `GOOGLE_GENERATIVE_AI_API_KEY` | yes (vault) | P4 live proof | AI provider adapter | MISSING — CREDENTIAL GATE |
| `PERPLEXITY_API_KEY` | yes (vault) | P4 live proof (optional provider) | AI provider adapter | MISSING — CREDENTIAL GATE |
| `OPENROUTER_API_KEY` | yes (vault) | P4 live proof (optional provider) | AI provider adapter | MISSING — CREDENTIAL GATE |
| `WP_GEMINI_API_KEY` | yes (Worker secret) | West Peek OS's own free Gemini key (6 Nov 2026), own Google Cloud project with no billing account | `providerCredentials.ts` (google_free, free_search, google); falls back to `GEMINI_API_KEY` with a note on the AI page | MISSING — set as a Worker secret |
| `WP_OS_CHIEF_WORKERS_AI_FREE_ONLY` | no (Worker var) | Chief text drafts on the Workers AI binding | `services/partnerUnderstood.ts` | Leave unset unless Cloudflare enforces the Workers Free cap on the binding's account. Chief drafts fall through to Gemini while unset. |
| `BRAVE_SEARCH_API_KEY` | yes (Worker secret) | $0 live research, route 2 (5 Nov 2026) | `providers/freeSearch.ts` (Brave Search API, free plan, 20 queries/day) | MISSING — set as a Worker secret |
| `GOOGLE_OAUTH_CLIENT_ID` | no | P51 calendar + Gmail send | `effects/googleClient.ts` | SET |
| `GOOGLE_OAUTH_CLIENT_SECRET` | yes (vault) | P51 calendar + Gmail send | `effects/googleClient.ts` | SET |
| `WP_OS_CHIEF_GOOGLE_CLIENT_ID`, `WP_OS_CHIEF_GOOGLE_CLIENT_SECRET` | Secret in vault | Chief account consent. Use a dedicated Google OAuth project so revoking a chief grant leaves the Home calendar project alone. Register `https://os.joinwestpeek.com/api/chief-google/callback`. | `services/chiefAccounts.ts` | Fixture-tested. Live consent requires the dedicated project and credentials. |
| `WP_OS_CHIEF_WORKSPACE_ENABLED` | no (Mac environment) | Attach the Workspace tool server to each chief session | `scripts/claimer/local-job-claimer.mjs` | Set to `true` after testing the installed seats and their confinement on a fixture-only Mac. |
| `WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON` | yes (vault, as `GSC_SERVICE_ACCOUNT_JSON`; aliased by `scripts/vault/cloudflare-mapping.json`) | Phase Meet calendar sync + Meet ingest, as the firm | `effects/googleWorkspaceClient.ts` | IN VAULT — sync with `npm run vault:sync:cloudflare` |
| `WP_OS_CAL_ICS_WESTPEEK` | yes (vault, as `CAL_ICS_WESTPEEK`; aliased) | the iCal fallback door for the firm calendar | `services/calendarSync.ts` | IN VAULT — sync as above |
| `WP_OS_NEVERBOUNCE_API_KEY` | yes (vault, as `NEVERBOUNCE_API_KEY`; aliased) | TLC sponsor volume (0277): each brand address checked before the first email | `effects/neverBounceClient.ts` via `services/tlcVolume.ts` | IN VAULT — sync as above |
| `WP_OS_BOSS_OPEN_LOOPS_TOKEN` | no (vault, as `BOSS_OPEN_LOOPS_TOKEN`, copied from the Boss OS vault; aliased) | Boss OS Open Loops: the TLC_SEND_PAUSED named stop raised and cleared | `services/openLoops.ts` via `services/tlcSendPause.ts` | NOT YET IN VAULT: set by a human |
| `WP_OS_BOSS_OPEN_LOOPS_URL` | no (a plain var, not a secret) | Boss OS Open Loops intake URL, from seq23/boss-os docs/open-loops.md | `services/openLoops.ts` via `services/tlcSendPause.ts` | NOT SET: set by a human |
| `WP_OS_GCP_PROJECT_ID` | no (`wrangler.toml`) | Phase Meet: the GCP project (`gsc-automation-493801`) | `services/meetIngest.ts` | SET (production vars) |
| `WP_OS_MEET_PUBSUB_TOPIC` | no (`wrangler.toml`) | Phase Meet: where Workspace Events publish Meet events | `services/meetIngest.ts` | SET (production vars) |
| `WP_OS_MEET_PUBSUB_SUBSCRIPTION` | no (`wrangler.toml`) | Phase Meet: the pull subscription the hourly ingest drains | `services/meetIngest.ts` | SET (production vars) |
| `RESEND_API_KEY` | yes (vault) | P33 outbound email | `effects/resendClient.ts` | SET |
| `WP_OS_SECRET_HANDOFF_KEY` | yes (vault; `vault:sync:cloudflare`) | 0253 secrets by email — AES-256-GCM key for `secret_handoff` (base64, 32 bytes) | `services/secretHandoff.ts` | SET 6 Oct 2026 (generated on the Mac, never displayed) |
| `WP_OS_WREN_NOTE_LEAVE_OUT` | yes for Wren's Monday update (vault; `vault:sync:cloudflare`) | Who and what that note leaves out, in plain words; private, never in the repo. Unset = the note is held | `services/chiefLookAhead.ts` | to be set before the first note |
| `WP_OS_EMAIL_FROM` | no — config, not a secret | P33; the address the firm sends as | `effects/*`, `services/sendAs.ts` | SET (`os@westpeek.ventures`) |
| `WP_OS_EMAIL_SEND` | no — config, not a secret | P33; must be the literal `enabled` | `effects/resendClient.ts` | SET (`enabled`) |
| `TELEGRAM_BOT_TOKEN` | yes (vault) | deferred (capture channel) | capture adapter | MISSING — CREDENTIAL GATE |
| `VAPID_PUBLIC_KEY` | no | deferred (push) | notifications | MISSING |
| `VAPID_PRIVATE_KEY` | yes (vault) | deferred (push) | notifications | MISSING — CREDENTIAL GATE |
| `GITHUB_PAT` | yes (vault) | delivery (host-owned) | repo tooling | MISSING — CREDENTIAL GATE |
| `NETWORK_OS_ADAPTER_TOKEN` | yes (vault) | P9 live writeback | Network OS adapter | MISSING — APPROVAL GATE |
| `VDR_API_KEY` | yes (vault) | P10 live data room | VDR adapter | MISSING — PROVIDER NOT SELECTED |
| `FUND_ADMIN_EXPORT_CREDENTIAL` | yes (vault) | P12 live reconciliation | fund-admin import | MISSING — SOURCE CONTRACT GATE |
| `FIREWORKS_API_KEY` | yes (vault) | P16 live proof (optional provider) | `ai/providers/fireworks.ts` via the router | MISSING — CREDENTIAL GATE |
| `AI_PROVIDER_API_KEY` | yes (vault) | P16 live proof (generic HTTPS adapter) | `ai/providers/httpExternal.ts` | MISSING — CREDENTIAL GATE |
| `HARVEY_API_KEY` | yes (vault) | P23 specialist lane | `ai/providers/specialist.ts` | MISSING — VENDOR ACCESS GATE (no account or endpoint) |
| `NORM_API_KEY` | yes (vault) | P23 specialist lane | `ai/providers/specialist.ts` | MISSING — VENDOR ACCESS GATE (no account or endpoint) |
| `NETWORK_OS_API_TOKEN` | yes (vault) | P22 connector status | `connector` registry (presence only) | MISSING — INTEGRATION APPROVAL GATE |
| `CALENDAR_OAUTH_TOKEN` | yes (vault) | P22 meeting prep from a real diary | `connector` registry (presence only) | MISSING — OAUTH CONSENT GATE |
| `EMAIL_OAUTH_TOKEN` | yes (vault) | P22 mailbox connector | `connector` registry (presence only) | MISSING — OAUTH CONSENT GATE |
| `TRANSCRIPTION_API_KEY` | yes (vault) | P22 transcription connector | `connector` registry (presence only) | MISSING — CREDENTIAL + CONSENT GATE |
| `FUND_ADMIN_SFTP_KEY` | yes (vault) | P22/P24 administrator import | `connector` registry (presence only) | MISSING — SOURCE CONTRACT GATE |

**P16/P22/P23 presence semantics.** The provider catalogue, connector list, and specialist lane
report whether a NAME above is populated in the running environment — a boolean derived from
`env`. No value is read for display, returned in a response, or written to a log. The
credential-scrub in `ai/scrub.ts` additionally blocks any credential-shaped string from entering
an LLM context, including a bare variable NAME.

Rules: no plaintext `.env` during ordinary operation; `vault:run -- <cmd>` injects values into child
process memory only; temporary files (if a tool forces one) are 0600, minimal-lifetime, deleted on exit,
and never packaged.

## Outbound email and calendar (P33, P51)

Two settings deliberately live in `wrangler.toml` rather than in secret storage:
`WP_OS_EMAIL_FROM` and `WP_OS_EMAIL_SEND`. They are configuration, not credentials, and keeping
them in the repo means the decision to start emailing people is visible in review rather than
hidden in a dashboard. `WP_OS_EMAIL_SEND` must be the literal string `enabled` — `true`, `yes` and
`1` all leave sending off, which is intentional: it should be impossible to switch on by accident.

The sending domain is verified with Resend. Its DNS records live on the `send` and
`resend._domainkey` subdomains of `westpeek.ventures`, chosen so the root MX — Google Workspace,
which carries the firm's inbound mail — is untouched.

The firm calendar uses its own Google OAuth client. Each partner grants access to their account
separately, and the connection is stored per `firm_user`. Refresh tokens live in KV, never in D1:
`partner_connection.credential_name` holds the KV key by NAME, so losing the database is not losing
anybody's Google account. Two consents exist and are deliberately separate — connecting a calendar
asks for `calendar.readonly` alone, and `gmail.send` is requested only when a partner turns on
sending under their own name. Chief account consent uses a separate project.
