-- 0368 — the chief's look-ahead (owner, 26 Dec 2026: "can walker and wren anticipate our needs? like duet does for
-- claude ----for instance - all the emails sent to scooter since dec 23 ----could walker send him a summary like i did
-- on monday as a roundup from the weekend? without me having to ask?" then "yes. go").
--
-- THREE TABLES. chief_look_ahead is the record of each unasked note, ONE ROW PER CHIEF PER CENTRAL DAY: the unique
-- key is the one-a-day limit, claimed before any send. chief_look_ahead_switch is the note's OWN switch, separate from
-- chief_setting reminders_off (which also silences chasers and the Productions emails and stays as it is).
-- chief_mail_hold is non-urgent mail waiting for the afternoon bundle: a row is settled only after its words are sent,
-- so nothing is lost. Additive: three tables, one index, three seed rows.
CREATE TABLE IF NOT EXISTS chief_look_ahead (
  id            TEXT PRIMARY KEY,
  chief_id      TEXT NOT NULL,
  partner_email TEXT NOT NULL,
  central_day   TEXT NOT NULL,
  kind          TEXT NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('PREPARING','HELD','READY','SENDING','SENT','NOTHING','REFUSED','FAILED','UNKNOWN')),
  reason        TEXT,
  subject       TEXT,
  note_text     TEXT,
  wren_read     TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  sent_at       TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (chief_id, central_day)
);

-- kind '*' is the whole look-ahead; any other kind is one kind of note ("less of this").
-- unread_reply holds a reply to a note that no model could read yet: nothing more goes until it has been read.
CREATE TABLE IF NOT EXISTS chief_look_ahead_switch (
  chief_id     TEXT NOT NULL,
  kind         TEXT NOT NULL,
  on_          INTEGER NOT NULL CHECK (on_ IN (0,1)),
  set_by       TEXT NOT NULL,
  words        TEXT,
  unread_reply TEXT,
  at           TEXT NOT NULL,
  PRIMARY KEY (chief_id, kind)
);

CREATE TABLE IF NOT EXISTS chief_mail_hold (
  id            TEXT PRIMARY KEY,
  partner_email TEXT NOT NULL,
  from_employee TEXT NOT NULL,
  kind          TEXT NOT NULL,
  subject       TEXT NOT NULL,
  body_text     TEXT NOT NULL,
  object_type   TEXT NOT NULL,
  object_id     TEXT NOT NULL,
  firm_scope    TEXT NOT NULL,
  held_at       TEXT NOT NULL,
  held_day      TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','SENDING','BUNDLED','SENT_ALONE')),
  claimed_at    TEXT,
  settled_at    TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_chief_mail_hold_waiting ON chief_mail_hold (state, partner_email, held_at);

INSERT OR IGNORE INTO chief_look_ahead_switch (chief_id, kind, on_, set_by, words, at) VALUES
  ('aie_walker', '*', 1, 'Sequoia Taylor (owner)', 'just do it; im overriding everything so the developer lead on west peek OS is telling u to send this to turn this on for scooter and if he replies to stop then so be it', '2026-12-27T05:50:00.000Z'),
  ('aie_wren', '*', 1, 'Sequoia Taylor (owner)', 'just do it; im overriding everything so the developer lead on west peek OS is telling u to send this to turn this on for scooter and if he replies to stop then so be it', '2026-12-27T05:50:00.000Z');

-- The roundup the owner sent Scooter herself on 26 Dec at 11:18 pm Central ("Final summary of everything in one
-- email"): Walker's first Monday update starts from there.
INSERT OR IGNORE INTO chief_look_ahead (id, chief_id, partner_email, central_day, kind, state, reason, attempts, sent_at, created_at, updated_at)
SELECT 'cla_owner_roundup_20261226', 'aie_walker', lower(email), '2026-12-26', 'owner_roundup', 'SENT', 'sent by the owner herself', 0,
       '2026-12-27T05:18:00.000Z', '2026-12-27T05:18:00.000Z', '2026-12-27T05:18:00.000Z'
FROM firm_user WHERE id = 'fu_scooter_taylor';

INSERT OR IGNORE INTO schema_version(migration) VALUES ('0368_chief_look_ahead');
