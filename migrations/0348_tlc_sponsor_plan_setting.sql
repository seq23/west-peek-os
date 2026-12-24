-- 0348: the 2027 sponsor plan's money row may be written (24 Dec 2026).
--
-- 0344 refuses any tlc_setting key no code reads. The plan's price and the sum kept back from a sponsor's money live in
-- one new row, `sponsor_plan` (never in this public repository), so the two triggers are replaced with that key added.
-- Writes no row: until the row is written by hand the price is unknown and nothing priced is produced.
DROP TRIGGER IF EXISTS tlc_setting_known_key_insert;
DROP TRIGGER IF EXISTS tlc_setting_known_key_update;

CREATE TRIGGER tlc_setting_known_key_insert
BEFORE INSERT ON tlc_setting
WHEN NEW.key NOT IN (
  'brand_send', 'brand_send_spam_pause', 'brand_send_resume_at', 'brand_reply_approver_email', 'call_link', 'community_mix_json',
  'drip_timed_for_days', 'hands_off', 'onepager_mock_approved_at', 'pitch_approved_hash', 'pitch_approved_text',
  'pitch_template_approved_hash', 'pitch_template_approved_text', 'playbook_approved_at', 'playbook_approved_hash',
  'playbook_approved_text', 'playbook_document_id', 'send_pause_notice', 'send_pause_raised', 'sponsor_plan'
)
AND NEW.key NOT GLOB 'brand_reply_resend:*' AND NEW.key NOT GLOB 'brand_pilot_invite:*' AND NEW.key NOT GLOB 'topics_draft:*'
BEGIN
  SELECT RAISE(ABORT, 'NAMED STOP [TLC_UNKNOWN_SETTING] no code reads this tlc_setting key, so writing it changes nothing; brand emails are stopped with key brand_send = off');
END;

CREATE TRIGGER tlc_setting_known_key_update
BEFORE UPDATE ON tlc_setting
WHEN NEW.key NOT IN (
  'brand_send', 'brand_send_spam_pause', 'brand_send_resume_at', 'brand_reply_approver_email', 'call_link', 'community_mix_json',
  'drip_timed_for_days', 'hands_off', 'onepager_mock_approved_at', 'pitch_approved_hash', 'pitch_approved_text',
  'pitch_template_approved_hash', 'pitch_template_approved_text', 'playbook_approved_at', 'playbook_approved_hash',
  'playbook_approved_text', 'playbook_document_id', 'send_pause_notice', 'send_pause_raised', 'sponsor_plan'
)
AND NEW.key NOT GLOB 'brand_reply_resend:*' AND NEW.key NOT GLOB 'brand_pilot_invite:*' AND NEW.key NOT GLOB 'topics_draft:*'
BEGIN
  SELECT RAISE(ABORT, 'NAMED STOP [TLC_UNKNOWN_SETTING] no code reads this tlc_setting key, so writing it changes nothing; brand emails are stopped with key brand_send = off');
END;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0348_tlc_sponsor_plan_setting');
