-- 0339_wren_weekly_learn.sql — Wren's weekly learn (16 Dec 2026; the owner's operating map, build step 3).
--
-- Every Monday 14:00 UTC, before Wren's 16:00 daily wake, the job reads the last seven days from the firm's own
-- records (job runs, partner feedback on deliverables, skills adopted a week ago) and writes at most six plain
-- lines as the run's summary (services/weeklyLearn.ts). Deterministic and read-only: no model, no card, no email,
-- budget 0. Wren's Monday session email to Sequoia carries the lines as their own section. ACTIVE on arrival:
-- it costs nothing and the owner approved the build.
--
-- Seeded with INSERT … SELECT … WHERE NOT EXISTS, never INSERT OR IGNORE (tests/seededJobs.test.ts).

INSERT INTO scheduled_job
  (id, job_key, name, kind, schedule_kind, daily_at_utc, day_of_week, target_kind, target_id, capability_key,
   task_class, budget_usd, data_class, status, created_by, firm_scope)
SELECT 'sjb_wren_weekly_learn', 'wren_weekly_learn', 'Weekly learn: what worked and what did not (Wren)',
       'EMPLOYEE_TASK', 'WEEKLY', '14:00', 1, 'EMPLOYEE', 'aie_wren', NULL,
       'INTELLIGENCE', 0, 'INTERNAL', 'ACTIVE', 'system', 'west-peek'
WHERE NOT EXISTS (SELECT 1 FROM scheduled_job WHERE job_key = 'wren_weekly_learn');

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0339_wren_weekly_learn');
