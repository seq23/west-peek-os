# Security and legal trap ledger (grows only)

The traps that sink vibe-coded apps, each with how it shows up, the check a script runs across every repo, and the fix. **This file only grows**: a trap found anywhere (a saved link, a scanner, an outside report, our own bug) gets a row the same day, and the scanner gets its check. Repos are public, so rows describe traps in general terms, never our own unfixed holes. Fix recipes for server code are in `security.md`; legal traps get the counsel view (her downside first).

## The scanners (all read only, all in the seq-bin repo under `security-scan/`)

| Script | What it reads | Run |
|---|---|---|
| `trap-scan.sh` | every repo checkout under a root (default ~/GitHub, origin/main): T1 to T5 and the key-in-history check T2b | `bash security-scan/trap-scan.sh` |
| `github-alerts.sh` | for every repo of the owner: secret scanning, critical and high Dependabot, code scanning; a feature that is OFF is itself a finding | `bash security-scan/github-alerts.sh --owner seq23` |
| `site-probe.sh` | passive GETs on our own live sites (`sites.json`): exposed files, admin walls, headers, wildcard CORS, live-key shapes in bundles | `bash security-scan/site-probe.sh` (the site of the ISO week) or `--all` |
| `.github/workflows/security-scan.yml` | the three above, weekly (Sunday, 03:00 Central) and on demand; summary plus artifact, no email; counts only (this repo is public) | Actions tab, "security-scan" |

How they behave (rule-zero-shapes): a scan that reads nothing exits 3 and never passes. With only the built-in Actions token (no `SECURITY_SCAN_TOKEN`) `github-alerts.sh` cannot read other repos' alerts, so it prints `alerts: NOT READ (no token)` and exits 4: the weekly job is not red for it, the other scans still gate, and it is never reported as a pass. Repos read below a floor exit 3 `BELOW_FLOOR`. A real finding exits 1. A hit is cleared only by a row in `security-scan/allowlist.tsv` (repo, path, reason), never by a quieter regex; an allowlist row that matches nothing is printed so it cannot rot. Output never holds a secret value. The default output of every script is counts per kind only (no repo, path, line or host), because this repo is public and Actions logs, summaries and artifacts are readable by anyone. Per-finding lines (repo, file, line, key kind) print only with `--detail`, which is refused with `NAMED STOP [DETAIL_REFUSED_IN_CI]` (exit 3) when `CI=true` or `GITHUB_ACTIONS=true`: read the detail by running the script on the Mac. The scripts never enable a GitHub feature (that is her yes). Third-party scanners are never downloaded. A client's or friend's site is never in `sites.json`.

The Mac copy at `~/.claude/skills/ship-ready/scripts/trap-scan.sh` is the older T1 to T3 script; use the repo's one instead.

## The ledger

| # | Trap | How it shows up | Check (scan) | Fix | Added |
|---|---|---|---|---|---|
| T1 | Source maps in production | Anyone reads the original code and comments in devtools | build config enables production source maps (`productionBrowserSourceMaps: true`, `sourcemap: true` in a build block) | Turn them off for production builds; upload to an error tracker privately if needed | 11 Dec 2026, saved link |
| T2 | Secrets in front-end code | A key in client code or a `NEXT_PUBLIC_`/`PUBLIC_`/`VITE_` variable that should be server-only | key patterns (`sk_live_`, `sk-ant-`, `AIza`, `re_` + long token, private key blocks) in tracked files; secret-looking names behind public prefixes | Move to server, rotate the key | 11 Dec 2026, saved link |
| T2b | A key that was committed once and deleted | The file is clean today, but the key sits in history and anyone can read it | the same key shapes added in the last commits of any branch (`git log -G`), one line per commit | Rotate the key (deleting the commit does not undo it) | 23 Dec 2026 |
| T3 | .env committed | A tracked `.env` file | `git ls-files` shows `.env` or `.env.*` other than `.env.example` | Remove from git, rotate every value | 11 Dec 2026 |
| T4 | Paid endpoint with no limit | Strangers run up model, email or TTS bills | a request handler that calls a paid API and shows no auth, rate limit, Turnstile or cap (see `security.md`) | Auth or Turnstile + per-IP limit + daily cap | carried from security.md; check built 23 Dec 2026 |
| T5 | Admin by hidden URL | `/admin` with no login | an admin route file whose handler shows no auth check (middleware auth is cleared with an allowlist row naming the middleware) | Real login | carried from SKILL.md H; check built 23 Dec 2026 |
| T6 | Holes a bug-bounty hunter finds first | The classes in real disclosed reports (access control, IDOR, SSRF, auth, injection) | `site-probe.sh` covers the passive classes on our own sites, one a week; the active classes are a manual review | Fix each finding; add its class here | 11 Dec 2026, saved link; own probe 23 Dec 2026 |
| T7 | Open admin or exposed file on a live site | A stranger gets `/.env`, `/.git/config`, a backup, or an admin page with no wall | `site-probe.sh` asks for the usual paths and expects 401, 403, 404 or a redirect to login (a single-page app that answers 200 with its own shell is not a hit) | Remove the file; put the wall on the route | 23 Dec 2026 |
| T8 | Wildcard CORS on a data route | Any web page can read an API reply | `site-probe.sh` reads `Access-Control-Allow-Origin: *` on API-looking paths | Name the origins | 23 Dec 2026 |
| T9 | Security features switched off on the host | A key is pushed and nobody is told; a vulnerable package sits unpatched | `github-alerts.sh` counts each repo with secret scanning, push protection, Dependabot or code scanning OFF (the repo names print only with `--detail`, on the Mac) | Turn it on (her yes), then clear the alerts | 23 Dec 2026 |
| L1 | AI talks to the public with no disclosure | A bot or agent replies as if human | outbound or chat code with model output and no disclosure line | One plain disclosure line on every autonomous reply | 11 Dec 2026, saved link |
| L2 | Recording or transcribing without consent | Voice or call features record silently | audio capture code with no consent step | Ask first; store the consent | 11 Dec 2026, saved link |
| L3 | Claims nobody can prove | "Guaranteed", results, numbers on a page with no source | pages with guarantee or result claims | Source each figure or cut it | 11 Dec 2026, saved link |
| L4 | Fake or mass-made accounts | Tools that create accounts at scale | never built; outreach rule forbids | — | 11 Dec 2026, saved link |
| L5 | Children's data | Apps that touch minors' names or writing | private-data-routing skill | Fail-closed routes | carried from rules |

L1 to L5 are read by a person or a model in review, not by a script: a word list cannot tell a disclosure from a claim. They stay in the ledger so a review has to answer each one.
