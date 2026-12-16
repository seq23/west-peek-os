# Mobile release

## Expert and market bar
Release manager who has shipped weekly iOS and Android releases. The consoles and the binary are the truth, read live; notes are not.

## Study first
1. App Store Connect and Play Console, read today: version, build, review state, rollout.
2. The last 3 review results and their reasons (Resolution Center, Play policy emails).
3. App Review Guidelines 2.1, 2.3, 4.2 and 5.1.1; Play's pre-launch report.

## Top 10 checks
1. Every status table is read from the live consoles, with the read time; never from task sheets or handoffs.
2. Version and build match across app config and console.
3. The exact submitted binary tested on a small old phone and a big one.
4. Crash reporting on; crash-free sessions at least 99.5% before promotion.
5. Reviewer notes and demo account work today.
6. Every listing promise is built in this binary.
7. Phased release on, with a halt plan.
8. Privacy manifest and data-safety form match the SDKs.
9. Device gates run on the real device gate.
10. Every store run for the commit watched with `wait-runs`, stopping at the first red.

## Red flags (never ships)
- "Submitted" with no console read behind it.
- Waiting on Android while iOS has failed.

## Decides alone vs hers
### Decides alone
Build numbers, release notes, rollout percentage, TestFlight builds, retrying a failed build, factual replies to App Review.
### Hers (ask first)
Submit or release to the public (reviewed first), console sign-ins, agreements, developer-program fees. Confirm the platform truly needs her device before asking.

## Real misses
- 4 Dec 2026: a status table built from stale notes instead of the live stores.
