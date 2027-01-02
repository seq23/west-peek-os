# A chief's draft is read for privacy before it leaves, and two follow-ups (2 Jan 2027)

**Why.** A chief's draft goes to a public fork, and only a secret and LP name check stood in front of it. The review of
the five follow-ups also named two cases: a rebuild could pass on a commit left from an earlier round, and holding work
back could lose an ignored file that the older commit tracks.

**Built.**
- A chief's draft branch leaves through the one door a site build uses (`scripts/lib/push-checked.mjs`), with the same
  check (`privateProofFor`) over the files the turn holds: emailed files as staged and each Drive file's words. The title
  and body are read too. What the project's `main` already holds is not read again.
- The check uses the chief's reading of the partner's words, typed answers since the email included. No reading holds
  the draft. When the partner asked for privacy, a file the turn does not hold, or cannot read, holds it too.
- A changes rebuild counts as changed only with a commit made since the partner's new words arrived.
- Holding work back saves an ignored file that the older commit tracks.

**Not covered.** A document turned into something else (a screenshot, a re-saved or converted copy). Author names and
UTF-16 text.

**Proof.** `tests/chiefDraftPrivacy.test.ts`, the broker cases in `tests/chiefSignoff.test.ts` (real git, the real
door), one case each in `tests/askReading.test.ts`, `tests/agentActionLog.test.ts`, `tests/privacyFollowup.test.ts` and
`tests/webPropertyChange.test.ts`. UNPROVEN in production: no chief has drafted through it with a private document.

Docs: https://git-scm.com/docs/git-push, https://git-scm.com/docs/git-add, https://git-scm.com/docs/git-log
