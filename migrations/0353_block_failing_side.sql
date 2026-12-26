-- Which part failed when a card stopped, so a deploy only tries it again when that part changed (25 Dec 2026).
-- failing_side: mac | worker | lane | partner, or NULL when nothing says. failing_step: the step or lane it failed at.
-- failing_code: the deployed code of that side at block time. Old rows stay NULL and keep the old behaviour.
ALTER TABLE work_card ADD COLUMN failing_side TEXT;
ALTER TABLE work_card ADD COLUMN failing_step TEXT;
ALTER TABLE work_card ADD COLUMN failing_code TEXT;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0353_block_failing_side');
