-- 0331 · WYNN WRITES ONLY TO A NAMED PERSON, AND FEBRUARY IS A SMALL FREE PILOT (owner, 13 Dec 2026: "yes fix this").
-- 86 brands were emailed, 72 of them with nobody named, and no sponsor signed. services/tlcNamedPerson.ts holds the rule.
--   · tlc_person_check: is this contact name a person (a model's read, once per name and address), and does the page it
--     came from show the name and the address. No row means not known yet, which is never "yes".
--   · tlc_deal.hold_reason: the brand's emails are held (NEEDS_NAME). A held deal is not live for any other rule.
--   · name_checked_at: when research last looked for a person for this brand (a prospect is never dropped for it).
--   · tlc_event.pilot: a free pilot club. It has no sponsor target, so no topic switch, no go/no-go and no pitching.
-- Additive. No brand contact is written here (public repo).
ALTER TABLE tlc_event ADD COLUMN pilot INTEGER NOT NULL DEFAULT 0 CHECK (pilot IN (0, 1));
ALTER TABLE tlc_deal ADD COLUMN hold_reason TEXT;
ALTER TABLE tlc_deal ADD COLUMN name_checked_at TEXT;
ALTER TABLE tlc_prospect ADD COLUMN name_checked_at TEXT;

CREATE TABLE IF NOT EXISTS tlc_person_check (
  name_key   TEXT NOT NULL,
  email      TEXT NOT NULL,
  is_person  INTEGER CHECK (is_person IS NULL OR is_person IN (0, 1)),
  on_page    INTEGER CHECK (on_page IS NULL OR on_page IN (0, 1)),
  checked_at TEXT NOT NULL,
  PRIMARY KEY (name_key, email)
);

-- FEBRUARY (tlc_2027-02, Thu 11 Feb). Fragrance Lab needs a working perfumer, bottles and scent accords, all paid, so the
-- club takes its stored backup topic, which needs only the guests' own laptops and phones. Only while the backup has not
-- been used or the month already decided; a dropped club is never brought back.
UPDATE tlc_idea SET status = 'ALTERNATIVE', status_month = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status = 'PICKED' AND topic = (SELECT topic FROM tlc_event WHERE id = 'tlc_2027-02' AND status = 'TOPIC_READY'
   AND json_extract(backup_json, '$.topic') IS NOT NULL AND json_extract(backup_json, '$.applied_at') IS NULL AND json_extract(backup_json, '$.kept_at') IS NULL);
UPDATE tlc_idea SET status = 'PICKED', status_month = '2027-02', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE topic = (SELECT json_extract(backup_json, '$.topic') FROM tlc_event WHERE id = 'tlc_2027-02' AND status = 'TOPIC_READY'
   AND json_extract(backup_json, '$.applied_at') IS NULL AND json_extract(backup_json, '$.kept_at') IS NULL);
UPDATE tlc_event
   SET topic = json_extract(backup_json, '$.topic'),
       angle = json_extract(backup_json, '$.angle'),
       packet_json = json_extract(backup_json, '$.packet'),
       sponsor_categories_json = json_extract(backup_json, '$.categories'),
       backup_json = json_set(backup_json, '$.applied_at', strftime('%Y-%m-%dT%H:%M:%fZ','now'), '$.switched_from', topic, '$.why', 'free pilot: the first topic needs a paid perfumer and paid materials')
 WHERE id = 'tlc_2027-02' AND status = 'TOPIC_READY' AND json_extract(backup_json, '$.topic') IS NOT NULL
   AND json_extract(backup_json, '$.applied_at') IS NULL AND json_extract(backup_json, '$.kept_at') IS NULL;
UPDATE tlc_event SET pilot = 1, seats_min = 25, seats_max = 25, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE id = 'tlc_2027-02' AND status NOT IN ('DONE', 'CANCELLED');

-- ONE REPLY DRAFT TO PINECONE (asked the price 4 Nov, priced 10 and 17 Nov, quiet since), on its own thread, inviting them
-- to the free pilot. The next drip pass writes the draft and emails it to Sequoia; nothing goes without her approval.
INSERT OR IGNORE INTO tlc_setting (key, value, set_by, set_at)
SELECT 'brand_pilot_invite:' || r.id, '{"state":"ARMED"}', 'migration 0331', strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM tlc_brand_reply r JOIN tlc_deal d ON d.id = r.deal_id
 WHERE d.brand = 'Pinecone' AND d.stop_reason = 'REPLIED' AND r.state = 'SENT' AND r.kind = 'PROPOSAL'
 ORDER BY r.sent_at DESC LIMIT 1;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0331_tlc_named_person_and_pilot');
