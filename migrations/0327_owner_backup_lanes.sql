-- HER BACKUP ACCOUNTS ARE A SWITCH SHE FLIPS (her rulings 10 Dec 2026: "replacing seq.tayolor claude with info@westpeek
-- claude and any mention of agy and codex taken out", amended "but i want agy and codex to be available in a switch to
-- flip manually if i want in the settings in the UX"). agy and Codex run on her own plans, not West Peek's. Off (0, the
-- default) no kind and no chief uses them; on (1) they come only after West Peek's own Claude (seatOrder.ts#lanesFor).
-- Only the owner flips it (/api/ai/backup-lanes); each flip writes an ai.backup_lanes event. Additive only.
ALTER TABLE owner_operating_control ADD COLUMN backup_lanes INTEGER NOT NULL DEFAULT 0 CHECK (backup_lanes IN (0, 1));
ALTER TABLE owner_operating_control ADD COLUMN backup_lanes_changed_at TEXT;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0327_owner_backup_lanes');
