-- 20261217T1710_scm_c2_bound_no_steal.sql
--
-- REVERSAL: re-run, verbatim, the CREATE OR REPLACE FUNCTION blocks of
--   scm.fn_hard_bound_lot_free_qty and scm.fn_inventory_movement_fifo from
--   20261204T1200_scm_hard_bound_no_steal.sql; then
--   DROP FUNCTION IF EXISTS scm.fn_hard_bound_held_qty(text, text, uuid, integer);
--   GRANTS: none to re-apply. CREATE OR REPLACE keeps the two replaced functions'
--   grants; the 4-argument fn_hard_bound_held_qty is new here. No row is touched.
--
-- WHY (owner 2026-12-17): a 2990 bound order's PO goods cannot be taken by
--   anyone else. 20261204T1200 holds company-1 lots only, so a DO of an old pooled
--   2990 order could FIFO-consume the lot of a PO raised for a 2990 dining line,
--   or for a 2990 bedframe / sofa line on an order created from 2026-12-17
--   (mfg_sales_order_items.c2_order_bound, 20261217T1700).
--
-- THE CHANGE, same rule as isBoundLineForCompany (so-stock-allocation.ts):
--   * fn_hard_bound_held_qty gains a company argument. Company 1 keeps the five
--     categories; company 2 holds for dining, and bedframe / sofa with
--     c2_order_bound. The 3-argument version (company 1) stays as it is for the
--     scripts that call it.
--   * fn_hard_bound_lot_free_qty guards a batched company-1 or company-2 lot, with
--     the lot's own company.
--   * fn_inventory_movement_fifo: the plain-FIFO fallback of a company-2 DO OUT is
--     fn_consume_fifo_unheld too. fn_reconcile_uncosted_out already asks the free
--     qty for every company's lot, so it needs no change.
--   Everything else in the trigger is byte-identical to 20261204T1200.
--
-- TS mirror: src/scm/lib/hard-bound-lot-hold.ts; tests/hardBoundNoStealLockstep.test.ts
--   pins the SQL to it; tests-pg/hardBoundNoSteal.pg.test.ts runs it.

CREATE OR REPLACE FUNCTION scm.fn_hard_bound_held_qty(p_batch_no text, p_item_code text, p_exclude_do_id uuid, p_company_id integer)
 RETURNS integer
 LANGUAGE sql
 SET search_path TO 'scm', 'pg_temp'
