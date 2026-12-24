-- Walker checks Scooter's work and West Peek Productions every day again (owner, 24 Dec 2026: "Walker: replace
-- 'monthly catch-all' with a daily check ... Turn the daily session back on, but keep Scooter's stop on reminders").
-- 0340 paused this job when Scooter stopped his reminders, with no reason on the row. The reminders stay off
-- (chief_setting is not touched); Walker's findings go to Wren, and no daily note is emailed to Scooter.
UPDATE scheduled_job SET status = 'ACTIVE', pause_reason = NULL, next_run_at = NULL
 WHERE job_key = 'walker_daily_wake';

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0346_walker_daily_check_on');
