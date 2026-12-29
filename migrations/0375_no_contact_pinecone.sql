-- No contact with Pinecone (developer ruling, 28 Dec 2026). Additive only.
-- The one stop list (0334) also holds a whole company: '@domain' stops every address at that domain and its
-- subdomains, and 'brand:key' stops the brand by name (brandNameKey, services/tlcVolume.ts).
INSERT OR IGNORE INTO outside_email_stop (address, message_id) VALUES
  ('@pinecone.io', 'developer-ruling-2026-12-28'),
  ('brand:pinecone', 'developer-ruling-2026-12-28'),
  ('brand:pineconeio', 'developer-ruling-2026-12-28'),
  ('brand:pineconesystems', 'developer-ruling-2026-12-28'),
  ('brand:pineconesystemsinc', 'developer-ruling-2026-12-28');

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0375_no_contact_pinecone');
