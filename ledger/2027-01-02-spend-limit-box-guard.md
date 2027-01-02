# The spend limit box does not save over the other partner's change

**Why.** The Cockpit's limit box was filled once, when it first appeared. A partner who left it on screen while the
other changed the limit would save the old figure back, and neither was told. The same box sent an empty entry as
zero dollars, and a zero limit stops the firm's work.

**What is built.**

- The box shows the saved limit until this partner types (`useRecordBox`). Typed words stay, with a line under the box
  when the other partner changes the limit meanwhile (`ChangedNote`, now one component shared with the Learning Club).
- A save carries the limit version the screen showed (`seen_version_no`, 0 for none). The server compares it in the
  same statement that writes the new version and answers 409 `limit_changed`, naming the limit now in force, when the
  two differ. Nothing is written and no event is recorded. A caller that sends no version is not compared.
- An empty box saves nothing and says so.
- The card says who set the limit by name; it showed the person's record id.

No migration: `firm_spend_budget` is already versioned (migration 0121).

**Proof.** `tests/aiSpend.test.ts` (server) and `tests/refetchKeepsScreen.test.ts` (box). UNPROVEN: the live Cockpit
until it is deployed.
