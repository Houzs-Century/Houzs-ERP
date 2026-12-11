-- 20261210T2300_product_cost_percent.sql
-- REVERSAL:
--   ALTER TABLE scm.mfg_sales_order_items DROP COLUMN IF EXISTS cost_pct_bp;
--   ALTER TABLE scm.mfg_products DROP COLUMN IF EXISTS cost_pct_bp;
--   Revert the code first: lib/so-line-cost-pct.ts and its callers (order create,
--   add line, line edit, TBC swap, amendments, recomputeTotals, the nightly cost
--   fill, the products PATCH and the Products grid) read these columns. A line
--   costed at a % keeps the cost it carries; only the % beside it is dropped, so
--   a later price edit then keeps that cost as any fixed-cost line does.
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHY (owner 2026-12-10, 「它其实有很多种产品，所以这一个它只能设百分比。往后可能也
-- 会有这样的情况」, then 「成本 % 也做吧」). One generic SKU can stand for many
-- products at many prices, so no fixed cost fits it: it costs a percentage of
-- what it sells for. The rules he agreed: a product carries a fixed cost OR a
-- cost %, never both, and saving a fixed cost clears the % from that day; a sofa
-- never takes one (it costs by its seat-height grid); a line costs its selling
-- amount after discount x the %, and keeps the % it was sold at, so a later price
-- edit re-costs at that %, while a later change of the product's % moves no
-- order already costed.
--
-- WHAT THIS CHANGES: two empty columns, in basis points (5000 = 50%):
--   scm.mfg_products.cost_pct_bp          the product's cost %, NULL = none;
--   scm.mfg_sales_order_items.cost_pct_bp the % the line was costed at, NULL = a
--                                         fixed-cost line, as every line today.
-- No row is written: every product and line reads NULL, so nothing costs
-- differently until someone sets a % on a product.
--
-- Houzs conventions: additive, re-runnable (IF NOT EXISTS; constraints guarded);
-- the runner owns the transaction (no inner BEGIN/COMMIT) and reloads the API
-- schema after the run. Timestamp is the next free one over main at write time;
-- RE-PICK IT AT MERGE if a later migration lands first.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.mfg_products ADD COLUMN IF NOT EXISTS cost_pct_bp integer;
ALTER TABLE scm.mfg_sales_order_items ADD COLUMN IF NOT EXISTS cost_pct_bp integer;

DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mfg_products_cost_pct_bp_range') THEN ALTER TABLE scm.mfg_products ADD CONSTRAINT mfg_products_cost_pct_bp_range CHECK (cost_pct_bp IS NULL OR (cost_pct_bp > 0 AND cost_pct_bp <= 10000)); END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mfg_sales_order_items_cost_pct_bp_range') THEN ALTER TABLE scm.mfg_sales_order_items ADD CONSTRAINT mfg_sales_order_items_cost_pct_bp_range CHECK (cost_pct_bp IS NULL OR (cost_pct_bp > 0 AND cost_pct_bp <= 10000)); END IF; END $$;
