-- 20261223T1900_scm_reconcile_nets_do_returns.sql
--
-- REVERSAL: re-run, verbatim, the CREATE OR REPLACE FUNCTION blocks of
--   scm.fn_reconcile_uncosted_out (20261204T1200_scm_hard_bound_no_steal.sql) and
--   scm.fn_reconcile_dropship_batch (0307_item_code_unify.sql), then
--   DROP FUNCTION scm.fn_do_bucket_short(uuid, uuid, text, text, text).
--   GRANTS: none to re-apply; the EXECUTE below goes with the new function. No row is touched.
--
-- THE BUG (both companies). Lowering the qty of a shipped DO line, or deleting the
--   line, gives units back to their lots: fn_return_do_units_at_cost removes the
--   consumption and writes a balancing IN; the OUT keeps its original qty. Both
--   reconciles read short = ABS(OUT.qty) - consumed, never saw the IN, and consumed
--   the returned units again: fn_reconcile_uncosted_out on the same edit or a later
--   receipt, fn_reconcile_dropship_batch when the goods of a drop-ship DO, or of a
--   line committed to its PO, arrive. A DO of 2 lowered to 1 was costed at 2, and
--   the lots read one unit below the ledger.
--
-- THE FIX. An OUT is short by no more than its DO is short in the same warehouse +
--   item + variant + batch: OUT qty less units given back less units consumed
--   (fn_do_bucket_short, shared by both). Nothing else in either body changes. A DO
--   with no return is short by exactly what it was before.
--
-- NOT HERE: documents already costed twice keep their figures.
--
-- TS mirror: planUncostedRetrocost in src/scm/lib/oversell-retrocost.ts.
-- Runtime proof: tests-pg/doLineEditCostOnce.pg.test.ts.

CREATE OR REPLACE FUNCTION scm.fn_do_bucket_short(p_do_id uuid, p_warehouse_id uuid, p_item_code text, p_variant_key text, p_batch_no text)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'scm', 'pg_temp'
AS $function$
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
    FROM scm.inventory_movements m
   WHERE m.source_doc_type = 'DO'
     AND m.source_doc_id   = p_do_id
     AND m.movement_type IN ('OUT', 'IN')
     AND m.warehouse_id    = p_warehouse_id
     AND m.item_code       = p_item_code
     AND COALESCE(m.variant_key, '') = COALESCE(p_variant_key, '')
     AND m.batch_no IS NOT DISTINCT FROM p_batch_no;
$function$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION scm.fn_do_bucket_short(uuid, uuid, text, text, text) TO service_role;
  END IF;
END
$$;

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
    /* 20261223T1900: units this DO gave back are not a shortage. */
    v_short := LEAST(v_short, scm.fn_do_bucket_short(
      v_out.source_doc_id, p_warehouse_id, p_product_code, p_variant_key, v_out.batch_no));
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

CREATE OR REPLACE FUNCTION scm.fn_reconcile_dropship_batch(p_warehouse_id uuid, p_product_code text, p_variant_key text, p_batch_no text, p_created_by uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'scm', 'pg_temp'
AS $function$
DECLARE
  v_out         RECORD;
  v_lot         RECORD;
  v_already     INTEGER;
  v_short       INTEGER;
  v_take        INTEGER;
  v_consumed    INTEGER := 0;
BEGIN
  IF p_batch_no IS NULL THEN
    RETURN 0;
  END IF;

  FOR v_out IN
    SELECT m.id, m.qty, m.source_doc_type, m.source_doc_id, m.source_doc_no
      FROM scm.inventory_movements m
     WHERE m.movement_type = 'OUT'
       AND m.warehouse_id  = p_warehouse_id
       AND m.item_code  = p_product_code
       AND COALESCE(m.variant_key, '') = COALESCE(p_variant_key, '')
       AND m.batch_no      = p_batch_no
       AND m.source_doc_type = 'DO'
       AND EXISTS (
         SELECT 1 FROM scm.delivery_orders d
          WHERE d.id = m.source_doc_id
            AND UPPER(COALESCE(d.status::text, '')) <> 'CANCELLED'
            AND (
              d.is_dropship = TRUE
              OR EXISTS (
                SELECT 1 FROM scm.delivery_order_items di
                 WHERE di.delivery_order_id       = d.id
                   AND di.committed_po_batch_no   = p_batch_no
                   AND di.item_code               = p_product_code
                   /* Scoped to the VARIANT too, for symmetry with the OUT loop
                      above (which is variant-keyed). Two lines of one DO can
                      carry the same item_code in different fabrics; without
                      this they cross-claim each other's batch. */
                   AND COALESCE(di.committed_variant_key, '') = COALESCE(p_variant_key, '')
              )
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
    /* 20261223T1900: units this DO gave back are not a shortage. */
    v_short := LEAST(v_short, scm.fn_do_bucket_short(
      v_out.source_doc_id, p_warehouse_id, p_product_code, p_variant_key, p_batch_no));
    CONTINUE WHEN v_short <= 0;

    FOR v_lot IN
      SELECT id, qty_remaining, unit_cost_sen, company_id
        FROM scm.inventory_lots
       WHERE warehouse_id = p_warehouse_id
         AND item_code = p_product_code
         AND COALESCE(variant_key, '') = COALESCE(p_variant_key, '')
         AND batch_no     = p_batch_no
         AND qty_remaining > 0
       ORDER BY received_at ASC, id ASC
       FOR UPDATE
    LOOP
      EXIT WHEN v_short <= 0;
      v_take := LEAST(v_lot.qty_remaining, v_short);

      UPDATE scm.inventory_lots
         SET qty_remaining = qty_remaining - v_take
       WHERE id = v_lot.id;

      INSERT INTO scm.inventory_lot_consumptions (
        lot_id, warehouse_id, item_code, variant_key,
        qty_consumed, unit_cost_sen, total_cost_sen,
        source_doc_type, source_doc_id, source_doc_no, movement_id, created_by,
        company_id
      ) VALUES (
        v_lot.id, p_warehouse_id, p_product_code, p_variant_key,
        v_take, v_lot.unit_cost_sen, v_take * v_lot.unit_cost_sen,
        v_out.source_doc_type, v_out.source_doc_id, v_out.source_doc_no, v_out.id, p_created_by,
        v_lot.company_id
      );

      v_short    := v_short - v_take;
      v_consumed := v_consumed + v_take;
    END LOOP;

    UPDATE scm.inventory_movements m
       SET total_cost_sen = sub.total_cost,
           unit_cost_sen  = CASE WHEN ABS(m.qty) > 0 THEN sub.total_cost / ABS(m.qty) ELSE 0 END
      FROM (
        SELECT COALESCE(SUM(total_cost_sen), 0) AS total_cost
          FROM scm.inventory_lot_consumptions
         WHERE movement_id = v_out.id
      ) sub
     WHERE m.id = v_out.id;
  END LOOP;

  RETURN v_consumed;
END;
$function$;
