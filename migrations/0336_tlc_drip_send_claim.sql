-- TLC fix 4 of 5 (15 Dec 2026): NO DOUBLE SENDS.
--
-- An approved brand email was executed by whichever pass reached it first, with nothing to stop a second pass that
-- read the same row at the same time (the daily run also ran the drip, outside the drip pass's one-at-a-time claim).
-- A pass now claims the row before it sends: one UPDATE that only one pass can win. A claim older than one pass's wall
-- limit (15 minutes) belonged to a pass that was killed; the next pass looks at the email's own record first, and an
-- email that already went is recorded as sent, never sent again.
--
-- Additive only: one nullable column.

ALTER TABLE tlc_drip_message ADD COLUMN send_claimed_at TEXT;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0336_tlc_drip_send_claim');
