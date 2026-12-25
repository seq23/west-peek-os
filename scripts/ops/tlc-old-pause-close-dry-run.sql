-- DRY RUN of tlc-old-pause-close.sql: reads only, changes nothing.
SELECT 'pause notices that would be closed' AS what, COUNT(*) AS rows_that_would_change FROM tlc_setting
WHERE key = 'send_pause_notice' AND json_extract(value, '$.ref') = 'TLP-3NGLXN';
