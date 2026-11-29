-- THE SITES A CHIEF MAY USE (her yes, 28 Nov 2026: "u need to set up some way for me to add and remove sites at my
-- leisure"). One row per chief and exact origin. Empty by default: a chief's browser reaches nothing until a site is
-- listed here. The owner edits both chiefs' lists; Scooter may also edit Walker's (services/chiefSites.ts).
--   mode READ  read only: the chief opens and reads pages, never clicks or types
--   mode ACT   the chief acts freely inside the site; send/post/pay/delete/accept terms/account settings still need
--              the owner's one tap (services/chiefApprovals.ts)
--   mode ASK   every action waits for the owner's one tap
--   private 1  LP or deal pages: their text is read only on the Claude and Codex seats, never a free route
CREATE TABLE chief_site (
  id TEXT PRIMARY KEY,
  chief_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'READ' CHECK (mode IN ('READ', 'ACT', 'ASK')),
  private INTEGER NOT NULL DEFAULT 0 CHECK (private IN (0, 1)),
  last_used_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (chief_id, origin)
);

-- "Sign in" opens the chief's own Chrome profile on the Mac at that site so the partner signs in by hand. The Mac's
-- claimer collects PENDING rows on its heartbeat and marks each OPENED or FAILED with why.
CREATE TABLE chief_site_sign_in (
  id TEXT PRIMARY KEY,
  chief_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'OPENED', 'FAILED')),
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at TEXT
);
CREATE INDEX idx_chief_site_sign_in_pending ON chief_site_sign_in (status, created_at);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0319_chief_sites');
