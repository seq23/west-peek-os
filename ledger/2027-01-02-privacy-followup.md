# The privacy check: five follow-ups from its review (2 Jan 2027)

**Why.** The review of the push-time privacy check passed it and named five cases where the wording or the retry was
wrong, or where text reached a public pull request unread.

**Built.**
- A model's line for a pull request is read by the same check before it is written: the four lines the landing
  writes, and the fresh review's notes. An answer that is not "clear" holds the line. The model's own processes are
  also denied the `gh` commands that write to GitHub.
- A private document that could not be fetched from Drive is "could not check", which retries, and not a privacy stop.
- A stop that comes after the branch is up says it is up. A stop on a later round says only that round stayed.
- A retry measures "no commit" against what GitHub already had, so held work that is then pushed is not called failed.
- Held work with an uncommitted edit to the same file is moved with that edit saved. If the branch still cannot be
  moved, the card says so, it is tried again before the next build, and the chief of staff is told once.
- A push sends no tags.

**Not covered.** A document turned into something else (a screenshot, a re-saved or converted copy). Author names and
UTF-16 text. A chief's drafts to a public fork. Branches pushed before the check ran first.

**Proof.** `tests/privacyFollowup.test.ts`, one case in `tests/webPropertyChange.test.ts`,
`tests/porterPrLandLines.test.ts`. UNPROVEN in production: no live job with a private document has run through it.

Docs: https://git-scm.com/docs/git-push, https://git-scm.com/docs/git-reset, https://git-scm.com/docs/git-stash,
https://cli.github.com/manual/
