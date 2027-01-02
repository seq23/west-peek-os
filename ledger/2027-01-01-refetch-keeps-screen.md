# A refetch keeps the screen up (1 Jan 2027)

Coming back to the tab, or saving anything, refetches every read on the page. Some screens showed their loading line on
any refetch, which took down what was on them until the read came back. A refetch that failed took them down for good.

**Fixed:** the loading line belongs to the first read. A read that asks to (`useApi` `keepOnFailure`) also holds its
last good answer when a refetch gets none (no connection, a server fault, too many requests, an unreadable body), and
the screen says one line: "Could not refresh. Showing what was read at <time>." A refusal or a miss (401, 403, 404) is an
answer and still takes the data down. It is on for the three Learning Club surfaces, the deck, the partners list, the
secondaries lists, the panel beside a Google Meet, the app's own sign-in read, the fund strategy page with its bands,
the meetings page with an open meeting record (its built rows too), the room sponsors page, the scenario open on the
plan (which no longer says "No options" when it could not be read), the card saying who is on a page and the count of
notices waiting. The fund strategy, meetings and room
sponsors pages also keep their header figures during a refetch, and a failed first read now says so instead of claiming
an empty record. On an open meeting record the brief, the close-out and the taken-off list say they could not be read
instead of saying there is none.

**One line per screen:** every read that is showing an old answer reports itself (`useStaleAt` in `api.ts`), and
`components/StaleLine.tsx` draws the oldest of those times once: in the app's sticky header, in the room window and in
the panel beside a Google Meet.

**Proof:** `tests/refetchKeepsScreen.test.ts`. Each fix undone on its own turns a case red. UNPROVEN against production.

**Known limit:** screens not named above still show their "could not be read" line when a refetch fails. The partners
list component is not mounted anywhere in the app today.

**After the review:** a room window or Meet panel opened directly also reads again when the tab comes back (`App`
wires it). A redirected API call is taken as a sign-in that has run out: the screen stays and says to copy anything
typed, then reload to sign in again, in a live region that is on the page before it says anything. On the Learning
Club's locked plan, a box nobody typed in takes the newer value, a typed one keeps the words and says the other partner
changed it, and the server refuses a lock sent from an older version (409 `EVENT_CHANGED`, nothing saved).
