-- 0375: decks marked FAILED before a failed read could be retried are put back in the queue, once.
--
-- The daily run of 28 Dec 2026 read 0 of 7: all seven were marked FAILED, which nothing ever picks up again.
-- Only rows that arrived in the last weeks before that run. A deck whose file is the trouble fails again with
-- the same reason before any model is called.
UPDATE pending_deck
   SET state = 'PENDING', read_at = NULL
 WHERE state = 'FAILED' AND created_at >= '2026-12-14';

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0375_unread_decks_are_tried_again');
