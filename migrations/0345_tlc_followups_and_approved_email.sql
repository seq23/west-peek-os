-- TLC follow-ups (owner, 24 Dec 2026). Additive only.

-- The words a day 3, 7 or 14 follow-up takes from the database (this repository is public): who we are, what each
-- evening would be. deal_id '' is shared by every brand of the firm; a brand's own row is laid over it. JSON object.

-- EXACTLY WHAT A PARTNER APPROVED: the recipient and the whole payload of a brand email at the moment its card became
-- approved. The send check refuses a brand email that differs from this, or has no row here.
CREATE TABLE IF NOT EXISTS tlc_approved_email (
  request_id   TEXT PRIMARY KEY,
  card_id      TEXT NOT NULL,
  destination  TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  approved_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TRIGGER IF NOT EXISTS tlc_approved_email_on_decide
AFTER UPDATE OF state ON approval_card
WHEN NEW.state = 'approved' AND OLD.state <> 'approved' AND NEW.object_type = 'external_effect_request'
BEGIN
  INSERT OR REPLACE INTO tlc_approved_email (request_id, card_id, destination, payload_json)
  SELECT id, NEW.id, destination, payload_json FROM external_effect_request
   WHERE id = NEW.object_id AND outside_job = 'tlc_brand_sales';
END;

CREATE TRIGGER IF NOT EXISTS tlc_approved_email_on_insert
AFTER INSERT ON approval_card
WHEN NEW.state = 'approved' AND NEW.object_type = 'external_effect_request'
BEGIN
  INSERT OR REPLACE INTO tlc_approved_email (request_id, card_id, destination, payload_json)
  SELECT id, NEW.id, destination, payload_json FROM external_effect_request
   WHERE id = NEW.object_id AND outside_job = 'tlc_brand_sales';
END;

-- What is already approved and has not gone keeps its approval, as it stands today.
INSERT OR IGNORE INTO tlc_approved_email (request_id, card_id, destination, payload_json)
SELECT r.id, a.id, r.destination, r.payload_json
  FROM external_effect_request r
  JOIN approval_card a ON a.object_id = r.id AND a.object_type = 'external_effect_request' AND a.state = 'approved'
 WHERE r.outside_job = 'tlc_brand_sales' AND r.executed_at IS NULL;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0345_tlc_followups_and_approved_email');
