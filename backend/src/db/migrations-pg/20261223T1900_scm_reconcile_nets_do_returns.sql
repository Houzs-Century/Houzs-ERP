-- 20261223T1900_scm_reconcile_nets_do_returns.sql
--
-- REVERSAL: re-run, verbatim, the CREATE OR REPLACE FUNCTION
--   scm.fn_reconcile_uncosted_out block of 20261204T1200_scm_hard_bound_no_steal.sql.
--   GRANTS: none to re-apply (CREATE OR REPLACE keeps them). No row is touched.
--
-- THE BUG (both companies). Lowering the qty of a shipped DO line, or deleting the
--   line, gives units back to their lots: fn_return_do_units_at_cost removes the
--   consumption and writes a balancing IN; the OUT keeps its original qty. The
--   resync then calls fn_reconcile_uncosted_out, which read short = ABS(OUT.qty) -
--   consumed, never saw the IN, and consumed the returned units again. A DO of 2
--   lowered to 1 stayed costed at 2, and the lots read one unit below the ledger.
--   Every later receipt or edit in the bucket could do the same.
--
-- THE FIX. An OUT is short by no more than its DO is short in the same warehouse +
--   item + variant + batch: OUT qty less units given back less units consumed.
--   Nothing else in the body changes: same eligible OUTs, same lot walk, same
--   hard-bound free qty, same strict-batch exclusion. A DO with no return is
--   short by exactly what it was before.
--
-- NOT HERE: documents already costed twice keep their figures.
--
-- TS mirror: planUncostedRetrocost in src/scm/lib/oversell-retrocost.ts.
-- Runtime proof: tests-pg/doLineEditCostOnce.pg.test.ts.

