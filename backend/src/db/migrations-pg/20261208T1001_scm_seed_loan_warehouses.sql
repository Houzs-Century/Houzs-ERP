-- 20261208T1001_scm_seed_loan_warehouses.sql
-- REVERSAL:
--   DELETE FROM scm.warehouses w
--    WHERE w.type = 'loan' AND w.code = 'ON LOAN'
--      AND NOT EXISTS (SELECT 1 FROM scm.inventory_movements m WHERE m.warehouse_id = w.id);
--   A row that already holds movements must stay: the goods on loan are booked there.
--
-- One inactive ON LOAN warehouse per company (owner 2026-12-08). Inactive keeps it out of
-- every warehouse picker; type 'loan' keeps its stock out of allocation, MRP free stock,
-- dead stock and transfer suggestions. stock_bucket 'others' keeps it out of the
-- customer closing stock. Idempotent: a company that already has the code is skipped.
--
-- RE-CHECK THE NUMBER AT MERGE.

INSERT INTO scm.warehouses (company_id, code, name, is_active, is_default, is_showroom, type, stock_bucket)
SELECT c.id, 'ON LOAN', 'ON LOAN', false, false, false, 'loan'::scm.warehouse_type, 'others'
  FROM public.companies c
 WHERE NOT EXISTS (
   SELECT 1 FROM scm.warehouses w WHERE w.company_id = c.id AND w.code = 'ON LOAN'
 );
