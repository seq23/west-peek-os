-- CLOSE THE OLD PAUSE NOTICE TLP-3NGLXN (24 Dec 2026). It asks a partner to approve words the 2027 plan replaced.
--   npx wrangler d1 execute west-peek-os-db --env production --remote --file=scripts/ops/tlc-old-pause-close-dry-run.sql
--   npx wrangler d1 execute west-peek-os-db --env production --remote --file=scripts/ops/tlc-old-pause-close.sql
-- Undo: scripts/ops/tlc-old-pause-close-undo.sql. Nothing is deleted and nothing is sent.
-- After it: that notice is never reminded, and a late "approve" quoting it approves nothing. Once the 2027 words are
-- loaded the code itself closes the open loop and raises no pause notice again.

CREATE TABLE IF NOT EXISTS tlc_withdraw_20261224_setting (key TEXT PRIMARY KEY, value TEXT);

INSERT OR IGNORE INTO tlc_withdraw_20261224_setting (key, value)
SELECT key, value FROM tlc_setting WHERE key = 'send_pause_notice' AND json_extract(value, '$.ref') = 'TLP-3NGLXN';

UPDATE tlc_setting SET value = json_set(value, '$.ref', 'CLOSED-TLP-3NGLXN', '$.remindedAt', '9999-12-31T00:00:00.000Z')
WHERE key = 'send_pause_notice' AND json_extract(value, '$.ref') = 'TLP-3NGLXN';
