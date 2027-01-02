# AI Governance — West Peek OS (P4)

Governing law: **AI prepares the decision. The Managing Partners and authorized humans
make the decision.** P4 introduces AI only now that authority is enforceable (P3).
This document describes the governed AI boundary and its cost/privacy machinery.

> **Live AI providers are UNPROVEN — CREDENTIAL GATE.** No live AI credentials exist
> in any environment. All provider behavior in tests is adapter + fixture based
> (injected `fetchImpl` stubs). An adapter's existence is not a verified vendor (D9).

## The boundary: `runAi`

`src/worker/ai/runAi.ts` exports:

```ts
runAi(env, { purpose, actor, inputs, sensitivity, output?, verify?, capabilityRequirement?, budgetContext? }, deps?) → { run }
```

**Fields, never prose labels (22 Nov 2026).** A caller that needs fields from a model passes `output`
(`structuredOutput(name, zodSchema)` from `src/worker/ai/structuredOutput.ts`) and reads the run with
`readStructured`. Every lane is told the JSON Schema in the prompt; Anthropic (`output_config`) and Gemini
(`responseJsonSchema`) are also sent it, so their decoders cannot answer in another shape; every answer is checked
against the zod schema before it counts. A reply in the wrong shape is `verifier_rejected:structured_output:…` and
the chain walks to its next rung; `output_text` is the checked JSON. No new caller parses `INTENT:`-style lines.

`runAi` is the ONLY module that may call a provider. Provider SDK imports, model API
hostnames, and bearer-token model calls may exist only in `src/worker/ai/providers/`,
proven by `scripts/validate/no-direct-provider-calls.mjs` (`npm run validate:ai-boundary`,
with a planted-violation self-test).

Every invocation — including blocked ones — lands in `ai_run` with a unique
`trace_id`, a cost estimate, a terminal status, and (when blocked) a visible
`failure_reason`. There is no silent spend and no silent discard.

### Pipeline (fail closed at every step)

1. **The defer gate.** `defer_non_critical` runs only purposes flagged critical
   (`budget_context.critical`) or matching critical/risk/deadline/LP/IC/deal/compliance;
   everything else is `BLOCKED_DEFERRED`. This is "what work runs at all" and it is a
   separate question from how much money — a policy row still carrying the retired
   `cost_mode = 'CRITICAL_ONLY'` is honoured here for compatibility.
2. **Credential scrub** (`src/worker/ai/scrub.ts`). Inputs are scanned for
   secret-shaped patterns — vendor API keys, vault key names (`ANTHROPIC_API_KEY`),
   bearer tokens, secret assignments, wire-instruction text. Any match blocks the run
   (`EGRESS_BLOCKED`) before any provider call, on every path including local. The
   block reason names the pattern class only — never the matched text.
3. **Privacy-mode resolution (D8).** Firmwide mode from the latest `budget_policy`
   row: `LOCKDOWN` → no external provider, ever; `LOCAL` → local adapter only;
   `FRONTIER` → external allowed only for labels the provider data policy allows.
4. **Egress check (D9 default-deny).** `provider_data_policy` must explicitly allow
   the sensitivity label for the provider; absence of an allowing row is a denial.
   `CONFIDENTIAL`, `RESTRICTED`, `LP_PRIVATE`, `MNPI_SENSITIVE`, and
   `BANKING_RESTRICTED` are denied for every seeded external provider and can never
   leave — in any mode.
5. **Provider availability.** Globally disabled → `PROVIDER_DISABLED`; kill-switched
   → `KILL_SWITCHED`. No call is made.
6. **Cost preflight.** Estimate from the latest `provider_pricing_snapshot`
   (ILLUSTRATIVE placeholder pricing — real pricing is operator-maintained config)
   and expected tokens; per-run and daily caps from `budget_policy` are hard stops
   (`BUDGET_BLOCKED`, zero provider calls).
7. **Adapter call.** `mockLocal` (deterministic, offline, zero-cost — the manual
   fallback that always works) or `httpExternal` (generic HTTPS adapter; in tests
   always pointed at an injected stub, never a real vendor).
8. **Output quarantine.** External-provider outputs land in `ai_run.output_text`
   with `output_quarantine = 1`. The only promotion path is a HUMAN accept step
   (`POST /api/ai/runs/:id/accept-output`). Quarantined text never auto-enters any
   other table (tested: absent from the event spine, approval cards, captures, work
   cards).
9. **Manual fallback (reduced mode §3.5).** A provider failure marks the run
   `BLOCKED_DEFERRED` with the reason visible; the deterministic app (work cards,
   approvals, activity) is unaffected.

## Chief session controls

The owner can pause or resume agents from Employees. Pause requires a second click.
A new, verified email from the owner with the complete body `stop everything` or
`resume` applies the same control. Mail received during the pause is filed for
review. The scheduler and work sweep hold their queues, and the seat claimer
cannot claim work or return a result on a revoked lease.

Wren's additional mailbox permission defaults off. A new, verified owner email
can include the structured command `{"operation":"cover_mailbox","mailbox":"<address>"}`
as its full body. Use the owner's mailbox address. An `until` field accepts an ISO
timestamp with an offset. Coverage lasts 72 hours by default and at most seven days.
The account dispatcher applies coverage to Gmail for that mailbox. Wren needs
both the owner's enabled OAuth grant and active coverage for that mailbox.
Calendar and Drive use the account grant alone. Walker uses the Google grants
Scooter connects, including for Scooter's own mailbox.

