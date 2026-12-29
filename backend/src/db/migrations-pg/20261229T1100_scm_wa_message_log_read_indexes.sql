-- 20261229T1100_scm_wa_message_log_read_indexes.sql
-- REVERSAL: drop both indexes; no row, column or grant changes, and no code depends on them:
--   DROP INDEX IF EXISTS scm.idx_wa_log_dp_latest;
--   DROP INDEX IF EXISTS scm.idx_wa_log_failed;
--
-- WHAT THIS CHANGES: two small partial indexes on scm.wa_message_log. Most rows are
-- written by the Connect sync, so a read of the few it needs walks past the rest.
--   idx_wa_log_dp_latest: the newest delivery-planning send per order
--     (scm/lib/delivery-message-latest.ts).
--   idx_wa_log_failed: the newest failed send (routes/systemHealthServices.ts).

CREATE INDEX IF NOT EXISTS idx_wa_log_dp_latest
  ON scm.wa_message_log (doc_no, created_at DESC, id)
  WHERE source = 'delivery-planning';

CREATE INDEX IF NOT EXISTS idx_wa_log_failed
  ON scm.wa_message_log (created_at DESC)
  WHERE NOT success;
