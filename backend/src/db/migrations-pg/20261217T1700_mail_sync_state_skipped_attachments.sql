-- 20261217T1700_mail_sync_state_skipped_attachments.sql
-- REVERSAL: DROP INDEX IF EXISTS public.email_messages_inbound_msgid_uniq;
--   ALTER TABLE public.email_messages DROP COLUMN IF EXISTS skipped_attachments;
--   DROP TABLE IF EXISTS public.mail_sync_state;
--   Revert the code first: routes/mail-inbound.ts and lib/mail-sync-state.ts read
--   the table, routes/mail-center.ts reads and writes the column. GRANTS: none to
--   restore (mail_sync_state is new and is dropped whole; a column or index drop
--   does not touch an ACL).
--
-- WHAT THIS CHANGES:
--   1. mail_sync_state: one row per pulled Google account with the time of its
--      last finished pull, so the sync resumes from there after an outage and the
--      worker can tell the Mail Center admins when a mailbox stops syncing. No RLS
--      (the worker's role is not named in the repo); anon and authenticated are
--      revoked instead, as on ai_usage.
--   2. email_messages.skipped_attachments: JSON list of files the sync left in
--      Gmail because they were over the size cap, shown on the message.
--   3. A unique index so one inbound Message-ID is stored once per company even
--      if two pulls race. Outbound rows are excluded: a mail we sent and were
--      copied on legitimately has one outbound and one inbound row.
-- Houzs conventions: additive, re-runnable; no inner BEGIN/COMMIT. No data rows.

CREATE TABLE IF NOT EXISTS public.mail_sync_state (
  account         text PRIMARY KEY,
  last_attempt_at text,
  last_success_at text,
  last_error      text,
  alerted_at      text,
  created_at      text
);

REVOKE ALL ON public.mail_sync_state FROM anon, authenticated;

ALTER TABLE public.email_messages ADD COLUMN IF NOT EXISTS skipped_attachments text;

CREATE UNIQUE INDEX IF NOT EXISTS email_messages_inbound_msgid_uniq
  ON public.email_messages (company_id, message_id)
  WHERE direction = 'inbound' AND message_id IS NOT NULL;
