-- Wren's one daily round-up of the firm inbox, for Scooter (owner, 1 Jan 2027: "the offers need to be like one round up
-- per day or less"). Additive: nothing is changed or removed. Rows are kept after they close.
CREATE TABLE IF NOT EXISTS inbox_roundup (
  central_day  TEXT PRIMARY KEY,            -- one a day at most, whatever the clock does
  state        TEXT NOT NULL CHECK (state IN ('GATHERING','READING','SENDING','SENT','NOTHING','UNREAD','FAILED','UNKNOWN')),
  work_card_id TEXT REFERENCES work_card(id),
  unread_since TEXT,
  next_at      TEXT NOT NULL,               -- a tick holds the row until then, so two ticks never work it at once
  subject      TEXT,
  body         TEXT,
  reason       TEXT,
  sent_at      TEXT,
  send_to      TEXT,                        -- set on a TEST round-up only: the partner who asked for it
  only_from    TEXT,                        -- JSON: the addresses a TEST may answer; the real one never offers them
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inbox_offer (
  id               TEXT PRIMARY KEY,
  message_id       TEXT NOT NULL UNIQUE,    -- the email waiting for an answer: each is offered once
  thread_id        TEXT NOT NULL,
  message_ids      TEXT NOT NULL,           -- JSON: every unanswered email from this person, newest first
  from_address     TEXT NOT NULL,
  from_name        TEXT NOT NULL,
  their_subject    TEXT NOT NULL,
  arrived_at       TEXT NOT NULL,
  state            TEXT NOT NULL DEFAULT 'TO_READ' CHECK (state IN
    ('TO_READ','READY','NOT_AN_OFFER','SHOWN','YES','DECLINE','CHANGE','FIRST','SENT','WAITING_BOTH','LEFT','CLOSED','FAILED')),
  central_day      TEXT,                    -- the round-up that showed it, or that read it and left it out
  n                INTEGER,
  offer_json       TEXT,
  subject          TEXT,
  body             TEXT,                    -- the exact words shown, and the only words that can leave
  both_partners    INTEGER NOT NULL DEFAULT 0,
  version          INTEGER NOT NULL DEFAULT 1, -- which words these are; a yes counts only on the email that showed them
  next_version     INTEGER NOT NULL DEFAULT 1,
  reply_id         TEXT,
  decided_by       TEXT,
  note             TEXT,
  outcome          TEXT,
  told             TEXT,                    -- the outcome he was last told; a later one is written to him once
  tries            INTEGER NOT NULL DEFAULT 0,
  next_at          TEXT NOT NULL,
  shown_at         TEXT,
  updated_at       TEXT NOT NULL,
  UNIQUE (central_day, n)
);
CREATE INDEX IF NOT EXISTS idx_inbox_offer_open ON inbox_offer (state, next_at) WHERE state IN ('TO_READ','READY','SHOWN','YES','DECLINE','CHANGE','FIRST');
CREATE INDEX IF NOT EXISTS idx_inbox_offer_person ON inbox_offer (from_address);

-- A partner's typed answer, kept the moment it arrives and worked by the clock, so a model being down loses nothing.
CREATE TABLE IF NOT EXISTS inbox_roundup_reply (
  id           TEXT PRIMARY KEY,
  message_id   TEXT UNIQUE,
  about_type   TEXT NOT NULL CHECK (about_type IN ('inbox_roundup','inbox_offer')),
  about_id     TEXT NOT NULL,
  from_address TEXT NOT NULL,
  subject      TEXT NOT NULL,
  words        TEXT NOT NULL,
  state        TEXT NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','APPLIED','CONFIRMING','CONFIRMED')),
  lines_json   TEXT NOT NULL DEFAULT '[]',
  question     TEXT,
  tries        INTEGER NOT NULL DEFAULT 0,
  next_at      TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0401_inbox_roundup');
