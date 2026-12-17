---
name: rule-zero-shapes
description: Code shapes that make a script, scheduled job, validator, report line or LLM batch run unable to pass while doing nothing — named stops and exit codes, --self-test validators, completion sentinels, week-stamped records, "not read" cells and minimum row counts. Use when writing or fixing any job, validator, check, comparison or report in any repo.
---
<!-- methods-sync: copied from the shared methods library (seq23/seq-bin methods/rule-zero-shapes at 1c1a137d3210). Do not edit here: change the method in seq-bin, or this repo's add-on in skills/addons/. -->
# Rule 0 shapes

Rules: follow the repo's `AGENTS.md` and the OS's own rules file (proving: Rule 0; a stop the next run retries is a note); this skill is only the how-to.
Spread on origin/main: each OS's add-on gives its repos' counts of `NAMED STOP|Rule 0` hits.

## 1. Named stops and exit codes
- **Format**: `NAMED STOP [UPPER_SNAKE_CODE] <what happened, and what a person does next>`, to stderr.
- **One exit code per class**, so a wrapper can tell them apart:
| Exit | Means |
|---|---|
| 0 | work done, and the work is visible (a count, a file, a line) |
| 1 | problems found, listed by name |
| 2 | not recorded / nothing checked |
| 3 | a credential or account only she can fix |
| 9 | a run did not complete, or a send was refused |
| 75 | could not verify (remote 5xx); never treated as success |
- **Node**:
```js
throw Object.assign(new Error("NAMED STOP [NOT_RECORDED] the scoreboard row was not written; rerun after the D1 outage"), { code: 2 });
// entry point
main().catch(e => { console.error(e.message); process.exit(e.code ?? 1); });
```
- **Python**: the same shape from a `named_stop()` helper (example in the OS's add-on).
- **The stop says the next step in words**, so the person reading it needs nothing else.

## 2. Validators that prove themselves
- **Every validator ships a `--self-test`, and the npm script runs both**: `node scripts/validate/x.mjs && node scripts/validate/x.mjs --self-test`.
- **`selfTest()` holds `[name, () => check(brokenInput)]` pairs**, one per way the thing could break; it fails if any returns no problems and prints `SELF-TEST OK — N broken shapes caught`.
```js
const BROKEN = [
  ["missing seed",            () => check({ ...real, seed: undefined })],
  ["cut removes only marks",  () => check(real, { strip: s => s.replace(/<!--.*?-->/g, "") })],
  ["router forgot the cut",   () => check(real, { routerSrc: routerSrc.replace("stripConfidential(", "(") })],
];
const missed = BROKEN.filter(([, f]) => f().length === 0).map(([n]) => n);
if (missed.length) { console.error(`NAMED STOP [SELF_TEST_BLIND] not caught: ${missed.join(", ")}`); process.exit(1); }
console.log(`SELF-TEST OK — ${BROKEN.length} broken shapes caught`);
```
- **Mutate the real source with `.replace()` to prove the guard reads the code it governs**, not a copy.
- **Hard-fail on zero items examined**: a site repo's `validation_shards.mjs` ("examined zero items"); an admin repo's `validate_admin_inventory.mjs` ("fewer than 60 checks … is a failure").

## 3. Sentinels for LLM and batch runs
- **Delete the previous output BEFORE the run**, so an old file cannot pass for a new one.
- **The prompt ends with a fixed completion line**: `MAILBOX-SWEEP-COMPLETE: <n> finding(s) from <m> thread(s)`.
- **The wrapper greps the log for it; absent → `NAMED STOP [SWEEP_DID_NOT_COMPLETE]`, exit 9.** WHY: "silence is not evidence".
- **The reporter refuses a findings file older than the run.**
- **Chain follow-up steps with `;` and their own exit code**, so a report failure never masks a completed sweep (or the reverse).
```sh
rm -f "$OUT"
claude -p "$(cat "$PROMPT")" >"$LOG" 2>&1 || true
grep -q '^MAILBOX-SWEEP-COMPLETE:' "$LOG" || { echo "NAMED STOP [SWEEP_DID_NOT_COMPLETE] no completion line in $LOG" >&2; exit 9; }
[ "$OUT" -nt "$START_MARK" ] || { echo "NAMED STOP [STALE_FINDINGS] findings older than this run" >&2; exit 9; }
node scripts/ops/report.mjs "$OUT"; REPORT=$?
exit $REPORT
```

## 4. Week-stamped records: "did not run" is a state
- **Stamp each record on arrival with `weekOf(now)` on her clock** (America/Chicago).
- **The reader returns null for last week's record** — never reads it as this week's.
- **The line builder says so**: null → "the Mac's weekly check did not run this week, so … went unchecked"; each `unchecked[]` entry → "X could not be checked".
- **"All clear" only when problems is empty AND nothing is unchecked.**

## 5. Honest cells
- **A metric whose source fails writes `not read: <reason>` in its cell**, never 0 and never the old value.
- **A missing value on a screen is named** ("not tracked yet"); a non-string is never stringified.

## 6. Minimum row counts on every compare
- **Any diff or comparison asserts a floor before comparing.** WHY: a CI DB reapply diff once used `rg` (absent on runners) and compared two empty outputs until found; fix = `grep` + "refuses fewer than 10 rows" + a guard pinning both.
```sh
n=$(wc -l <"$A"); [ "$n" -ge 10 ] || { echo "NAMED STOP [COMPARE_TOO_SMALL] $A has $n rows (<10)" >&2; exit 2; }
diff -u "$A" "$B"
```
- **Only use tools the runner has**; a missing binary must fail, not produce empty output.

## 7. A run's last line
- **Every scheduled job ends with a one-line census of what it did**: `wrote 14 rows for 3 businesses; skipped 1 (stale: x)`.
- **A stop that the next scheduled run retries goes in that line as a note.**

## Checklist for a new job, validator or report
- [ ] Every way out is exit 0 with visible work, or a named stop with its own code
- [ ] Zero items examined fails
- [ ] Validator has `--self-test`, run by the same npm script
- [ ] LLM/batch run: output deleted first, completion sentinel checked, stale file refused
- [ ] Records week-stamped; last week's reads as "did not run"
- [ ] Failed sources write `not read: <reason>`
- [ ] Every compare has a row floor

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

## West Peek OS add-on: rule-zero-shapes

These are the West Peek OS specifics for this method.

- The OS's own rules file here is `AGENTS.md`, the repo-local written authority for any agent working in this repo.
- Spread on origin/main: west-peek-os ~190 `NAMED STOP|Rule 0` hits.