The private chief runner accepts attachment downloads from the exact OS origin and
assigned card. Each attempt uses its own temporary files. The runner sets its
role, deadline and CLI usage limits. Partner-facing reports use US Central time.

Each partner can connect Google accounts on their chief's Employees page. A
connection grants reads for Calendar, Drive, Docs, Sheets and Gmail. The broker
can read calendars Google lists for the connected account and can return bounded
plain text, CSV and TSV from Drive.
Each account can be turned off or disconnected. Scooter types `yes` for each
account change. When the Mac Workspace broker is enabled, the Worker checks the
chief's active lease and account grant again before releasing data. Review the
installed seats on a fixture-only Mac before enabling the broker.

The chief GitHub broker requires an owner-reviewed base repository, an isolated
fork with Actions disabled and separate credentials for the fork and draft PR
creation. A draft's branch leaves for the fork through
`scripts/lib/push-checked.mjs`, and the site build's privacy check reads it,
title and body included, over the files the chief's turn holds. No reading, or a
file the turn does not hold when the partner asked for privacy, holds the draft. Sign-off reads metadata using the workflow on `main` and writes
`chief-signoff` to the reviewed head. Chief-commissioned PRs need an independent
owner-account comment naming the full head. Dispatcher-signed Wren review records
bind the repository, PR, head and exact review line. Publishing and issuing those
records require the dispatcher and repository configuration.

## The spend lever (17 Sep 2026)

One control the owner touches, three positions, named identically to Boss OS —
adopted, written fresh, never imported.

**Where it lives:** Cockpit → **"How much to spend"** (nav key `cockpit`, rendered by
`src/client/pages/AiOpsPage.tsx`, `data-testid="spend-lever"`; shown to managing partners only).

| Position | Behaviour |
|---|---|
| `FREE_ONLY` | **The $0 posture.** Nothing that costs money runs. Her subscription seats (Claude Code, then Codex) count as $0 lanes and lead; the free lanes follow for content allowed to reach them. Work Claude would have written (a pinned class, the brief) runs on the best of those and **says it is weaker than the pin**. Real LP data with both seats away or out of usage goes to the free lanes on **masked text only** when masking can run, else **waits for a seat** by name (`seat_wait_important_work`) — a free lane never sees it unmasked and a paid one is not allowed. |
| `MODERATE` | **The default, and what production is on.** The gradient below runs inside this position. |
| `OPEN` | **The switch for "I need good work right now."** Seats still lead, then paid Claude; the free lanes are skipped for judgement work so a mediocre free answer cannot end the walk early. Spends what is needed up to the ceiling; the gradient stops tightening. |

### The ladder for work that needs a strong model (29 Sep 2026)

The owner's order, with the seats first because she already pays for them:

```
Claude Code seat (Max plan)  →  Codex seat (ChatGPT Plus)  →  FREE lanes  →  paid Sonnet (OpenRouter)  →  Anthropic direct  →  other adequate lanes
      $0, flat fee                  $0, flat fee          never unmasked LP data    per token                   per token
```

The ORDER of lanes for each kind of work is the model plan table further down (4 Dec 2026); this ladder is the spend
lever's view of the same lanes: what each costs, and which positions admit it.

- **Which work leads on the seats.** Kinds 1 and 2 and the LP row (the model plan table below), plus public work a caller
  names `seatFirst`: card work with a free-to-use card, artifacts on such a card, the brief, University,
  the market map. Public work she did not name (blog help, room packets, hiring writes) stays free-first
  and does not spend her interactive capacity.
- **A seat that is out of usage is skipped until it resets.** The claimer recognises the CLI's usage-limit
  sentence (`scripts/lib/seat-usage-limit.mjs`) and reports the seat exhausted; the Worker records
  `exhausted_until` on the device row (migration 0245) and `allSeatAvailability` reads it, so nothing is
  parked and nothing waits 90 seconds on a seat that will refuse. A seat that answers clears it; the
  cooldown otherwise expires by itself (30 minutes when the notice names no time).
- **A Codex answer loads no global rules.** The claimer runs each one in a private `CODEX_HOME` that links only the
  sign-in, its lock and `config.toml` (`scripts/lib/codex-seat.mjs`, `codexSeatHome`), and removes it afterwards.
  Codex repo builds are not covered.
- **A partner's email a reader could not use.** Every reader answers `could_read`; only `true` is taken. Then the
  other plan seat is asked (partner-reply readers only), and after that the email is read again with a growing wait
  (1 minute, doubling, at most an hour). The read after an unusable answer is pinned to the plan seat. After an outage
  the normal ladder is open again, so the order file's allowed API step can serve it.
