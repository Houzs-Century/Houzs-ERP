-- 20261208T1000_scm_warehouse_type_loan.sql
-- REVERSAL: IRREVERSIBLE - Postgres cannot drop a value from an enum type. To withdraw it,
--   move every scm.warehouses row off type 'loan' (20261208T1001 seeds the only ones); the
--   unused label then sits harmlessly in the type.
--
-- Owner 2026-12-08: a Consignment Note moves the goods into a hidden per-company ON LOAN
-- warehouse; a Consignment Return moves them back. 'loan' is that warehouse's type, so
-- allocation, MRP, dead stock and transfer suggestions can leave its stock out.
--
-- ALTER TYPE ... ADD VALUE only, alone in its own file: pg-migrate applies each file in its
-- own transaction, and a value added in a transaction cannot be used in it.
--
-- RE-CHECK THE NUMBER AT MERGE.

ALTER TYPE scm.warehouse_type ADD VALUE IF NOT EXISTS 'loan';
