# 1 Jan 2027: five follow-ups to the hold and the Learning Club API bar

## Built
- A job cut off by usage on its last run is held and resumes; it is no longer blocked as waiting on an engineer
  (`services/partnerSession.ts`).
- One hold gives back one run, not two.
- A partner's own note is their mail for the API bar: the samples rewrite, the reply rewrite, the brand search the note
  asks for, and the old digest redraft (`services/tlcSamples.ts`, `tlcBrandReply.ts`, `learningClub.ts`,
  `tlcDraftNotice.ts`).
- Samples words stored as the plain fallback because no model could answer are written again on a later drip pass. Only a
  page with no PDF, no change of hers and no reply sent, noted or approved. A draft waiting for her is shown to her again.
  An answer that breaks the words' rules or the page's rules leaves the plain words standing, is not asked again and
  is not recorded as a rewrite.
- The docs say the bar closes paid OpenRouter search too, and what stays open.

## Not built
- The old digest redraft (`applyTlcDraftReply`) has no caller in production, so nothing retries it. Her note on a draft
  goes through `redraftFor`.
- Fallback words stored before this change carry no mark: such a row counts as plain only when its page reads exactly as the plain fallback for that brand and topic.
- The PR job that walks the chief's messages on a phone has 20 minutes, not 12: a normal run takes about 10.
- Steps `hold-snapshot` and `hold-live` stay open on the task sheet.

## Proof
- `tests/chiefRunsFinish.test.ts` and `tests/tlcNoPaidApi.test.ts`. Five new cases were red on the unfixed code. Three
  do not run red on main: the sponsor terms read already held, and the two unusable-answer cases test the new rewrite.
  Vendors are fakes: no live model was called and nothing was sent. Live holding is UNPROVEN until a real job
  runs out of usage.
