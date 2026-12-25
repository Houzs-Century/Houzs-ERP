-- 20261217T1700_scm_c2_order_bound.sql
-- REVERSAL:
--   Revert the code first: isBoundLineForCompany (lib/so-stock-allocation.ts) and
--   every caller that selects c2_order_bound read this column. Then:
--     DROP TRIGGER IF EXISTS trg_so_item_c2_order_bound ON scm.mfg_sales_order_items;
--     DROP FUNCTION IF EXISTS scm.fn_so_item_c2_order_bound();
--     ALTER TABLE scm.mfg_sales_order_items DROP COLUMN IF EXISTS c2_order_bound;
--   With the column gone every 2990 bedframe / sofa line pools again, as before.
--   GRANTS: none to restore (a column add/drop does not touch the table ACL; the
--   trigger function is new here and is called only by the trigger).
--
-- WHY (owner 2026-12-17, 「从今天开始2990s的sofa bedframe PO 能不能跟houzs 也是一样
-- hardbinding ... 今天开始 / 不是之前的」, 「确保是今天的SO 开始」): a 2990 (company 2)
-- BEDFRAME or SOFA line binds SO -> PO like Houzs, but only on a sales order that was
-- CREATED on or after 2026-12-17 Malaysia time (created_at >= 2026-12-16 16:00 UTC).
-- Older 2990 orders stay pooled, also when they get a new line or a new PO today.
--
-- WHAT THIS CHANGES:
--   1. scm.mfg_sales_order_items.c2_order_bound boolean NOT NULL DEFAULT false.
--   2. A BEFORE INSERT trigger sets it from the line's sales order: true when the
--      order is company 2 and its created_at is on or after the cutoff. The order's
--      own creation time decides, never so_date, a line date, a PO date or an
--      amendment date. An order imported today with an older so_date (an AutoCount
--      mirror or a bulk import, whose created_at defaults to now()) stays pooled.
--      The column is not group-specific; the code gate
--      (isBoundLineForCompany) reads it for bedframe and sofa only.
--   3. Backfill: lines already on 2990 orders created on or after the cutoff. At
--      write time there were 0 such orders on production.
--
-- Houzs conventions: additive, re-runnable (IF NOT EXISTS, CREATE OR REPLACE, DROP
-- TRIGGER IF EXISTS, an idempotent UPDATE); the runner owns the transaction.
-- Timestamp is the next free one over main at write time; RE-PICK IT AT MERGE.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.mfg_sales_order_items ADD COLUMN IF NOT EXISTS c2_order_bound boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION scm.fn_so_item_c2_order_bound()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'scm', 'pg_temp'
AS $function$
BEGIN
  NEW.c2_order_bound := EXISTS (
    SELECT 1 FROM scm.mfg_sales_orders o
     WHERE o.doc_no = NEW.doc_no
       AND o.company_id = 2
       AND o.created_at >= TIMESTAMPTZ '2026-12-16 16:00:00+00'
       AND (o.so_date IS NULL OR o.so_date >= DATE '2026-12-17')
  );
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_so_item_c2_order_bound ON scm.mfg_sales_order_items;
CREATE TRIGGER trg_so_item_c2_order_bound
  BEFORE INSERT ON scm.mfg_sales_order_items
  FOR EACH ROW EXECUTE FUNCTION scm.fn_so_item_c2_order_bound();

UPDATE scm.mfg_sales_order_items i
   SET c2_order_bound = true
  FROM scm.mfg_sales_orders o
 WHERE o.doc_no = i.doc_no
   AND o.company_id = 2
   AND o.created_at >= TIMESTAMPTZ '2026-12-16 16:00:00+00'
   AND (o.so_date IS NULL OR o.so_date >= DATE '2026-12-17')
   AND i.c2_order_bound = false;
