-- The topic a prospect was found for (her ask 25 Dec 2026: brands are now found for months whose
-- topic can still change). A row whose topic no longer matches the club's is kept, not pitched,
-- until the finder lists that brand again for the new topic. NULL = Parker's own rows, always pitched.
ALTER TABLE tlc_prospect ADD COLUMN found_topic TEXT;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0350_tlc_prospect_found_topic');
