# A refetch keeps the screen up (1 Jan 2027)

Coming back to the tab, or saving anything, refetches every read on the page. Some screens showed their loading line on
any refetch, which took down what was on them until the read came back.

**Fixed:** the loading line now belongs to the first read on the three Learning Club surfaces (the page, the ideas, the
research library), the deck, the partners list, the secondaries lists and the panel beside a Google Meet. What it cost
before: a half-typed reply note or idea note was lost, a box being typed in lost its focus, and the meeting room beside
a call was taken down and drawn again.

**Proof:** `tests/refetchKeepsScreen.test.ts` mounts each screen, holds the refetch open and checks the same node is
still on screen. Each fix undone on its own turns a case red. UNPROVEN in a real browser against production.

**Known limit:** a refetch that fails still replaces a screen with its "could not be read" line. That is how every read
in the app behaves today and is not changed here.
