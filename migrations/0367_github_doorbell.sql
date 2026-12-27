-- The GitHub lane's doorbell (26 Dec 2026, her ask: "ok great i want that setup"): when a queued partner session rang
-- the GitHub runner, and why GitHub refused if it did. Additive; services/runnerKick.ts writes both.
ALTER TABLE subscription_seat_run ADD COLUMN github_rung_at TEXT;
ALTER TABLE subscription_seat_run ADD COLUMN github_ring_error TEXT;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0367_github_doorbell');
