-- The unsubscribe link on every outside email an employee sends (26 Dec 2026). One token per set of outside recipients:
-- following the link puts every one of them on outside_email_stop, so the next send to any of them is refused.
CREATE TABLE IF NOT EXISTS outside_email_unsubscribe (
  token TEXT PRIMARY KEY,
  addresses TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0361_outside_email_unsubscribe');
