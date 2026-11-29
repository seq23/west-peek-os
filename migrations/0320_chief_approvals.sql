-- ONE-TAP APPROVALS FOR A CHIEF'S ACTIONS (her yes, 28 Nov 2026). A chief's send, post, pay, delete, accept terms,
-- account setting, Ask-me-first site action or a managed agent's limit change waits here for the owner's one tap.
-- The emailed link is signed, single use and expiring, and the row is bound to the exact action's hash and the chief:
-- a changed action, another chief, a replay or a forged link is refused (services/chiefApprovals.ts). A pay is never
-- carried out, approved or not.
CREATE TABLE chief_action_approval (
  id TEXT PRIMARY KEY,
  chief_id TEXT NOT NULL,
  work_card_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('send', 'post', 'pay', 'delete', 'accept_terms', 'account_settings', 'site_action', 'agent_limits')),
  action_hash TEXT NOT NULL,
  action_json TEXT NOT NULL,
  what TEXT NOT NULL,
  -- Walker's actions on Scooter's things are also bound to the one email of Scooter's that allowed the turn.
  yes_message_id TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'USED', 'REFUSED', 'DECLINED')),
  refused_reason TEXT,
  decided_at TEXT,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_chief_action_approval_hash ON chief_action_approval (chief_id, action_hash, status);

-- Each action Walker takes under one Scooter email, once: the same action again under the same yes is refused.
CREATE TABLE chief_yes_use (
  message_id TEXT NOT NULL,
  action_hash TEXT NOT NULL,
  chief_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (message_id, action_hash)
);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0320_chief_approvals');
