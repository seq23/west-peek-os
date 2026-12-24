-- 0347: the words of the 2027 sponsor plan, one row per brand and slot. They are private, so they live only here:
-- the repository is public and holds none of them. E1 is the first email (with its subject), E2 to E4 its three
-- follow-ups; the ANS_ slots are the drafted answers and SHEET the one-page sheet. Loaded by a script; additive.
CREATE TABLE IF NOT EXISTS tlc_words (
  deal_id   TEXT NOT NULL REFERENCES tlc_deal(id),
  slot      TEXT NOT NULL CHECK (slot IN ('E1','E2','E3','E4','ANS_MORE','ANS_WHEN','ANS_PRICE','ANS_DONE_BEFORE','ANS_NO_HAPPEN','ANS_YES','ANS_TWO_SOLD','SHEET')),
  subject   TEXT,
  body      TEXT NOT NULL,
  loaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (deal_id, slot)
);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0347_tlc_plan_words');
