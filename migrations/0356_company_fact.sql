-- Company facts a chief was told by a partner (25 Dec 2026). Dated, add-only: a fact is written once and is never
-- changed or removed. A correction is a newer fact. These are West Peek OS's own rows, not the company brain in
-- Boss OS, which West Peek OS only reads.
CREATE TABLE IF NOT EXISTS company_fact (
  id            TEXT PRIMARY KEY,
  firm_scope    TEXT NOT NULL DEFAULT 'west-peek',
  brain         TEXT NOT NULL CHECK (brain IN ('west-peek', 'west-peek-ventures')),
  body          TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 3 AND 500),
  told_by_email TEXT NOT NULL,
  written_by    TEXT NOT NULL,
  work_card_id  TEXT,
  run_id        TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (firm_scope, brain, body)
);

-- A repeat is dropped before it lands, so INSERT OR REPLACE cannot swap an old row out (a REPLACE conflict removes
-- the old row without running the delete trigger below).
CREATE TRIGGER IF NOT EXISTS company_fact_no_replace BEFORE INSERT ON company_fact
WHEN EXISTS (SELECT 1 FROM company_fact WHERE id = NEW.id OR (firm_scope = NEW.firm_scope AND brain = NEW.brain AND body = NEW.body))
BEGIN
  SELECT RAISE(IGNORE);
END;

CREATE TRIGGER IF NOT EXISTS company_fact_no_update BEFORE UPDATE ON company_fact
BEGIN
  SELECT RAISE(ABORT, 'COMPANY_FACT_ADD_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS company_fact_no_delete BEFORE DELETE ON company_fact
BEGIN
  SELECT RAISE(ABORT, 'COMPANY_FACT_ADD_ONLY');
END;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0356_company_fact');
