-- Wren's full answer to a brand on the sponsor plan (additive only).
-- draft_card_id: the Wren card that is writing this answer. wren_answer_json: her read of their message and why she wrote what she wrote.
ALTER TABLE tlc_brand_reply ADD COLUMN draft_card_id TEXT;
ALTER TABLE tlc_brand_reply ADD COLUMN wren_answer_json TEXT;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0374_sponsor_wren_answer');
