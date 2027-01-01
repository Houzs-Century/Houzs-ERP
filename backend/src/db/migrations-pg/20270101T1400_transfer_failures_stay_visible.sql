-- 20270101T1400_transfer_failures_stay_visible.sql
-- REVERSAL: deploy the previous Worker first (System Health and the Venture feed read the new
--   columns, the mail sender and the Houzs Connect and Houzs HR sends write them), then
--     DROP TABLE IF EXISTS scm.transfer_log;
--     DROP INDEX IF EXISTS public.idx_email_outbox_open_failures, scm.idx_vp_outbox_open_failures,
--       scm.idx_vp_outbox_last_sent, scm.idx_scan_jobs_open_failures, scm.idx_wa_log_customer;
--     ALTER TABLE public.email_outbox DROP COLUMN IF EXISTS failed_at, DROP COLUMN IF EXISTS closed_at, DROP COLUMN IF EXISTS closed_by;
--     ALTER TABLE scm.venture_portal_outbox DROP COLUMN IF EXISTS closed_at, DROP COLUMN IF EXISTS closed_by, DROP COLUMN IF EXISTS queued_at;
--     ALTER TABLE scm.sync_command DROP COLUMN IF EXISTS closed_at, DROP COLUMN IF EXISTS closed_by;
--     ALTER TABLE scm.scan_jobs DROP COLUMN IF EXISTS closed_at, DROP COLUMN IF EXISTS closed_by;
--     ALTER TABLE scm.connect_payment_pushes DROP COLUMN IF EXISTS closed_at, DROP COLUMN IF EXISTS closed_by;
--     ALTER TABLE public.mail_sync_state DROP COLUMN IF EXISTS failed_messages;
--     NOTIFY pgrst, 'reload schema';
--   Lost with it: who closed which failure, and the record of signals and refused clock records.
--   GRANTS to restore with the table: SELECT, INSERT, UPDATE, DELETE to service_role.
--
-- WHAT THIS CHANGES: adds only. Nullable columns with no default (no table rewrite), five small
--   partial indexes, one empty table. No row is written, no existing column or grant changes.
--   closed_at / closed_by: a person has dealt with this failure. Until then System Health counts it.
--   failed_at: when an email was given up, so a closing covers only what the list showed.
--   queued_at: when a delivery went back into the queue after it was given up, so its age is not
--     counted from the day the row was first made.
--   failed_messages: the mails of a mailbox that could not be saved yet, so they are tried again.
--   transfer_log: one row per signal to Houzs Connect or refused clock record to Houzs HR. It
--     holds no customer name and no phone number.
--
-- RE-RUN: no-op once applied.
--
-- Verified against: staging (minnapsemfzjmtvnnvdd) by the Staging Migrations run named in the PR.

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.email_outbox
  ADD COLUMN IF NOT EXISTS failed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by bigint;

ALTER TABLE scm.venture_portal_outbox
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by bigint,
  ADD COLUMN IF NOT EXISTS queued_at timestamptz;

ALTER TABLE scm.sync_command
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by bigint;

ALTER TABLE scm.scan_jobs
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by bigint;

ALTER TABLE scm.connect_payment_pushes
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by bigint;

ALTER TABLE public.mail_sync_state
  ADD COLUMN IF NOT EXISTS failed_messages text;

CREATE INDEX IF NOT EXISTS idx_email_outbox_open_failures
  ON public.email_outbox (created_at)
  WHERE status = 'failed' AND closed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_vp_outbox_open_failures
  ON scm.venture_portal_outbox (updated_at)
  WHERE status = 'failed' AND closed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_vp_outbox_last_sent
  ON scm.venture_portal_outbox (sent_at DESC)
  WHERE status = 'sent';

CREATE INDEX IF NOT EXISTS idx_scan_jobs_open_failures
  ON scm.scan_jobs (updated_at)
  WHERE status = 'error' AND closed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_wa_log_customer
  ON scm.wa_message_log (created_at DESC)
  WHERE source NOT IN ('connect-sync-cron', 'connect-sync', 'chat-callback', 'board-status-pick');

CREATE TABLE IF NOT EXISTS scm.transfer_log (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    bigint,
  transfer      text        NOT NULL
                CHECK (transfer IN ('connect_signal', 'connect_case_received', 'hris_clock')),
  item_key      text        NOT NULL,
  status        text        NOT NULL
                CHECK (status IN ('pending', 'sent', 'failed', 'refused', 'closed')),
  params        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  reason        text,
  attempts      integer     NOT NULL DEFAULT 0,
  queued_at     timestamptz NOT NULL DEFAULT now(),
  next_try_at   timestamptz,
  sent_at       timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  closed_at     timestamptz,
  closed_by     bigint,
  CONSTRAINT transfer_log_one_per_key UNIQUE (transfer, item_key)
);

CREATE INDEX IF NOT EXISTS idx_transfer_log_open
  ON scm.transfer_log (transfer, status)
  WHERE status IN ('pending', 'failed', 'refused');

ALTER TABLE scm.transfer_log ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE scm.transfer_log TO service_role;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
