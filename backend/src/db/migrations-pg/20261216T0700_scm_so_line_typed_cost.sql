-- 20261216T0700_scm_so_line_typed_cost.sql
-- REVERSAL:
--   ALTER TABLE scm.mfg_sales_order_items DROP COLUMN IF EXISTS cost_typed_sen;
--   Revert the code first: lib/so-line-cost-pct.ts and its callers (line edit,
--   TBC swap, amendments, recomputeTotals) and the Order costs page
--   (routes/accounting-order-costs.ts) read this column. A line Finance typed a
--   cost on keeps that cost until its order is next re-summed, and then costs its
--   % again; the typed amounts stay in the orders' history (UPDATE_LINE,
--   lineCostSen).
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHY (owner 2026-12-15, point 6: 「dinning table 的cost … 我也要可以by订单手动自己
-- 放cost，然后就会replace product maintainence 的percentage 了」; go-ahead
-- 2026-12-16, 「做」). A generic product costs a % of what it sells for
-- (20261210T2300), because one SKU stands for many tables at many prices. Once
-- the supplier's price is known Finance types the order's real cost, and that
-- amount replaces the % on that line.
--
-- WHAT THIS CHANGES: one empty column,
--   scm.mfg_sales_order_items.cost_typed_sen  the LINE's cost as Finance typed
--                                             it, in sen; NULL = none typed, the
--                                             line costs its % as today.
-- The line keeps its cost_pct_bp beside it, so clearing the typed cost goes back
-- to the % it was sold at, and the 02:00 fill leaves the line alone as it does
-- every line that carries a %. The check holds the two together. No row is
-- written: nothing costs differently until somebody types a cost.
--
-- Houzs conventions: additive, re-runnable (IF NOT EXISTS; constraint guarded);
-- the runner owns the transaction (no inner BEGIN/COMMIT) and reloads the API
-- schema after the run. Timestamp is the next free one over main at write time;
-- RE-PICK IT AT MERGE if a later migration lands first.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.mfg_sales_order_items ADD COLUMN IF NOT EXISTS cost_typed_sen integer;

DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mfg_sales_order_items_cost_typed_sen_check') THEN ALTER TABLE scm.mfg_sales_order_items ADD CONSTRAINT mfg_sales_order_items_cost_typed_sen_check CHECK (cost_typed_sen IS NULL OR (cost_typed_sen >= 0 AND cost_pct_bp IS NOT NULL)); END IF; END $$;
