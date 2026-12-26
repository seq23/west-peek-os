-- One outside person gets the same words about the same card ONCE, whichever chief or send path carries them.
-- chief_correspondence and chief_reply each stop their own double; neither saw the other's.
-- key = sha256(card, recipient, the chief's own words). Partners are never keyed. row_id lets a send that
-- certainly did not leave give its key back; a sent or unconfirmed one keeps it.
CREATE TABLE IF NOT EXISTS outside_email_once (
  key TEXT PRIMARY KEY,
  chief_id TEXT NOT NULL,
  work_card_id TEXT NOT NULL,
  row_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS outside_email_once_row ON outside_email_once (row_id);

-- The hash of the chief's own words, before any footer or AI line is added, so a footer change never makes old words new.
ALTER TABLE chief_correspondence ADD COLUMN words_key TEXT;
ALTER TABLE chief_reply ADD COLUMN words_key TEXT;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0360_outside_email_once');
