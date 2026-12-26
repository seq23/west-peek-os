-- A chief's NEW email goes through the same outgoing gate as a reply (25 Dec 2026). Her words: "i wnat my full agnts
-- to be albe to publish and send". Additive only.
--
--   auto_effect_id  set only when the gate found no reason for a yes, and then to the effect the gate read. A newer
--                   draft gets a new effect id, so an earlier pass can never cover new words.
--   needs_yes       JSON array of partner emails who must ALL say yes before it goes (money, a lock-in or the fund
--                   deck: both partners; LP mail: Sequoia).
--   sent_at         when it went, for the end-of-day note.

ALTER TABLE chief_correspondence ADD COLUMN auto_effect_id TEXT;
ALTER TABLE chief_correspondence ADD COLUMN needs_yes TEXT;
ALTER TABLE chief_correspondence ADD COLUMN sent_at TEXT;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0356_chief_new_mail_gate');
