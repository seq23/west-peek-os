-- A chief's publish, submit or sign step in the browser goes through the same outgoing gate as its mail (26 Dec 2026).
-- Her words: "i wnat my full agnts to be albe to publish and send". Additive only.
--
-- One row per approval the server asked for: the kind the gate read. It is what "first of each kind" is judged from.
-- Only the server writes it, never anything a chief sends: a kind carried inside the approval's action_json would be
-- the chief's own claim.
CREATE TABLE IF NOT EXISTS chief_browser_gate (
  approval_id TEXT PRIMARY KEY,
  chief_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  checked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0358_chief_browser_gate');
