# Security and legal trap ledger (grows only)

The traps that sink vibe-coded apps, each with how it shows up, the check a script runs across every repo, and the fix. **This file only grows**: a trap found anywhere (a saved link, a scanner, an outside report, our own bug) gets a row the same day, and `scripts/trap-scan.sh` gets its check. Repos are public, so rows describe traps in general terms, never our own unfixed holes. Fix recipes for server code are in `security.md`; legal traps get the counsel view (her downside first).

Run, on the Mac only: `bash ~/.claude/skills/ship-ready/scripts/trap-scan.sh` (every repo in ~/GitHub, origin/main, read only). The script is not part of this shared library (it holds only .md files), so a cloud session or a repo copy of this skill cannot run it; there, run each row's Check by hand. Output is one line per hit; exit 1 when anything is found, 0 when clean, 3 when it read nothing.

| # | Trap | How it shows up | Check (scan) | Fix | Added |
|---|---|---|---|---|---|
| T1 | Source maps in production | Anyone reads the original code and comments in devtools | build config enables production source maps (`productionBrowserSourceMaps: true`, `sourcemap: true` in a build block) | Turn them off for production builds; upload to an error tracker privately if needed | 11 Dec 2026, saved link |
| T2 | Secrets in front-end code | A key in client code or a `NEXT_PUBLIC_`/`PUBLIC_`/`VITE_` variable that should be server-only | key patterns (`sk_live_`, `sk-ant-`, `AIza`, `re_` + long token, private key blocks) in tracked files; secret-looking names behind public prefixes | Move to server, rotate the key | 11 Dec 2026, saved link |
| T3 | .env committed | A tracked `.env` file | `git ls-files` shows `.env` or `.env.*` other than `.env.example` | Remove from git, rotate every value | 11 Dec 2026 |
| T4 | Paid endpoint with no limit | Strangers run up model/email/TTS bills | endpoint calls a paid API with no auth, rate limit or cap (see `security.md`) | Auth or Turnstile + per-IP limit + daily cap | carried from security.md |
| T5 | Admin by hidden URL | `/admin` with no login | route named admin with no auth check | Real login | carried from SKILL.md H |
| T6 | Holes a bug-bounty hunter finds first | The classes in real disclosed reports (access control, IDOR, SSRF, auth, injection) | Run the Claude-BugHunter skill pack (elementalsouls/Claude-BugHunter: 85 skills from 681 disclosed reports, 24 classes) against OUR OWN sites only, one site a week | Fix each finding; add its class here | 11 Dec 2026, saved link |
| L1 | AI talks to the public with no disclosure | A bot or agent replies as if human | outbound or chat code with model output and no disclosure line | One plain disclosure line on every autonomous reply | 11 Dec 2026, saved link |
| L2 | Recording or transcribing without consent | Voice or call features record silently | audio capture code with no consent step | Ask first; store the consent | 11 Dec 2026, saved link |
| L3 | Claims nobody can prove | "Guaranteed", results, numbers on a page with no source | pages with guarantee or result claims | Source each figure or cut it | 11 Dec 2026, saved link |
| L4 | Fake or mass-made accounts | Tools that create accounts at scale | never built; outreach rule forbids | — | 11 Dec 2026, saved link |
| L5 | Children's data | Apps that touch minors' names or writing | private-data-routing skill | Fail-closed routes | carried from rules |
