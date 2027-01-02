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

-- A partner's reply or Approve landed on this session, so its next run is their ask however the card was born.
ALTER TABLE partner_session ADD COLUMN partner_words INTEGER NOT NULL DEFAULT 0;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0400_agent_wake_switches');

-- THE MINUTE CHECK READS OPEN ROWS, NOT HISTORY (1 Jan 2027). Measured with 5,000 closed rows a table: 45,000 rows read
-- a tick without these. Partial indexes, so a finished row costs the check nothing.
CREATE INDEX IF NOT EXISTS idx_wake_card_claimable ON work_card (created_at) WHERE state IN ('OPEN', 'IN_PROGRESS');
CREATE INDEX IF NOT EXISTS idx_wake_card_owner_open ON work_card (owner_id, created_at) WHERE state NOT IN ('DONE', 'CANCELLED');
CREATE INDEX IF NOT EXISTS idx_wake_run_chief ON subscription_seat_run (ai_employee_id, status, reported_at);
CREATE INDEX IF NOT EXISTS idx_wake_look ON event_record (object_id, json_extract(payload_json, '$.at')) WHERE event_type = 'agent.look';
