-- 0335_tlc_clubs_open_at_topic_ready.sql — a club opens for sponsors once its topic is ready (TLC fix 3 of 5, 15 Dec 2026).
--
-- 0332 put every live club in stage IDEA, and nothing ever moved a club on to SPONSOR_SEARCH. Once the stage rule runs
-- where brand email is drafted and sent (services/tlcSendChecks.ts), an IDEA club could send nothing at all. This moves a
-- sponsored club whose topic is ready (TOPIC_READY, GO or ESCALATED), not dropped and not locked, to SPONSOR_SEARCH, the
-- stage the code now sets the moment a topic is ready. A free pilot stays where it is: it never pitches sponsors.
-- A club whose status says CANCELLED is put in stage CANCELLED, so a club dropped at go/no-go reads as cancelled too.
-- Additive: no row is deleted, no column changes, and a second run changes nothing.

UPDATE tlc_event
   SET stage = 'SPONSOR_SEARCH',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE (stage IS NULL OR stage = 'IDEA')
   AND status IN ('TOPIC_READY', 'GO', 'ESCALATED')
   AND COALESCE(pilot, 0) = 0
   AND dropped_at IS NULL
   AND locked_at IS NULL
   AND topic IS NOT NULL
   AND TRIM(topic) != '';

UPDATE tlc_event
   SET stage = 'CANCELLED',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status = 'CANCELLED'
   AND (stage IS NULL OR stage != 'CANCELLED');

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0335_tlc_clubs_open_at_topic_ready');
