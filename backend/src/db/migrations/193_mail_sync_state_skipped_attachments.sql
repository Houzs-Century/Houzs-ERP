-- 193_mail_sync_state_skipped_attachments -- D1 test mirror of
-- migrations-pg/20261217T1700_mail_sync_state_skipped_attachments.

CREATE TABLE IF NOT EXISTS mail_sync_state (
  account         TEXT PRIMARY KEY,
  last_attempt_at TEXT,
  last_success_at TEXT,
  last_error      TEXT,
  alerted_at      TEXT,
  created_at      TEXT
);

ALTER TABLE email_messages ADD COLUMN skipped_attachments TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS email_messages_inbound_msgid_uniq
  ON email_messages (company_id, message_id)
  WHERE direction = 'inbound' AND message_id IS NOT NULL;
