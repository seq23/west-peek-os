-- 0333_info_mailbox_may_send.sql — the owner's words, 14 Dec 2026: the West Peek agents "should have 24/7 full time access"
-- to the firm's info mailbox "to send and receive and read". That job joins her Outside email list as Allowed; she can
-- Stop it there. Allowing sends nothing by itself: each email still needs one partner's approval of the exact words.
INSERT OR IGNORE INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB', 'info_inbox', 1, 'Sequoia (14 Dec 2026)');
INSERT OR IGNORE INTO outside_email_audit (id, item_type, item_id, action, changed_by) VALUES ('oea_0333_info_inbox', 'JOB', 'info_inbox', 'ALLOW', 'Sequoia (14 Dec 2026)');
INSERT OR IGNORE INTO schema_version (migration) VALUES ('0333_info_mailbox_may_send');
