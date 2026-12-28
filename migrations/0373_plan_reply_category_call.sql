-- Sponsor PR E, panel 21: what a model read this reply's brand to be, when the reply came in. 'NONE' is an ordinary
-- category. Anything else (NULL on rows from before this column included) never goes without her.
ALTER TABLE tlc_brand_reply ADD COLUMN category_call TEXT;
INSERT OR IGNORE INTO schema_version (migration) VALUES ('0373_plan_reply_category_call');
