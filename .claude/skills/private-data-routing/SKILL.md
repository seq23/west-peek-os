---
name: private-data-routing
description: Keeping confidential text away from model routes that may train on it — LP names, deal terms, investor names, children's names and writing, private brain sections. Use when building or changing anything that sends text to an LLM (router, provider row, new model, fallback chain, prompt builder, dispatch) or any document with private parts, in any repo.
---
<!-- methods-sync: copied from the shared methods library (seq23/seq-bin methods/private-data-routing at e07f7aefab74). Do not edit here: change the method in seq-bin, or this repo's add-on in skills/addons/. -->
> **PRIVATE MAIL.** LP search and brokerage mail stay on paid models only (her words 17 Dec 2026: "for LP search and brokerage i do care and want private"). Her other private mail, calendar and chat follow the OS's one model order file for every model call (its add-on below names the file); read the order there, never retype it here. The data that order file marks as limited also gets everything below (masking, the door, confidential spans).

# Private-data routing

Rules: follow the repo's `AGENTS.md` and the OS's own rules file (credentials and confidential data: LP names and deal terms; every repo is public) and the business's brain's Settled decisions (children's names and writing); this skill is only the how-to.

## 1. Decide the lane from the database, and fail closed
- **The lane comes from the server's own lookup, never from the client.**
- **Doubt resolves to the strict lane**: a guest is family; a child profile without a verifiable account is school; ANY lookup failure is school.
- **Carry the lane through the call tree in async context** — `withPrivacyLane(lane, fn)` / `currentPrivacyLane()` — so a deep call cannot forget it. It must survive awaits and timers.
- **Every function that handles the private text resolves the lane**; a source-reading test checks each one does.

## 2. Remove routes, not words
- **Choose routes by the provider's recorded `data_use`.** Training-permitting or unknown = training.
- **A limited row's order lives in the OS's one order file (named in its add-on below)**: free models run ONLY on masked text. Masking (section 4) swaps every known name from the stored lists (contacts, children, clients and any list the add-on names), and masks deal amounts and totals; if it cannot run or is unsure, the turn skips the masked-only routes (fail closed).
- **The private-only check is the FIRST stage of route choice**, and no later stage (least of all cost) reconsiders it. Only her approved routing card can lift it, where the OS's router offers one (read the router's `approvable` before you say either way); a training route stays training once text has gone to it.
- **Masking is list-driven, not guessed**: names come from the stored lists (LP table, contacts, children, clients), never a model or regex deciding what is a name; a turn naming someone not on a list fails closed (no Gemini).
- **A cheaper route is never chosen silently**; cost never outranks the lane.

## 3. A door before the request exists
- **`assertSchoolSafeRequest(route, url, body)` throws for any route not on the allow-list** before a request object is built.
- **Allowed** (for example): Workers AI direct; OpenRouter with `provider: { data_collection: "deny", zdr: true }`; the OpenAI API. **Refused**: free OpenRouter models, any body missing the ZDR block.
- **When no safe route answers, serve backup content** — never fall back to an unsafe route.
- **Turn off features that cannot meet the lane** (images off for school accounts).
- **The recorded policy file names the same routes as the code** (`config/product_inference.json`), pinned by a test.

## 4. Mask names even on safe routes
- **`maskBody()` → `deidentify(texts, names)` swaps names for gender-matched placeholders** (so pronouns stay right) and returns `restore()` to put them back in the answer.
```ts
const { texts: masked, restore } = deidentify(texts, childNames); // each name -> "Girl A", "Boy B"
assertSchoolSafeRequest(route, url, buildBody(masked));
const answer = await call(route, url, buildBody(masked));
return restore(answer);
```

