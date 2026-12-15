-- 0338_ask_reading.sql — the chief's reading of a partner's words, kept for a card (15 Dec 2026, wc_540eb071).
-- A partner email carries its reading inside the first read (partner_understood.brief_json.reading). This table holds the
-- reading of words that have no email read: an older email, or a request typed on the board. One row per card and text.
CREATE TABLE IF NOT EXISTS ask_reading (
  work_card_id TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  privacy TEXT,
  live TEXT NOT NULL CHECK (live IN ('go_live','preview_only','unstated')),
  reader TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (work_card_id, text_hash)
);
INSERT OR IGNORE INTO schema_version (migration) VALUES ('0338_ask_reading');
