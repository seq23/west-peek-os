-- The CHIEF actor role: a chief of staff's own card acts are recorded beside the DEVELOPER's, never as hers.
-- A role row only; no one is granted it and it gates nothing.
INSERT OR IGNORE INTO role (id, key, name) VALUES ('role_chief', 'CHIEF', 'Chief of staff');

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0354_chief_role');
