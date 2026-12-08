-- Unified follow-through ledger for Wren & Walker (Phases 4-5): tracks every open ask, booking proof,
-- chase schedule, and one-off dated reminder in Central time (America/Chicago).
CREATE TABLE chief_asks (
  id TEXT PRIMARY KEY,
  chief TEXT NOT NULL CHECK(chief IN ('wren', 'walker')),
  partner TEXT NOT NULL,
  subject TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'WAITING', 'DONE', 'CANCELLED')),
  proof TEXT,
  next_chase_at TEXT,
  remind_at TEXT,
  kind TEXT NOT NULL DEFAULT 'ask' CHECK(kind IN ('ask', 'reminder')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_chief_asks_open ON chief_asks(chief, status, next_chase_at, remind_at);
CREATE INDEX idx_chief_asks_partner ON chief_asks(partner, status, created_at);
INSERT OR IGNORE INTO schema_version(migration) VALUES ('0324_chief_asks');
