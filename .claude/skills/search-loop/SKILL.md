---
name: search-loop
description: The shared search growth engine (seq23/search-loop) that finds easy searches and publishes question pages on every selling site. Use when a site adopts, changes, throttles or debugs the engine — search-loop.config.json, the Search Loop caller workflow, question pages (/questions/), free model lanes, NO_FREE_MODEL / RUN_HUNG / SECRET_MISSING stops, SEARCH_LOOP_MODE, the search-loop-week report.
---
<!-- methods-sync: copied from the shared methods library (seq23/seq-bin methods/search-loop at 1c1a137d3210). Do not edit here: change the method in seq-bin, or this repo's add-on in skills/addons/. --># Search loop (how-to)
Rules: follow the repo's `AGENTS.md` and the OS's own rules file and the site's brain. The spec (pace, waves, which sites need approval, health/dental gate, where client sites report) is the umbrella brain → Settled decisions → "Search growth loop on every selling site". Which category a repo is in: the owner's own brain → "Repo categories" (named in the OS's add-on). This skill is only the how-to.
Related skills: `ship-ready` (search.md) (the checklist the engine's gate enforces; Monday audit). The gate blocks only safety, structure and floors missed by >25%; over-limit and style misses are `gate_notes` on the page (README "Problems vs notes"), `growth-director` (channels and reporting).

- **The whole map** (every site, what makes its pages, caps, who approves, the rules, what to read when it breaks): the OS's own pages map, named in its add-on.

## Where things are
- Engine: `seq23/search-loop` (local `~/GitHub/search-loop`). README is the reference — read it, don't re-derive: `gh api repos/seq23/search-loop/contents/README.md -q .content | base64 -d`.
- Free model roster and Workers AI limits: `config/free-models.json` in the engine.
- Standing adoption brief for an agent: kept on the Mac, beside the rollout review.
- Shapes to copy: the pilot site repo (custom redirects list, post-build + commit helpers) and a second site repo (health gate, no approval, sitemap post-build).

## Adopt it on a site
1. `search-loop.config.json` at the repo root (README "How a site adopts it" lists every key). Fill from the site's brain:
   - `site`, `base_url` (no trailing slash), `site_name`, `audience`, `voice`, `topics[]`, `find.exclude_words[]`.
   - `action.label` / `action.url` — the site's one action; every page ends in it.
   - `allowed_link_targets[]`, `output` (`dir`, `format` dir-index|html-file, `url_prefix`, `redirects`).
   - Per-site guards: `protected_paths[]` (sales pages, home, admin, legal data), `menu_pages_need_approval` + `menu_pages[]`, `health_gate` + `health.real_facts` — values come from the brain and the repo category, never invented here.
   - `pace` (start 10, step 5, cap ≤ 30), `indexnow` (the key the site already serves), `analytics`, `gsc.site_url_env`, `shares_audience_with[]` for sibling sites.
2. `.github/workflows/search-loop.yml` calling `seq23/search-loop/.github/workflows/search-loop.yml@v1` with `engine_ref: v1`. Give it **its own cron minute** (check the other callers so two sites don't collide). Add `post_build_command` when the site has a sitemap/build step; `setup_command` only if that step needs deps.
3. `.gitignore`: `.search-loop-engine/` and `.search-loop-run.log`.
4. Secrets (repo secret name → caller input). Values come from the OS's vault, set with `gh secret set NAME -R seq23/<repo>` through its vault runner (command in its add-on); never echoed, never on a command line, never a Keychain loop.
   | Repo secret | Passed as | Lane / use |
   |---|---|---|
   | `SEARCH_LOOP_GEMINI_API_KEY` | `GEMINI_API_KEY` | Gemini free tier — only the vetted key from the no-billing AI Studio project, never a billed key |
   | `OPENROUTER_API_KEY` | same | OpenRouter `:free` |
   | `SEARCH_LOOP_CF_ACCOUNT_ID` | `CLOUDFLARE_ACCOUNT_ID` | Workers AI |
   | `SEARCH_LOOP_CF_USAGE_TOKEN` | `CLOUDFLARE_API_TOKEN` | reads today's neuron usage (Account Analytics) |
   | `SEARCH_LOOP_CF_WORKERS_AI_TOKEN` | `CLOUDFLARE_WORKERS_AI_TOKEN` | runs the model |
   | `GSC_SERVICE_ACCOUNT_JSON`, `GSC_SITE_URL[_X]` | `GSC_*` | Search Console (FIND, CHECK, pace) |
   | `BING_WEBMASTER_API_KEY`, `INDEXNOW_KEY` | same | optional discovery / ping |
   | `BRAVE_SEARCH_API_KEY` | same | optional top-10 read for the can-be-#1 lane (v1.6.0); free credit only, fleet capped at 70% in code |
   A secret missing from the repo prints `NAMED NOTE [SECRET_MISSING_<name>]` and that stage writes `not read`; the rest still runs.

## How FIND picks searches (v1.6.0, README "Two lanes")
- Two lanes per site (`competition.lanes`, default 2:1): **can_be_one** (competition score: easy-win neighbours and "nobody answers this exact question" from Search Console, plus a weak top 10 from Brave when the key is passed) and **striking** (already ranks 8–30). Each target and `pages.json` entry has `lane`, `score`, `reasons`.
- Brave: one key for the fleet; 50 reads/site/month, 15/day, 70% of the free 1,000/month at most. `not read: no BRAVE_SEARCH_API_KEY` = caller doesn't pass it; `not read: Brave free budget used` = this site's share or Brave's credit is used, back next month. Never raise the budget or add billing (her rule: free only).
- Week report `lanes`: hit rate (top 3 at 2/4/8 weeks) per lane, weights, `weight_changes` (weekly, 0.5×–2× bounds, `lane-weights.json`).

- **Priority topics (v1.11.0, 13 Nov 2026):** FIND asks the site's own `topics` first, bare before any question prefix, then spends what is left of the autocomplete budget on Search Console queries (before this, GSC queries used the whole budget and a site's topics were never asked: an app got 0 buyer targets in a week). `find.priority_topics: N` marks searches from the first N topics and builds them before any other; keep buyer seeds first in `topics`. The page gate now names the failed source URL and status to the fix pass (ftc.gov, consumer.ftc.gov and annualcreditreport.com answer 403 to the source check). New notes: `FIND_TOPICS_UNASKED` (budget ran out before every topic was asked: raise the autocomplete budget) and `FIND_PRIORITY_EMPTY` (priority topics produced no target). Few pages a week with a green run is usually the outcome-gated live-page cap (her 3 Nov ruling), not pace; `pace.json` is retired.

- **AI answer misses (v1.14.0, 22 Nov 2026, README "AI answer misses"):** each run reads the OS's AI-misses endpoint (`?host=<bare host>`) with the OS's token (both named in its add-on; already in the caller's `secrets:`; passed to the run step only). A miss naming an engine page strengthens that page first (no Search Console gate; same gate, snapshot, undo; 1 per page per 14 days, 3 a run); a null `page_url` becomes a FIND search built first; a non-engine page is `skipped: not an engine page`. One action per miss id per OS week (`ai-misses.json`). Week report `ai_misses` block; run line `ai_misses=could_not_tell` = token not passed, the OS down or the read was `not_read` (never "no misses"). Frozen sites record misses only. Proof against a fixture: `SEARCH_LOOP_AI_MISSES_URL=http://127.0.0.1:<port>/…` (localhost only).
- **Comparison searches first (v1.16.0, README "Comparison searches first"):** FIND makes one extra Search Console pull with a `query` `includingRegex` filter (`gsc.mjs` `COMPARISON_REGEX`: vs, alternatives, instead of, better than, switch from ...); the free-model screen confirms each is a real comparison; build order is AI misses, comparisons, priority topics, rest. Pull down = `FIND comparison_pull: not read: comparison pull: couldn't read Search Console (...)`, other picks unchanged. A comparison draft lists `rivals`; the gate refuses any rival not named in a verified fact or any unsourced sentence naming one. Week report `comparison` block (`queued`).
- **Hand-edited pages are never re-rendered (v1.14.0):** strengthen, refresh and reshape re-render from `drafts/<slug>.json`, so a page whose words differ from its draft is left as it is (`the page was edited after its draft was saved ...` in the report or `pages.json`). Fix a page's words in its draft too, or the engine stops improving that page.

## Free model lanes (all free, tried in this order)
| # | Lane | Capacity / closes when |
|---|---|---|
| 1 | Gemini free tier (`gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-3-flash-preview`, `gemini-2.5-flash`; 2.5-flash-lite is 404 since Nov 2026) | per-model daily quota (one key for every site); a 429 daily quota or a 404/400 skips that model for the run |
| 2 | OpenRouter `:free` roster (`free-models.json`, or the site's `llm.routing_file`) | key refused or `free-models-per-day` used; 90 s per request, asked with `reasoning: {enabled:false}` (with reasoning on, thinking models burn the budget and time out); a timed-out model is skipped for the run |
| 3 | Workers AI `@cf/google/gemma-4-26b-a4b-it` (thinking off) | engine's own 600 neurons/day; stops if the account passes 9,000 of its free 10,000 (some sites hold 8,500); **fails closed** if usage can't be read |
- GitHub Models is gone (retired by GitHub 30 Jul 2026; removed in v1.2.2). Don't re-add it.
- Every site shares these lanes, so the engine staggers scheduled runs 0–39 min by site hash. More sites = less per site; the fix is more free capacity or `slow`, never a paid lane.
- Roster upkeep: a model that 404s or refuses goes into `excluded_models` in `free-models.json` (check `GET https://openrouter.ai/api/v1/models` for priced-0/0 replacements), then tag a release.

## Global switch
`gh variable set SEARCH_LOOP_MODE --body normal|slow|off -R seq23/search-loop`, then `gh workflow run mode-sync.yml -R seq23/search-loop` to apply now (otherwise hourly). `slow` = 3 pages/site/day, no rewrites; `off` = CHECK + report only. A site's own `mode` can only lower it.

## Named stops and notes → fix
| Line | Means | Fix |
|---|---|---|
| `NO_FREE_MODEL` | every lane out, 0 pages published; searches stay queued. Always a NAMED NOTE (exit 0; summary + weekly report), never red; the note names the streak ("run N in a row since …", `runs.json` `no_free_model`) | read the lane list in the same line: `not read … not passed` → secret missing; `daily quota` → wait for tomorrow or `slow`; 404/refused model → exclude it in `free-models.json` |
| `FREE_MODEL_RATE_LIMITED` (note) | lanes out mid-run; dropped to `slow` for the day | none if pages still published; recurring daily → stagger crons / fewer sites per hour |
| `SECRET_MISSING_<name>` (note, v1.2.6) | repo secret not passed; run stays green | set it from the vault and pass it in the caller's `secrets:` block |
| `RUN_HUNG` | watchdog at 55 min, names the stage | read the `progress +Nm <stage>` lines; fix the slow call at source in the engine |
| `RUN_TIME_BUDGET` (note) | soft 35 min hit; work so far committed | normal on a busy day; daily → lower pace |
| `NO_TARGETS` | FIND has nothing queued | first run: dispatch with `stage: find`; later: widen `topics` or `find.gsc_position_max` |
| `NOTHING_DONE` (exit 2) | nothing found, built or checked | the report above it names the unread source |
| `PUSH_CONFLICT` / `PUSH_FAILED` (exit 9) | ledger/pages not pushed | since v1.2.4 the default commit step (`bin/commit-push.mjs`) rebases onto a moved main with jittered retries and merges the ledger JSON, so a moved main alone never fails it. `PUSH_CONFLICT` = a real conflict outside the ledger (the file is named). A site with its own `commit_command` must replay this run's output, never re-run the engine (the pilot site: `search_loop_replay.sh`) |
| `MODE_UNREAD` / `MODE_SYNC_STALE` | switch unreadable → ran `slow` | run `mode-sync.yml`; check it isn't red |
| `MODE_UNKNOWN` | variable isn't normal/slow/off | set a valid value |
| `ENGINE_CONTRACT` / `ENGINE_DID_NOT_RUN` | bad config / engine never produced an exit code | run the validator locally (below); fix the config key it names |
| `INDEXNOW_NOT_SENT` (note) | ping skipped | check `indexnow.key` matches the file the site serves |

## Proving a run
1. **Proof run** first: dispatch on the adoption branch (`gh workflow run search-loop.yml -R seq23/<repo> --ref <branch>`). Off the default branch it builds and gates but commits nothing; pages come back as the `search-loop-pages` artifact.
2. After landing, a default-branch run must show all three:
   - the `search-loop-week` artifact (`gh run view <id> -R seq23/<repo>` → artifacts; schema `search-loop-week-v1`),
   - a commit on `main` touching `data/search-loop/` (`runs.json`, `pages.json`, `targets.json`),
   - the `output.dir` folder (e.g. `questions/`) present on `main` with the new pages.
3. **The missing-folder trap:** a green-looking log that says pages were published proves nothing if `output.dir` and `data/search-loop/` don't exist on `main` — the push failed or it was a proof run. Check: `gh api repos/seq23/<repo>/contents/<output.dir> -q '.[].name' | head` and `gh api repos/seq23/<repo>/contents/data/search-loop -q '.[].name'`.
4. Then the live URL answers 200 and is in the sitemap.

## Debugging checklist
1. Latest run per site: `gh run list -R seq23/<repo> -w search-loop.yml -L 3`; failures: `gh run view <id> -R seq23/<repo> --log-failed | grep -E 'NAMED|census|progress'` (the job summary carries the same lines).
2. Was it before a fix? Compare the run time with the engine release (`git -C ~/GitHub/search-loop log --oneline -3`) and secret times (`gh secret list -R seq23/<repo> --json name,updatedAt`). An old failure isn't a current one — dispatch a fresh run.
3. Switch state: `gh variable list -R seq23/search-loop` and `control/mode.json`.
4. Config: in a site checkout, `node ~/GitHub/search-loop/bin/search-loop.mjs run --config search-loop.config.json --stage find`; engine checks: `npm run check` in the engine.
5. Engine fixes land in seq23/search-loop with a new `v1.x.y` tag and the moving `v1` tag moved; callers pick it up on their next run.

<!-- methods-sync: this repo's add-on starts here (skills/addons/). Everything above is the shared method. -->

## West Peek OS add-on

- This is West Peek OS. Its agents work only on West Peek business. Her personal life and her other businesses run
  in Boss OS, and nothing from Boss OS is copied in here.
- Facts come from the company brains, held in Boss OS and pulled read-only to the Mac: `~/Brains/west-peek-ventures.md`
  (the fund), `~/Brains/west-peek.md` (the community, Rooms and The Learning Club) and `~/Brains/team.md` (who's who).
  They exist only on the Mac; this repo keeps no copy, so a cloud session says it could not read them. A new business
  fact is saved in the brain through Boss OS, never in this repo, in memory or in a shared method.
- Keys live only in the vault on the Mac (`~/.west-peek-os/vault/`), pushed from there to the Worker's and GitHub's
  secrets (`npm run vault:sync:cloudflare`, `vault:sync:github`). Never write one into a file, a skill or a log.
- This repo is public. What goes into a commit is visible to anyone.

## West Peek OS add-on: search-loop

These are the West Peek OS specifics for this method.

- The OS's own rules file here is `AGENTS.md`, the repo-local written authority for any agent working in this repo.
- West Peek OS has not adopted the search loop: no `search-loop.yml` workflow, no pages map and no AI-misses endpoint or token here. A West Peek site that adopts it does so in its own repo.
- Secrets for a workflow in this repo come from the vault on the Mac (`npm run vault:sync:github`; values never printed).
