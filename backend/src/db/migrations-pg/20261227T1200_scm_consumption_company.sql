-- 20261227T1200_scm_consumption_company.sql
--
-- A lot draw is booked to the LOT's company. scm.fn_consume_fifo, _batch, _unheld
-- and fn_consume_reversed_addition inserted into inventory_lot_consumptions
-- without company_id, so the column default (company 1) applied to company 2's
-- draws. Each body below is its latest definition plus that one column; quantities
-- and costs are untouched. scm.v_cogs_entries takes its company from the lot.
-- The two reconcile functions already stamp the lot's company. No row is changed
-- here: old rows are backend/scripts/repair-consumption-company.mjs.
--
-- REVERSAL: re-run, verbatim, the CREATE OR REPLACE FUNCTION blocks of
--   fn_consume_fifo and fn_consume_fifo_batch (0307_item_code_unify.sql),
--   fn_consume_fifo_unheld (20261204T1200_scm_hard_bound_no_steal.sql),
--   fn_consume_reversed_addition (20261201T2100_scm_exact_cancel_reversal.sql), and
--   the scm.v_cogs_entries SELECT of 0307 as CREATE OR REPLACE VIEW.
--   GRANTS: none to re-apply; OR REPLACE keeps each object's owner and grants.
--
-- The guard stops the whole file (nothing is replaced) when a live function or the
-- view is not what the migration files say it is.

DO $guard$
DECLARE
  r record;
  p record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('fn_consume_fifo', 'scm.fn_consume_fifo(uuid, text, text, integer, text, uuid, text, uuid, uuid)',
        ARRAY['a0aa6d1a43f1be570b28c4cd197d4534',
              '16ec75bf8b024beffbc0adfd8f262a11']),
      ('fn_consume_fifo_batch', 'scm.fn_consume_fifo_batch(uuid, text, text, integer, text, text, uuid, text, uuid, uuid)',
        ARRAY['bc5e3dfc6827506f2fa94ddd09aed763',
              '022bb00bd58fa7f7e94f93ed67ff72c6']),
      ('fn_consume_fifo_unheld', 'scm.fn_consume_fifo_unheld(uuid, text, text, integer, text, uuid, text, uuid, uuid)',
        ARRAY['0f99a6e531a7775962cfe87ad9f147d4',
              '746b60e0d3197776c67c765211a42e45']),
      ('fn_consume_reversed_addition', 'scm.fn_consume_reversed_addition(uuid, uuid, text, text, integer, text, uuid, text, uuid, uuid)',
        ARRAY['762b66169e64c1325d675a0c8182e17b',
              'fb37b68c19748cb1c0a2860b63e830c3'])
  ) AS t(name, signature, hashes)
  LOOP
    SELECT md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g'))) AS body, prosecdef, proconfig
      INTO p FROM pg_proc WHERE oid = to_regprocedure(r.signature);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'consumption_company: % is missing', r.signature;
    END IF;
    IF NOT p.body = ANY(r.hashes) THEN
      RAISE EXCEPTION 'consumption_company: % has an unexpected body (md5 %), not replaced', r.signature, p.body;
    END IF;
    IF p.prosecdef OR p.proconfig IS DISTINCT FROM ARRAY['search_path=scm, pg_temp'] THEN
      RAISE EXCEPTION 'consumption_company: % has unexpected security settings (definer %, config %)', r.signature, p.prosecdef, p.proconfig;
    END IF;
  END LOOP;
  IF (SELECT reloptions FROM pg_class WHERE oid = to_regclass('scm.v_cogs_entries')) IS NOT NULL THEN
    RAISE EXCEPTION 'consumption_company: scm.v_cogs_entries carries options this file would drop';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION scm.fn_consume_fifo(p_warehouse_id uuid, p_product_code text, p_variant_key text, p_qty_needed integer, p_source_doc_type text, p_source_doc_id uuid, p_source_doc_no text, p_movement_id uuid, p_created_by uuid)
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
    SELECT id, qty_remaining, unit_cost_sen, company_id
      FROM inventory_lots
     WHERE warehouse_id = p_warehouse_id
       AND item_code = p_product_code
       AND variant_key  = p_variant_key
       AND qty_remaining > 0
     ORDER BY received_at ASC, id ASC
     FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_take := LEAST(v_lot.qty_remaining, v_remaining);
    v_total_cost := v_total_cost + (v_take * v_lot.unit_cost_sen);
    v_remaining := v_remaining - v_take;

    UPDATE inventory_lots
       SET qty_remaining = qty_remaining - v_take
     WHERE id = v_lot.id;

    INSERT INTO inventory_lot_consumptions (
      lot_id, warehouse_id, item_code, variant_key,
      qty_consumed, unit_cost_sen, total_cost_sen,
      source_doc_type, source_doc_id, source_doc_no, movement_id, created_by,
      company_id
    ) VALUES (
      v_lot.id, p_warehouse_id, p_product_code, p_variant_key,
      v_take, v_lot.unit_cost_sen, v_take * v_lot.unit_cost_sen,
      p_source_doc_type, p_source_doc_id, p_source_doc_no, p_movement_id, p_created_by,
      v_lot.company_id
    );
  END LOOP;

  RETURN QUERY SELECT v_total_cost, GREATEST(v_remaining, 0);
