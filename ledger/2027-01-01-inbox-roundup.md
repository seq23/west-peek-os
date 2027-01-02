# Wren's one daily round-up of the firm inbox, for Scooter (1 Jan 2027)

Asked for: "the offers need to be like one round up per day or less"; "wren needs to let scooter take the lead on that inbox ---only take direction and offer proactively to do things to scooter".

Built: `inboxRoundup.ts` (shared rules and wording; the service), three tables (0401), `waitingOnInfo` / `infoStillWaiting` / `infoWords` (firmMailbox), `fileRoundupReply` (chiefCorrespondence), one branch in `steerFromReply`, one tick. A chief's own answer to an info@ email no longer goes with auto-send; it waits for Scooter. How it runs: docs/OPERATIONS.md.

PROVEN by tests/inboxRoundup.test.ts and tests/inboxRoundupService.test.ts, whole days against stand-ins for Google, the mail service and the models.
UNPROVEN until live: the first real round-up, his reply, and the message in info@ Sent.
