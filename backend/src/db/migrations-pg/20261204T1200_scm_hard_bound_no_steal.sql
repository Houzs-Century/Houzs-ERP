-- 20261204T1200_scm_hard_bound_no_steal.sql
--
-- REVERSAL: re-run, verbatim,
--   the CREATE OR REPLACE FUNCTION scm.fn_inventory_movement_fifo() block of
--     20261201T2100_scm_exact_cancel_reversal.sql, and
--   the CREATE OR REPLACE FUNCTION scm.fn_reconcile_uncosted_out block of
--     20261026T1600_scm_retrocost_no_zero_overwrite.sql;
--   then: DROP FUNCTION IF EXISTS scm.fn_consume_fifo_unheld(uuid, text, text, integer, text, uuid, text, uuid, uuid);
--         DROP FUNCTION IF EXISTS scm.fn_hard_bound_lot_free_qty(uuid, uuid);
--         DROP FUNCTION IF EXISTS scm.fn_hard_bound_held_qty(text, text, uuid);
--   GRANTS: none to re-apply. CREATE OR REPLACE keeps the two replaced functions' grants;
--   the three dropped functions are new here. No row is touched by this migration.
--
-- THE BUG (HC-SO-2610-175; SQUARE PILLOW on HC-SO-010070 / HC-SO-011561).
--   Company 1 (Houzs) hard-binds bedframe, sofa, sofa accessory (fabric_accessory),
--   dining and (SP) mattress: a PO raised from a sales line belongs to that line from
--   start to finish. The allocator honours that. Two lot-level paths did not:
--   1. RETRO-COVER. At goods receipt, fn_reconcile_uncosted_out covers every EARLIER
--      short DO OUT in the bucket from ANY open lot, FIFO. An old DO of SO A that
--      shipped short therefore ate the lot of a PO bought for SO B the moment it
--      arrived. SO B's own batch then reads as gone and B falls back to the pool.
--   2. SHIP FALLBACK. A DO OUT with no batch (or with its own batch, short) falls
--      back to plain product + variant FIFO (fn_consume_fifo), which takes the
--      oldest open lot, also when that lot is another live SO's bound PO.
--
-- THE FIX, company 1 only, the five hard-bound categories only.
--   A lot of a company-1 PO batch is HELD, up to what its owners still need, by every
--   live hard-bound sales line its PO raised (direct PO line, or a stock PO line's
--   allocation slice): line not cancelled, order not CANCELLED / CLOSED, category one
--   of the five, still owed = qty less units on DOs that count as delivered, capped by
--   the PO line's received qty. A document of SO X may take of that batch, in one
--   warehouse + item + variant bucket, only what is on hand beyond what the lines of
--   OTHER sales orders still hold (fn_hard_bound_lot_free_qty).
--   · fn_reconcile_uncosted_out: a company-1 lot gives a short DO OUT only its free
--     qty. What it cannot give stays uncosted and is covered by a free lot later.
--   · fn_inventory_movement_fifo, OUT branch: the plain-FIFO fallback of a company-1
--     DO OUT becomes fn_consume_fifo_unheld (same walk, free qty only). The exact-batch
--     pass (the line's own / committed batch) is unchanged.
--   Everything else is byte-identical: company 2 (its lots have company_id 2, so the
--   free qty is the lot's whole qty), every non-DO OUT, every ADJUSTMENT, every IN.
--
-- DELIBERATE: the PO-line vs sales-line variant mismatch rule (owner 2A) is NOT
--   modelled here; a mismatched PO line still holds. That errs toward protecting the
--   bound batch: the cost of a wrong hold is a DO OUT left uncosted until another lot
--   arrives, never another order's goods.
--
-- TS mirror: backend/src/scm/lib/hard-bound-lot-hold.ts (free qty),
--   oversell-retrocost.ts planUncostedRetrocost and fifo-out-consume.ts planOutConsume;
--   tests/hardBoundNoStealLockstep.test.ts pins the SQL to them.

CREATE OR REPLACE FUNCTION scm.fn_hard_bound_held_qty(p_batch_no text, p_item_code text, p_exclude_do_id uuid)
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
     WHERE po.company_id = 1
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
       AND a.company_id = 1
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
     WHERE s.company_id = 1
       AND COALESCE(s.cancelled, FALSE) = FALSE
       AND UPPER(COALESCE(so.status::text, '')) NOT IN ('CANCELLED', 'CLOSED')
       AND (LOWER(COALESCE(s.item_group::text, '')) IN ('bedframe', 'sofa', 'fabric_accessory', 'dining')
            OR (LOWER(COALESCE(s.item_group::text, '')) = 'mattress' AND COALESCE(s.item_code, '') ~* '\(SP\)\s*$'))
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
  IF v_lot.company_id IS DISTINCT FROM 1 OR v_lot.batch_no IS NULL THEN
    RETURN v_lot.qty_remaining;
  END IF;
  v_held := fn_hard_bound_held_qty(v_lot.batch_no, v_lot.item_code, p_exclude_do_id);
  IF v_held <= 0 THEN
    RETURN v_lot.qty_remaining;
  END IF;
  SELECT COALESCE(SUM(l.qty_remaining), 0)::integer INTO v_onhand
    FROM inventory_lots l
   WHERE l.warehouse_id = v_lot.warehouse_id
     AND l.item_code = v_lot.item_code
     AND COALESCE(l.variant_key, '') = v_lot.variant_key
     AND l.batch_no = v_lot.batch_no
     AND l.company_id = 1
     AND l.qty_remaining > 0;
  RETURN LEAST(v_lot.qty_remaining, GREATEST(0, v_onhand - v_held));
END;
$function$;

CREATE OR REPLACE FUNCTION scm.fn_consume_fifo_unheld(p_warehouse_id uuid, p_product_code text, p_variant_key text, p_qty_needed integer, p_source_doc_type text, p_source_doc_id uuid, p_source_doc_no text, p_movement_id uuid, p_created_by uuid)
 RETURNS TABLE(total_cost_sen integer, qty_short integer)
 LANGUAGE plpgsql
 SET search_path TO 'scm', 'pg_temp'
AS $function$
DECLARE
  v_lot        RECORD;
  v_take       INTEGER;
  v_remaining  INTEGER := p_qty_needed;
  v_total_cost INTEGER := 0;
BEGIN
  FOR v_lot IN
    SELECT id, qty_remaining, unit_cost_sen
      FROM inventory_lots
     WHERE warehouse_id = p_warehouse_id
       AND item_code = p_product_code
       AND variant_key  = p_variant_key
       AND qty_remaining > 0
     ORDER BY received_at ASC, id ASC
     FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    -- fn_consume_fifo, except a lot gives only what no other SO's hard binding holds.
    v_take := LEAST(fn_hard_bound_lot_free_qty(v_lot.id, p_source_doc_id), v_remaining);
    CONTINUE WHEN v_take <= 0;
    v_total_cost := v_total_cost + (v_take * v_lot.unit_cost_sen);
    v_remaining := v_remaining - v_take;

    UPDATE inventory_lots
       SET qty_remaining = qty_remaining - v_take
     WHERE id = v_lot.id;

    INSERT INTO inventory_lot_consumptions (
      lot_id, warehouse_id, item_code, variant_key,
      qty_consumed, unit_cost_sen, total_cost_sen,
      source_doc_type, source_doc_id, source_doc_no, movement_id, created_by
    ) VALUES (
      v_lot.id, p_warehouse_id, p_product_code, p_variant_key,
      v_take, v_lot.unit_cost_sen, v_take * v_lot.unit_cost_sen,
      p_source_doc_type, p_source_doc_id, p_source_doc_no, p_movement_id, p_created_by
    );
  END LOOP;

  RETURN QUERY SELECT v_total_cost, GREATEST(v_remaining, 0);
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
    IF v_short > 0 AND NEW.source_doc_type = 'DO' AND COALESCE(NEW.company_id, 1) = 1 THEN
      -- 20261204: a company-1 DO never falls back into a lot that another live
      -- SO's hard-bound PO still holds; what that leaves short stays uncosted.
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
    GRANT EXECUTE ON FUNCTION scm.fn_hard_bound_held_qty(text, text, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION scm.fn_hard_bound_lot_free_qty(uuid, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION scm.fn_consume_fifo_unheld(uuid, text, text, integer, text, uuid, text, uuid, uuid) TO service_role;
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
    SELECT m.id, m.qty, m.company_id,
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