AS $function$
  WITH own_so AS (
    SELECT d.so_doc_no AS doc_no
      FROM scm.delivery_orders d
     WHERE d.id = p_exclude_do_id AND d.so_doc_no IS NOT NULL
    UNION
    SELECT s.doc_no
      FROM scm.delivery_order_items di
      JOIN scm.mfg_sales_order_items s ON s.id = di.so_item_id
     WHERE di.delivery_order_id = p_exclude_do_id AND s.doc_no IS NOT NULL
  ),
  po_lines AS (
    SELECT poi.id, poi.so_item_id, COALESCE(poi.received_qty, 0)::numeric AS received_qty
      FROM scm.purchase_orders po
      JOIN scm.purchase_order_items poi ON poi.purchase_order_id = po.id
     WHERE po.company_id = p_company_id
       AND po.po_number = p_batch_no
       AND poi.item_code = p_item_code
       AND COALESCE(poi.received_qty, 0) > 0
  ),
  holders AS (
    SELECT pl.id AS po_item_id, pl.received_qty, pl.so_item_id
      FROM po_lines pl
     WHERE pl.so_item_id IS NOT NULL
    UNION
    SELECT pl.id, pl.received_qty, a.so_item_id
      FROM po_lines pl
      JOIN scm.purchase_order_item_allocations a ON a.purchase_order_item_id = pl.id
     WHERE pl.so_item_id IS NULL
       AND a.so_item_id IS NOT NULL
       AND a.company_id = p_company_id
  ),
  live AS (
    SELECT h.po_item_id, h.received_qty,
           GREATEST(0, COALESCE(s.qty, 0)::numeric - COALESCE((
             SELECT SUM(di.qty)
               FROM scm.delivery_order_items di
               JOIN scm.delivery_orders d ON d.id = di.delivery_order_id
              WHERE di.so_item_id = s.id
                AND UPPER(COALESCE(d.status::text, '')) NOT IN ('DRAFT', 'CANCELLED')
           ), 0)::numeric) AS owed
      FROM holders h
      JOIN scm.mfg_sales_order_items s ON s.id = h.so_item_id
      JOIN scm.mfg_sales_orders so ON so.doc_no = s.doc_no
     WHERE s.company_id = p_company_id
       AND COALESCE(s.cancelled, FALSE) = FALSE
       AND UPPER(COALESCE(so.status::text, '')) NOT IN ('CANCELLED', 'CLOSED')
       AND ((p_company_id = 1
             AND (LOWER(COALESCE(s.item_group::text, '')) IN ('bedframe', 'sofa', 'fabric_accessory', 'dining')
                  OR (LOWER(COALESCE(s.item_group::text, '')) = 'mattress' AND COALESCE(s.item_code, '') ~* '\(SP\)\s*$')))
         OR (p_company_id = 2
             AND (LOWER(COALESCE(s.item_group::text, '')) = 'dining'
                  OR (COALESCE(s.c2_order_bound, FALSE) AND LOWER(COALESCE(s.item_group::text, '')) IN ('bedframe', 'sofa')))))
       AND s.doc_no NOT IN (SELECT o.doc_no FROM own_so o)
  )
  SELECT COALESCE(SUM(LEAST(x.held, x.received_qty)), 0)::integer
    FROM (SELECT po_item_id, MAX(received_qty) AS received_qty, SUM(owed) AS held
            FROM live GROUP BY po_item_id) x;
$function$;

