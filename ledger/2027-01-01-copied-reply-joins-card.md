# A partner's copied reply joins its card as a note, and only a note (2027-01-01)

A partner writes to someone else with this system only copied. The email is filed on its job as a note, and never as an answer.

## The rule: an allowlist (rebuilt 2027-01-01, #967)
A copied email lands something for one reason only: its sender is recorded as the person that job's preview was sent to
(a sent PREVIEW row in `work_card_notice`, written when the preview goes out). Not a notice, not thread ownership, not a
quoted or forwarded token. Every other copy is filed and stops at one gate in `inboundEmail.ts`, before any reply,
approval or new-job door. With no job to file it on, it goes to the desk and the sender hears nothing.

Patch or rebuild: rebuild of the who-may-act rule. Three patches each named one more way a copied approval got through
(token, SES id, the notice); a list of refusals cannot be finished, a single stored permission can.

## Behaviour that changes
- An email that only copies os@ (a new ask, a brand or packet reply, even with a chief also copied) opens no job and decides nothing.
- A new ask that only copies a chief, os@ nowhere on it, still goes to that chief; it reaches no reply or approval reader.
- Mail addressed to the system is unchanged: os@joinwestpeek.com, os@westpeek.ventures, a chief or any employee address.
  The preview's recipient replying to all still approves.

## The note itself
- The note keeps the reply through the one stated cap (`keptWords`); voice notes are transcribed, and anything that cannot be heard or kept is named.
- One email files one note, keyed by its Message-ID. A waiting card says the words are there and did not answer it.
- The words are marked copied on the inbound row and the steer; the first read takes no decision from them.
- The writer is told by email that the words did not count as an approval or an answer.

PROVEN in tests only (`tests/copiedReplyJoinsCard.test.ts`, `tests/webPropertyChangeReplies.test.ts`). UNPROVEN on a real email.
