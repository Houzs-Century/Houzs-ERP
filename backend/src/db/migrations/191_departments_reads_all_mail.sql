-- 191_departments_reads_all_mail -- D1 test mirror of
-- migrations-pg/20261217T1410_departments_reads_all_mail.
-- 1 = members of this department read every mailbox in Mail Center; 0 = not.
-- Tests set it per fixture; no backfill here.

ALTER TABLE departments ADD COLUMN reads_all_mail INTEGER NOT NULL DEFAULT 0;
