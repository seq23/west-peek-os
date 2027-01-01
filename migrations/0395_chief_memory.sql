-- 0395 · A CHIEF'S NEXT TURN IS TOLD WHAT THE EARLIER ONES WERE DOING (1 Jan 2027). PROVISIONAL NUMBER: renumber
-- to the next free one when this branch is landed (main ends at 0375; the work queue branch holds 0390).
--
-- Only the off switch. There is no memory table: what a turn was doing is already written as it happens (the run row,
-- agent_action_log, the session's saved asks) and is read back by services/chiefMemory.ts.
--
-- Additive: one new column, off. Nothing is rewritten.
ALTER TABLE owner_operating_control ADD COLUMN chief_memory INTEGER NOT NULL DEFAULT 0 CHECK (chief_memory IN (0, 1));

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0395_chief_memory');
