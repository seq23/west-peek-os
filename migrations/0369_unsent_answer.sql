-- 0369 · AN OWED ANSWER IS KEPT WHOLE UNTIL IT GOES (27 Dec 2026).
--
-- A partner's question was answered and the email did not go. One row per owed answer, whether the job is still
-- running or the card is blocked on it, tried by one path (`resendUnsentAnswer`). `id` is the mail provider's
-- idempotency key (Resend keeps it 24 hours): `unsure_since` is set while a try may have reached the provider, and
-- past that window no further try is made, a chief of staff checks instead.
CREATE TABLE IF NOT EXISTS unsent_answer (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  firm_scope TEXT NOT NULL,
  question TEXT NOT NULL,
  closes_card INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  tried INTEGER NOT NULL DEFAULT 0,
  next_at TEXT NOT NULL,
  unsure_since TEXT,
  gave_up_at TEXT,
  closed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_unsent_answer_due ON unsent_answer (closed_at, next_at);

-- The cards already waiting on an unsent answer move to the one path. Their first tries carried no key, so any that
-- was not plainly refused (HTTP 4xx) counts as long unsure and goes to a person rather than out a second time.
INSERT OR IGNORE INTO unsent_answer (id, card_id, firm_scope, question, closes_card, payload_json, next_at, unsure_since)
SELECT 'answer/' || c.id || '/before-0369', c.id, c.firm_scope, json_extract(e.payload_json, '$.question'), 1,
       json_object(
         'question', json_extract(e.payload_json, '$.question'),
         'asker', lower(trim(c.requested_by_email)),
         'closesCard', json('true'),
         'routed', json_object(
           'confident', json('true'),
           'answer', json_extract(e.payload_json, '$.answer'),
           'employeeName', json_extract(e.payload_json, '$.employee'),
           'employeeId', json_extract(e.payload_json, '$.employee_id'),
           'reason', json_extract(e.payload_json, '$.reason'),
           'aiRunId', json_extract(e.payload_json, '$.ai_run_id'))),
       strftime('%Y-%m-%dT%H:%M:%fZ','now'),
       CASE WHEN COALESCE(json_extract(e.payload_json, '$.sent_reason'), '') LIKE '%HTTP 4%' THEN NULL ELSE '2000-01-01T00:00:00.000Z' END
  FROM work_card c
  JOIN event_record e ON e.object_type = 'work_card' AND e.object_id = c.id AND e.event_type = 'work_card.question_answer_unsent'
   AND e.rowid = (SELECT MAX(x.rowid) FROM event_record x WHERE x.object_type = 'work_card' AND x.object_id = c.id AND x.event_type = 'work_card.question_answer_unsent')
 WHERE c.state = 'BLOCKED' AND c.block_context = '{"wait":"ANSWER_NOT_SENT"}' AND c.requested_by_email IS NOT NULL;

INSERT OR IGNORE INTO schema_version(migration) VALUES ('0369_unsent_answer');
