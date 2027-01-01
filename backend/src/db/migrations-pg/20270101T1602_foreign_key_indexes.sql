-- 20270101T1602_foreign_key_indexes.sql
-- REVERSAL: drop the five indexes; no row, column or constraint changes, and no code names them:
--   DROP INDEX IF EXISTS scm.idx_jel_company_account;
--   DROP INDEX IF EXISTS scm.idx_je_created_by;
--   DROP INDEX IF EXISTS scm.idx_je_posted_by;
--   DROP INDEX IF EXISTS scm.idx_mso_items_warehouse;
--   DROP INDEX IF EXISTS scm.idx_lorry_positions_company;
--
-- WHAT THIS CHANGES: an index under each foreign key that had none on a table past 20,000 rows, so
--   deleting or renumbering the row it points at looks the children up instead of reading the whole table.
--   journal_entry_lines (company_id, account_code) -> accounts        journal_entries (created_by), (posted_by) -> staff
--   mfg_sales_order_items (warehouse_id) -> warehouses                lorry_positions (company_id) -> companies
-- Not CONCURRENTLY: the runner wraps each file in a transaction. Writes to a table wait while its index
--   builds; the largest has 69,331 rows. lock_timeout makes a wait behind a long query fail and roll back.

SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS idx_jel_company_account ON scm.journal_entry_lines (company_id, account_code);
CREATE INDEX IF NOT EXISTS idx_je_created_by ON scm.journal_entries (created_by);
CREATE INDEX IF NOT EXISTS idx_je_posted_by ON scm.journal_entries (posted_by);
CREATE INDEX IF NOT EXISTS idx_mso_items_warehouse ON scm.mfg_sales_order_items (warehouse_id);
CREATE INDEX IF NOT EXISTS idx_lorry_positions_company ON scm.lorry_positions (company_id);
