-- 0390 (provisional number: renumber when this branch joins the line): the work queue's fields, additive only.
--
-- Every card gets a boss and a deadline beside its owner. `due_at` is left alone: it already means "not owed
-- before then". No old row is filled: an old card reads "not known", never "on time". The switch starts OFF.
ALTER TABLE work_card ADD COLUMN boss_id TEXT;
ALTER TABLE work_card ADD COLUMN deadline_at TEXT;
ALTER TABLE work_card ADD COLUMN deadline_basis TEXT;
ALTER TABLE work_card ADD COLUMN reach_her_at TEXT;
ALTER TABLE work_card ADD COLUMN proven_at TEXT;
ALTER TABLE owner_operating_control ADD COLUMN queue_enabled INTEGER NOT NULL DEFAULT 0;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0390_work_queue_fields');
