-- 20261230T1500_scm_product_pack_measures.sql
-- REVERSAL:
--   Revert the code first: lib/pack-measures.ts, the products list and PATCH, and
--   GET /delivery-orders-mfg/postage-ready read or write these columns. Then:
--   ALTER TABLE scm.mfg_products
--     DROP COLUMN IF EXISTS pack_weight_g, DROP COLUMN IF EXISTS pack_length_mm,
--     DROP COLUMN IF EXISTS pack_width_mm, DROP COLUMN IF EXISTS pack_height_mm;
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHY (owner 2026-12-30): Create SPX Orders fills in the weight and size of a
-- parcel by itself, first from the product. A product had no weight or size.
-- WHAT: four empty columns, for ONE piece with its packing, in grams and
-- millimetres like the courier's own columns. NULL = not known. The three sides
-- are known together or not at all. No row is written.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.mfg_products
  ADD COLUMN IF NOT EXISTS pack_weight_g integer,
  ADD COLUMN IF NOT EXISTS pack_length_mm integer,
  ADD COLUMN IF NOT EXISTS pack_width_mm integer,
  ADD COLUMN IF NOT EXISTS pack_height_mm integer;

DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mfg_products_pack_weight_positive') THEN ALTER TABLE scm.mfg_products ADD CONSTRAINT mfg_products_pack_weight_positive CHECK (pack_weight_g IS NULL OR pack_weight_g > 0); END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mfg_products_pack_size_whole') THEN ALTER TABLE scm.mfg_products ADD CONSTRAINT mfg_products_pack_size_whole CHECK (num_nulls(pack_length_mm, pack_width_mm, pack_height_mm) = 3 OR (num_nulls(pack_length_mm, pack_width_mm, pack_height_mm) = 0 AND pack_length_mm > 0 AND pack_width_mm > 0 AND pack_height_mm > 0)); END IF; END $$;
