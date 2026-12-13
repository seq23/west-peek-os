-- 0328 — The preview email's subject names the actual change (her yes, 13 Dec 2026).
--
-- Scooter got "Change voting.topbarz.xyz: Preview ready" for his beats button and could not tell which change it was.
-- The PLAN and BUILD reports now carry `change_name`, a few plain words the planner or builder wrote; it is kept here
-- and leads the subject. Null (every row before this) keeps the subject there was. Additive only.
ALTER TABLE web_property_change ADD COLUMN change_name TEXT;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0328_the_change_is_named');
