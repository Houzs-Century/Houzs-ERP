-- 20270101T1605_drop_consignment_allow_all_policies.sql
-- REVERSAL: recreate any of them as scripts/scm-schema/consignment/0153 and 0154 wrote it:
--   CREATE POLICY cso_all ON scm.consignment_sales_orders FOR ALL TO authenticated USING (true) WITH CHECK (true);
--   and the same for each table and policy name in the list below.
--
-- WHAT THIS CHANGES: drops 14 policies that let the authenticated role read and write every row of the
--   consignment tables. They came with the tables from the 2990 database, where staff sign in to the database
--   itself. Here nobody does: the Worker reaches these tables as service_role or postgres, which pass row
--   security. Read on production on 2027-01-01: authenticated has no right on schema scm or on any of these
--   tables, so the policies let nobody in today and would open everything the day such a right is given.
--   Row security stays on; no table, row or grant changes.
-- A table on which authenticated does hold a right keeps its policy, so nobody loses access here.

DO $$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('consignment_sales_orders',            'cso_all'),
      ('consignment_sales_order_items',       'csoi_all'),
      ('consignment_sales_order_payments',    'csop_all'),
      ('consignment_delivery_orders',         'cdo_all'),
      ('consignment_delivery_order_items',    'cdoi_all'),
      ('consignment_delivery_order_payments', 'cdop_all'),
      ('consignment_delivery_returns',        'cdr_all'),
      ('consignment_delivery_return_items',   'cdri_all'),
      ('purchase_consignment_orders',         'pco_all'),
      ('purchase_consignment_order_items',    'pcoi_all'),
      ('purchase_consignment_receives',       'pcr_all'),
      ('purchase_consignment_receive_items',  'pcri_all'),
      ('purchase_consignment_returns',        'pcret_all'),
      ('purchase_consignment_return_items',   'pcreti_all')
    ) AS v(tbl, policy)
  LOOP
    CONTINUE WHEN to_regclass('scm.' || item.tbl) IS NULL;
    CONTINUE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
              AND has_schema_privilege('authenticated', 'scm', 'USAGE')
              AND has_table_privilege('authenticated', to_regclass('scm.' || item.tbl), 'SELECT, INSERT, UPDATE, DELETE');
    EXECUTE format('DROP POLICY IF EXISTS %I ON scm.%I', item.policy, item.tbl);
  END LOOP;
END $$;
