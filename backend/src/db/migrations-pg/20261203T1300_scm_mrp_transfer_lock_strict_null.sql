-- 20261203T1300_scm_mrp_transfer_lock_strict_null.sql
-- REVERSAL: re-run the CREATE OR REPLACE FUNCTION scm.fn_stock_transfer_apply block of
--           20261203T1200_scm_stock_transfer_strict_batch.sql verbatim, then:
--             DROP FUNCTION IF EXISTS scm.fn_mrp_transfer_unlock(bigint, uuid);
--             DROP FUNCTION IF EXISTS scm.fn_mrp_transfer_lock(bigint, uuid, integer);
--             DROP TABLE IF EXISTS scm.mrp_transfer_approval_locks;
--             ALTER TABLE scm.stock_transfer_lines DROP COLUMN IF EXISTS strict_batch;
--           (the lock table only ever holds a row while an approval runs; strict_batch only
--           records how an MRP-suggested line was moved, never stock.)
--
-- MRP transfer approvals run one at a time per company, and an unbatched MRP line may not
-- drain a batched lot.
--
-- WHY
--   1. Two people approving MRP transfers at the same moment could both pass the re-check
--      against the same free stock and both create POSTED transfers. The approval now holds a
--      per-company lock row for the re-check and the creates.
--   2. A hard-bound line picked from an unbatched lot was sent without a batch, so the OUT ran
--      plain FIFO over every batch and could drain a batched lot bound to a local order, or one
--      a strict line on the same transfer needed.
--
-- WHAT
--   1. scm.stock_transfer_lines.strict_batch (boolean, default false): the line must draw
--      exactly its batch_no, or unbatched lots when batch_no is NULL. Existing rows: false,
--      unchanged behaviour.
--   2. fn_stock_transfer_apply: "strict_batch": true with no batch now checks that every unit
--      came from unbatched lots, else RAISE and the whole call rolls back. Strict lines with a
--      batch are unchanged; non-strict lines are unchanged.
--   3. scm.mrp_transfer_approval_locks + fn_mrp_transfer_lock / fn_mrp_transfer_unlock: take the
--      company's row (or take over one older than the TTL, a crashed approval) and free it.
--   No existing row is touched.

ALTER TABLE scm.stock_transfer_lines ADD COLUMN IF NOT EXISTS strict_batch boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS scm.mrp_transfer_approval_locks (
  company_id bigint PRIMARY KEY,
  token      uuid NOT NULL,
  locked_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE scm.mrp_transfer_approval_locks ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION scm.fn_mrp_transfer_lock(p_company_id bigint, p_token uuid, p_ttl_seconds integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'scm', 'pg_temp'
AS $function$
BEGIN
  INSERT INTO scm.mrp_transfer_approval_locks (company_id, token, locked_at)
  VALUES (p_company_id, p_token, now())
  ON CONFLICT (company_id) DO UPDATE
     SET token = EXCLUDED.token, locked_at = EXCLUDED.locked_at
   WHERE scm.mrp_transfer_approval_locks.locked_at < now() - make_interval(secs => p_ttl_seconds);
  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION scm.fn_mrp_transfer_unlock(p_company_id bigint, p_token uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'scm', 'pg_temp'
AS $function$
  DELETE FROM scm.mrp_transfer_approval_locks WHERE company_id = p_company_id AND token = p_token;
$function$;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON scm.mrp_transfer_approval_locks TO service_role;
    GRANT EXECUTE ON FUNCTION scm.fn_mrp_transfer_lock(bigint, uuid, integer) TO service_role;
    GRANT EXECUTE ON FUNCTION scm.fn_mrp_transfer_unlock(bigint, uuid) TO service_role;
  END IF;
END
$grant$;

CREATE OR REPLACE FUNCTION scm.fn_stock_transfer_apply block of
--           20261201T1700_scm_stock_transfer_per_lot.sql verbatim (it ignores strict_batch),
--           then: ALTER TABLE scm.stock_transfer_lines DROP COLUMN IF EXISTS batch_no;
--           (the column only records which batch an MRP-suggested line drew; dropping it loses
--           that note, never stock: the movements and lots carry the batch themselves).
--
-- A stock transfer line can name its batch, and then draws exactly that batch.
--
-- WHY
--   MRP now suggests moving stock between Houzs locations instead of buying (owner 2026-12-03).
--   The owner's rule: a sofa set arrives from ONE batch (one dye lot). fn_stock_transfer_apply's
--   payload batch only STEERS the OUT: the FIFO trigger drains that batch first and then falls
--   back to plain FIFO over any batch, so a short batch would silently complete the line from
--   another dye lot.
--
-- WHAT
--   1. scm.stock_transfer_lines.batch_no (nullable): the batch a line was picked from. Manual
--      transfers leave it NULL and behave exactly as before.
--   2. fn_stock_transfer_apply: a line with "strict_batch": true and a batch_no must have its OUT
--      consume exactly qty units of lots carrying that batch; anything else RAISEs, and the whole
--      call (every line, both sides) rolls back. Lines without the flag are unchanged.
--   No existing row is touched.

ALTER TABLE scm.stock_transfer_lines ADD COLUMN IF NOT EXISTS batch_no text;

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
  v_strict   BOOLEAN;
  v_from_b   INTEGER;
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
    -- The payload batch steers which source lots the OUT drains first; with
    -- strict_batch it is also the ONLY batch the OUT may drain, and a strict
    -- line with no batch may drain only unbatched lots.
    v_batch   := NULLIF(v_line->>'batch_no', '');
    v_strict  := COALESCE((v_line->>'strict_batch')::boolean, false);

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

    -- 1b) Strict: every unit must have come from the named batch, or, with no
    --     batch named, from unbatched lots only.
    IF v_strict THEN
      SELECT COALESCE(SUM(c.qty_consumed), 0)::integer
        INTO v_from_b
        FROM scm.inventory_lot_consumptions c
        JOIN scm.inventory_lots l ON l.id = c.lot_id
       WHERE c.movement_id = v_out_id
         AND l.batch_no IS NOT DISTINCT FROM v_batch;
      IF v_from_b <> v_qty THEN
        RAISE EXCEPTION 'strict_batch: % % (%) needs % from % at the source, found %',
          v_line->>'item_code', v_variant, p_source_doc_no, v_qty, COALESCE('batch ' || v_batch, 'unbatched lots'), v_from_b
          USING ERRCODE = 'P0001';
      END IF;
    END IF;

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
    --    (Never reached by a strict line: 1b refused it.)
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

NOTIFY pgrst, 'reload schema';
