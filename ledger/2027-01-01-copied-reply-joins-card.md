# A partner's copied reply joins its card as a note, and only a note (2027-01-01)

Review repair of the copied-reply door (`joinCopiedReply`, #967): a partner writes to someone else with os@ copied.

- The note and the steer keep the reply through the one stated cap (`keptWords`), not a silent 3,800-character slice.
- Voice notes are transcribed as the ordinary reply door does; one that cannot be heard, and a file that cannot be kept, is named on the card.
- One email files one note, keyed by its Message-ID; a second identical "stop" in a second email is still heard.
- A waiting card says the words are there and that they did not answer it.
- The words are marked as copied on the inbound row and the steer. The next tick's first read tells the reader who they were written to, and no land-now, parts for other jobs, hand-off, deadline or partner-ask decision is taken from them. A hire or productions search does not steer on them.
- The writer is told by email that the words did not count as an approval or an answer.
- At a preview or landing, a copied "approved", "publish" or "forced" lands nothing.
- The "filed as a note" notice is marked by its token, so forwarding or replying to it with os@ copied lands nothing; a reply straight to os@ still answers.

PROVEN in tests only (`tests/copiedReplyJoinsCard.test.ts`, `tests/webPropertyChangeReplies.test.ts`). UNPROVEN on a real email.
Unchanged: the person a preview was sent to, replying-all to the other partner with os@ copied, still answers through the ordinary reply door.
