-- 20261217T1510_scm_so_line_no_cost_mark.sql
-- REVERSAL:
--   Revert the code first: routes/accounting-order-costs.ts (the Sold, no cost and
--   Free, no cost parts, the No cost needed mark), lib/so-line-cost-pct.ts and its
--   callers (recomputeTotals, line edit, amendments) and
--   scripts/restamp-so-cost-from-product.mjs read these columns. Then:
--     UPDATE scm.mfg_sales_order_items SET cost_typed_sen = NULL WHERE cost_pct_bp IS NULL AND cost_typed_sen IS NOT NULL;
--     ALTER TABLE scm.mfg_sales_order_items DROP CONSTRAINT IF EXISTS mfg_sales_order_items_cost_typed_sen_check;
--     ALTER TABLE scm.mfg_sales_order_items ADD CONSTRAINT mfg_sales_order_items_cost_typed_sen_check
--       CHECK (cost_typed_sen IS NULL OR (cost_typed_sen >= 0 AND cost_pct_bp IS NOT NULL));
--     ALTER TABLE scm.mfg_sales_order_items DROP CONSTRAINT IF EXISTS mfg_sales_order_items_no_cost_mark_check;
--     ALTER TABLE scm.mfg_sales_order_items DROP COLUMN IF EXISTS no_cost_marked_at,
--       DROP COLUMN IF EXISTS no_cost_marked_by, DROP COLUMN IF EXISTS no_cost_marked_by_name;
--   A line whose typed cost is cleared by the UPDATE keeps that cost until its order is
--   next re-summed; the typed amounts and the marks stay in the orders' history
--   (UPDATE_LINE, lineCostSen / noCostNeeded).
--   GRANTS: none to restore (a column or check add/drop does not touch the table ACL).
--
-- WHY (owner 2026-12-17, 「分开列出来」, go-ahead 「做」): the Order costs page also lists
-- the live order lines that carry no cost at all, sold ones and free ones apart. On
-- each, Finance types the cost, or marks it "No cost needed" (free of charge or
-- another reason) so it leaves the list; Undo puts it back.
--
-- WHAT THIS CHANGES, no row written:
--   1. cost_typed_sen may now sit on a line with no cost %: the line's cost as
--      Finance typed it. The check keeps it at 0 or more.
--   2. three empty columns: when the line was marked "No cost needed", by whom
--      (auth user id) and that person's name as shown. All empty = not marked.
--
-- Houzs conventions: additive, re-runnable (IF NOT EXISTS; constraints guarded);
-- the runner owns the transaction (no inner BEGIN/COMMIT) and reloads the API
-- schema after the run. Timestamp is the next free one over main at write time;
-- RE-PICK IT AT MERGE if a later migration lands first.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.mfg_sales_order_items DROP CONSTRAINT IF EXISTS mfg_sales_order_items_cost_typed_sen_check;
ALTER TABLE scm.mfg_sales_order_items ADD CONSTRAINT mfg_sales_order_items_cost_typed_sen_check
  CHECK (cost_typed_sen IS NULL OR cost_typed_sen >= 0);

ALTER TABLE scm.mfg_sales_order_items ADD COLUMN IF NOT EXISTS no_cost_marked_at timestamptz;
ALTER TABLE scm.mfg_sales_order_items ADD COLUMN IF NOT EXISTS no_cost_marked_by uuid;
ALTER TABLE scm.mfg_sales_order_items ADD COLUMN IF NOT EXISTS no_cost_marked_by_name text;

DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mfg_sales_order_items_no_cost_mark_check') THEN ALTER TABLE scm.mfg_sales_order_items ADD CONSTRAINT mfg_sales_order_items_no_cost_mark_check CHECK (no_cost_marked_at IS NOT NULL OR (no_cost_marked_by IS NULL AND no_cost_marked_by_name IS NULL)); END IF; END $$;