END;
$function$;

CREATE OR REPLACE FUNCTION scm.fn_consume_fifo_batch(p_warehouse_id uuid, p_product_code text, p_variant_key text, p_qty_needed integer, p_batch_no text, p_source_doc_type text, p_source_doc_id uuid, p_source_doc_no text, p_movement_id uuid, p_created_by uuid)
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
    SELECT id, qty_remaining, unit_cost_sen, company_id
      FROM inventory_lots
     WHERE warehouse_id = p_warehouse_id
       AND item_code = p_product_code
       AND variant_key  = p_variant_key
       AND batch_no     = p_batch_no
       AND qty_remaining > 0
     ORDER BY received_at ASC, id ASC
     FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_take := LEAST(v_lot.qty_remaining, v_remaining);
    v_total_cost := v_total_cost + (v_take * v_lot.unit_cost_sen);
    v_remaining := v_remaining - v_take;

    UPDATE inventory_lots
       SET qty_remaining = qty_remaining - v_take
     WHERE id = v_lot.id;

    INSERT INTO inventory_lot_consumptions (
      lot_id, warehouse_id, item_code, variant_key,
      qty_consumed, unit_cost_sen, total_cost_sen,
      source_doc_type, source_doc_id, source_doc_no, movement_id, created_by,
      company_id
    ) VALUES (
      v_lot.id, p_warehouse_id, p_product_code, p_variant_key,
      v_take, v_lot.unit_cost_sen, v_take * v_lot.unit_cost_sen,
      p_source_doc_type, p_source_doc_id, p_source_doc_no, p_movement_id, p_created_by,
      v_lot.company_id
    );
  END LOOP;

  RETURN QUERY SELECT v_total_cost, GREATEST(v_remaining, 0);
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
    SELECT id, qty_remaining, unit_cost_sen, company_id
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
      source_doc_type, source_doc_id, source_doc_no, movement_id, created_by,
      company_id
    ) VALUES (
      v_lot.id, p_warehouse_id, p_product_code, p_variant_key,
      v_take, v_lot.unit_cost_sen, v_take * v_lot.unit_cost_sen,
      p_source_doc_type, p_source_doc_id, p_source_doc_no, p_movement_id, p_created_by,
      v_lot.company_id
    );
  END LOOP;

  RETURN QUERY SELECT v_total_cost, GREATEST(v_remaining, 0);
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
    SELECT id, qty_remaining, unit_cost_sen, company_id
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
      source_doc_type, source_doc_id, source_doc_no, movement_id, created_by,
      company_id
    ) VALUES (
      v_lot.id, p_warehouse_id, p_item_code, p_variant_key,
      v_take, v_lot.unit_cost_sen, v_take * v_lot.unit_cost_sen,
      p_source_doc_type, p_source_doc_id, p_source_doc_no, p_movement_id, p_created_by,
      v_lot.company_id
    );
  END LOOP;
  RETURN QUERY SELECT v_total_cost, GREATEST(v_remaining, 0);
END;
$function$;

CREATE OR REPLACE VIEW scm.v_cogs_entries AS
 SELECT c.id,
    c.consumed_at,
    c.warehouse_id,
    w.code AS warehouse_code,
    c.item_code,
    c.variant_key,
    c.qty_consumed,
    c.unit_cost_sen,
    c.total_cost_sen,
    c.source_doc_type,
    c.source_doc_no,
    l.received_at AS lot_received_at,
    l.source_doc_no AS lot_source_doc_no,
    l.company_id
   FROM scm.inventory_lot_consumptions c
     JOIN scm.inventory_lots l ON l.id = c.lot_id
     LEFT JOIN scm.warehouses w ON w.id = c.warehouse_id
  ORDER BY c.consumed_at DESC;
