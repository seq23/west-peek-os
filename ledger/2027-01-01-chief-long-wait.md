# A chief waits once for its helper, not every 30 seconds (1 Jan 2027)

59 of 95 failed Wren and Walker runs since 18 Dec hit the 40-turn limit, 11 of Wren's 63 runs on 1 Jan. Live `agent_action_log` for those 1 Jan runs: about 519 of 620 tool uses were `worker_result`, asked every 30 seconds, each one a turn. The tool-call limit was also 40, so the "calls remaining" warning could never come before the turn limit.

Built: one wait is now up to 270 seconds (30 on the agy seat, whose tool limit is not published) and ends the moment the helper is done; turns are 40 tool calls + 20. Token and two-hour limits unchanged.

Also, from #991's review: an Approve tapped while a session runs marks the next one as the partner's, and the mark is cleared once a session has worked his words, not before.

PROVEN by tests/chiefSendTimeout.test.ts, tests/agentWake.test.ts and tests/ownCheckOneCard.test.ts. UNPROVEN until live: turn-limit stops on the day after it deploys (`subscription_seat_run.output_text LIKE '%reached its turn limit%'`).
