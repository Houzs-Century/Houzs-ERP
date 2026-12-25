-- 20261225T1800_scm_pos_sofa_fabric_price_tiers.sql
-- 2990's POS sells a sofa at the Price 1-4 of the fabric it is ordered in (2990
-- owner 2026-12-25). Two things are missing for that: the tier a fabric sells at,
-- and a combo's price at each tier. A module's are already there:
-- mfg_products.seat_height_prices holds a sellingPriceSen per seat height and tier.
--
--   fabric_trackings.pos_sofa_price_tier
--     The tier a fabric sells a 2990 sofa at. Its own column, because
--     sofa_price_tier is the COST tier Houzs's supplier prices read and neither
--     side may move the other's price (owner ruling 2026-09-26). NULL follows
--     sofa_price_tier, so a fabric added in Houzs sells at its converter tier until
--     the POS sets one. 2990's fabrics are filled from the converter as it stands,
--     so a later cost change does not move them.
--   pos_sofa_combos.tier_prices
--     {"PRICE_4": {"selling_prices_by_height": {"24": 800000},
--                  "pwp_prices_by_height": {}}} - the combo's prices at tiers
--     other than its own `tier`. On the same row because PWP rules, free gifts and
--     delivery targets name a combo by its id.
--
-- No price moves when this is applied: a tier nobody has priced sells at Price 1.
--
-- REVERSAL: deploy the previous Worker, restore scm.pos_sofa_combo_insert from
-- 20261030T1200_scm_sofa_combo_accessories.sql, then
--   ALTER TABLE scm.pos_sofa_combos DROP COLUMN IF EXISTS tier_prices;
--   ALTER TABLE scm.fabric_trackings DROP COLUMN IF EXISTS pos_sofa_price_tier;
-- Export both columns first: tiers and combo prices entered since live only there.
-- RE-RUN: no-op, except that 2990 fabrics still without a tier are filled again.

ALTER TABLE scm.fabric_trackings ADD COLUMN IF NOT EXISTS pos_sofa_price_tier text
  CHECK (pos_sofa_price_tier IN ('PRICE_1', 'PRICE_2', 'PRICE_3', 'PRICE_4'));

COMMENT ON COLUMN scm.fabric_trackings.pos_sofa_price_tier IS
  'The Price 1-4 the 2990 POS sells a sofa in this fabric at. NULL = sofa_price_tier (Houzs''s cost tier). Set on the 2990 POS, Products > Fabrics.';

UPDATE scm.fabric_trackings f
   SET pos_sofa_price_tier = f.sofa_price_tier::text
  FROM public.companies co
 WHERE co.id = f.company_id
   AND co.code = '2990'
   AND f.pos_sofa_price_tier IS NULL
   AND f.sofa_price_tier IS NOT NULL;

ALTER TABLE scm.pos_sofa_combos ADD COLUMN IF NOT EXISTS tier_prices jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN scm.pos_sofa_combos.tier_prices IS
  'The combo''s selling and PWP prices by seat height at fabric tiers other than `tier`: {"PRICE_4": {"selling_prices_by_height": {...}, "pwp_prices_by_height": {...}}}.';

CREATE OR REPLACE FUNCTION scm.pos_sofa_combo_insert(p_company_id bigint, p_row jsonb, p_actor jsonb)
RETURNS scm.pos_sofa_combos
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = scm, public, pg_temp
AS $fn$
DECLARE
  v scm.pos_sofa_combos;
BEGIN
  IF p_company_id IS NULL THEN
    RAISE EXCEPTION 'pos_sofa_combo_insert: company_id is required';
  END IF;

  PERFORM set_config('scm.pos_sofa_combo_writer', 'pos', true);

  INSERT INTO scm.pos_sofa_combos
    (company_id, base_model, modules, accessories, tier, selling_prices_by_height, pwp_prices_by_height,
     tier_prices, default_free_gifts, label, effective_from, notes, created_by, created_by_name)
  VALUES
    (p_company_id,
     p_row ->> 'base_model',
     COALESCE(p_row -> 'modules', '[]'::jsonb),
     COALESCE(p_row -> 'accessories', '[]'::jsonb),
     NULLIF(p_row ->> 'tier', ''),
     COALESCE(p_row -> 'selling_prices_by_height', '{}'::jsonb),
     COALESCE(p_row -> 'pwp_prices_by_height', '{}'::jsonb),
     COALESCE(p_row -> 'tier_prices', '{}'::jsonb),
     COALESCE(p_row -> 'default_free_gifts', '[]'::jsonb),
     p_row ->> 'label',
     (p_row ->> 'effective_from')::date,
     p_row ->> 'notes',
     NULLIF(p_row ->> 'created_by', '')::uuid,
     p_actor ->> 'name')
  RETURNING * INTO v;

  INSERT INTO scm.pos_sofa_combo_audit
    (company_id, combo_id, action, actor_user_id, actor_name, actor_email, detail)
  VALUES
    (p_company_id, v.id, 'create',
     NULLIF(p_actor ->> 'user_id', '')::bigint, p_actor ->> 'name', p_actor ->> 'email',
     jsonb_build_object('base_model', v.base_model, 'modules', v.modules, 'accessories', v.accessories,
                        'selling_prices_by_height', v.selling_prices_by_height,
                        'tier_prices', v.tier_prices,
                        'effective_from', v.effective_from));

  PERFORM set_config('scm.pos_sofa_combo_writer', '', true);
  RETURN v;
END
$fn$;

NOTIFY pgrst, 'reload schema';
