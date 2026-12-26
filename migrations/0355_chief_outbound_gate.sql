-- What the outgoing gates said about each email a chief prepared (her words, 25 Dec 2026: "i wnat my full agnts to be
-- albe to publish and send"). One row per chief_reply or chief_correspondence id. `both` means money, a lock-in or the
-- fund deck (or nobody could read it), so both Managing Partners must say yes. `kind` is what the first-of-each-kind
-- rule counts. Additive only.
CREATE TABLE IF NOT EXISTS chief_gate (
  id TEXT PRIMARY KEY,
  chief_id TEXT NOT NULL,
  surface TEXT NOT NULL CHECK (surface IN ('reply', 'new')),
  kind TEXT NOT NULL,
  passed INTEGER NOT NULL,
  both INTEGER NOT NULL DEFAULT 0,
  why TEXT,
  checked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS chief_gate_kind ON chief_gate (chief_id, kind);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0355_chief_outbound_gate');
