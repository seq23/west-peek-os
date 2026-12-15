-- 0335 · A NAMED PERSON IS SHOWN WITH THEIR ROLE; THE ADDRESS MAY COME FROM ELSEWHERE (owner, 15 Dec 2026: "Loosen the rule").
-- Under 0331 a first email needed one page to show both the person's name and their address, and almost no brand page
-- does, so the must-pitch brands and most listed ones waited for a name that never came. The page now has to show the
-- name with a partnership, brand, marketing, community or events role; the address may come from research or a data
-- source, and NeverBounce must call it valid before email 1, as before. A shared inbox (press@, hello@ …) is never a
-- person. services/tlcNamedPerson.ts holds the rule.
--   · Every page answer the old rule said no to is forgotten, so it is read again under the new one before any send.
--   · Brands waiting for a person are looked for again at the next names search, with the new ask.
-- Nothing is sent or queued here. No brand contact is written here (public repo).
UPDATE tlc_person_check SET on_page = NULL WHERE on_page = 0;
UPDATE tlc_deal SET name_checked_at = NULL WHERE hold_reason = 'NEEDS_NAME' AND stop_reason IS NULL AND first_sent_at IS NULL;
UPDATE tlc_prospect SET name_checked_at = NULL WHERE promoted_at IS NULL AND dropped_reason IS NULL;
INSERT OR IGNORE INTO schema_version (migration) VALUES ('0335_tlc_named_person_by_role');
