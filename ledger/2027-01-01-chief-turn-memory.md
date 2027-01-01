# Chief turn memory: what the earlier turns were doing (1 Jan 2027)

Held on branch `hold/step6-memory`. Off by default. Not reviewed, not landed.

## Built

- `migrations/0395_chief_memory.sql` (provisional number): the switch `owner_operating_control.chief_memory`, default 0.
- `src/worker/services/chiefMemory.ts`: a note of at most 8,000 characters per turn and one record per open item,
  read at claim time from the run rows, `agent_action_log` and `partner_session.report_json`. Nothing new is stored.
- The claim route attaches the note as `job.handoff`; `scripts/duties/partner-session.mjs` puts it at the top of the
  prompt as records, and tells the next seat of the same turn what the dead seat had called.
- `tests/chiefMemory.test.ts`.

## Proven locally

A turn killed mid-item is named by the next claim (same card, and another card); the switch is off by default; an
unreadable store says NOT READ; the note is clipped; items expire after 14 days.

## Unproven

- Nothing has run on production or on a real Wren or Walker turn. The switch has never been on there.
- The work queue does not read `readMatters` yet, and there is no morning pass.
- The Worker's own free-lane draft gets no note.
- No company-brain write; `full-agents.json` still lists `memory` as missing.
