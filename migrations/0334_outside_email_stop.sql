-- 0334_outside_email_stop.sql — an outside person who answers "stop" is never written to again (14 Dec 2026). The first
-- email the firm's employees send a new person now says how to stop and carries the mailing address; this list is what
-- makes that true: it is written when the stop arrives and read before an email is drafted and again before it goes.
CREATE TABLE IF NOT EXISTS outside_email_stop (
  address TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  asked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT OR IGNORE INTO schema_version (migration) VALUES ('0334_outside_email_stop');
