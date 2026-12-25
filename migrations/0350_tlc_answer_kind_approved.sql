-- The first answer of each kind waits for her yes (owner ruling 25 Dec 2026). This records the kinds she has
-- approved and sent, so a later answer that speaks to nothing else can go without a per-email yes.
-- Additive only: no existing row is changed.

-- The kinds read from an answer when it was cleared to go without her.
ALTER TABLE tlc_brand_reply ADD COLUMN answer_kinds TEXT;

CREATE TABLE IF NOT EXISTS tlc_answer_kind_approved (
  firm_scope  TEXT NOT NULL,
  kind        TEXT NOT NULL,
  reply_id    TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  PRIMARY KEY (firm_scope, kind)
);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0350_tlc_answer_kind_approved');
