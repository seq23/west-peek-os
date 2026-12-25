-- UNDO of tlc-old-plan-withdraw.sql. It puts back only rows still in the withdrawn state and still unsent.
-- THE SKIPPED REPLY STAYS SKIPPED: nothing goes to that brand (owner's ruling, 24 Dec 2026).
UPDATE tlc_deal SET
  hold_reason = (SELECT b.hold_reason FROM tlc_withdraw_20261224_deal b WHERE b.id = tlc_deal.id),
  next_send_at = (SELECT b.next_send_at FROM tlc_withdraw_20261224_deal b WHERE b.id = tlc_deal.id),
  updated_at = (SELECT b.updated_at FROM tlc_withdraw_20261224_deal b WHERE b.id = tlc_deal.id)
WHERE id IN (SELECT id FROM tlc_withdraw_20261224_deal)
  AND hold_reason = 'WITHDRAWN 2026-12-24: sponsor plan under review' AND first_sent_at IS NULL;
