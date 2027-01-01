-- 197 — email_outbox.failed_at: when a mail was given up. closed_at / closed_by: a person has dealt with it (D1 TEST tree).
--
-- The production counterpart is migrations-pg/20270101T1400_transfer_failures_stay_visible.sql.

ALTER TABLE email_outbox ADD COLUMN failed_at text;
ALTER TABLE email_outbox ADD COLUMN closed_at text;
ALTER TABLE email_outbox ADD COLUMN closed_by integer;
