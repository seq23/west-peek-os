-- 0332 · THE LEARNING CLUB (TLC) CLEAN STATE MACHINE & HARD GATES
--
-- Additive migration for the 5-stage TLC state machine:
--   IDEA -> SPONSOR_SEARCH -> LOCKED -> INVITING -> DONE | CANCELLED
--
-- Rules enforced by this migration:
--   1. Adds nullable event lock/stage columns without mutating legacy `event_date` or `status` CHECK.
--   2. Backfills `stage` conservatively from legacy `status` (CANCELLED -> CANCELLED, DONE/COMPLETED -> DONE,
--      everything else -> IDEA), keeping `confirmed_date = NULL` and `locked_at = NULL` so no unverified
--      event is ever treated as locked.
--   3. Archives unnamed legacy PITCHED deals (`stage = 'STOPPED'`, `hold_reason = 'ARCHIVED_UNNAMED'`).
--   4. Zero pilot auto-arming.

ALTER TABLE tlc_event ADD COLUMN stage TEXT CHECK (stage IS NULL OR stage IN ('IDEA','SPONSOR_SEARCH','LOCKED','INVITING','DONE','CANCELLED'));
ALTER TABLE tlc_event ADD COLUMN confirmed_date TEXT;
ALTER TABLE tlc_event ADD COLUMN venue_name TEXT;
ALTER TABLE tlc_event ADD COLUMN venue_address TEXT;
ALTER TABLE tlc_event ADD COLUMN rsvp_url TEXT;
ALTER TABLE tlc_event ADD COLUMN locked_at TEXT;

UPDATE tlc_event
   SET stage = CASE
         WHEN status = 'CANCELLED' THEN 'CANCELLED'
         WHEN status IN ('DONE', 'COMPLETED') THEN 'DONE'
         ELSE 'IDEA'
       END,
       confirmed_date = NULL,
       locked_at = NULL
 WHERE stage IS NULL;

UPDATE tlc_deal
   SET stage = 'STOPPED',
       hold_reason = 'ARCHIVED_UNNAMED',
       next_send_at = NULL,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE stage = 'PITCHED'
   AND (contact_name IS NULL OR TRIM(contact_name) = '');

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0332_tlc_clean_state_machine');
