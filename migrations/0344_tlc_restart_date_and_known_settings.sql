-- 0344: the date brand emails restart, and no more settings nothing reads (24 Dec 2026).
--
-- 1. THE RESTART DATE (her ruling, 24 Dec 2026: "let set TLC brand emails to start back on Dec 28th"). No brand email
--    leaves before this instant: Monday 28 Dec 2026, 8:00 AM Central. The switch and both approvals are asked as well.
--    Never overwrites a row already there. To undo: DELETE FROM tlc_setting WHERE key = 'brand_send_resume_at';
INSERT INTO tlc_setting (key, value, set_by, set_at)
VALUES ('brand_send_resume_at', '2026-12-28T14:00:00.000Z', 'migration:0344', strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(key) DO NOTHING;

-- 2. AN UNKNOWN KEY IS REFUSED. On 14 Dec a terminal session wrote `brand_send_enabled = off`, a key no code reads,
--    and reported brand mail stopped; it was not. That row is left as it is. The keys are TLC_SETTING_KEYS and
--    TLC_SETTING_PREFIXES in src/shared/tlc/learningClub.ts; tests/tlcRestart.test.ts holds the two lists together.
--    A new key needs a new migration that replaces these two triggers.
CREATE TRIGGER IF NOT EXISTS tlc_setting_known_key_insert
BEFORE INSERT ON tlc_setting
WHEN NEW.key NOT IN (
  'brand_send', 'brand_send_spam_pause', 'brand_send_resume_at', 'brand_reply_approver_email', 'call_link', 'community_mix_json',
  'drip_timed_for_days', 'hands_off', 'onepager_mock_approved_at', 'pitch_approved_hash', 'pitch_approved_text',
  'pitch_template_approved_hash', 'pitch_template_approved_text', 'playbook_approved_at', 'playbook_approved_hash',
  'playbook_approved_text', 'playbook_document_id', 'send_pause_notice', 'send_pause_raised'
)
AND NEW.key NOT GLOB 'brand_reply_resend:*' AND NEW.key NOT GLOB 'brand_pilot_invite:*' AND NEW.key NOT GLOB 'topics_draft:*'
BEGIN
  SELECT RAISE(ABORT, 'NAMED STOP [TLC_UNKNOWN_SETTING] no code reads this tlc_setting key, so writing it changes nothing; brand emails are stopped with key brand_send = off');
END;

CREATE TRIGGER IF NOT EXISTS tlc_setting_known_key_update
BEFORE UPDATE ON tlc_setting
WHEN NEW.key NOT IN (
  'brand_send', 'brand_send_spam_pause', 'brand_send_resume_at', 'brand_reply_approver_email', 'call_link', 'community_mix_json',
  'drip_timed_for_days', 'hands_off', 'onepager_mock_approved_at', 'pitch_approved_hash', 'pitch_approved_text',
  'pitch_template_approved_hash', 'pitch_template_approved_text', 'playbook_approved_at', 'playbook_approved_hash',
  'playbook_approved_text', 'playbook_document_id', 'send_pause_notice', 'send_pause_raised'
)
AND NEW.key NOT GLOB 'brand_reply_resend:*' AND NEW.key NOT GLOB 'brand_pilot_invite:*' AND NEW.key NOT GLOB 'topics_draft:*'
BEGIN
  SELECT RAISE(ABORT, 'NAMED STOP [TLC_UNKNOWN_SETTING] no code reads this tlc_setting key, so writing it changes nothing; brand emails are stopped with key brand_send = off');
END;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0344_tlc_restart_date_and_known_settings');
