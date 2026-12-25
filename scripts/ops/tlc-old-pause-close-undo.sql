-- UNDO of tlc-old-pause-close.sql. It restores the notice only if it is still the closed copy of that notice.
UPDATE tlc_setting SET value = (SELECT b.value FROM tlc_withdraw_20261224_setting b WHERE b.key = tlc_setting.key)
WHERE key = 'send_pause_notice' AND json_extract(value, '$.ref') = 'CLOSED-TLP-3NGLXN'
  AND EXISTS (SELECT 1 FROM tlc_withdraw_20261224_setting b WHERE b.key = 'send_pause_notice');
