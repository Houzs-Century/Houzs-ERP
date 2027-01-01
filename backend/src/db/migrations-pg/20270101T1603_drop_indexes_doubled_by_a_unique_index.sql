-- 20270101T1603_drop_indexes_doubled_by_a_unique_index.sql
-- REVERSAL: recreate any of them with its production definition:
--   CREATE INDEX acc_bank_lines_stmt ON scm.acc_bank_statement_lines USING btree (statement_id, line_no);
--   CREATE INDEX acc_settlement_rows_batch ON scm.acc_settlement_rows USING btree (batch_id, line_no);
--   CREATE INDEX idx_delivery_day_locks_lookup ON scm.delivery_day_locks USING btree (company_id, warehouse_id, delivery_date);
--   CREATE INDEX idx_crew_do ON scm.delivery_order_crew USING btree (do_id);
--   CREATE INDEX idx_pending_slip_session ON scm.pending_slip_uploads USING btree (upload_session_id);
--   CREATE INDEX idx_warehouse_racks_warehouse ON scm.warehouse_racks USING btree (warehouse_id, rack);
--
-- WHAT THIS CHANGES: drops six plain indexes, each on the same columns, in the same order, as a unique index
--   on the same table (read on production on 2027-01-01). The unique index stays and answers the same reads;
--   five of the six stand behind a unique constraint. No row, column or constraint changes.
-- A pair that is no longer the same stops the file and nothing is dropped. An index already gone is skipped.

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  pair   record;
  same   boolean;
BEGIN
  FOR pair IN
    SELECT * FROM (VALUES
      ('scm.acc_bank_lines_stmt',           'scm.acc_bank_line_once'),
      ('scm.acc_settlement_rows_batch',     'scm.acc_settlement_row_line'),
      ('scm.idx_delivery_day_locks_lookup', 'scm.delivery_day_locks_uq'),
      ('scm.idx_crew_do',                   'scm.delivery_order_crew_do_id_key'),
      ('scm.idx_pending_slip_session',      'scm.pending_slip_uploads_upload_session_id_unique'),
      ('scm.idx_warehouse_racks_warehouse', 'scm.warehouse_racks_warehouse_rack_key')
    ) AS v(copy, kept)
  LOOP
    CONTINUE WHEN to_regclass(pair.copy) IS NULL;
    SELECT k.indisunique AND k.indisvalid AND k.indisready AND NOT c.indisunique
           AND k.indrelid = c.indrelid AND k.indnkeyatts = c.indnkeyatts
           AND k.indkey = c.indkey AND k.indclass = c.indclass
           AND k.indcollation = c.indcollation AND k.indoption = c.indoption
           AND k.indexprs IS NULL AND c.indexprs IS NULL AND k.indpred IS NULL AND c.indpred IS NULL
      INTO same
      FROM pg_index c JOIN pg_index k ON k.indexrelid = to_regclass(pair.kept)
     WHERE c.indexrelid = to_regclass(pair.copy);
    IF same IS NOT TRUE THEN
      RAISE EXCEPTION '% is not a copy of the unique index %. Nothing was dropped.', pair.copy, pair.kept;
    END IF;
  END LOOP;
END $$;

DROP INDEX IF EXISTS scm.acc_bank_lines_stmt;
DROP INDEX IF EXISTS scm.acc_settlement_rows_batch;
DROP INDEX IF EXISTS scm.idx_delivery_day_locks_lookup;
DROP INDEX IF EXISTS scm.idx_crew_do;
DROP INDEX IF EXISTS scm.idx_pending_slip_session;
DROP INDEX IF EXISTS scm.idx_warehouse_racks_warehouse;