## 5. Confidential spans in documents
- **Mark private parts `<!-- confidential -->…<!-- /confidential -->`** (brains, briefs, notes).
- **`stripConfidential()` fails closed**: an unclosed open cuts everything after it; a stray close is removed; the cut leaves "(private part removed)".
- **Apply the cut at EVERY exit** — router, dispatch, claim, export, email. One forgotten exit is the whole leak.
- **The validator's self-test removes the cut from each exit in turn and must catch every one** (shape in `rule-zero-shapes`).
- **Only the seat allowed to hold it reads the unstripped text.**

## 6. Aggregates only
- **When names are needed only to exclude (test accounts), read them locally and send only counts.** The exclusion list lives on the Mac outside every repo, never the public repo; "no exclusion list = no numbers".
- **Placeholders in repos, fixtures and mocks**: "an LP", "a secondaries firm", "Child A".

## Guard tests to copy
For a privacy lane:
- [ ] Every provider failing tries only safe routes, then backup content
- [ ] The lane survives awaits and timers
- [ ] Names are restored in the answer
- [ ] The door refuses before the request exists (no fetch is called)
- [ ] The relaxed lane's routing is unchanged
- [ ] Any database failure resolves to the strict lane
- [ ] Every function touching private text resolves the lane (reads the source)
- [ ] The lane lookup is service-role only
- [ ] The policy file and the code name the same routes
For confidential spans: the cut at every exit, each mutation caught by `--self-test`.

## Adding a new model or provider
1. Record its `data_use` from the provider's own terms; unknown stays "training".
2. Add it to the router table; the first stage drops it from private lanes automatically.
3. If it should serve a private lane, it needs a no-training, zero-retention setting in the request body and an entry in the allow-list and policy file — and the guard tests above pass.

## Confidential LP and deal text
- **Names of committed LPs and deal terms are confidential**: never to a free or training-permitting route or any repo, whatever the cost; which paid models read it, and in what order, is the OS's one model order file, never typed here (her call 13 Nov 2026: Codex reads it only on her ChatGPT plan, never an API key); enforced at the router, unknown terms = training, fail closed. LP prospects (LP search, outreach, intro emails, prep, research on them) stay on paid models only (her words 17 Dec 2026, above); replies in outreach threads are read on the capped Claude API only (her answer 16 Dec 2026: "ok keep this to paid models then sinc its important"). Their names still never go in a repo.

## Working rules
The working rules (her rulings) live in ONE place: the OS's own rules file, named in its add-on below. This skill holds only its own craft. The text that used to be copied here is archived in `~/.claude/skills-archive/2026-12-06/`.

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

## West Peek OS add-on: private-data-routing

These are the West Peek OS specifics for this method: the one order file, its limited row, and what here is limited.

- The OS's own rules file here is `AGENTS.md`, the repo-local written authority for any agent working in this repo.
- The one order file here is `src/shared/ai/modelOrder.json`. Real LP data takes its LP row, decided by `src/shared/ai/lpFence.mjs`; that row's free lanes see masked text only, and are skipped when masking fails or the committed-LP list cannot be read.
- **What the LP row covers here** (`lpFence`, `docs/AI_GOVERNANCE.md`): committed LPs' names, deal terms and fund figures, and every run on a fund-side machine (`FUND_SIDE_MACHINE_KEYS`). The row runs West Peek's Claude plan seat first; Codex and agy only while her backup switch is on; then free lanes on masked text only; the capped Claude API last. None of it ever goes in a repo.
- **LP prospects are not LP data here** (her call 4 Nov 2026; the `lp_fundraising` machine in `src/shared/ai/contentClass.ts`): outreach, intro emails, replies before a commitment, meeting prep and research run on their kind of work, unmasked. So a free lane reaches them only in kinds 3 and 4 (reading, bulk writing). Kinds 1 and 2 and the first read never take a free lane, and a call marked important (a partner or outsider reads it) is kind 1. A committed LP's name or a deal-term or fund-figure marker turns the run into LP data. Prospects' names still never go in a repo. Boss OS's routing for its own LP search and outreach is its own and is not read here.
