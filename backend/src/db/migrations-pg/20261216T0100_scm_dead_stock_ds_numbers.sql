-- 20261216T0100_scm_dead_stock_ds_numbers.sql
-- REVERSAL: re-run the CREATE OR REPLACE FUNCTION scm.fn_stock_transfer_apply block of
--           20261203T1300_scm_mrp_transfer_lock_strict_null.sql verbatim, then:
--             DROP TABLE IF EXISTS scm.dead_stock_tags;
--             DROP TABLE IF EXISTS scm.dead_stock_seen;
--             ALTER TABLE scm.stock_transfer_lines DROP COLUMN IF EXISTS relabel_batch_no;
--           The DS lots already relabelled keep their DS batch_no (stock is never rewritten by a
--           reversal); cancel their stock transfers first if the original batches must come back.
--           GRANTS: CREATE OR REPLACE keeps fn_stock_transfer_apply's grants; the dropped table's
--           grant goes with it.
--
-- DS numbers for dead and found stock (owner 2026-12-15).
--
-- WHY
--   Staff tidy dead sofas and bedframes (and stock found in the warehouse) by giving each piece
--   its own number, DS001, DS002, ..., printing a sticker and recording its rack. MRP then binds
--   that piece to an order exactly as it binds a PO batch today, and the order says "take DS014
--   at rack L16.2". The DS number IS the lot's batch_no, so FIFO, DO picking, returns, stock
--   takes and transfers carry it with no new path.
--
-- WHAT
--   1. scm.dead_stock_tags: one row per numbered piece (company, ds_no unique per company,
--      item, variant, where it was numbered, rack, the batch it was relabelled from, the
--      stock transfer or adjustment that made it, ACTIVE / VOID, when its sticker was printed).
--      set_key groups the pieces of one sofa set (the source batch they were relabelled from)
--      so MRP can still match a whole set from one dye lot. so_item_id: a sales-order line staff
--      allocated this piece to by hand (Allocate DS on the order); the allocator gives the piece
--      to that line first and to no other order until it is released. condition: GOOD /
--      MINOR_DEFECT / DAMAGED; a DAMAGED piece is never given to an order by MRP or the allocator.
--   2. scm.stock_transfer_lines.relabel_batch_no: the line moves one unit out of its source
--      batch and brings it in under this batch (the DS number). The source and destination
--      warehouse may be the same.
--   3. fn_stock_transfer_apply: a payload line with "relabel_to" writes its IN rows under that
--      batch instead of the source lot's, and refuses a consignment lot (supplier-owned stock
--      is recognised by its PC Order / PC Receive batch; renaming it would make it look owned).
--      Every other line is byte-identical to 20261203T1300.
--   4. scm.dead_stock_seen: the day each dead piece (warehouse, item, variant, batch) was first
--      seen in the dead list, written once and never moved, for "New this week".
--   No existing row is touched.

CREATE TABLE IF NOT EXISTS scm.dead_stock_tags (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       bigint      NOT NULL,
  ds_no            text        NOT NULL CHECK (length(ds_no) > 0),
  item_code        text        NOT NULL,
  variant_key      text        NOT NULL DEFAULT '',
  product_name     text,
  warehouse_id     uuid        NOT NULL,
  rack_id          uuid,
  source_batch_no  text,
  set_key          text,
  source_doc_type  text        NOT NULL CHECK (source_doc_type IN ('STOCK_TRANSFER', 'ADJUSTMENT')),
  source_doc_id    uuid        NOT NULL,
  source_doc_no    text        NOT NULL,
  status           text        NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'VOID')),
  void_reason      text,
  voided_at        timestamptz,
  printed_at       timestamptz,
  print_count      integer     NOT NULL DEFAULT 0,
  condition        text        NOT NULL DEFAULT 'GOOD' CHECK (condition IN ('GOOD', 'MINOR_DEFECT', 'DAMAGED')),
  so_item_id       uuid,
  allocated_at     timestamptz,
  allocated_by     uuid,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, ds_no)
);
CREATE INDEX IF NOT EXISTS dead_stock_tags_source_doc_idx ON scm.dead_stock_tags (company_id, source_doc_id);
CREATE INDEX IF NOT EXISTS dead_stock_tags_so_item_idx ON scm.dead_stock_tags (so_item_id) WHERE so_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS dead_stock_tags_status_idx ON scm.dead_stock_tags (company_id, status, created_at DESC);
ALTER TABLE scm.dead_stock_tags ENABLE ROW LEVEL SECURITY;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON scm.dead_stock_tags TO service_role;
  END IF;
