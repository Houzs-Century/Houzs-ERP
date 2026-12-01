-- 20261201T1700_scm_stock_transfer_per_lot.sql
-- REVERSAL: re-run the 0307_item_code_unify.sql body of scm.fn_stock_transfer_apply, verbatim below
--           (uncomment and run as one statement). No data is written here, so nothing else to undo.
--   CREATE OR REPLACE FUNCTION scm.fn_stock_transfer_apply(p_from_warehouse_id uuid, p_to_warehouse_id uuid, p_source_doc_id uuid, p_source_doc_no text, p_company_id bigint, p_performed_by uuid, p_lines jsonb)
--    RETURNS integer
--    LANGUAGE plpgsql
--    SET search_path TO 'scm', 'pg_temp'
--   AS $function$
--   DECLARE
--     v_line     JSONB;
--     v_qty      INTEGER;
--     v_variant  TEXT;
--     v_batch    TEXT;
--     v_out_id   UUID;
--     v_out_qty  INTEGER;
--     v_out_cost INTEGER;
--     v_in_unit  INTEGER;
--     v_moved    INTEGER := 0;
--   BEGIN
--     FOR v_line IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb))
--     LOOP
--       v_qty := FLOOR(COALESCE((v_line->>'qty')::numeric, 0))::integer;
--       CONTINUE WHEN v_qty <= 0;                       -- mirror JS `if (ln.qty <= 0) continue`
--       v_variant := COALESCE(v_line->>'variant_key', '');
--       v_batch   := NULLIF(v_line->>'batch_no', '');   -- '' / absent -> NULL -> plain FIFO
--
--       -- 1) OUT @ source. The AFTER-INSERT FIFO trigger consumes the source lots
--       --    (FOR UPDATE row locks, held to txn end) and stamps this row's
--       --    total_cost_sen via its own UPDATE — visible to us below in this same txn.
--       INSERT INTO scm.inventory_movements (
--         company_id, movement_type, warehouse_id, item_code, variant_key,
--         product_name, qty, source_doc_type, source_doc_id, source_doc_no,
--         batch_no, performed_by, notes
--       ) VALUES (
--         p_company_id, 'OUT', p_from_warehouse_id, v_line->>'item_code', v_variant,
--         v_line->>'product_name', v_qty, 'STOCK_TRANSFER', p_source_doc_id, p_source_doc_no,
--         v_batch, p_performed_by, 'Transfer to warehouse ' || p_to_warehouse_id::text
--       ) RETURNING id INTO v_out_id;
--
--       -- 2) Read the consumed cost the trigger just stamped (same txn sees its own
--       --    writes) and derive the IN unit cost = weighted-avg of the source lots.
--       SELECT qty, COALESCE(total_cost_sen, 0)
--         INTO v_out_qty, v_out_cost
--         FROM scm.inventory_movements
--        WHERE id = v_out_id;
--       v_in_unit := CASE WHEN v_out_qty > 0
--                         THEN round(v_out_cost::numeric / v_out_qty)::integer
--                         ELSE 0 END;
--
--       -- 3) IN @ destination at that cost. The FIFO trigger opens the dest lot with
--       --    the carried cost + batch. If THIS raises, the whole call (including the
--       --    OUT above and every prior line) rolls back — stock is never half-moved.
--       INSERT INTO scm.inventory_movements (
--         company_id, movement_type, warehouse_id, item_code, variant_key,
--         product_name, qty, unit_cost_sen, source_doc_type, source_doc_id, source_doc_no,
--         batch_no, performed_by, notes
--       ) VALUES (
--         p_company_id, 'IN', p_to_warehouse_id, v_line->>'item_code', v_variant,
--         v_line->>'product_name', v_qty, v_in_unit, 'STOCK_TRANSFER', p_source_doc_id, p_source_doc_no,
--         v_batch, p_performed_by, 'Transfer from warehouse ' || p_from_warehouse_id::text
--       );
--
--       v_moved := v_moved + 1;
--     END LOOP;
--
--     RETURN v_moved;
--   END;
--   $function$;
--
-- A stock transfer carries each consumed lot's batch and cost to the destination.
--
-- THE DEFECT
--   fn_stock_transfer_apply wrote ONE destination IN per line with the payload's batch_no and the
--   OUT's weighted-average cost. The JS caller sent a batch only when the source bucket held exactly
--   one batch, so every moved unit got that batch even when some came from unbatched lots; a source
--   with 2+ batches lost the batch entirely; and lots at two prices arrived as one blended price.
--
-- THE FIX
--   After the OUT, read what it consumed (inventory_lot_consumptions joined to inventory_lots) and
--   write one destination IN per (batch, unit cost), the same shape the REPAIR purchase return uses
--   (repairInsAtConsumedCost, #6181). A short OUT's residual arrives unbatched at the consumed average
--   (0 when nothing was consumed). Signature, return value (lines moved) and atomicity are unchanged;
--   the transfer cancel (reverseMovementsCore) already nets per (warehouse, item, variant, batch).
--   No existing row is touched: transfers already posted keep the lots they got.

CREATE OR REPLACE FUNCTION scm.fn_stock_transfer_apply(p_from_warehouse_id uuid, p_to_warehouse_id uuid, p_source_doc_id uuid, p_source_doc_no text, p_company_id bigint, p_performed_by uuid, p_lines jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'scm', 'pg_temp'
AS $function$
DECLARE
  v_line     JSONB;
  v_qty      INTEGER;
  v_variant  TEXT;
  v_batch    TEXT;
  v_out_id   UUID;
  v_lot      RECORD;
  v_in_qty   INTEGER;
  v_in_cost  BIGINT;
  v_moved    INTEGER := 0;
BEGIN
  FOR v_line IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb))
  LOOP
    v_qty := FLOOR(COALESCE((v_line->>'qty')::numeric, 0))::integer;
    CONTINUE WHEN v_qty <= 0;
    v_variant := COALESCE(v_line->>'variant_key', '');
    -- The payload batch only steers which source lots the OUT drains first.
    v_batch   := NULLIF(v_line->>'batch_no', '');

    -- 1) OUT @ source. The AFTER-INSERT FIFO trigger consumes the source lots
    --    (FOR UPDATE, held to txn end) and records each lot it drew in
    --    inventory_lot_consumptions, visible below in this same txn.
    INSERT INTO scm.inventory_movements (
      company_id, movement_type, warehouse_id, item_code, variant_key,
      product_name, qty, source_doc_type, source_doc_id, source_doc_no,
      batch_no, performed_by, notes
    ) VALUES (
      p_company_id, 'OUT', p_from_warehouse_id, v_line->>'item_code', v_variant,
      v_line->>'product_name', v_qty, 'STOCK_TRANSFER', p_source_doc_id, p_source_doc_no,
      v_batch, p_performed_by, 'Transfer to warehouse ' || p_to_warehouse_id::text
    ) RETURNING id INTO v_out_id;

    -- 2) One IN @ destination per (batch, cost) the OUT actually consumed, so
    --    every destination lot carries its source lot's batch and exact cost.
    --    Units drawn from an unbatched lot arrive unbatched.
    v_in_qty  := 0;
    v_in_cost := 0;
    FOR v_lot IN
      SELECT l.batch_no, c.unit_cost_sen, SUM(c.qty_consumed)::integer AS qty
        FROM scm.inventory_lot_consumptions c
        JOIN scm.inventory_lots l ON l.id = c.lot_id
       WHERE c.movement_id = v_out_id
       GROUP BY l.batch_no, c.unit_cost_sen
      HAVING SUM(c.qty_consumed) > 0
       ORDER BY MIN(l.received_at), l.batch_no NULLS LAST, c.unit_cost_sen
    LOOP
      INSERT INTO scm.inventory_movements (
        company_id, movement_type, warehouse_id, item_code, variant_key,
        product_name, qty, unit_cost_sen, source_doc_type, source_doc_id, source_doc_no,
        batch_no, performed_by, notes
      ) VALUES (
        p_company_id, 'IN', p_to_warehouse_id, v_line->>'item_code', v_variant,
        v_line->>'product_name', v_lot.qty, COALESCE(v_lot.unit_cost_sen, 0), 'STOCK_TRANSFER', p_source_doc_id, p_source_doc_no,
        v_lot.batch_no, p_performed_by, 'Transfer from warehouse ' || p_from_warehouse_id::text
      );
      v_in_qty  := v_in_qty + v_lot.qty;
      v_in_cost := v_in_cost + v_lot.qty::bigint * COALESCE(v_lot.unit_cost_sen, 0);
    END LOOP;

    -- 3) A short OUT (the source lots held fewer than the line moved): the
    --    residual has no source lot, so it arrives unbatched at the average of
    --    what was consumed, 0 when nothing was. Quantities always match the line.
    IF v_qty > v_in_qty THEN
      INSERT INTO scm.inventory_movements (
        company_id, movement_type, warehouse_id, item_code, variant_key,
        product_name, qty, unit_cost_sen, source_doc_type, source_doc_id, source_doc_no,
        batch_no, performed_by, notes
      ) VALUES (
        p_company_id, 'IN', p_to_warehouse_id, v_line->>'item_code', v_variant,
        v_line->>'product_name', v_qty - v_in_qty,
        CASE WHEN v_in_qty > 0 THEN round(v_in_cost::numeric / v_in_qty)::integer ELSE 0 END,
        'STOCK_TRANSFER', p_source_doc_id, p_source_doc_no,
        NULL, p_performed_by, 'Transfer from warehouse ' || p_from_warehouse_id::text
      );
    END IF;

    v_moved := v_moved + 1;
  END LOOP;

  RETURN v_moved;
END;
$function$;
