-- 0366 — Wren's and Walker's direct line to Simone (owner, 26 Dec 2026).
--
-- WHY. A tech fault a chief cannot fix herself went to the owner as an email. It now goes to Simone in Boss OS, over
-- the service binding that already exists (WP_OS_BOSS_LEDGER). This table is what makes that line never lose an ask:
-- the row is written before the first call, an unreachable Simone leaves it UNSENT and the tick sends it again with
-- the same id, and the answer is read back into the same row. Text is stored AFTER names are masked (simoneAsk.ts).
--
-- One open row per finding: the same fault reported twice is one ask.
-- Additive: one table, two indexes.
CREATE TABLE IF NOT EXISTS chief_simone_ask (
  id              TEXT PRIMARY KEY,
  firm_scope      TEXT NOT NULL,
  chief           TEXT NOT NULL,
  run_id          TEXT NOT NULL,
  finding_key     TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('repair','second_read')),
  repo            TEXT NOT NULL,
  component       TEXT NOT NULL,
  observed        TEXT NOT NULL,
  expected        TEXT NOT NULL,
  proof           TEXT NOT NULL,
  pr              INTEGER,
  head_sha        TEXT,
  state           TEXT NOT NULL DEFAULT 'UNSENT' CHECK (state IN ('UNSENT','QUEUED','RUNNING','DONE','CANNOT','REFUSED')),
  why             TEXT,
  answer_pr       INTEGER,
  verdict         TEXT CHECK (verdict IN ('PASS','FAIL')),
  answer_head_sha TEXT,
  last_error      TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_try_at     TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS chief_simone_ask_open ON chief_simone_ask (finding_key) WHERE state IN ('UNSENT','QUEUED','RUNNING');
CREATE INDEX IF NOT EXISTS chief_simone_ask_due ON chief_simone_ask (state, next_try_at);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0366_chief_simone_ask');