END
$grant$;

CREATE TABLE IF NOT EXISTS scm.dead_stock_seen (
  company_id  bigint NOT NULL,
  piece_key   text   NOT NULL,
  first_seen  date   NOT NULL DEFAULT CURRENT_DATE,
  PRIMARY KEY (company_id, piece_key)
);
ALTER TABLE scm.dead_stock_seen ENABLE ROW LEVEL SECURITY;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT ON scm.dead_stock_seen TO service_role;
  END IF;
END
$grant$;

ALTER TABLE scm.stock_transfer_lines ADD COLUMN IF NOT EXISTS relabel_batch_no text;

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
  v_relabel  TEXT;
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
    v_batch   := NULLIF(v_line->>'batch_no', '');
    v_strict  := COALESCE((v_line->>'strict_batch')::boolean, false);
    -- A relabel line brings its units in under this batch (a DS number).
    v_relabel := NULLIF(v_line->>'relabel_to', '');

    INSERT INTO scm.inventory_movements (
      company_id, movement_type, warehouse_id, item_code, variant_key,
      product_name, qty, source_doc_type, source_doc_id, source_doc_no,
      batch_no, performed_by, notes
    ) VALUES (
      p_company_id, 'OUT', p_from_warehouse_id, v_line->>'item_code', v_variant,
      v_line->>'product_name', v_qty, 'STOCK_TRANSFER', p_source_doc_id, p_source_doc_no,
      v_batch, p_performed_by, 'Transfer to warehouse ' || p_to_warehouse_id::text
    ) RETURNING id INTO v_out_id;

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

    -- A relabel may not rename consignment stock: its PC Order / PC Receive batch is what
    -- marks it as the supplier's.
    IF v_relabel IS NOT NULL AND EXISTS (
      SELECT 1
        FROM scm.inventory_lot_consumptions c
        JOIN scm.inventory_lots l ON l.id = c.lot_id
       WHERE c.movement_id = v_out_id
         AND (UPPER(COALESCE(l.source_doc_type, '')) IN ('PC_RECEIVE', 'PC_RETURN', 'PURCHASE_CONSIGNMENT_NOTE')
              OR COALESCE(l.source_doc_no, '') ~* '(^|-)PCR-'
              OR COALESCE(l.batch_no, '') ~* '(^|-)PC[OR]-[0-9]{4}-[0-9]+$')
    ) THEN
      RAISE EXCEPTION 'relabel_consignment: % % (%) is consignment stock and cannot take DS number %',
        v_line->>'item_code', v_variant, p_source_doc_no, v_relabel
        USING ERRCODE = 'P0001';
    END IF;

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
        COALESCE(v_relabel, v_lot.batch_no), p_performed_by, 'Transfer from warehouse ' || p_from_warehouse_id::text
      );
      v_in_qty  := v_in_qty + v_lot.qty;
      v_in_cost := v_in_cost + v_lot.qty::bigint * COALESCE(v_lot.unit_cost_sen, 0);
    END LOOP;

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
        v_relabel, p_performed_by, 'Transfer from warehouse ' || p_from_warehouse_id::text
      );
    END IF;

    v_moved := v_moved + 1;
  END LOOP;

  RETURN v_moved;
END;
$function$;

NOTIFY pgrst, 'reload schema';
