-- 0335 · A NAMED PERSON IS SHOWN WITH THEIR ROLE; THE ADDRESS MAY COME FROM ELSEWHERE (owner, 15 Dec 2026: "Loosen the rule").
-- Under 0331 a first email needed one page to show both the person's name and their address, and almost no brand page
-- does, so the must-pitch brands and most listed ones waited for a name that never came. The page now has to show the
-- name with a partnership, brand, marketing, community or events role; the address may come from research or a data
-- source, and NeverBounce must call it valid before email 1, as before. A shared inbox (press@, hello@ …) is never a
-- person. services/tlcNamedPerson.ts holds the rule.
--   · Every page answer the old rule said no to is forgotten, so it is read again under the new one before any send.
--   · Brands waiting for a person are looked for again at the next names search, with the new ask.
--   · tlc_address_guess (owner, 15 Dec 2026: "Build it that way"): when research names the person but finds no address,
--     Wynn works one out from the name and the brand's domain, one NeverBounce check at a time. The one address chosen
--     is kept here: VALID (NeverBounce said so) or CATCHALL (the domain takes everything, so its usual pattern). Only a
--     CATCHALL row lets NeverBounce's "catchall" pass before email 1, and a bounce means that person is not guessed again.
-- Nothing is sent or queued here. No brand contact is written here (public repo).
UPDATE tlc_person_check SET on_page = NULL WHERE on_page = 0;
UPDATE tlc_deal SET name_checked_at = NULL WHERE hold_reason = 'NEEDS_NAME' AND stop_reason IS NULL AND first_sent_at IS NULL;
UPDATE tlc_prospect SET name_checked_at = NULL WHERE promoted_at IS NULL AND dropped_reason IS NULL;
CREATE TABLE IF NOT EXISTS tlc_address_guess (
  email     TEXT PRIMARY KEY,
  name_key  TEXT NOT NULL,
  domain    TEXT NOT NULL,
  pattern   TEXT NOT NULL,
  kind      TEXT NOT NULL CHECK (kind IN ('VALID', 'CATCHALL')),
  chosen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tlc_address_guess_person ON tlc_address_guess (name_key, domain);
INSERT OR IGNORE INTO schema_version (migration) VALUES ('0337_tlc_named_person_by_role');
