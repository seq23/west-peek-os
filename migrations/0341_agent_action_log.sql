-- 0341: ONE ACTION LOG for the chiefs (Goal 1.5, her pinned idea of 18 Dec 2026: "one action log for all four agents ...
-- every tool call checked against that agent's rules before it runs and written down afterwards, with what it cost").
-- West Peek OS covers Wren and Walker; Simone and Noelle are Boss OS's.
--
-- ADDITIVE and APPEND-ONLY. A call writes a DECIDED row before it runs (allowed or refused, with a named reason) and,
-- when it was allowed, a FINISHED row after. There is NO free-text column: every column is an id, an enum or a number,
-- and the shape CHECKs below make a name, a deal term or a message impossible to store even by a buggy writer.
-- (GLOB '*[^...]*' = "contains a character outside the set".)
CREATE TABLE IF NOT EXISTS agent_action_log (
  id            TEXT PRIMARY KEY,
  firm_scope    TEXT NOT NULL DEFAULT 'west-peek',
  call_id       TEXT NOT NULL,
  phase         TEXT NOT NULL CHECK (phase IN ('DECIDED', 'FINISHED')),
  agent_id      TEXT NOT NULL CHECK (agent_id IN ('aie_wren', 'aie_walker', 'UNATTRIBUTED')),
  run_id        TEXT CHECK (run_id IS NULL OR (length(run_id) BETWEEN 1 AND 80 AND run_id NOT GLOB '*[^A-Za-z0-9_.:-]*')),
  work_card_id  TEXT CHECK (work_card_id IS NULL OR (length(work_card_id) BETWEEN 1 AND 80 AND work_card_id NOT GLOB '*[^A-Za-z0-9_.:-]*')),
  tool          TEXT NOT NULL CHECK (length(tool) BETWEEN 1 AND 40 AND tool NOT GLOB '*[^a-z_]*'),
  kind          TEXT NOT NULL CHECK (kind IN ('read', 'internal', 'outward', 'unknown')),
  target_id     TEXT CHECK (target_id IS NULL OR (length(target_id) BETWEEN 1 AND 80 AND target_id NOT GLOB '*[^A-Za-z0-9_.:-]*')),
  decision      TEXT NOT NULL CHECK (decision IN ('ALLOW', 'DENY')),
  reason        TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 60 AND reason NOT GLOB '*[^A-Z0-9_]*'),
  outcome       TEXT NOT NULL CHECK (outcome IN ('PENDING', 'NOT_RUN', 'OK', 'REFUSED', 'FAILED')),
  outcome_code  TEXT CHECK (outcome_code IS NULL OR (length(outcome_code) BETWEEN 1 AND 60 AND outcome_code NOT GLOB '*[^A-Z0-9_]*')),
  cost_usd      REAL CHECK (cost_usd IS NULL OR cost_usd >= 0),
  cost_basis    TEXT NOT NULL DEFAULT 'NONE' CHECK (cost_basis IN ('NONE', 'AI_RUN_WINDOW', 'UNKNOWN')),
  central_day   TEXT NOT NULL CHECK (central_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (call_id, phase),
  -- a DECIDED row is allowed-and-pending or refused-and-not-run; a FINISHED row only follows an allowed call
  CHECK ((phase = 'DECIDED' AND ((decision = 'ALLOW' AND outcome = 'PENDING') OR (decision = 'DENY' AND outcome = 'NOT_RUN')))
      OR (phase = 'FINISHED' AND decision = 'ALLOW' AND outcome IN ('OK', 'REFUSED', 'FAILED'))),
  -- a cost is only ever written with its basis; UNKNOWN is never a number
  CHECK ((cost_basis = 'AI_RUN_WINDOW' AND cost_usd IS NOT NULL) OR (cost_basis IN ('NONE', 'UNKNOWN') AND cost_usd IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_agent_action_log_day ON agent_action_log (central_day, agent_id);
CREATE INDEX IF NOT EXISTS idx_agent_action_log_run ON agent_action_log (run_id);

CREATE TRIGGER IF NOT EXISTS agent_action_log_reject_update
BEFORE UPDATE ON agent_action_log
BEGIN
  SELECT RAISE(ABORT, 'agent_action_log is append-only: UPDATE rejected');
END;

CREATE TRIGGER IF NOT EXISTS agent_action_log_reject_delete
BEFORE DELETE ON agent_action_log
BEGIN
  SELECT RAISE(ABORT, 'agent_action_log is append-only: DELETE rejected');
END;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0341_agent_action_log');
