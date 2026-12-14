-- WREN WAKES UP EVERY MORNING (13 Dec 2026). Her daily session shipped PAUSED in 0315 until she could read the team's
-- results and the owner said so. read_team is live and now carries the results, and the owner asked for it: "parker and
-- wynn should have a boss ... that should be a full agent that can fix anything wrong and tell me what to do".
-- Walker's stays PAUSED: no Google account of Scooter's is connected, so his would be a note about nothing.
UPDATE scheduled_job SET status = 'ACTIVE', pause_reason = NULL, next_run_at = '2026-12-14T16:00:00.000Z'
 WHERE job_key = 'wren_daily_wake' AND status = 'PAUSED';

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0330_wren_daily_boss');
