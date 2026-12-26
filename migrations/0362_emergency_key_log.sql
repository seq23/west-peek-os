-- 0362 — her emergency switch for her own Claude key, as used from West Peek OS (her ask, 26 Dec 2026).
--
-- The switch itself is Boss OS's setting (claude_api_emergency_her_key_until) and Boss OS keeps the money. This table is
-- West Peek OS's own record of each time it was turned on here: who, when, until when, how it ended, what was spent on
-- her key while it was on, and whether the one email each way went out.
--
--   spent_cents   NULL means the spend could not be read. It is never written as a made-up 0.
--   on_email_at   set once, when the on email goes out; an open row with it NULL is tried again for 15 minutes.
--   off_email_at  set once, when the off email goes out; a row with it NULL and ended_at set is tried again.
--
-- Additive: one new table.

CREATE TABLE IF NOT EXISTS emergency_key_log (
  id            TEXT PRIMARY KEY,
  turned_on_at  INTEGER NOT NULL,
  until_ms      INTEGER NOT NULL,
  turned_on_by  TEXT NOT NULL,
  ended_at      INTEGER,
  end_reason    TEXT CHECK (end_reason IS NULL OR end_reason IN ('switched_off', 'expired')),
  spent_cents   REAL,
  on_email_at   INTEGER,
  off_email_at  INTEGER
);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0362_emergency_key_log');
