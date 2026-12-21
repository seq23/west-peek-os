-- 0342: ON-DEMAND BRIEFINGS (weekly and topic) asked of Wren or Walker. ADDITIVE: one new table, nothing existing is touched.
-- A request is a row that outlives the chief's turn: the partner is told "started" when it is inserted, the Mac pipeline moves
-- the status, and a sweep closes any row still open past its deadline as FAILED with the reason, so a briefing that is promised
-- is either delivered or the partner is told by name what stopped. NEVER scheduled: every row is a partner's own request.
-- The row holds the finished briefing text (for the partner's private page) and the named faults; it holds no research task text.
CREATE TABLE IF NOT EXISTS briefing_request (
  id            TEXT PRIMARY KEY,
  firm_scope    TEXT NOT NULL DEFAULT 'west-peek',
  firm_user_id  TEXT NOT NULL REFERENCES firm_user (id),
  chief_id      TEXT NOT NULL CHECK (chief_id IN ('aie_wren', 'aie_walker')),
  kind          TEXT NOT NULL CHECK (kind IN ('weekly', 'topic')),
  topic         TEXT CHECK (topic IS NULL OR length(topic) <= 200),
  window_start  TEXT NOT NULL,
  window_end    TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'RESEARCHING' CHECK (status IN ('RESEARCHING', 'WRITING', 'READY', 'FAILED')),
  stage_note    TEXT CHECK (stage_note IS NULL OR length(stage_note) <= 300),
  deadline_at   TEXT NOT NULL,
  central_day   TEXT NOT NULL CHECK (central_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  headline      TEXT CHECK (headline IS NULL OR length(headline) <= 300),
  one_thing     TEXT CHECK (one_thing IS NULL OR length(one_thing) <= 400),
  body_md       TEXT CHECK (body_md IS NULL OR length(body_md) <= 80000),
  faults_json   TEXT NOT NULL DEFAULT '[]' CHECK (length(faults_json) <= 6000),
  repairs       INTEGER NOT NULL DEFAULT 0 CHECK (repairs BETWEEN 0 AND 3),
  fail_reason   TEXT CHECK (fail_reason IS NULL OR length(fail_reason) <= 400),
  notified_at   TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at   TEXT,
  CHECK (status <> 'READY' OR (body_md IS NOT NULL AND headline IS NOT NULL)),
  CHECK (status <> 'FAILED' OR fail_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_briefing_request_user ON briefing_request (firm_user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_briefing_request_open ON briefing_request (status, deadline_at);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0342_briefing_request');
