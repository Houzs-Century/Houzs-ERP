-- 20261227T0905_scm_pos_price_levels.sql
-- 2990's POS sells sofas and bedframes at Price 1-6 by the fabric they are made in
-- (2990 owner 2026-12-27): P1 cheaper fabric, P2 ordinary, P3 half leather, P4 half
-- thick leather, P5 full leather, P6 full thick leather. PRICE_4 has meant full
-- leather since 2026-12-25 and keeps meaning it, on every price, fabric and old
-- order; the POS only calls it Price 5 now. The two new levels get codes of their
-- own, PRICE_HTL and PRICE_FTL.
--
--   fabric_trackings.pos_sofa_price_tier
--     May now hold the two new codes.
--   fabric_trackings.pos_bedframe_price_tier
--     The level a fabric sells a 2990 bedframe at, apart from its sofa level because
--     the two are sometimes sold at different ones. NULL follows the sofa level.
--     2990's fabrics are filled once: Price 2 for every fabric a bedframe Model
--     offers today and for the BF- fabrics, so no bedframe changes price; every
--     other fabric as its sofa level, so a leather offered on a bedframe later is
--     not sold at the ordinary price.
--   mfg_products.pos_tier_prices
--     {"PRICE_4": {"sellingPriceSen": 299000, "pwpPriceSen": 249000}} - a bedframe's
--     selling and PWP price at levels other than Price 2, whose prices stay in
--     sell_price_sen and pwp_price_sen. Not in seat_height_prices: that column holds
--     Houzs's cost too, and a cost writer erased 193 selling prices from it on
--     2026-09-16.
--
-- No price, fabric level or order is rewritten, and no cost column is touched. The
-- Worker already live does not read the new columns.
--
-- REVERSAL: deploy the previous Worker and set every fabric on PRICE_HTL back to
--   PRICE_3 and on PRICE_FTL back to PRICE_4, in both level columns, then
--   ALTER TABLE scm.mfg_products DROP COLUMN IF EXISTS pos_tier_prices;
--   ALTER TABLE scm.fabric_trackings DROP COLUMN IF EXISTS pos_bedframe_price_tier;
-- and put the four-code CHECK back. Export both columns first: what was entered since
-- lives only there.
-- RE-RUN: no-op, except that 2990 fabrics still without a bedframe level are filled
--   again.

ALTER TABLE scm.fabric_trackings DROP CONSTRAINT IF EXISTS fabric_trackings_pos_sofa_price_tier_check;
ALTER TABLE scm.fabric_trackings ADD CONSTRAINT fabric_trackings_pos_sofa_price_tier_check
  CHECK (pos_sofa_price_tier IN ('PRICE_1', 'PRICE_2', 'PRICE_3', 'PRICE_HTL', 'PRICE_4', 'PRICE_FTL'));

COMMENT ON COLUMN scm.fabric_trackings.pos_sofa_price_tier IS
  'The Price 1-6 the 2990 POS sells a sofa in this fabric at, in the order PRICE_1, PRICE_2, PRICE_3 (half leather), PRICE_HTL, PRICE_4 (full leather), PRICE_FTL. NULL = sofa_price_tier (Houzs''s cost tier). Set on the 2990 POS, Products > Fabrics.';

ALTER TABLE scm.fabric_trackings ADD COLUMN IF NOT EXISTS pos_bedframe_price_tier text
  CONSTRAINT fabric_trackings_pos_bedframe_price_tier_check
  CHECK (pos_bedframe_price_tier IN ('PRICE_1', 'PRICE_2', 'PRICE_3', 'PRICE_HTL', 'PRICE_4', 'PRICE_FTL'));

COMMENT ON COLUMN scm.fabric_trackings.pos_bedframe_price_tier IS
  'The Price 1-6 the 2990 POS sells a bedframe in this fabric at. NULL = as pos_sofa_price_tier resolves. Set on the 2990 POS, Products > Fabrics.';

UPDATE scm.fabric_trackings f
   SET pos_bedframe_price_tier = CASE
         WHEN f.fabric_code LIKE 'BF-%' OR EXISTS (
           SELECT 1
             FROM scm.product_models m
            WHERE m.company_id = f.company_id
              AND m.category::text = 'BEDFRAME'
              AND jsonb_typeof(m.allowed_options -> 'fabrics') = 'array'
              AND (m.allowed_options -> 'fabrics') ? f.fabric_code)
         THEN 'PRICE_2'
         ELSE f.pos_sofa_price_tier
       END
  FROM public.companies co
 WHERE co.id = f.company_id
   AND co.code = '2990'
   AND f.pos_bedframe_price_tier IS NULL;

ALTER TABLE scm.mfg_products ADD COLUMN IF NOT EXISTS pos_tier_prices jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN scm.mfg_products.pos_tier_prices IS
  'A 2990 bedframe''s selling and PWP prices at levels other than Price 2: {"PRICE_4": {"sellingPriceSen": 299000, "pwpPriceSen": 249000}}. Price 2 is sell_price_sen and pwp_price_sen. Written only by the 2990 POS SKU Master.';

NOTIFY pgrst, 'reload schema';
