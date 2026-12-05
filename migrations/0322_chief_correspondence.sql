-- Task-bound correspondence receipts. SENDING is retained on ambiguous delivery. An unsent draft may be
-- replaced (new effect row, old one DENIED); failure names why an approved message did not go.
CREATE TABLE chief_correspondence (
  id TEXT PRIMARY KEY,
  chief_id TEXT NOT NULL,
  work_card_id TEXT NOT NULL REFERENCES work_card(id),
  recipient TEXT NOT NULL,
  effect_id TEXT NOT NULL UNIQUE,
  approval_id TEXT,
  failure TEXT,
  state TEXT NOT NULL DEFAULT 'PREPARED' CHECK(state IN ('PREPARED','SENDING','SENT','UNCONFIRMED')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(chief_id, work_card_id, recipient)
);
CREATE INDEX idx_chief_correspondence_day ON chief_correspondence(chief_id, created_at);
INSERT OR IGNORE INTO schema_version(migration) VALUES ('0322_chief_correspondence');
