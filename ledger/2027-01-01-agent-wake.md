# Agents wake on events, on a free minute check, and after four quiet hours

Built: the numbers in `src/shared/work/agentWake.ts`; the minute check and the look in
`src/worker/services/agentWake.ts`; the two-minute handoff and the repeat of a start GitHub never ran in
`services/runnerKick.ts` and `shared/work/localJobs.ts`; the "is not being woken" chief health condition;
migration 0400 (`agent_wake_setting`: the two switches and the check's last good pass). How it behaves:
`docs/OPERATIONS.md`, "When an agent is woken".

PROVEN: `tests/agentWake.test.ts` (local test database and a stand-in `fetch`).
UNPROVEN until landed: a real GitHub start inside four minutes with the Mac away, and a real look on the claimer.
Not built: Cloudflare as a third place to run; the paused daily wake jobs are unchanged; no new switch in the UI.
