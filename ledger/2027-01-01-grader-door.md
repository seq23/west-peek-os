# The outside grader's door: Wren and Walker tested each morning

Built: `GraderDoor`, a named entrypoint reached only over a service binding. Boss OS's grader asks it for a marked
TEST of three powers (open an attached file in a stored email, file a card to a worker, send a mail to its own
address), reads back pass or fail evidence, whether the chief is taking turns, and run counts. No model turn is
spent, so what each TEST proves is narrower than the power (docs/OPERATIONS.md, The outside grader's door): no mail
is received, and the card and the send are not made by the chief's own tools. A failed session is stored `REPORTED`,
so this door, its counts and the hourly health check now read the report inside (`turnOutcome`); a spent plan is
neither working nor failing. A partner's stop means nothing is sent. A failed power is named and retried the same
morning, at most 3 rings a chief a day; one still
failing 30 minutes later is a health card on that chief (`grader`). The lane check now clears one address outside the firm for this alone (`GRADER_RING_TO`, no attachment).
The employee-sender scan still refuses the other business's domain everywhere else: it lets through exactly that one
recipient line, with two self-test fixtures for the ways it could be misused.

PROVEN: `tests/graderDoor.test.ts` (local test database, stand-in mail provider).
UNPROVEN: the live binding, which needs this deployed and Boss OS's grader deployed with its binding; the ring
arriving at the grader; the Cloudflare email path.
