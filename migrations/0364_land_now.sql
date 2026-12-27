-- 26 Dec 2026: "land it now" is a tracked job. One row per reply that asked, so the same reply twice is one job.
-- source_card_id + part_key say which one part of a larger pull request was asked for. Additive only.
CREATE TABLE IF NOT EXISTS work_card_land_now (
  message_key    TEXT PRIMARY KEY,
  work_card_id   TEXT,
  source_card_id TEXT,
  part_key       TEXT,
  asked_by       TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS work_card_land_now_card ON work_card_land_now (work_card_id);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0364_land_now');
