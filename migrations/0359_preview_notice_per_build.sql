-- The preview email is keyed on the BUILD, not on the time its checks went green (26 Dec 2026).
-- A part that was already green kept its old green time, so a rebuild had the same notice key, the
-- "already sent" answer was returned, and the card was still stamped "preview emailed". The head commit
-- of each build is what says whether the partner has been sent THIS preview. Additive only.
ALTER TABLE web_property_change ADD COLUMN head_sha TEXT;
ALTER TABLE web_property_change_part ADD COLUMN head_sha TEXT;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0359_preview_notice_per_build');
