-- The wake switches and the minute check's stamp (agent wake, 1 Jan 2027).
-- chief_setting (0340) allows only its four keys by a CHECK, so these live in their own small table rather than a
-- rebuild. Additive: nothing is changed or removed.
--   fast_pickup_off  '1' = this chief's urgent work waits like routine work
--   looks_off        '1' = no four-hour looks for this chief
--   check_ok_at      when the one-minute check last read everything (chief_id '*')
CREATE TABLE IF NOT EXISTS agent_wake_setting (
  chief_id   TEXT NOT NULL,
  key        TEXT NOT NULL CHECK (key IN ('fast_pickup_off', 'looks_off', 'check_ok_at')),
  value      TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (chief_id, key)
);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0400_agent_wake_switches');