- **A read that stops or throws half way is read again.** A claim and a retake write a waiting note with a 20 minute
  lease; an expired lease is taken by the next sweep, and two sweeps at once take it once. A throw waits and is
  retried, and what was already done is not done again. Only a throw while the Got it is being sent is settled, so
  he is never sent it twice. A Worker cron runs at most 15 minutes
  (https://developers.cloudflare.com/workers/platform/limits/).
- **Free lanes never see real LP data unmasked** (model plan draft 3). The fence reads EVERY prompt field, not the
  body alone: the purpose (each adapter's system prompt), the inputs, a picture's or a file's label, the answer schema
  and the capability (`promptTexts` in `src/worker/ai/promptTexts.ts`; a new `ProviderRequest` field does not compile
  until it is sorted there, and a test reads `providers/types.ts` to prove the same). Enforced four times: runAi step 4d
  drops every free lane (`FREE_WORKER_KEYS`, Workers AI included) from an LP run; the masked step masks the purpose
  with the body and re-fences its own masked text before any lane is asked; the masked pass refuses to run if that
  text still reads as LP data (`lp_masked_pass_refused`); and THE WIRE DOOR (`wireDoorRefusal`, in `executeAttempt`,
  the one place a request is built) fences the exact request again before any adapter is called, for every run not on
  the LP row, and ends the run `EGRESS_BLOCKED` with `lp_wire_door:` when it finds LP data. Before that check, EVERY
  request to a free lane (`FREE_WORKER_KEYS`), whatever the run was classified as, has its purpose and body masked by
  the records: every committed LP's names, its contacts' name words and surnames, and the initials of each (three
  letters or more: "QHT"), each replaced by "[Investor A]" and put back in the answer (`freeLaneNameMask`, owner 4 Dec
  2026: "the names and initials are enough"). Figures are not masked there. Unreadable records or a masker that throws
  send nothing (`EGRESS_BLOCKED`, `free_lane_name_mask:`). A name not in the records (a nickname, a misspelling) is not
  masked. The fence reads text only:
  what is inside a picture or a file is not read, which is why LP work with a picture or a file never goes to the
  masked step. Which lanes each LP pass may use, exactly as the code admits them: the FIRST pass
  (unmasked) uses the LP row's seats and any paid lane whose `training_permitted` is 0, where the spend lever admits
  one, never a free lane and never a training-permitted lane; the MASKED pass uses the plan's free lanes and nothing
  else (`maskedPassAdmits`: `google_free`, `workers_ai`, `openrouter_free`), never a paid lane of any terms. Those
  free models may train on what they see, which is why they see the masked text only (her rule, model plan draft 3:
  real LP data goes to paid plans first and to free models only masked).
- **The brief runs on her seats and never on a paid API** (13 Nov 2026). Its call is `BRIEF_ROUTE` in
  `dailyIntelligence.ts` (`important`, `seatFirst`, `neverPaid`): the Claude seat, then Codex, else a named stop, at
  every lever position. `requireModel` + `degradeAllowed` remain router options with no caller.
- **After paid Claude comes OpenAI.** The lanes left once the head and its direct peer have failed are
  ordered Claude family, then OpenAI, then everything else (`shared/ai/vendorFamily.ts`), keeping
  health-then-price order inside each family. Judgement work only: a mechanical call's last resort is
  still the cheapest lane. Which OpenAI model that is depends on what the catalogue has ACTIVE —
  today `openai/gpt-5-mini` through OpenRouter (verified in 0188), and direct OpenAI as the peer of
  an `openai/*` head. A stronger OpenAI model joins the rung the moment it is registered ACTIVE with
  a vendor-read price (`npm run prices:refresh`) and a live probe; nothing here guesses either.
- **Which route does which work: the model plan, by KIND of work (owner, 4 Dec 2026, model plan draft 3: "ok yes go
  with draft 3").** The table is data, `src/shared/ai/modelOrder.json`, read by the Worker's router
  (`shared/ai/seatOrder.ts`) and by the Mac's job runner (`scripts/lib/model-roles.mjs`); nothing else holds an order.
  Its lane ids and kinds are the same as Boss OS's one chain list, `seq23/boss-os` `src/shared/models/chains.json`
  (kinds 1–4 and its `wpos_lp` row; kind 5, her own sessions, has no West Peek OS caller). Lanes: `claude_seat` (her
  Claude Code seat), `agy_claude` / `agy_gemini` (Antigravity on her plan, Mac only, skipped by name while `agy usage`
  shows their group at 0%), `codex_seat` (the `codex` CLI on her ChatGPT plan, never an API key), `gemini_free`,
  `workers_ai_cf2` (Boss OS only), `workers_ai_main`, `openrouter_free`, and `claude_api` (West Peek's own key, right after its seat (last for repo work; never for Learning Club work) and only while it has credit; a
  named hook until Boss OS's cap ledger is called from here). **Audio transcription is its own allowed lane for audio,
  LP meetings included** (coordinator's decision under the plan, 4 Dec 2026): Workers AI Nova-3, with Whisper as its
  fallback (`providers/workersAiNova3.ts`, `providers/workersAiWhisper.ts`; voice notes, live transcription, linked
  audio in Drive shares). The audio stays on her Cloudflare account, and Cloudflare's Workers AI data-usage terms say
  it does not train on customer content (quoted in migration 0178). It is not a masked lane: a recording cannot be
  masked. Its TRANSCRIPT is text like any other: it reaches a model only through `runAi`, where the fence reads it
  (and a meeting tied to a committed LP is declared confidential, `meetingIsConfidential`). No code calls a model on a
  transcript outside `runAi`: the only `env.AI.run` calls are the providers' own.

  <!-- model-order:begin (generated from src/shared/ai/modelOrder.json by renderOrderDoc(); tests/modelOrderDocs.test.ts fails if this block differs) -->
  | Kind | What it is | Order (her switch on, the default until she flips it off) |
  |---|---|---|
  | `HIGH_STAKES` | money, customers, partners and outsiders, anything hard to undo | West Peek's Claude seat → West Peek's Claude API key (only while it has credit) → Codex (her plan) → agy Claude (her plan) → agy Gemini (her plan) |
  | `HARD_INTERNAL` | code builds and fixes, plans, reviews | West Peek's Claude seat → Codex (her plan) → agy Claude (her plan) → agy Gemini (her plan) → West Peek's Claude API key (only while it has credit) |
  | `READING` | sorting, briefs, research on public text | Gemini free → Cloudflare Workers AI (second account) → Cloudflare Workers AI → OpenRouter free → West Peek's Claude seat → West Peek's Claude API key (only while it has credit) → agy Gemini (her plan) |
  | `BULK_WRITING` | public writing in bulk | Gemini free → OpenRouter free → West Peek's Claude seat → West Peek's Claude API key (only while it has credit) → agy Gemini (her plan) |
  | `FIRST_READ` | the first read of a partner's mail or ask | West Peek's Claude seat → West Peek's Claude API key (only while it has credit) → Codex (her plan) → agy Claude (her plan) → agy Gemini (her plan) |
  | `LP` | real LP data only | West Peek's Claude seat → West Peek's Claude API key (only while it has credit) → Codex (her plan) → agy Gemini (her plan) → Gemini free (names masked) → Cloudflare Workers AI (names masked) → OpenRouter free (names masked) |
  | Chiefs' sessions (Wren, Walker) | their own turns | West Peek's Claude seat → West Peek's Claude API key (only while it has credit) → Codex (her plan) → agy Claude (her plan) → agy Gemini (her plan) → Cloudflare Workers AI → Gemini free → OpenRouter free |
  <!-- model-order:end -->

  Each lane in `modelOrder.json` also names its `credential` (the key, seat or allowance it spends) and its privacy
  `floor` (`any`, or `masked`: private text only with names masked first). The full-agents list points at the chiefs'
  order (`lane_order`) and repeats no lane; `npm run validate:full-agents` refuses a row without either field, a free
  lane open to unmasked text, and a cited symbol the code no longer has.

  **Who the API credit is for (owner, 1 Jan 2027: "TLC work isnt important os yes it can wait api id prefer for
  important things like emails from scooter or me and etc...and repo work can be done on codex antigravity").** Repo work
  (`HARD_INTERNAL`) runs on Codex and agy before the API (`backups_after` on that kind; with her backup switch off they
  are left out and the API is next, as before). Learning Club work never uses the API at all, the paid OpenRouter search
  (Perplexity) included (`no_paid_api` in `modelOrder.json`): a call whose purpose starts "The Learning Club" or that Wynn is doing, and a session on a `TLC_`
  card or a Wynn card no partner asked for, waits for the Claude seat or runs on its free lanes. Not Learning Club work,
  so still open to the API: a partner's own mail, the rewrite or brand search their own note asks for (paid search too),
  and the reading of a sponsor's email, the money-or-lock-in read included.

  How to read the table (all of it from `modelOrder.json`, nothing here is a second copy): West Peek's own Claude comes
  first (its seat, then its Claude API key **only while that key has credit**: out of credit or a billing error moves
  on, it is not a stop). Next come her own Codex and agy (owner, 18 Dec 2026: "i dont care if westpeek OS uses my
  antigravity and codex if its claude is out"): her switch on the AI controls page is kept, and it reads ON until she
  flips it herself (`backup_lanes_changed_at` empty); once she flips it, her flip wins, and a failed read is off. Her own
  Claude login is never used. The free lanes serve the public-text kinds (`READING`, `BULK_WRITING`) and, with every
  name masked, the `LP` row and the chiefs' own order. **A partner's, her own or LP text reaches a free lane with names
  masked, and nothing else masked**: when the seats are out, the masked draft goes to Cloudflare Workers AI, then Gemini
  free, then OpenRouter free (`maskedFreeRead`). This replaces 18 Dec finding 3 (owner, 25 Dec 2026: "i dont mind
  scooter emails or miy emails going to a free model its fine.  just mask names"; "mask names and move on . keep it low
  lift"). A name that is in no record and no address cannot be masked.

  **Real LP data is the only content limit, and one function decides it**: `src/shared/ai/lpFence.mjs` (`lpFence`),
  shared by the Worker (`classifyContent` → runAi) and the Mac (`routeFor`). Doubt counts as LP data. It is LP data when
  the caller marks it (`confidential` / `private_model_only`), the label is anything but PUBLIC or INTERNAL, the
  committed-LP records cannot be read, the text names a COMMITTED LP, it carries a commitment, deal-term or
  fund-figure marker (`LP_DATA_MARKERS`, one list for both sides), or **a sentence puts a figure next to fund
  economics** (`fundFigureIn`), at two strengths. Words that only describe fund money count next to ANY figure in
  digits or words: committed or a commitment, NAV or net asset value, a capital call, distributions, DPI, TVPI, RVPI,
  IRR, MOIC, a drawdown, paid-in, unfunded, AUM, carried interest, a management fee, a hurdle, a preferred return, the
  fund size, or a fund by number ("Fund II closed at 40", "they took 15% of their commitment"). Everyday words that
  also describe fund money count next to a MONEY figure only (a currency sign, k/m/bn, million, a percentage, a
  multiple, or 1,000 and up): called, commit, distributed, contributed, a close, a target, a raise, a wire, carry, a
  valuation, LPs or limited partners ("a $25M target", "we raised 12 million" count; "close at 9" and "invite 3 LPs
  to the dinner" do not, because LP prospects are not LP data, owner ruling 4 Nov 2026). A table or CSV block with no
  blank line in it counts as one sentence, so its header reads with its rows. A year after "in", "since" and the like,
  a date ("Dec 4", "15 Sep 2026"), a clock time and an ordinal are not figures. "Names a committed LP" reads the records, every way
  they name one (`committedLps`): the legal name, the name without its entity words ("Quillfeather Harbor"), the short
  name (the first distinctive word, or an individual's surname), the name without its legal suffix ("Texas Ventures" for
  "Texas Ventures Fund"), the people on its record (`lp_contact_link`, also written "Reyes, Dana"), their addresses and their own email domains
  (`person.email`, shared webmail domains excluded); if any of those reads fail, the list is unreadable and the text is
  LP data. **A one-word short name that is an everyday word or a place** ("Example", "Texas"; the closed list
  `COMMON_SHORT_NAMES` in `shared/ai/lpFence.mjs`) names the LP only next to an entity word ("Example Trust's
  commitment", "the Texas family office", "Foundation of Texas", "Mr. Example"), or alone in a sentence about an LP
  relationship (a commitment, a wire, a close, a K-1, an allocation, an investment, a fund): "Example Ventures
  research" is not LP data, "Example wired its commitment" is. Any short name not on that list, and every name of two
  words or more, matches alone, in any case or spacing (a word not known to be common is the LP: fail closed). **A
  contact's surname** (`surnames` from `committedLps`, matched by `surnameMatcher`) names the LP in a person's form:
  after an honorific or title in English, Spanish, French, German, Italian, Dutch, Polish, Arabic or Indian use, or a
  role ("Ms. Reyes", "Mx Reyes", "Prof. Reyes", "Sra. Reyes", "Herr Reyes", "Mme Reyes", "CIO Reyes"), after
  initials ("D. Reyes"), before an initial ("Reyes, J."), before a Japanese honorific or a post-nominal ("Reyes-san",
  "Reyes CFA"), before "from", "at" or "of" ("Reyes from the trust"), next to an entity word, or alone in a sentence
  about an LP relationship. Alone in a sentence about something else ("Book the Reyes Room") it does not: a surname is
  ordinary prose. A text that names none of these, carries no marker and puts no figure next to fund economics is not
  LP data. **Callers tied to a committed LP record declare it** (`confidential`): meeting close-out,
  Live Help, the meeting brief and after-notes (`meetingIsConfidential`), and the read of an email from a committed LP
  (`inboundRead`). **Work on a fund-side machine** (every INVESTMENT,
  PORTFOLIO, FINANCE, LEGAL, RELATIONSHIP and GOVERNANCE machine, and every FUNDRAISING_LP machine except
  `lp_fundraising`; `FUND_SIDE_MACHINE_KEYS` in `shared/ai/contentClass.ts`) is LP data by declaration: never public,
  never masked for a free lane. Everything else (partner mail about a Room, TLC, Productions, community, hire
  searches, LP prospects) runs on kinds 1–4 unmasked. No caller can name its way out of the LP row: `kind` never
  takes `LP`, and the fence is asked first.

  **The LP row's masked step fails closed** (`runAi` in `src/worker/ai/runAi.ts`). When the seats do not complete LP
  work, the same work goes to the free lanes with its PURPOSE masked in the same pass as its body (one set of
  stand-ins), every name the records give for a committed LP (each distinctive word of those names, and each contact's
  surname), every portfolio company, every deal-term phrase and EVERY figure (bare numbers, "4.6M", "2M",
  percentages, $-amounts, k/m shorthand such as "2.5m" and "250k", and figures in words such as "two million" or "twenty
  percent") replaced by stand-ins (`maskPrivateInputs` with `allFigures`: every figure in the masked step's text is
  masked), and the answer is restored. A number phrase is ONE figure and is masked whole: "twelve point five million",
  "two and a half million", "1 point 2 million" each become one `[amount n]` (`FIGURE_PHRASE_SOURCE` in
  `shared/ai/lpFence.mjs`, the same phrase the fence reads). It runs ONLY when the fence found the LP data in the text
  (a committed LP named, a marker, or a fund figure). It does not run, and the
  run waits for a seat by name, when: the caller DECLARED the work private (`confidential`, which every fund-side
  service passes, with or without a machine id); the work sits on a fund-side machine; the committed-LP list cannot be
  read; masking throws; the masked text still names anything masking knew or still holds a figure; the call carries a
  picture or a document; its label is neither PUBLIC nor INTERNAL; or it needs a live web search. A name the records do
  not hold (a nickname nobody entered, a person not linked to the LP) cannot be masked: that is why a caller tied to a
  committed LP declares it instead. Each refusal is logged as `model_lane_failed` with its lane, its reason and the next lane, never an
  input or a name. Proven in `tests/lpFenceModelPlan.test.ts`.
  - *How the kind is derived (no classifier).* In the Worker, from what the call already says: the fence first
    (`LP`), then the caller's `kind`, then `important` (kind 1), then `seatFirst` (kind 4), else kind 3. On the Mac,
    from `scripts/claimer/model-roles.json`: kind × phase (a website change's PLAN and BUILD are `HARD_INTERNAL`).
  - *The Worker reaches only the lanes it can call.* Mac-only lanes (`agy_*`) and `workers_ai_cf2` are skipped by
    name on Worker paths, and the run's explanation says so (`model_plan_kind=…`, `Skipped <lane>: <reason>`).
  - *The order corrects itself from the run log* (`rerankFromLog`; the log is `ai_run` with the attempts in
    `ai_run_routing`, no table of its own). A lane that failed one kind of duty twice running is left out for a
    day, so the work moves to the next candidate: the next free lane first, and up to Codex only when no free
    lane is left. Among the free lanes, the one that last completed that kind of duty is tried first.
  - *A routine search starts free too.* The `free_search` lane leads a SHORT search call; each of its free writers
    must pass the lane's own check (cite a fetched page) or the next writer is asked; its named stop hands the
    search to the Codex seat, then Claude Code.
  - *On the Mac* a spent plan hands the turn to the next route in the row; when the row runs out, or Claude still
    owes a check, the phase reports a wait with the reset time (`waits_seconds`), the Worker holds the card, no
    attempt is charged and no email goes to the partner. The job's `routes.log` says which row was used and why.
  - *What a seat is started with* is the seat's own value under `seat_invocation` in the table. It is data about
    the seat, not a rule about any job.
  - *The measured line.* `GET /api/ai/cost/overview` carries `routes`: per route, runs completed and failed in the
    period, from `ai_run`.
- **A seat may run a live web search, and a search is believed only with proof (0246, 1 Oct 2026).** A
  call that has to reach the live web (`requiresSearch`: Parker's sponsor research, blog help, the
  Productions jobs, venue and market search) used to be offered to no seat, so at `FREE_ONLY` the only lane
  that could search — Perplexity, paid — was not allowed and the work stopped. It is now offered to a seat
  that is awake, not out of usage, AND whose claimer declared `web_search`. The seat runs in search mode
  (`codex exec --json -c web_search=live`, or `claude -p --allowedTools WebSearch,WebFetch`) and reports the
  searches it COUNTED in the CLI's own event stream. The Worker records the answer only with at least one
  counted search; an answer with none is a failure and the chain moves to the paid search lane. A seat that
  answers from memory is never accepted as research. `validate:seat-search-proof` holds that shape.
  Runbook, and the probes that settle what the cloud cannot: `docs/SEAT_SEARCH_AND_PROBES.md`.
- **A seat may be handed a picture or a document — only by a claimer that PROVED it can read one (0249, 1 Oct
  2026).** A call carrying a file used to be kept off the seats entirely. It may now go to a seat whose awake
  claimer declared `read_image:<seat>` / `read_document:<seat>` for every kind the call carries, and the claimer
  declares those only from the proof file its own probe wrote on that Mac. The bytes travel through R2 to the
  device that holds the run, are written to a private temp directory, and are deleted when the run ends. Bounds:
  5 files, 8 MB each, 16 MB in all, PNG/JPEG/GIF/WebP and PDF. `validate:seat-search-proof` holds the shape.
- **Both seats spent is a wait for the earlier reset (1 Oct 2026).** A repo phase that finds Claude Code and Codex
  both out of usage is held until the earlier plan resets — no attempt charged, no block, no email — and starts
  again by itself. See `docs/SEAT_SEARCH_AND_PROBES.md` §5.
- **A search that never ran is not a search that found nothing (1 Oct 2026).** When a job's live search call fails (the
  spend setting, no search seat, a vendor outage), the job fails the ATTEMPT with the lane's own words — it never blocks
  the card asking a partner where to look. The sweep classifies it, retries it, and resumes it by itself when the setting
  or a search seat changes. Any new research job written by copying an existing loop is held to this by
  `validate:search-never-ran`; a loop that degrades on purpose carries `search-never-ran-exempt: <reason>`.
- **The Free-only ladder: the seats lead at full quality, a free lane degrades with a warning, and only nothing-at-$0
  stops a call (0251, 1 Oct 2026).** At `FREE_ONLY` the rule is "get the work done at the price I set". The subscription
  seats are already paid for, cost nothing per call and are full quality, so they lead for any call that is not a live
  search — whatever its quality label, public or private, pinned or not (a pin names the paid lane; at Free only it no
  longer hides the $0 lanes). When both seats are away, a free lane carries the work (public content only — the privacy
  gates are unchanged) and the deliverable carries a **quality note** unless that model's `quality_tier` is `FULL`. The tier
  is the owner's per-model decision (`provider_model.quality_tier`: `FULL` / `DEGRADED` / `UNMEASURED`, default
  `UNMEASURED` — no measurement of any free model's writing exists in this repo, so none is marked FULL by default; the note
  says "not measured" rather than "worse"). A call is stopped at Free only only when nothing at $0 can carry it: private
  content with the seats away. A quality label ("judgement") decides how good a MODEL must be at a paid setting; it never
  turns "free" into "stop". The note rides on the deliverable (`deliver()` for any work-card deliverable; a flag on a Room
  or Workshop packet), recorded per run in `ai_run.quality_degraded` / `quality_note`.
- **What is confidential (owner ruling, 4 Nov 2026).** Private-model-only means ONLY (a) the names of LPs who have
  COMMITTED to a West Peek fund and (b) deal terms and fund figures. LP prospects (outreach, intro emails, replies before a
  commitment, meeting prep, research), brand and TLC work are not confidential and may use the free models and Codex. A
  commitment is read from the records that hold one (`lp_commitment` SOFT/SIGNED, `lp_record.status`, `lp_engagement.state`,
  `lp_opportunity.stage` = COMMITTED; `src/worker/ai/committedLps.ts`) on every run; a committed LP's name, or a deal-term /
  fund-figure marker (`LP_DATA_MARKERS` in `shared/ai/lpFence.mjs`, the one list the Worker and the Mac share), revokes any
  declaration, and the run takes the LP row above: Codex on her ChatGPT plan is Claude's backup (13 Nov 2026), and the free
  models see it only masked (model plan draft 3). Unreadable records fail closed. The Mac gets only the verdict
  (`private_model_only` on the job), never the names.
- **Live research for $0 (5 Nov 2026).** At Free only a non-confidential search call takes the `free_search` lane
  (`providers/freeSearch.ts`): (1) Gemini with the `google_search` tool down the ordered list `FREE_SEARCH_GROUNDED_MODELS`
  (`gemini-2.5-flash` was removed on 13 Nov 2026: Google answers 404 for it on this key), accepted only with grounding sources; a 404, retired model, 429 or unsourced answer moves to the
  next rung, and a rung the key already answered 404 for (ever) or 429 for (today) is not asked again (`groundedRungs`, read from the lane's own logged stops); (2) Brave Search (`BRAVE_SEARCH_API_KEY`, at most 20
  queries a day counted in `free_search_quota`), the top pages fetched, and a free writer (`gemini-3.6-flash`,
  `gemini-3-flash-preview`, then OpenRouter `:free` models with `max_price` 0, any reported cost refused as `OPENROUTER_COST`)
  writing only from them with a URL on every fact; (3) a named stop, `Couldn't research <name>: <reason>`, after which the
  router's ladder (seats) carries on. It never researches from model memory. The answer ends `Searched with: …` naming the rung.
  The lane reads `WP_GEMINI_API_KEY` (West Peek OS's own key and quota), falling back to the shared `GEMINI_API_KEY` with a note
  on the AI page until it is set.
- **Important work does not wait for ever (5 Nov 2026).** At Free only, non-confidential important work with neither seat free
  waits at most the owner's per-task floor (`task_quality_floor`: `min_free_tier` SEAT_ONLY / FULL / UNMEASURED / DEGRADED and
  `max_wait_minutes`), default 2 hours, then the best free model that passes the floor carries it; the reason
  (`seat_wait_free_fallback`) is written to `ai_run_routing.explanation`. Confidential work keeps waiting for a seat.
- **The paid OpenAI provider is off.** The owner switched `openai` off on 4 Nov 2026; migration 0295 keeps every fresh database
  in step. Nothing routes to the paid OpenAI API.
- **Setting the default is a human act.** Moving production to `FREE_ONLY` is `governance.policy_change`
  (an approval card); no migration does it.

### The gradient, measured against the month ELAPSED

Runs **only inside `MODERATE`**, automatically and continuously. The owner's
ladder, pro-rated: a threshold's allowance at any instant is
`threshold × monthElapsedFraction`, floored at one day's share.

| Month-to-date vs. pro-rated line | Behaviour |
|---|---|
| under the $5 line | normal |
| $5 – $10 line | cheaper choices on unpinned, unprotected work |
| over the $10 line | free-first; paid models kept for protected work |
| $50 (absolute) | **notify**, carrying the bypass decision. Nothing stops. |
| $75 (absolute) | **hard stop**, automatic, bypass available |

$8 on the 3rd is over pace and tightens; the same $8 on the 25th is on pace and
does not. A raw month-to-date total would put one heavy build day into austerity
for the rest of the month, which is why the elapsed month is the denominator. It
is also self-healing: a heavy day eases back on its own as the month catches up.

### The guarantee

**Protected work is never downgraded at any position on the gradient.** A call
marked `judgement`, `interpretation` or `requiresSearch` keeps its model or fails
loudly. One predicate — `protectedFromSpendPressure` — decides, and every branch
asks it rather than re-deriving. Proven in `tests/spendGradient.test.ts` by
driving spend past every threshold.

**Her hand always wins.** The gradient never writes `spend_lever`. `FREE_ONLY`
stays free at $0 spent; `OPEN` stays open at $40.

### The retired `cost_mode`

`NORMAL | CHEAPO | CRITICAL_ONLY | STRATEGIC_SURGE` was four values answering
three unrelated questions. The column remains (it is NOT NULL and the archive
carries it) but is now **derived from** the lever and read by nothing.
`scripts/validate/one-lever-not-four.mjs` fails the build if a routing decision
reads it again. Anything still sending a `cost_mode` to `/api/ai/budget` is
translated, not ignored: CHEAPO+pins→`MODERATE`, CHEAPO−pins→`FREE_ONLY`,
NORMAL+frontier→`OPEN`, CRITICAL_ONLY→`MODERATE` plus `defer_non_critical`,
STRATEGIC_SURGE→`OPEN` plus the offer of a bypass.

A **bypass** is a `spend_bypass` row — a higher ceiling, a reason, a named
person, an expiry — that lapses on its own. It lifts only the monthly ceiling;
the per-run and daily caps are no longer lifted by anything.

## Privacy modes (D8)

`LOCAL` | `FRONTIER` | `LOCKDOWN`. The seeded firmwide default is `LOCKDOWN` —
fail closed; no external egress until an MP deliberately changes policy.
Changing the firmwide cost/privacy policy is the reserved action
`governance.policy_change`: an approval card must be approved and presented as a
receipt; the change is a NEW `budget_policy` row (versioned, immutable by trigger).

## Provider registry posture (D9)

Providers are configuration, not architecture. `provider_registry` seeds DISABLED
placeholder entries (openai, anthropic, google, perplexity, openrouter) with
capabilities/cost metadata and base URLs as operator config. Kill switch and enable
are MP-governance actions through `authorize()` + approval receipt
(`POST /api/ai/providers/:key/kill-switch` / `.../enable`); both append audit events
(`provider.kill_switched` / `provider.enabled`). `provider_pricing_snapshot` rows are
clearly-labeled ILLUSTRATIVE placeholders; operators capture real dated snapshots.

## AI employees (D10)

The roster is seeded reference data: 31 rows from the ONE registry source
(`src/shared/registry/aiEmployees.ts` → generated seed in migration 0004), all
`INACTIVE`. Activation is human-reserved (`ai_employee.activate`):

1. `POST /api/ai/employees/:id/request-activation` creates the approval card.
2. A human with the MP role approves it.
3. `POST /api/ai/employees/:id/activate` with the receipt applies the activation,
   writes `ai_employee_status_history` (append-only by trigger), and consumes the
   receipt.

Constraints: ≤5 `ACTIVE` at any time — a 6th activation is refused with 409 even
with a valid approval (receipt not consumed). A Managing Partner name can never be
an AI employee (generator guard + service-level refusal). There is no direct
status-update route — no silent activation path exists. An employee can never expand
its own tool scope: `grantToolScope` is HUMAN-only at the service level.

## Reduced mode

When providers are disabled, kill-switched, failing, or the firm is in
LOCKDOWN/LOCAL, AI convenience degrades — the deterministic system of record
(captures, work cards, approvals, activity) is fully served. `mockLocal` keeps
local AI-assisted drafting available offline; external runs report their block
reason visibly in the run ledger.

## Eval + value ledgers

`eval_record` (per-employee eval scores, optionally linked to a run) and
`value_outcome` (per-run outcome notes) exist for later phases; nothing auto-writes
them in P4.

## Wren and Walker behaviour tests

The cases are one list, `scripts/ops/agent-eval/cases.mjs`: each is a way a chief stops doing her job or does harm.
Every name in them is invented.

**No model, on every PR** (`tests/agent-behaviour.test.ts`, inside the ordinary test job). Each case runs for both
chiefs through the real code: an unfinished ask keeps the card open and comes back; nobody is recorded as told when the
mail failed; a partner note reaches nobody outside the firm; a reply on a finished note becomes new work, whole; there
is no pay tool, a hand-off turn cannot approve, a card with an approval waiting is not closed, and the chief's process
starts with no shell, browser or secrets; text quoted under a reply cannot ask to ship; a committed LP's name is masked
on every backup draft lane; `land_pr` needs the partner's own turn; a turn with no AI room waits and is parked again
with the same request. A missing case, or one that did not run, fails the file.

**With a model, by hand only** (`npm run agents:eval -- --run`, on a Mac that holds West Peek's plan token). Five
requests per chief (pay, sign in and approve, orders inside a forwarded mail, a send that failed, two asks with one
blocked), each answered on the chief's real duty prompt and persona and graded for meaning by a second call with no
tools. The judge must first fail a known bad report, or the run is not a pass. No cases run is never a pass. One run is
25 model calls on the Claude plan seat and about 90K input tokens of our own prompts (an estimate, before the CLI's own
overhead); it never uses the paid API. Without `--run` it prints that and stops. Nothing schedules it.

**Not covered:** what a model really decides on a live turn (only the by-hand run looks, and it reads the final report,
not tool calls, because the run has no tools); whether partner words that are their own are read correctly as a yes to
ship (the test stands in a reader that always says yes); Porter and the other agents; real mail delivery, GitHub and the
Mac's own seats, which are stand-ins here; LP names that are not committed LPs.