CREATE OR REPLACE FUNCTION scm.fn_reconcile_uncosted_out(p_warehouse_id uuid, p_product_code text, p_variant_key text, p_before_ts timestamp with time zone, p_created_by uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'scm', 'pg_temp'
AS $function$
DECLARE
  v_out       RECORD;
  v_lot       RECORD;
  v_already   INTEGER;
  v_short     INTEGER;
  v_do_short  INTEGER;
  v_take      INTEGER;
  v_consumed  INTEGER := 0;
  v_added_sen BIGINT;
BEGIN
  FOR v_out IN
    SELECT m.id, m.qty, m.company_id, m.batch_no,
           m.source_doc_type, m.source_doc_id, m.source_doc_no
      FROM scm.inventory_movements m
     WHERE m.movement_type   = 'OUT'
       AND m.warehouse_id     = p_warehouse_id
       AND m.item_code     = p_product_code
       AND COALESCE(m.variant_key, '') = COALESCE(p_variant_key, '')
       AND m.source_doc_type  = 'DO'
       AND m.created_at       < p_before_ts
       AND EXISTS (
         SELECT 1 FROM scm.delivery_orders d
          WHERE d.id = m.source_doc_id
            AND COALESCE(d.is_dropship, FALSE) = FALSE
            AND UPPER(COALESCE(d.status::text, '')) <> 'CANCELLED'
       )
       /* The mirror exclusion — STRICT-BATCH LINES ONLY (see the header). A
          committed SOFA OUT belongs to the batched reconcile, because costing it
          from an arbitrary lot means another dye lot. A committed MATTRESS OUT
          has no dye lot to protect and MUST stay repairable here, or a cancelled
          / re-raised PO would strand its COGS at RM0 for good — which is what
          this migration exists to stop, not to cause. */
       AND NOT (
         m.batch_no IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM scm.delivery_order_items di
            WHERE di.delivery_order_id     = m.source_doc_id
              AND di.committed_po_batch_no = m.batch_no
              AND di.item_code             = m.item_code
              AND COALESCE(di.committed_variant_key, '') = COALESCE(m.variant_key, '')
              AND di.committed_batch_strict = TRUE
         )
       )
     ORDER BY m.created_at ASC, m.id ASC
     FOR UPDATE OF m
  LOOP
    SELECT COALESCE(SUM(qty_consumed), 0) INTO v_already
      FROM scm.inventory_lot_consumptions
     WHERE movement_id = v_out.id;
    v_short := ABS(v_out.qty) - v_already;
    CONTINUE WHEN v_short <= 0;
    /* 20261223T1900: units this DO gave back (fn_return_do_units_at_cost: the OUT
       keeps its qty, a balancing IN is written, the consumption goes) are not a
       shortage. The DO is short in this bucket only by what it still has out less
       what it already consumed. */
    SELECT COALESCE(SUM(
             CASE WHEN m.movement_type = 'OUT' THEN
               ABS(m.qty) - COALESCE((SELECT SUM(c.qty_consumed)
                                        FROM scm.inventory_lot_consumptions c
                                       WHERE c.movement_id = m.id), 0)
             ELSE
               /* An old return that opened a lot of its own put its units THERE and
                  left the OUT's consumption in place: only units with no such lot
                  behind them came off the OUT. */
               - GREATEST(0, m.qty - COALESCE((SELECT SUM(l.qty_remaining + COALESCE((
                                                 SELECT SUM(c.qty_consumed)
                                                   FROM scm.inventory_lot_consumptions c
                                                  WHERE c.lot_id = l.id), 0))
                                                 FROM scm.inventory_lots l
                                                WHERE l.movement_id = m.id), 0))
             END), 0)::integer
      INTO v_do_short
      FROM scm.inventory_movements m
     WHERE m.source_doc_type = 'DO'
       AND m.source_doc_id   = v_out.source_doc_id
       AND m.movement_type IN ('OUT', 'IN')
       AND m.warehouse_id    = p_warehouse_id
       AND m.item_code       = p_product_code
       AND COALESCE(m.variant_key, '') = COALESCE(p_variant_key, '')
       AND m.batch_no IS NOT DISTINCT FROM v_out.batch_no;
    v_short := LEAST(v_short, v_do_short);
    CONTINUE WHEN v_short <= 0;
    v_added_sen := 0;
    FOR v_lot IN
      SELECT id, qty_remaining, unit_cost_sen, company_id
        FROM scm.inventory_lots
       WHERE warehouse_id = p_warehouse_id
         AND item_code = p_product_code
         AND COALESCE(variant_key, '') = COALESCE(p_variant_key, '')
         AND company_id   = v_out.company_id
         AND qty_remaining > 0
       ORDER BY received_at ASC, id ASC
       FOR UPDATE
    LOOP
      EXIT WHEN v_short <= 0;
      -- 20261204: a company-1 lot gives only what no other SO's hard binding holds;
      -- the rest of the short stays uncosted until a free lot arrives.
      v_take := LEAST(fn_hard_bound_lot_free_qty(v_lot.id, v_out.source_doc_id), v_short);
      CONTINUE WHEN v_take <= 0;

      UPDATE scm.inventory_lots
         SET qty_remaining = qty_remaining - v_take
       WHERE id = v_lot.id;

      INSERT INTO scm.inventory_lot_consumptions (
        lot_id, warehouse_id, item_code, variant_key,
        qty_consumed, unit_cost_sen, total_cost_sen,
        source_doc_type, source_doc_id, source_doc_no, movement_id, created_by,
        company_id
      ) VALUES (
        v_lot.id, p_warehouse_id, p_product_code, COALESCE(p_variant_key, ''),
        v_take, v_lot.unit_cost_sen, v_take * v_lot.unit_cost_sen,
        v_out.source_doc_type, v_out.source_doc_id, v_out.source_doc_no,
        v_out.id, p_created_by, v_lot.company_id
      );

      v_short    := v_short - v_take;
      v_consumed := v_consumed + v_take;
      v_added_sen := v_added_sen + v_take::BIGINT * COALESCE(v_lot.unit_cost_sen, 0);
    END LOOP;

    IF v_added_sen > 0 THEN
      UPDATE scm.inventory_movements m
         SET total_cost_sen = COALESCE(m.total_cost_sen, 0) + v_added_sen,
             unit_cost_sen  = CASE WHEN ABS(m.qty) > 0
                                   THEN (COALESCE(m.total_cost_sen, 0) + v_added_sen) / ABS(m.qty) ELSE 0 END
       WHERE m.id = v_out.id;
    END IF;
  END LOOP;

  RETURN v_consumed;
END;
$function$;
