-- 20261207T1300_acc_vendor_memory_supplier.sql
-- REVERSAL:
--   ALTER TABLE scm.acc_vendor_memory DROP COLUMN IF EXISTS supplier_id;
--   Revert the code first (acc/bill-extract.ts pickSupplierForRead, the
--   reader in scm/routes/pv-extract.ts, learnVendorMemory in
--   scm/routes/payment-vouchers.ts). Dropping the column only stops the bill
--   reader naming a learned supplier; no document, figure or posting reads it.
--   GRANTS: none to re-apply (a column on an existing table).
--
-- WHAT THIS CHANGES: one nullable column, no default, no data written, so the
--   ALTER is metadata-only and takes no table rewrite. RE-CHECK THE NAME AT
--   MERGE: it must sort after every migration already in the tree.
--
-- WHY (owner 2026-12-07: 越学越会认). The bill reader names the supplier only
--   when the printed name matches a supplier's name. When Finance picks the
--   supplier themselves (the printed name differs, two suppliers share a name,
--   the reader picked the wrong branch), nothing kept that pick, and the next
--   bill printing the same name was missed again. An AP invoice saved from a
--   read now writes the vendor memory row keyed by the printed name with the
--   supplier Finance picked; the next read of that name names it.
--
-- ON DELETE SET NULL: deleting a supplier must not delete a memory row (the
--   row still holds the payee, the account and the purpose).

ALTER TABLE scm.acc_vendor_memory
  ADD COLUMN IF NOT EXISTS supplier_id uuid REFERENCES scm.suppliers(id) ON DELETE SET NULL;

COMMENT ON COLUMN scm.acc_vendor_memory.supplier_id IS
  'The supplier the last AP invoice saved under this vendor key named; null when only vouchers were saved. Read by POST /payment-vouchers/extract to name the supplier of the next bill printing this name.';
