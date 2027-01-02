-- A MERGED JOB'S EMAILED FILES STAY KNOWN AS ITS OWN (1 Jan 2027, #990 review). A merge leaves the Drive folder behind
-- but moves the attachments, and the private-document check has to read the ones that came over. NULL = the card's own.
ALTER TABLE request_attachment ADD COLUMN merged_from TEXT;
INSERT OR IGNORE INTO schema_version (migration) VALUES ('0402_attachment_merged_from');