CREATE OR REPLACE FUNCTION scm.fn_hard_bound_lot_free_qty(p_lot_id uuid, p_exclude_do_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'scm', 'pg_temp'
AS $function$
DECLARE
  v_lot    RECORD;
  v_held   INTEGER;
  v_onhand INTEGER;
BEGIN
  SELECT l.warehouse_id, l.item_code, COALESCE(l.variant_key, '') AS variant_key,
         NULLIF(l.batch_no, '') AS batch_no, l.company_id, l.qty_remaining
    INTO v_lot
    FROM inventory_lots l
   WHERE l.id = p_lot_id;
  IF NOT FOUND OR COALESCE(v_lot.qty_remaining, 0) <= 0 THEN
    RETURN 0;
  END IF;
  IF v_lot.company_id IS NULL OR v_lot.company_id NOT IN (1, 2) OR v_lot.batch_no IS NULL THEN
    RETURN v_lot.qty_remaining;
  END IF;
  v_held := fn_hard_bound_held_qty(v_lot.batch_no, v_lot.item_code, p_exclude_do_id, v_lot.company_id::integer);
  IF v_held <= 0 THEN
    RETURN v_lot.qty_remaining;
  END IF;
  SELECT COALESCE(SUM(l.qty_remaining), 0)::integer INTO v_onhand
    FROM inventory_lots l
   WHERE l.warehouse_id = v_lot.warehouse_id
     AND l.item_code = v_lot.item_code
     AND COALESCE(l.variant_key, '') = v_lot.variant_key
     AND l.batch_no = v_lot.batch_no
     AND l.company_id = v_lot.company_id
     AND l.qty_remaining > 0;
  RETURN LEAST(v_lot.qty_remaining, GREATEST(0, v_onhand - v_held));
END;
$function$;

CREATE OR REPLACE FUNCTION scm.fn_inventory_movement_fifo()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'scm', 'pg_temp'
AS $function$
DECLARE
  v_result    RECORD;
  v_fallback  RECORD;
  v_ref       RECORD;
  v_restored  RECORD;
  v_abs_qty   INTEGER;
  v_cost      INTEGER;
  v_short     INTEGER;
  v_avg_cost  INTEGER;
  v_unit_cost INTEGER;
  v_lot_qty   INTEGER;
  v_lot_cost  INTEGER;
  v_same      BOOLEAN := false;
  v_undo_rem  BOOLEAN := false;  -- this movement undoes a removal (OUT / -ADJUSTMENT)
  v_undo_add  BOOLEAN := false;  -- this movement undoes an addition (IN / +ADJUSTMENT)
BEGIN
  -- 20261201T2100: what does this movement undo, if anything, and is it the same bucket?
  IF NEW.reverses_movement_id IS NOT NULL THEN
    SELECT o.movement_type::text AS movement_type, o.qty, o.warehouse_id, o.item_code,
           COALESCE(o.variant_key, '') AS variant_key, o.source_doc_type
      INTO v_ref
      FROM inventory_movements o
     WHERE o.id = NEW.reverses_movement_id;
    IF FOUND THEN
      v_same := v_ref.warehouse_id = NEW.warehouse_id
            AND v_ref.item_code = NEW.item_code
            AND v_ref.variant_key = COALESCE(NEW.variant_key, '');
      v_undo_rem := (v_ref.movement_type = 'OUT' OR (v_ref.movement_type = 'ADJUSTMENT' AND v_ref.qty < 0))
                    AND v_ref.source_doc_type IS DISTINCT FROM 'DO';
      v_undo_add := v_ref.movement_type = 'IN' OR (v_ref.movement_type = 'ADJUSTMENT' AND v_ref.qty > 0);
    END IF;
  END IF;

  IF NEW.movement_type = 'IN' THEN
    v_lot_qty  := NEW.qty;
    v_lot_cost := COALESCE(NEW.unit_cost_sen, 0);
    IF v_undo_rem AND v_same THEN
      -- 20261201T2100: back into the exact lots the removal drew, at their cost
      -- and batch. Nothing is minted; a short removal's residual has no lot.
      SELECT * INTO v_restored
        FROM fn_restore_reversed_removal(NEW.reverses_movement_id, NEW.warehouse_id, NEW.item_code, COALESCE(NEW.variant_key, ''), NEW.qty);
      UPDATE inventory_movements
         SET total_cost_sen = v_restored.cost_restored,
             unit_cost_sen  = CASE WHEN v_restored.qty_restored > 0
                                   THEN round(v_restored.cost_restored::numeric / v_restored.qty_restored)::integer
                                   ELSE 0 END
       WHERE id = NEW.id;
      RETURN NEW;
    END IF;
    -- 20261123T0100 (kept for a named OUT in ANOTHER bucket): open what that OUT
    -- consumed, at what it cost on average; nothing when it took nothing.
    IF v_undo_rem THEN
      SELECT LEAST(NEW.qty, COALESCE(SUM(c.qty_consumed), 0))::int,
             CASE WHEN COALESCE(SUM(c.qty_consumed), 0) > 0
                  THEN (SUM(c.total_cost_sen) / SUM(c.qty_consumed))::int ELSE 0 END
        INTO v_lot_qty, v_lot_cost
        FROM inventory_lot_consumptions c
       WHERE c.movement_id = NEW.reverses_movement_id;
    END IF;
    IF v_lot_qty > 0 THEN
      INSERT INTO inventory_lots (
        warehouse_id, item_code, variant_key, product_name,
        qty_received, qty_remaining, unit_cost_sen,
        received_at, source_doc_type, source_doc_id, source_doc_no,
        movement_id, created_by, batch_no, company_id
      ) VALUES (
        NEW.warehouse_id, NEW.item_code, NEW.variant_key, NEW.product_name,
        v_lot_qty, v_lot_qty, v_lot_cost,
        NEW.created_at,
        NEW.source_doc_type, NEW.source_doc_id, NEW.source_doc_no,
        NEW.id, NEW.performed_by, NEW.batch_no, NEW.company_id
      );
    END IF;
    UPDATE inventory_movements
       SET total_cost_sen = v_lot_qty * v_lot_cost,
           unit_cost_sen  = CASE WHEN v_undo_rem THEN v_lot_cost ELSE unit_cost_sen END
     WHERE id = NEW.id;

  ELSIF NEW.movement_type = 'OUT' THEN
    v_abs_qty := ABS(NEW.qty);
    v_cost  := 0;
    v_short := v_abs_qty;
    IF v_undo_add AND v_same THEN
      -- 20261201T2100: out of the lot(s) the undone addition created first.
      SELECT * INTO v_result
        FROM fn_consume_reversed_addition(
          NEW.reverses_movement_id, NEW.warehouse_id, NEW.item_code, COALESCE(NEW.variant_key, ''), v_short,
          NEW.source_doc_type, NEW.source_doc_id, NEW.source_doc_no, NEW.id, NEW.performed_by);
      v_cost  := v_result.total_cost_sen;
      v_short := v_result.qty_short;
    END IF;
    IF v_short > 0 AND NEW.batch_no IS NOT NULL THEN
      -- Exact dye-lot batch consume first (sofa set stays colour-matched).
      SELECT * INTO v_result
        FROM fn_consume_fifo_batch(
          NEW.warehouse_id, NEW.item_code, NEW.variant_key, v_short, NEW.batch_no,
          NEW.source_doc_type, NEW.source_doc_id, NEW.source_doc_no,
          NEW.id, NEW.performed_by
        );
      v_cost  := v_cost + v_result.total_cost_sen;
      v_short := v_result.qty_short;
    END IF;
    -- 0195 batch-drift fallback, and the plain path for an unbatched OUT: plain
    -- product+variant FIFO for whatever is still owed. Genuine shorts survive
    -- and stay on the 0154 retro-cost path, unchanged.
    IF v_short > 0 AND NEW.source_doc_type = 'DO' AND COALESCE(NEW.company_id, 1) IN (1, 2) THEN
      -- 20261204: a company-1 DO never falls back into a lot that another live
      -- SO's hard-bound PO still holds; what that leaves short stays uncosted.
      -- 20261217 (owner): a company-2 DO too, for 2990's bound lines.
      SELECT * INTO v_fallback
        FROM fn_consume_fifo_unheld(
          NEW.warehouse_id, NEW.item_code, NEW.variant_key, v_short,
          NEW.source_doc_type, NEW.source_doc_id, NEW.source_doc_no,
          NEW.id, NEW.performed_by
        );
      v_cost  := v_cost + v_fallback.total_cost_sen;
      v_short := v_fallback.qty_short;
    ELSIF v_short > 0 THEN
      SELECT * INTO v_fallback
        FROM fn_consume_fifo(
          NEW.warehouse_id, NEW.item_code, NEW.variant_key, v_short,
          NEW.source_doc_type, NEW.source_doc_id, NEW.source_doc_no,
          NEW.id, NEW.performed_by
        );
      v_cost  := v_cost + v_fallback.total_cost_sen;
      v_short := v_fallback.qty_short;
    END IF;
    UPDATE inventory_movements
       SET total_cost_sen = v_cost,
           unit_cost_sen  = CASE WHEN v_abs_qty > 0
                                 THEN v_cost / v_abs_qty
                                 ELSE 0 END
     WHERE id = NEW.id;

  ELSIF NEW.movement_type = 'ADJUSTMENT' THEN
    IF NEW.qty > 0 THEN
      IF v_undo_rem AND v_same THEN
        -- 20261201T2100: a reversed write-off goes back into the lots it drew.
        SELECT * INTO v_restored
          FROM fn_restore_reversed_removal(NEW.reverses_movement_id, NEW.warehouse_id, NEW.item_code, COALESCE(NEW.variant_key, ''), NEW.qty);
        UPDATE inventory_movements
           SET total_cost_sen = v_restored.cost_restored,
               unit_cost_sen  = CASE WHEN v_restored.qty_restored > 0
                                     THEN round(v_restored.cost_restored::numeric / v_restored.qty_restored)::integer
                                     ELSE 0 END
         WHERE id = NEW.id;
        RETURN NEW;
      END IF;

      SELECT CASE WHEN SUM(qty_remaining) > 0
                  THEN SUM(qty_remaining * unit_cost_sen) / SUM(qty_remaining)
                  ELSE 0 END
        INTO v_avg_cost
        FROM inventory_lots
       WHERE warehouse_id = NEW.warehouse_id
         AND item_code = NEW.item_code
         AND variant_key  = NEW.variant_key
         AND qty_remaining > 0;

      v_unit_cost := COALESCE(NULLIF(NEW.unit_cost_sen, 0), v_avg_cost, 0);

      INSERT INTO inventory_lots (
        warehouse_id, item_code, variant_key, product_name,
        qty_received, qty_remaining, unit_cost_sen,
        received_at, source_doc_type, source_doc_id, source_doc_no,
        movement_id, created_by, batch_no, company_id
      ) VALUES (
        NEW.warehouse_id, NEW.item_code, NEW.variant_key, NEW.product_name,
        NEW.qty, NEW.qty, v_unit_cost,
        NEW.created_at,
        NEW.source_doc_type, NEW.source_doc_id, NEW.source_doc_no,
        NEW.id, NEW.performed_by, NEW.batch_no, NEW.company_id
      );
      UPDATE inventory_movements
         SET total_cost_sen = NEW.qty * v_unit_cost,
             unit_cost_sen  = v_unit_cost
       WHERE id = NEW.id;

    ELSIF NEW.qty < 0 THEN
      v_abs_qty := ABS(NEW.qty);
      v_cost  := 0;
      v_short := v_abs_qty;
      IF v_undo_add AND v_same THEN
        SELECT * INTO v_result
          FROM fn_consume_reversed_addition(
            NEW.reverses_movement_id, NEW.warehouse_id, NEW.item_code, COALESCE(NEW.variant_key, ''), v_short,
            NEW.source_doc_type, NEW.source_doc_id, NEW.source_doc_no, NEW.id, NEW.performed_by);
        v_cost  := v_result.total_cost_sen;
        v_short := v_result.qty_short;
      END IF;
      IF v_short > 0 AND NEW.batch_no IS NOT NULL THEN
        SELECT * INTO v_result
          FROM fn_consume_fifo_batch(
            NEW.warehouse_id, NEW.item_code, NEW.variant_key, v_short, NEW.batch_no,
            NEW.source_doc_type, NEW.source_doc_id, NEW.source_doc_no,
            NEW.id, NEW.performed_by
          );
        v_cost  := v_cost + v_result.total_cost_sen;
        v_short := v_result.qty_short;
      END IF;
      IF v_short > 0 THEN
        SELECT * INTO v_fallback
          FROM fn_consume_fifo(
            NEW.warehouse_id, NEW.item_code, NEW.variant_key, v_short,
            NEW.source_doc_type, NEW.source_doc_id, NEW.source_doc_no,
            NEW.id, NEW.performed_by
          );
        v_cost  := v_cost + v_fallback.total_cost_sen;
        v_short := v_fallback.qty_short;
      END IF;
      UPDATE inventory_movements
         SET total_cost_sen = v_cost,
             unit_cost_sen  = CASE WHEN v_abs_qty > 0
                                   THEN v_cost / v_abs_qty
                                   ELSE 0 END
       WHERE id = NEW.id;
    END IF;
    -- NEW.qty = 0 ADJUSTMENT is a no-op.
  END IF;

  RETURN NEW;
END;
$function$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION scm.fn_hard_bound_held_qty(text, text, uuid, integer) TO service_role;
  END IF;
END
$$;
