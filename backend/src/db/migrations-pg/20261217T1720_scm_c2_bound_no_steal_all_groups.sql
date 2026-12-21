-- 20261217T1720_scm_c2_bound_no_steal_all_groups.sql
--
-- REVERSAL: re-run, verbatim, the CREATE OR REPLACE FUNCTION
--   scm.fn_hard_bound_held_qty(text, text, uuid, integer) block of
--   20261217T1710_scm_c2_bound_no_steal.sql.
--   GRANTS: none to re-apply. CREATE OR REPLACE keeps the function's grants. No row is touched.
--
-- WHY (owner 2026-12-17, "2990 the same as Houzs"): on a 2990 order created from
--   2026-12-17 (c2_order_bound) every Houzs-bound group binds SO -> PO, not only
--   bedframe and sofa: Sofa Accessory and (SP) mattress too (isBoundLineForCompany,
--   so-stock-allocation.ts). 20261217T1710 held only dining, bedframe and sofa for
--   company 2, so another order's DO could still FIFO-consume the PO lot of a new
--   2990 Sofa Accessory or (SP) mattress line.
--
-- THE CHANGE: only the company-2 arm of fn_hard_bound_held_qty (4 arguments). With
--   c2_order_bound it now holds the same groups as company 1 (bedframe, sofa,
--   fabric_accessory, dining, and mattress on an (SP) code). Dining without the flag
--   is held as before. Everything else in the function is byte-identical to 20261217T1710.
--
-- TS mirror: isBoundLineForCompany; tests/hardBoundNoStealLockstep.test.ts pins the SQL
--   to it; tests-pg/hardBoundNoSteal.pg.test.ts runs it.
-- RE-RUN: no-op (CREATE OR REPLACE).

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
                  OR (COALESCE(s.c2_order_bound, FALSE) AND LOWER(COALESCE(s.item_group::text, '')) IN ('bedframe', 'sofa', 'fabric_accessory', 'dining'))
                  OR (COALESCE(s.c2_order_bound, FALSE) AND LOWER(COALESCE(s.item_group::text, '')) = 'mattress' AND COALESCE(s.item_code, '') ~* '\(SP\)\s*$'))))
       AND s.doc_no NOT IN (SELECT o.doc_no FROM own_so o)
  )
  SELECT COALESCE(SUM(LEAST(x.held, x.received_qty)), 0)::integer
    FROM (SELECT po_item_id, MAX(received_qty) AS received_qty, SUM(owed) AS held
            FROM live GROUP BY po_item_id) x;
$function$;
