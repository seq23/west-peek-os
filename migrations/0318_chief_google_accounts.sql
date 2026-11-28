-- Copied from: seq23/boss-os src/worker/boss/agents/simoneAccounts.ts @ bcd6d75929056b65f89d42b55be8a44162b2cf3b
-- Consent is scoped to the chief's principal. Credential material stays in encrypted KV.
CREATE TABLE chief_google_account (
  principal_id TEXT NOT NULL REFERENCES firm_user(id),
  address TEXT NOT NULL UNIQUE,
  token_ref TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  disconnecting INTEGER NOT NULL DEFAULT 0 CHECK (disconnecting IN (0, 1)),
  PRIMARY KEY (principal_id, address)
);

-- D1 consumes the exact initiating principal's state atomically before any token exchange.
CREATE TABLE chief_google_consent (
  principal_id TEXT NOT NULL REFERENCES firm_user(id),
  state TEXT NOT NULL PRIMARY KEY,
  browser_key TEXT NOT NULL,
  verifier TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0318_chief_google_accounts');
