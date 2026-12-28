-- A FOUNDER WHO APPLIES ON WESTPEEK.VENTURES REACHES DEAL FLOW (27 Dec 2026).
--
-- Website applications went to email and to Network OS, and never to this app: nobody at the firm
-- could see on Deal flow who had applied. The form server hands each verified submission to
-- `FounderDoor` (src/worker/founderDoorEntrypoint.ts) over a service binding, and this table is what
-- that door was told, word for word, one row per submission.
--
-- WHY ITS OWN TABLE. What a founder types is theirs and is shown to partners on the deal record. It
-- is kept off `canonical_company` (whose one_liner is read into prompts that are not confidential),
-- and the row's key is the form's own submission id, which is what makes a retried hand-off one deal.
--
-- `filing_key` is set only while a submission is being filed, so two submissions for one company
-- arriving at once cannot each create it.

CREATE TABLE IF NOT EXISTS founder_submission (
  submission_id      TEXT PRIMARY KEY,
  form               TEXT NOT NULL CHECK (form IN ('founder_apply','founder_pitch')),
  host               TEXT,
  received_at        TEXT NOT NULL,
  company_name       TEXT NOT NULL,
  founder_name       TEXT,
  founder_email      TEXT,
  website            TEXT,
  city               TEXT,
  description        TEXT,
  primary_customer   TEXT,
  community_leverage TEXT,
  deck_url           TEXT,
  deck_filename      TEXT,
  deck_object_key    TEXT,
  company_id         TEXT REFERENCES canonical_company (id),
  opportunity_id     TEXT REFERENCES investment_opportunity (id),
  work_card_id       TEXT,
  status             TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED','FILED')),
  claimed_at         TEXT NOT NULL,
  filing_key         TEXT,
  filed_at           TEXT,
  firm_scope         TEXT NOT NULL DEFAULT 'west-peek',
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_founder_submission_filing
  ON founder_submission (filing_key) WHERE filing_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_founder_submission_company ON founder_submission (company_id);
CREATE INDEX IF NOT EXISTS idx_founder_submission_opportunity ON founder_submission (opportunity_id);

INSERT OR IGNORE INTO schema_version(migration) VALUES ('0370_founder_submission');
