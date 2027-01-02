# 1 Jan 2027: a yes in the Drafts Queue names the version it was given to

## Built
- Approve in the Learning Club Drafts Queue sends the draft's `version` with the words on screen
  (`pages/LearningClubPanel.tsx`, `services/tlcOutreach.ts`).
- A version that is no longer the draft's is refused with the "words changed" message and nothing is sent
  (`services/tlcBrandReply.ts`). Before this, sample pages written again under the same cover words were approved
  without being seen.
- A screen loaded before this change sends no version, or neither the words nor a version: its Approve gets the same
  message, and a reload fixes it.

## Proven
- `tests/tlcHeldWords.test.ts`: through the route, an old version and no version are refused and the current one is not;
  with the version check removed the test fails.

## Unproven
- Not yet seen on the live site.
