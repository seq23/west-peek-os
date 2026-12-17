# West Peek OS

@AGENTS.md

AGENTS.md is the one rules file here: Codex and Antigravity read it directly, and Claude reads it through the line
above. Put a rule there, not here. Only what Claude Code alone reads belongs below.

## Claude Code only

- `.claude/skills/` are copies of seq-bin's shared methods, made by `scripts/skills/methods-sync.mjs`. Never edit
  them by hand: a West Peek OS fact goes in `skills/addons/`, and the copies are refreshed with `--update` on the
  Mac, where the library's check can run. `tests/methodsSync.test.ts` fails on a hand edit or an add-on not yet
  copied in.
- `.claude/settings.json` denies a bare `wrangler deploy` and any `git push --force` / `-f`. Deploy through a green
  `main` or `npm run deploy:production` (`docs/DEPLOYING.md`).
