-- 0349 · PAGE ANSWERS ARE READ AGAIN UNDER THE WIDER ROLE WORDS AND PLAIN PAGE TEXT (25 Dec 2026).
-- Two changes to services/tlcNamedPerson.ts made old "not on the page" answers stale: a small brand's founder, owner,
-- CEO or president now counts as a fitting role (#837), and the page's markup is stripped before the name and role
-- are measured apart (a press release's media-contact block held name and title 300 characters of markup apart).
-- As in 0337, every page answer that said no is forgotten, so it is read again before any send. Nothing is sent,
-- queued or written to a deal here.
UPDATE tlc_person_check SET on_page = NULL WHERE on_page = 0;
INSERT OR IGNORE INTO schema_version (migration) VALUES ('0349_tlc_person_check_reread');
