# The privacy check runs before a job's branch leaves the machine (2 Jan 2027)

**Why.** The site repos are public, and the privacy check ran after the branch was pushed, so a stop came after the
private file was already public on that branch.

**Built.**
- `scripts/lib/push-checked.mjs`: the one push door. It reads every commit the remote does not hold, one at a time,
  with each message, new file and the pull request's title and text, then pushes exactly the commit that was read.
  A stop or a check that could not run pushes nothing. Held work is kept under `refs/held/`, off the branch.
- The runner's three paths go through it: a build's finish, a staged or reopened pull request, and the review and
  repair turns.
- The model's own processes commit and cannot push: a git config that turns GitHub push addresses into a dead path,
  plus denied tools. This is a fence, not a sandbox.
- A privacy stop blocks the card on the first try and says which file and what the partner can do.
- The later check stays as the second net.

**Not covered.** A document turned into something else (a screenshot, a re-saved or converted copy). The chief of
staff's draft push into this repo (`scripts/chiefs/github.mjs`): it sends a patch a chief wrote and has no list of
private documents to compare it with, so it is not read. The first push of a brand new site repo, which holds only the
script's own README.

**Proof.** `tests/privacyBeforePush.test.ts` (a real bare remote and the real check), one case in
`tests/webPropertyChange.test.ts`, one in `tests/repoWorkCodexFallback.test.ts`,
`validate:codex-lane` and `validate:duty-executor`. UNPROVEN in production: no live job with a private document has
run through the new door.

Docs: https://git-scm.com/docs/git-log, https://git-scm.com/docs/git-rev-list, https://git-scm.com/docs/git-config
