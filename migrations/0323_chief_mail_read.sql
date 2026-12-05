-- The daily mail read (chiefs step 5): one outcome per card and inbox, so a day's note never calls an unread inbox clear.
-- Counts and reasons only: no sender, subject or message text is stored here.
CREATE TABLE chief_mail_read (
  work_card_id TEXT NOT NULL REFERENCES work_card(id),
  chief_id TEXT NOT NULL,
  account TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('READ','PARTLY_READ','UNREADABLE')),
  threads INTEGER NOT NULL DEFAULT 0,
  why TEXT,
  read_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (work_card_id, account)
);
INSERT OR IGNORE INTO schema_version(migration) VALUES ('0323_chief_mail_read');
