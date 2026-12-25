-- 0349: a chief copied or tagged on a partner's mail owns an ask and follows it up (25 Dec 2026).
--
-- Her words: "maybe the solution is to always cc our repsective chiefs of staff and we give them mail boxes or just cc os @ join".
-- Additive only, on the existing chief_asks row (0324): the card it is on, the mail thread, the partner who sent the
-- mail, the first step already prepared, when reminders may start, how far they have got, the last try and when the
-- owner replied.
ALTER TABLE chief_asks ADD COLUMN work_card_id TEXT;
ALTER TABLE chief_asks ADD COLUMN thread_key TEXT;
ALTER TABLE chief_asks ADD COLUMN asked_by TEXT;
ALTER TABLE chief_asks ADD COLUMN first_step TEXT;
ALTER TABLE chief_asks ADD COLUMN nudge_from TEXT;
ALTER TABLE chief_asks ADD COLUMN nudged_day INTEGER NOT NULL DEFAULT -1;
ALTER TABLE chief_asks ADD COLUMN nudged_on TEXT;
ALTER TABLE chief_asks ADD COLUMN replied_at TEXT;
ALTER TABLE chief_asks ADD COLUMN nudge_tried_at TEXT;
ALTER TABLE chief_asks ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0;

-- One daily digest per chief per Central day: the row is the claim, so two ticks cannot send two.
CREATE TABLE IF NOT EXISTS chief_ask_digest (
  chief TEXT NOT NULL CHECK (chief IN ('wren', 'walker')),
  day TEXT NOT NULL,
  PRIMARY KEY (chief, day)
);

INSERT OR IGNORE INTO schema_version(migration) VALUES ('0349_chief_cc_asks');
