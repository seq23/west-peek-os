-- 0340_chief_mailbox_replies.sql — Wren and Walker answer mail and invites on demand (17 Dec 2026, the owner: "Build
-- both"; "what about send auto no tap"; "and walker needs this too for scooter").
--
-- chief_setting      a chief's switches, set only by that chief's own partner on the chief's page. Absent means off.
--                    auto_send        '1': a reply the partner asked for goes without a tap (limits in chiefReplies.ts)
--                    watch            '1': the daytime inbox watch (every 30 minutes, 8 AM to 8 PM Chicago) sorts and
--                                     drafts; replies follow the auto-send switch and recipient holds.
--                    reminders_off    '1': the chief sends its partner no reminders, chases or daily notes. Set by the
--                                     partner on the page, or by the chief the moment its partner or the owner says
--                                     stop (no code change, no approval). Walker's starts on: Scooter's email of 15 Dec
--                                     2026, "Feel free to have access to it all but no reminders". His access stays.
--                    watch_last       when the watch last opened a turn (ISO time), so it runs once per half hour
-- chief_reply        a reply the chief wrote in the partner's own mailbox, on an existing thread only. The exact words
--                    and the recipients the server worked out from the message being answered; never a new thread.
-- approver_email     who a one-tap approval email goes to: the mailbox's own partner for a reply (Scooter for Walker),
--                    the owner for anything about an LP or a brokerage. NULL keeps the old rule: the owner.
-- Additive only.

CREATE TABLE IF NOT EXISTS chief_setting (
  chief_id TEXT NOT NULL,
  key TEXT NOT NULL CHECK (key IN ('auto_send', 'watch', 'reminders_off', 'watch_last')),
  value TEXT NOT NULL CHECK (key = 'watch_last' OR value IN ('0', '1')),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (chief_id, key)
);

CREATE TABLE IF NOT EXISTS chief_reply (
  id TEXT PRIMARY KEY,
  chief_id TEXT NOT NULL,
  work_card_id TEXT NOT NULL,
  mailbox TEXT NOT NULL,
  answers_message TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  in_reply_to TEXT NOT NULL,
  references_json TEXT NOT NULL,
  to_json TEXT NOT NULL,
  cc_json TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  why_tap TEXT,
  watch INTEGER NOT NULL DEFAULT 0 CHECK (watch IN (0, 1)),
  state TEXT NOT NULL DEFAULT 'WAITING' CHECK (state IN ('WAITING', 'SENDING', 'SENT', 'DECLINED', 'FAILED')),
  approval_id TEXT,
  gmail_id TEXT,
  failure TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent_at TEXT
);
CREATE UNIQUE INDEX idx_chief_watch_reply ON chief_reply (chief_id, answers_message) WHERE watch = 1;
CREATE UNIQUE INDEX idx_chief_reply_action ON chief_reply (chief_id, work_card_id, answers_message, body, to_json, cc_json);
CREATE INDEX IF NOT EXISTS idx_chief_reply_sent ON chief_reply (chief_id, state, sent_at);

INSERT OR IGNORE INTO chief_setting (chief_id, key, value, updated_by)
VALUES ('aie_walker', 'reminders_off', '1', 'Scooter, by email on 15 Dec 2026');

-- The end-of-day note: at 8:15 PM Chicago, each partner whose chief sent (or failed to send) a reply from their
-- mailbox that day gets one short list. No model, no budget. SYSTEM, so a stop on reminders never hides what was
-- sent in a partner's name. ACTIVE: it costs nothing and emails only when something went out.
INSERT INTO scheduled_job
  (id, job_key, name, kind, schedule_kind, daily_at_utc, daily_at_tz, target_kind, target_id, budget_usd, data_class, status, created_by, firm_scope)
SELECT 'sjb_chief_sent_today', 'chief_sent_today', 'Replies sent from your mailbox today (Wren and Walker)', 'EMPLOYEE_TASK',
       'DAILY_AT', '20:15', 'America/Chicago', 'SYSTEM', NULL, 0, 'INTERNAL', 'ACTIVE', 'system', 'west-peek'
WHERE NOT EXISTS (SELECT 1 FROM scheduled_job WHERE job_key = 'chief_sent_today');

ALTER TABLE chief_action_approval ADD COLUMN approver_email TEXT;
ALTER TABLE chief_action_approval ADD COLUMN effect_kind TEXT CHECK (effect_kind IN ('chief_reply', 'chief_calendar_rsvp'));

UPDATE scheduled_job SET status = 'PAUSED' WHERE job_key = 'walker_daily_wake';

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0340_chief_mailbox_replies');
