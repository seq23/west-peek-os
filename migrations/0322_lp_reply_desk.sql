-- WESLEY'S LP REPLY DESK (owner, 4 Dec 2026: the fund's daily LP-reply job moves from Boss OS into West Peek OS).
-- Every reply in the fund mailbox to the firm's LP outreach is read ONCE by a model (lp_reply_receipt, keyed by
-- Gmail's message id), and each interested conversation sits on the desk once (lp_reply_thread, keyed by Gmail's
-- conversation id: the handover's dedupe, so a thread never gets two held drafts). LP data stays in this database
-- only; job_run summaries carry counts, never a name. Additive only.

CREATE TABLE IF NOT EXISTS lp_reply_receipt (
  message_id   TEXT PRIMARY KEY,
  firm_scope   TEXT NOT NULL DEFAULT 'west-peek',
  thread_id    TEXT NOT NULL,
  address      TEXT NOT NULL,
  disposition  TEXT NOT NULL CHECK (disposition IN
                 ('call','warm','later','opt_out','complaint','declined','departed','auto','other','unrelated','uncertain')),
  side         TEXT NOT NULL DEFAULT 'unknown' CHECK (side IN ('buyer','seller','both','unknown')),
  resume_on    TEXT,
  -- Kept only for an interested reply (call or warm), as Boss OS kept it; empty otherwise.
  excerpt      TEXT NOT NULL DEFAULT '',
  read_by      TEXT,
  message_at   TEXT,
  read_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS lp_reply_receipt_thread ON lp_reply_receipt (thread_id);

CREATE TABLE IF NOT EXISTS lp_reply_thread (
  thread_id       TEXT PRIMARY KEY,
  firm_scope      TEXT NOT NULL DEFAULT 'west-peek',
  address         TEXT NOT NULL,
  disposition     TEXT NOT NULL CHECK (disposition IN ('call','warm')),
  last_message_id TEXT NOT NULL,
  last_reply_at   TEXT,
  -- NONE: nothing drafted yet (SHADOW never drafts). HELD: one draft in her mailbox, waiting for her tap.
  draft_state     TEXT NOT NULL DEFAULT 'NONE' CHECK (draft_state IN ('NONE','HELD','SENT','SKIPPED')),
  gmail_draft_id  TEXT,
  first_seen_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Daily at 05:45 on her clock (Boss OS's time), owned by Wesley (LP Relations, under Wren). SHADOW until the
-- handover: it reads and counts and writes nothing to her mailbox while Boss OS still drafts.
INSERT INTO scheduled_job
  (id, job_key, name, kind, schedule_kind, daily_at_utc, daily_at_tz, target_kind, target_id, task_class,
   budget_usd, data_class, status, created_by, firm_scope, payload_json)
SELECT 'sjb_lp_replies_daily', 'lp_replies_daily', 'Wesley''s LP replies: read the fund mailbox, keep the interested',
       'INTELLIGENCE', 'DAILY_AT', '05:45', 'America/Chicago', 'EMPLOYEE', 'aie_wesley', 'INTELLIGENCE',
       0, 'LP_PRIVATE', 'ACTIVE', 'system', 'west-peek', '{"mode":"SHADOW"}'
 WHERE NOT EXISTS (SELECT 1 FROM scheduled_job WHERE job_key = 'lp_replies_daily');

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0322_lp_reply_desk');
