-- 20261207T2000 — the Sales Order list's Item category filter offers Dining.
--
-- WHY. Owner 2026-12-07: 「dining category开出来」. scm.so_line_categories folded
-- a dining line into OTHERS, so the list could not filter dining orders. A line
-- whose item_group is `dining` now reads DINING; every other branch is unchanged
-- and runs first, so no line that read SOFA / BEDFRAME / MATTRESS / ACCESSORY /
-- SERVICE moves.
--
-- WHAT. CREATE OR REPLACE of the one function, same signature and grants; the
-- view is not touched.
--
-- REVERSAL: re-run the body from 20260914T1600_scm_so_list_line_filter_fields.sql
-- (CREATE OR REPLACE FUNCTION scm.so_line_categories without the DINING branch).

SET search_path = public;

CREATE OR REPLACE FUNCTION scm.so_line_categories(so scm.mfg_sales_orders_with_payment_totals)
RETURNS text[]
LANGUAGE sql STABLE
AS $$
  SELECT COALESCE(array_agg(DISTINCT
           CASE
             WHEN upper(btrim(coalesce(i.item_group, ''))) LIKE '%BEDFRAME%' THEN 'BEDFRAME'
             WHEN upper(btrim(coalesce(i.item_group, ''))) LIKE '%SOFA%'     THEN 'SOFA'
             WHEN upper(btrim(coalesce(i.item_group, ''))) LIKE '%MATTRESS%' THEN 'MATTRESS'
             WHEN upper(btrim(coalesce(i.item_group, ''))) LIKE '%ACCESSOR%' THEN 'ACCESSORY'
             WHEN upper(btrim(coalesce(i.item_group, ''))) LIKE '%SERVICE%'  THEN 'SERVICE'
             WHEN upper(btrim(coalesce(i.item_group, ''))) = 'DINING'        THEN 'DINING'
             ELSE 'OTHERS'
           END), '{}'::text[])
    FROM scm.mfg_sales_order_items i
   WHERE i.doc_no = so.doc_no
     AND i.company_id = so.company_id
     AND i.cancelled = false
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION scm.so_line_categories(scm.mfg_sales_orders_with_payment_totals) TO service_role;
  END IF;
END $$;
