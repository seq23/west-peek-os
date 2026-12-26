-- 0363 — the emergency switch records itself BEFORE it flips, and goes through authorize() (26 Dec 2026).
--
-- WHY. 0362's code asked Boss OS to flip first and wrote its row after. A turn-on whose reply and read-back both
-- failed left her key on with no record and no email. It also changed Boss OS's switch without asking authorize(),
-- which AGENTS.md requires for every external effect.
--
--   unsure          NULL: settled. 'on': the turn-on is not confirmed yet. 'off': a turn-off is not confirmed.
--                   An unsure row is never closed by time: only by Boss OS saying the switch is off.
--   alarm_email_at  set once, when the "may still be on" email goes to the developer.
--
-- The two actions. The developer's own press acts at once (no approval card: it is her own switch), so both are
-- ordinary-tier rows. Turning ON is RESTRICTED to the DEVELOPER role, which refuses every AI and system actor.
-- Turning OFF is open to any actor in the firm, so the every-minute tick can always switch it off.
--
-- Additive: two columns, two action types, one restriction.

ALTER TABLE emergency_key_log ADD COLUMN unsure TEXT CHECK (unsure IS NULL OR unsure IN ('on', 'off'));
ALTER TABLE emergency_key_log ADD COLUMN alarm_email_at INTEGER;

INSERT OR IGNORE INTO action_type (key, name, description, is_external_effect, is_reserved) VALUES
  ('emergency_key.turn_on', 'Turn on the emergency Claude key', 'Ask Boss OS to allow West Peek OS to use the developer''s own Claude key, 24 hours at most. The developer only, acting herself; never an AI or system actor.', 0, 0),
  ('emergency_key.turn_off', 'Turn off the emergency Claude key', 'Ask Boss OS to stop West Peek OS using the developer''s own Claude key. Open to the system tick, so it can always be switched off.', 0, 0);

INSERT OR IGNORE INTO restricted_action (key, description, allowed_json) VALUES
  ('emergency_key.turn_on',
   'Turn on the emergency switch for the developer''s own Claude key. The developer only.',
   '{"roles":["DEVELOPER"],"employees":[]}');

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0363_emergency_key_record_first');
