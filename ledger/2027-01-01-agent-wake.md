# Agents wake on events, on a free minute check, and after four quiet hours

Built: the numbers in `src/shared/work/agentWake.ts`; the minute check and the look in
`src/worker/services/agentWake.ts`; the two-minute handoff and the repeat of a start GitHub never ran in
`services/runnerKick.ts` and `shared/work/localJobs.ts`; the "is not being woken" chief health condition;
migration 0400 (`agent_wake_setting`: the two switches and the check's last good pass, and four read indexes).
A chief whose reminders are off gets no look (Walker today; his daily check still runs).
Bounds: three repeat starts, 30 sweep runs an hour, no wake for the sweep's own failure; 24 rows read on an idle
tick with 5,000 closed rows per table, about 35,000 a day, $0 inside D1's included reads and writes. How it behaves:
`docs/OPERATIONS.md`, "When an agent is woken".

While West Peek's Claude is out (added the same day): GitHub takes no chief session, routine ones wait for the seat and
say until when, a partner's ask, alert or deadline goes to the Mac (Codex, then Antigravity); importance is read from
who asked and what the card holds, never its words. `docs/OPERATIONS.md`, "While West Peek's Claude is out".

PROVEN: `tests/agentWake.test.ts` (local test database and a stand-in `fetch`).
UNPROVEN until landed: a real GitHub start inside four minutes with the Mac away, and a real look on the claimer.
Not built: Cloudflare as a third place to run; the paused daily wake jobs are unchanged; no new switch in the UI.

## After the first review (1 Jan 2027)
- A session a partner replied to, corrected or approved a step of is their ask, however the card was born (`partner_session.partner_words`), so the Mac takes it while Claude is out.
- The rescue of a partner's blocked ask, a high card or one with a deadline is filed HIGH. Rescues of routine work still wait.
- A send gate that cannot be read files Wren's turn HIGH.
- A session that says West Peek's own Claude seat answered clears the spent mark, so usage back early is noticed.
