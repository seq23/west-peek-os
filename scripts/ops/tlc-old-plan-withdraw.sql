-- WITHDRAW THE OLD PLAN'S WAITING DRAFTS (24 Dec 2026). Read it, run the dry run, then run this once:
--   npx wrangler d1 execute west-peek-os-db --env production --remote --file=scripts/ops/tlc-old-plan-withdraw-dry-run.sql
--   npx wrangler d1 execute west-peek-os-db --env production --remote --file=scripts/ops/tlc-old-plan-withdraw.sql
-- Undo: scripts/ops/tlc-old-plan-withdraw-undo.sql. Nothing is deleted and nothing is sent.
-- It holds eight unsent first drafts (a brand already emailed is left alone) and marks one drafted reply as skipped.
-- The rows as they were are kept in the two tlc_withdraw_20261224_ tables; running this twice keeps the first copy.

CREATE TABLE IF NOT EXISTS tlc_withdraw_20261224_deal (id TEXT PRIMARY KEY, hold_reason TEXT, next_send_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS tlc_withdraw_20261224_reply (id TEXT PRIMARY KEY, state TEXT);

INSERT OR IGNORE INTO tlc_withdraw_20261224_deal (id, hold_reason, next_send_at, updated_at)
SELECT id, hold_reason, next_send_at, updated_at FROM tlc_deal
WHERE id IN ('tld_2a82a98c-3d1e-4c97-9dbe-b0bc71734257','tld_836252e6-f146-44c1-b4d8-542ff9bc59a5','tld_5798f3fe-fdf9-496f-94b8-5a3bae6d213d','tld_2e6841fc-5028-4405-aa17-48285fa133ca','tld_a66976e8-4a65-457b-a875-cc3b2b11ff11','tld_ce81650e-3311-4c83-8d55-356522702ba5','tld_208c1a91-1248-4b7d-8fd5-7aed4654d586','tld_4299672a-e6e5-4ee7-9905-928001644b1f')
  AND first_sent_at IS NULL AND stage = 'PROSPECT' AND hold_reason IS NOT 'WITHDRAWN 2026-12-24: sponsor plan under review';

INSERT OR IGNORE INTO tlc_withdraw_20261224_reply (id, state)
SELECT id, state FROM tlc_brand_reply WHERE id = 'tbr_7b2737b4-37a3-43c6-994f-812259a02ac6' AND state = 'DRAFTED';

UPDATE tlc_deal SET hold_reason = 'WITHDRAWN 2026-12-24: sponsor plan under review', next_send_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE id IN (SELECT id FROM tlc_withdraw_20261224_deal) AND first_sent_at IS NULL AND stage = 'PROSPECT';

UPDATE tlc_brand_reply SET state = 'SKIPPED'
WHERE id = 'tbr_7b2737b4-37a3-43c6-994f-812259a02ac6' AND state = 'DRAFTED';
