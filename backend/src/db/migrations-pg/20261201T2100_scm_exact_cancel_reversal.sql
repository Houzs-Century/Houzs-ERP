-- 20261201T2100_scm_exact_cancel_reversal.sql
-- REVERSAL: re-run the CREATE OR REPLACE FUNCTION scm.fn_inventory_movement_fifo() block from
--           20261123T0100_scm_reversed_short_out_lot_qty.sql (verbatim), then
--             DROP FUNCTION IF EXISTS scm.fn_restore_reversed_removal(uuid, uuid, text, text, integer);
--             DROP FUNCTION IF EXISTS scm.fn_consume_reversed_addition(uuid, uuid, text, text, integer, text, uuid, text, uuid, uuid);
--           No row is written by this migration, so nothing else to undo. Lots already restored by the
--           new branch stay restored (they are the original lots, at their original cost).
--
-- A cancel puts every unit back exactly the way it came (owner ruling 2026-12-01).
--
-- THE DEFECT
--   A reversing movement names the movement it undoes (inventory_movements.reverses_movement_id),
--   but the FIFO trigger used that only on an IN undoing a non-DO OUT, and then opened ONE new
--   lot at the AVERAGE consumed cost with the OUT's batch: a two-batch stock-out came back as one
--   blended lot, integer division lost sen, and the original lots stayed empty. A reversing OUT
--   (or negative adjustment) ignored the name altogether and drained plain FIFO, so cancelling a
--   receipt could empty an OLDER lot of the same item instead of the lot the receipt created.
--   Only the DO cancel (fn_reverse_do_out / fn_return_do_units_at_cost) restored the exact lots.
--
-- THE FIX (one mechanism, every document)
--   * Undoing a REMOVAL (an IN or +ADJUSTMENT whose reverses_movement_id is an OUT or -ADJUSTMENT
--     in the same warehouse / item / variant, not a DO): the units go back into the very lots that
--     removal consumed (its inventory_lot_consumptions, newest lot first), at those lots' cost and
--     batch, and the consumption rows are deleted (or shrunk on a part reversal) exactly as
--     fn_return_do_units_at_cost does. No lot is minted. A short removal's residual (units that
--     never came out of a lot) still opens no lot, as 20261123T0100. The movement's total cost is
--     what went back; its unit cost is that total over the units restored.
--   * Undoing an ADDITION (an OUT or -ADJUSTMENT whose reverses_movement_id is an IN or
--     +ADJUSTMENT in the same bucket): the units come out of the lot(s) that addition created
--     (inventory_lots.movement_id), and only a residual (that lot was already drawn on) falls back
--     to the old batch-then-plain FIFO. The app's "goods already moved on" guard refuses a cancel
--     before that can happen.
--   * A named movement in ANOTHER warehouse / item / variant keeps the 20261123T0100 behaviour
--     (one lot at the consumed average), and a DO OUT keeps its own path. An unnamed movement is
--     unchanged. The body is 20261123T0100's with only those branches added; signatures, trigger
--     and single-transaction behaviour are unchanged; no existing row is touched.

CREATE OR REPLACE FUNCTION scm.fn_restore_reversed_removal(p_ref uuid, p_warehouse_id uuid, p_item_code text, p_variant_key text, p_qty integer)
 RETURNS TABLE(qty_restored integer, cost_restored bigint)
 LANGUAGE plpgsql
 SET search_path TO 'scm', 'pg_temp'
AS $function$
DECLARE
  v_con  RECORD;
  v_need INTEGER := GREATEST(COALESCE(p_qty, 0), 0);
  v_take INTEGER;
  v_qty  INTEGER := 0;
  v_cost BIGINT  := 0;
BEGIN
  FOR v_con IN
    SELECT c.id, c.lot_id, c.qty_consumed, c.unit_cost_sen
      FROM inventory_lot_consumptions c
      JOIN inventory_lots l ON l.id = c.lot_id
     WHERE c.movement_id = p_ref
       AND c.qty_consumed > 0
       AND l.warehouse_id = p_warehouse_id
       AND l.item_code = p_item_code
       AND COALESCE(l.variant_key, '') = COALESCE(p_variant_key, '')
     ORDER BY l.received_at DESC, l.id DESC, c.id DESC
     FOR UPDATE OF c, l
  LOOP
    EXIT WHEN v_need <= 0;
    v_take := LEAST(v_need, v_con.qty_consumed);
    UPDATE inventory_lots SET qty_remaining = qty_remaining + v_take WHERE id = v_con.lot_id;
    IF v_take >= v_con.qty_consumed THEN
      DELETE FROM inventory_lot_consumptions WHERE id = v_con.id;
    ELSE
      UPDATE inventory_lot_consumptions
         SET qty_consumed   = qty_consumed - v_take,
             total_cost_sen = (qty_consumed - v_take) * COALESCE(unit_cost_sen, 0)
       WHERE id = v_con.id;
    END IF;
    v_qty  := v_qty + v_take;
    v_cost := v_cost + v_take::bigint * COALESCE(v_con.unit_cost_sen, 0);
    v_need := v_need - v_take;
  END LOOP;
  RETURN QUERY SELECT v_qty, v_cost;
END;
$function$;

CREATE OR REPLACE FUNCTION scm.fn_consume_reversed_addition(p_ref uuid, p_warehouse_id uuid, p_item_code text, p_variant_key text, p_qty integer, p_source_doc_type text, p_source_doc_id uuid, p_source_doc_no text, p_movement_id uuid, p_created_by uuid)
 RETURNS TABLE(total_cost_sen integer, qty_short integer)
 LANGUAGE plpgsql
 SET search_path TO 'scm', 'pg_temp'
AS $function$
DECLARE
  v_lot        RECORD;
  v_take       INTEGER;
  v_remaining  INTEGER := GREATEST(COALESCE(p_qty, 0), 0);
  v_total_cost INTEGER := 0;
BEGIN
  FOR v_lot IN
    SELECT id, qty_remaining, unit_cost_sen
      FROM inventory_lots
     WHERE movement_id = p_ref
       AND warehouse_id = p_warehouse_id
       AND item_code = p_item_code
       AND COALESCE(variant_key, '') = COALESCE(p_variant_key, '')
       AND qty_remaining > 0
     ORDER BY received_at DESC, id DESC
     FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_take := LEAST(v_lot.qty_remaining, v_remaining);
    v_total_cost := v_total_cost + (v_take * v_lot.unit_cost_sen);
    v_remaining := v_remaining - v_take;
    UPDATE inventory_lots SET qty_remaining = qty_remaining - v_take WHERE id = v_lot.id;
    INSERT INTO inventory_lot_consumptions (
      lot_id, warehouse_id, item_code, variant_key,
      qty_consumed, unit_cost_sen, total_cost_sen,
      source_doc_type, source_doc_id, source_doc_no, movement_id, created_by
    ) VALUES (
      v_lot.id, p_warehouse_id, p_item_code, p_variant_key,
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
