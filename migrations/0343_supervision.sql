-- 0343: what each job run owed and did, and the chiefs' daily supervision list (23 Dec 2026).
--
-- `job_run.work_json` is NULL for a run that said nothing, which the rule reads as unproven, never as done.
-- The list holds job names, employee names and counts only: never a card title, a run's error text or LP data.
-- Additive: no existing row changes.
ALTER TABLE job_run ADD COLUMN work_json TEXT;

CREATE TABLE IF NOT EXISTS supervision_line (
  id             TEXT PRIMARY KEY,
  firm_scope     TEXT NOT NULL,
  cause          TEXT NOT NULL,
  units_json     TEXT NOT NULL,
  owner          TEXT NOT NULL CHECK (owner IN ('aie_wren','aie_walker')),
  text           TEXT NOT NULL,
  first_seen_at  TEXT NOT NULL,
  last_seen_at   TEXT NOT NULL,
  routed_at      TEXT,
  routed_card_id TEXT,
  escalated_at   TEXT,
  waiting        INTEGER NOT NULL DEFAULT 0,
  closed_at      TEXT,
  closed_reason  TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_supervision_line_open ON supervision_line (firm_scope, cause) WHERE closed_at IS NULL;

-- One row per Central day the list was really written for Wren. The health check reads it from outside her run.
CREATE TABLE IF NOT EXISTS supervision_day (
  firm_scope  TEXT NOT NULL,
  day         TEXT NOT NULL,
  written_at  TEXT NOT NULL,
  card_id     TEXT,
  PRIMARY KEY (firm_scope, day)
);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0343_supervision');
