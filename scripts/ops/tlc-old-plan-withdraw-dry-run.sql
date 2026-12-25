-- DRY RUN of tlc-old-plan-withdraw.sql: reads only, changes nothing.
SELECT 'drafts that would be held' AS what, COUNT(*) AS rows_that_would_change FROM tlc_deal
WHERE id IN ('tld_2a82a98c-3d1e-4c97-9dbe-b0bc71734257','tld_836252e6-f146-44c1-b4d8-542ff9bc59a5','tld_5798f3fe-fdf9-496f-94b8-5a3bae6d213d','tld_2e6841fc-5028-4405-aa17-48285fa133ca','tld_a66976e8-4a65-457b-a875-cc3b2b11ff11','tld_ce81650e-3311-4c83-8d55-356522702ba5','tld_208c1a91-1248-4b7d-8fd5-7aed4654d586','tld_4299672a-e6e5-4ee7-9905-928001644b1f')
  AND first_sent_at IS NULL AND stage = 'PROSPECT' AND hold_reason IS NOT 'WITHDRAWN 2026-12-24: sponsor plan under review'
UNION ALL
SELECT 'replies that would be skipped', COUNT(*) FROM tlc_brand_reply WHERE id = 'tbr_7b2737b4-37a3-43c6-994f-812259a02ac6' AND state = 'DRAFTED';
