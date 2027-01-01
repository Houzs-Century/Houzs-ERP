-- 20270101T2210_scm_vp_retail_promotions.sql
--
-- ERP -> Venture Portal, 2990's retail price list (20261224T0100, *_scm_vp_retail_levels):
-- the promotions running now, the delivery fees and the order add-ons. The portal's Lead
-- View AI Agent answers from it. Owner 2027-01-01.
--
-- KEYS ARE ONLY ADDED, as before.
--   promotions  [{id, name, type, active, buy, get, qty}], the ones switched on. type pwp:
--     at its PWP price, and no PWP price means it cannot be used. promo: at its PWP price, or
--     free when it has none. free_item: the salesperson may give it, qty at most. free_gift:
--     comes with it, qty for each one bought. buy and get list what counts, any one of them:
--     {category, modelId, model, sizes, compartments}, a sofa set as {comboId, baseModel,
--     modules}, or a category alone for any product of it. A Model that is not on the POS is
--     left out, as the POS leaves it out for sales; a rule with nothing left is not sent.
--   delivery  {baseSen, crossCategorySen, rules}. A rule's fee replaces the base fee and the
--     highest one wins (computeSoDeliveryFee). crossCategorySen is the fee of an order that
--     goes with an earlier one of another category.
--   orderAddOns  [{id, name, about, priceSen, per, freeFloors}], the ones switched on. per
--     floor_item: (floor - freeFloors) x items x priceSen (computeAddonServiceLines).
--   fabric  a product or a compartment whose Add-on amount is set to 0 on purpose has a row
--     now, with priceSen 0: it is free there (resolveFabricTierOverride). Without the row the
--     normal amount would be read.
-- No customer, order, voucher code or staff name is read. Home vouchers live in 2990's own
-- database and are not sent.
--
-- NO COST LEAVES: these tables hold none, and venturePortalRetailNoCost.test.ts reads this
-- function too.
--
-- REVERSAL: run the CREATE OR REPLACE FUNCTION scm.vp_build_retail of *_scm_vp_retail_levels
--   again. The list without these keys goes to the portal within five minutes, and the portal
--   counts a key that is missing as none. No table, column or grant changes.
-- RE-RUN: no-op (CREATE OR REPLACE).

CREATE OR REPLACE FUNCTION scm.vp_build_retail(p_company_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = scm, public
AS $fn$
  WITH lv(level, n) AS (VALUES ('PRICE_1', 1), ('PRICE_2', 2), ('PRICE_3', 3), ('PRICE_HTL', 4), ('PRICE_4', 5), ('PRICE_FTL', 6)),
  sets AS (
    SELECT DISTINCT ON (x.base_model, x.tier, slots.k, x.accessories) x.*
      FROM scm.pos_sofa_combos x
     CROSS JOIN LATERAL (
       SELECT string_agg(v.slot::text, '|' ORDER BY v.slot::text COLLATE "C") AS k
         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(x.modules) = 'array' THEN x.modules ELSE '[]'::jsonb END) AS v(slot)) slots
     WHERE x.company_id = p_company_id
       AND x.deleted_at IS NULL
       AND x.effective_from <= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
     ORDER BY x.base_model, x.tier, slots.k, x.accessories, x.effective_from DESC, x.created_at DESC, x.id),
  on_pos AS (
    SELECT m.id::text AS id, m.name, m.category::text AS category
      FROM scm.product_models m
     WHERE m.company_id = p_company_id AND m.active
       AND EXISTS (SELECT 1 FROM scm.mfg_products p
                    WHERE p.company_id = p_company_id AND p.model_id = m.id AND p.pos_active AND p.status::text = 'ACTIVE')),
  rules AS (
    SELECT w.*, COALESCE(w.type, 'pwp') = 'promo' AS promo,
           row_number() OVER (PARTITION BY COALESCE(w.type, 'pwp') = 'promo' ORDER BY w.created_at, w.id) AS n
      FROM scm.pwp_rules w WHERE w.company_id = p_company_id),
  gifts AS (
    SELECT g.model_id::text AS model_id, g.model_id::text || ':' || e.o AS id, e.g
      FROM scm.model_default_free_gifts g
     CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(g.gifts) = 'array' THEN g.gifts ELSE '[]'::jsonb END) WITH ORDINALITY AS e(g, o)
     WHERE g.company_id = p_company_id),
  targets AS (
    SELECT f.id::text AS rule, 'get' AS side, e.t FROM scm.free_item_campaigns f
     CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(f.eligible) = 'array' THEN f.eligible ELSE '[]'::jsonb END) AS e(t)
     WHERE f.company_id = p_company_id AND f.active
    UNION ALL
    SELECT s.id::text, 'on', e.t FROM scm.special_delivery_fee_rules s
     CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.target) = 'array' THEN s.target ELSE '[]'::jsonb END) AS e(t)
     WHERE s.company_id = p_company_id
    UNION ALL
    SELECT gifts.id, 'buy', COALESCE(NULLIF(gifts.g -> 'condition', 'null'::jsonb), '{}'::jsonb) || jsonb_build_object('modelId', gifts.model_id) FROM gifts),
  asked(rule, side, category, model_id, combo_id, sizes, compartments) AS (
    SELECT r.id::text, v.side, v.category, i.model_id, i.combo_id, v.sizes, v.compartments
      FROM rules r
     CROSS JOIN LATERAL (VALUES
       ('buy', r.trigger_category::text, r.trigger_eligible_model_ids, r.trigger_combo_ids, r.trigger_size_codes, r.trigger_compartments),
       ('get', r.reward_category::text, r.eligible_reward_model_ids, r.reward_combo_ids, r.reward_size_codes, r.reward_compartments)
     ) AS v(side, category, models, combos, sizes, compartments)
     CROSS JOIN LATERAL (
       SELECT x.id AS model_id, NULL::text AS combo_id FROM jsonb_array_elements_text(v.models) AS x(id)
       UNION ALL SELECT NULL, x.id FROM jsonb_array_elements_text(v.combos) AS x(id)
       UNION ALL SELECT NULL, NULL WHERE COALESCE(v.models, '[]'::jsonb) = '[]'::jsonb AND COALESCE(v.combos, '[]'::jsonb) = '[]'::jsonb) i
     WHERE r.active
    UNION ALL
    SELECT t.rule, t.side, NULL, CASE WHEN t.t ->> 'scope' = 'combo' THEN NULL ELSE t.t ->> 'modelId' END, c.id,
           CASE WHEN t.t ->> 'scope' = 'variant' THEN t.t -> 'sizeCodes' END,
           CASE WHEN t.t ->> 'scope' = 'compartment' THEN t.t -> 'compartments' END
      FROM targets t
      LEFT JOIN LATERAL jsonb_array_elements_text(t.t -> 'comboIds') AS c(id) ON t.t ->> 'scope' = 'combo'
     WHERE CASE t.t ->> 'scope' WHEN 'combo' THEN c.id IS NOT NULL
                                WHEN 'variant' THEN COALESCE(t.t -> 'sizeCodes', '[]'::jsonb) <> '[]'::jsonb
                                WHEN 'compartment' THEN COALESCE(t.t -> 'compartments', '[]'::jsonb) <> '[]'::jsonb
                                ELSE t.t ->> 'modelId' <> '' END),
  said AS (
    SELECT a.rule, a.side, jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'category', COALESCE(a.category, m.category, CASE WHEN k.id IS NOT NULL THEN 'SOFA' END),
             'modelId', m.id, 'model', m.name,
             'comboId', k.id, 'baseModel', k.base_model, 'modules', k.modules,
             'sizes', NULLIF(a.sizes, '[]'::jsonb), 'compartments', NULLIF(a.compartments, '[]'::jsonb))) ORDER BY m.name, k.id) AS list
      FROM asked a
      LEFT JOIN on_pos m ON m.id = a.model_id
      LEFT JOIN scm.pos_sofa_combos k ON k.company_id = p_company_id AND k.id::text = a.combo_id
                                     AND (a.side <> 'get' OR EXISTS (SELECT 1 FROM sets WHERE sets.id = k.id))
     WHERE (a.model_id IS NULL OR m.id IS NOT NULL) AND (a.combo_id IS NULL OR k.id IS NOT NULL)
     GROUP BY a.rule, a.side)
  SELECT jsonb_build_object(
           'companyId', c.id,
           'products', COALESCE((
             SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                      'id', p.id,
                      'code', p.code,
                      'name', p.name,
                      'category', p.category,
                      'baseModel', p.base_model,
                      'modelId', p.model_id,
                      'size', p.size_label,
                      'onSale', COALESCE(p.pos_active AND p.status::text = 'ACTIVE' AND COALESCE(m.active, true), false),
                      'priceSen', p.sell_price_sen,
                      'seatPrices', (
                        SELECT jsonb_agg(jsonb_build_object(
                                 'height', s.e ->> 'height',
                                 'tier', s.e ->> 'tier',
                                 'priceSen', s.e -> 'sellingPriceSen') ORDER BY s.o)
                          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.seat_height_prices) = 'array'
                                                         THEN p.seat_height_prices ELSE '[]'::jsonb END) WITH ORDINALITY AS s(e, o)
                         WHERE jsonb_typeof(s.e -> 'sellingPriceSen') = 'number'),
                      'levelPrices', CASE p.category::text
                        WHEN 'SOFA' THEN (
                          SELECT jsonb_agg(jsonb_build_object('height', q.height, 'level', q.level, 'priceSen', q.sen) ORDER BY q.height COLLATE "C", q.n)
                            FROM (SELECT DISTINCT ON (s.e ->> 'height', lv.n) s.e ->> 'height' AS height, lv.level, lv.n, s.e -> 'sellingPriceSen' AS sen
                                    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.seat_height_prices) = 'array'
                                                                   THEN p.seat_height_prices ELSE '[]'::jsonb END) WITH ORDINALITY AS s(e, o)
                                    JOIN lv ON lv.level = COALESCE(s.e ->> 'tier', 'PRICE_2')
                                   WHERE jsonb_typeof(s.e -> 'sellingPriceSen') = 'number' AND s.e ->> 'height' <> ''
                                   ORDER BY s.e ->> 'height', lv.n, s.o) q
                           WHERE q.sen > '0'::jsonb)
                        WHEN 'BEDFRAME' THEN (
                          SELECT jsonb_agg(jsonb_build_object('level', lv.level, 'priceSen', b.at -> 'sellingPriceSen',
                                   'pwpPriceSen', CASE WHEN jsonb_typeof(b.at -> 'pwpPriceSen') = 'number' AND b.at -> 'pwpPriceSen' > '0'::jsonb
                                                       THEN b.at -> 'pwpPriceSen' END) ORDER BY lv.n)
                            FROM lv
                           CROSS JOIN LATERAL (
                             SELECT CASE lv.level WHEN 'PRICE_2' THEN jsonb_build_object('sellingPriceSen', p.sell_price_sen, 'pwpPriceSen', p.pwp_price_sen)
                                                  ELSE p.pos_tier_prices -> lv.level END AS at) b
                           WHERE jsonb_typeof(b.at -> 'sellingPriceSen') = 'number' AND b.at -> 'sellingPriceSen' > '0'::jsonb)
                        ELSE CASE WHEN p.sell_price_sen > 0
                                  THEN jsonb_build_array(jsonb_build_object('priceSen', p.sell_price_sen, 'pwpPriceSen', NULLIF(p.pwp_price_sen, 0))) END
                        END))
                    ORDER BY p.id COLLATE "C")
               FROM scm.mfg_products p
               LEFT JOIN scm.product_models m ON m.id = p.model_id
              WHERE p.company_id = c.id), '[]'::jsonb),
           'combos', COALESCE((
             SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                      'id', k.id,
                      'baseModel', k.base_model,
                      'label', k.label,
                      'modules', k.modules,
                      'tier', k.tier,
                      'effectiveFrom', k.effective_from,
                      'pricesSen', k.selling_prices_by_height,
                      'pickOrder', k.pick_order,
                      'includes', (
                        SELECT jsonb_agg(jsonb_build_object('modelId', a.e ->> 'modelId', 'model', am.name, 'qty', a.e -> 'qty') ORDER BY a.o)
                          FROM jsonb_array_elements(k.accessories) WITH ORDINALITY AS a(e, o)
                          LEFT JOIN scm.product_models am ON am.company_id = c.id AND am.id::text = a.e ->> 'modelId'),
                      'levelPricesSen', lp.selling,
                      'levelPwpPricesSen', lp.pwp)) ORDER BY k.id)
               FROM (SELECT d.*, row_number() OVER (
                       PARTITION BY d.base_model
                           ORDER BY d.tier IS NULL,
                                (SELECT COALESCE(sum((a.e ->> 'qty')::integer), 0) FROM jsonb_array_elements(d.accessories) AS a(e)) DESC,
                                d.effective_from DESC, d.created_at DESC NULLS LAST, d.id DESC) AS pick_order
                       FROM sets d) k
              CROSS JOIN LATERAL (
                SELECT jsonb_object_agg(g.level, g.prices) FILTER (WHERE g.kind = 'selling_prices_by_height') AS selling,
                       jsonb_object_agg(g.level, g.prices) FILTER (WHERE g.kind = 'pwp_prices_by_height') AS pwp
                  FROM (SELECT r.level, kind.key AS kind, jsonb_object_agg(h.key, h.value) AS prices
                          FROM (SELECT lv.level, jsonb_build_object('selling_prices_by_height', k.selling_prices_by_height,
                                                                    'pwp_prices_by_height', k.pwp_prices_by_height) AS at
                                  FROM lv WHERE lv.level = COALESCE(k.tier, lv.level)
                                UNION ALL
                                SELECT lv.level, k.tier_prices -> lv.level FROM lv WHERE lv.level <> k.tier AND k.tier_prices ? lv.level) r
                         CROSS JOIN (VALUES ('selling_prices_by_height'), ('pwp_prices_by_height')) AS kind(key)
                         CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(r.at -> kind.key) = 'object'
                                                            THEN r.at -> kind.key ELSE '{}'::jsonb END) AS h
                         WHERE jsonb_typeof(h.value) = 'number' AND h.value > '0'::jsonb
                         GROUP BY r.level, kind.key) g) lp), '[]'::jsonb),
           'fabric', COALESCE((
             SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                      'on', f."on", 'ref', f.ref, 'tier', f.tier, 'priceSen', f.myr * 100))
                    ORDER BY f."on", f.ref NULLS FIRST, f.tier)
               FROM (SELECT v."on", NULL::text AS ref, v.tier, v.myr
                       FROM scm.fabric_tier_addon_config g
                      CROSS JOIN LATERAL (VALUES
                        ('sofa', 'PRICE_2', g.sofa_tier2_delta), ('sofa', 'PRICE_3', g.sofa_tier3_delta),
                        ('bedframe', 'PRICE_2', g.bedframe_tier2_delta), ('bedframe', 'PRICE_3', g.bedframe_tier3_delta)) AS v("on", tier, myr)
                      WHERE g.company_id = c.id
                      UNION ALL
                     SELECT 'sofa with', o.compartment_id, v.tier, v.myr
                       FROM scm.compartment_fabric_tier_overrides o
                      CROSS JOIN LATERAL (VALUES ('PRICE_2', o.tier2_delta), ('PRICE_3', o.tier3_delta)) AS v(tier, myr)
                      WHERE o.company_id = c.id
                      UNION ALL
                     SELECT 'model', COALESCE(m.name, o.model_id::text), v.tier, v.myr
                       FROM scm.model_fabric_tier_overrides o
                       LEFT JOIN scm.product_models m ON m.id::text = o.model_id::text
                      CROSS JOIN LATERAL (VALUES ('PRICE_2', o.tier2_delta), ('PRICE_3', o.tier3_delta)) AS v(tier, myr)
                      WHERE o.company_id = c.id) f
              WHERE f.myr > 0 OR (f.myr = 0 AND f.ref IS NOT NULL)), '[]'::jsonb),
           'extras', COALESCE((
             SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                      'group', e.grp, 'label', e.label, 'when', e.cond, 'priceSen', e.sen))
                    ORDER BY e.grp, e.label, e.cond NULLS FIRST, e.sen)
               FROM (SELECT 'special' AS grp, a.label, NULL::text AS cond, to_jsonb(a.selling_price_sen) AS sen
                       FROM scm.special_addons a
                      WHERE a.company_id = c.id AND a.active
                      UNION ALL
                     SELECT 'special', a.label, 'with ' || (cp.e ->> 'compartment'), cp.e -> 'sellingPriceSen'
                       FROM scm.special_addons a
                      CROSS JOIN LATERAL jsonb_array_elements(a.compartment_prices) AS cp(e)
                      WHERE a.company_id = c.id AND a.active
                      UNION ALL
                     SELECT 'special', a.label, ch.e ->> 'label', ch.e -> 'extraSen'
                       FROM scm.special_addons a
                      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(a.option_groups) = 'array' THEN a.option_groups ELSE '[]'::jsonb END) AS og(e)
                      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(og.e -> 'choices') = 'array' THEN og.e -> 'choices' ELSE '[]'::jsonb END) AS ch(e)
                      WHERE a.company_id = c.id AND a.active
                      UNION ALL
                     SELECT pool.key, op.e ->> 'value', NULL, op.e -> 'sellingPriceSen'
                       FROM (SELECT h.config FROM scm.maintenance_config_history h
                              WHERE h.company_id = c.id AND h.scope = 'master'
                                AND h.effective_from <= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
                              ORDER BY h.effective_from DESC, h.created_at DESC, h.id COLLATE "C" DESC LIMIT 1) cfg
                      CROSS JOIN LATERAL unnest(ARRAY['divanHeights', 'totalHeights', 'legHeights', 'sofaLegHeights']) AS pool(key)
                      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(cfg.config -> pool.key) = 'array' THEN cfg.config -> pool.key ELSE '[]'::jsonb END) AS op(e)
                      WHERE jsonb_typeof(op.e) = 'object' AND (op.e -> 'active') IS DISTINCT FROM 'false'::jsonb) e
              WHERE jsonb_typeof(e.sen) = 'number' AND (e.sen #>> '{}')::numeric > 0), '[]'::jsonb),
           'fabrics', COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
                      'series', f.series, 'code', f.code, 'name', f.name, 'active', f.active,
                      'sofaLevel', f.sofa_level, 'bedframeLevel', f.bedframe_level,
                      'sofaAddOn', f.sofa_add_on, 'bedframeAddOn', f.bedframe_add_on) ORDER BY f.code COLLATE "C")
               FROM (SELECT DISTINCT ON (btrim(o.colour_id)) btrim(o.colour_id) AS code,
                            COALESCE(NULLIF(btrim(t.series), ''), l.label) AS series,
                            COALESCE(NULLIF(btrim(o.label), ''), btrim(o.colour_id)) AS name,
                            o.active AND l.active AND COALESCE(t.is_active, true) AS active,
                            COALESCE(t.pos_sofa_price_tier, t.sofa_price_tier, 'PRICE_2') AS sofa_level,
                            COALESCE(t.pos_bedframe_price_tier, t.pos_sofa_price_tier, t.sofa_price_tier, 'PRICE_2') AS bedframe_level,
                            CASE l.sofa_tier::text WHEN 'PRICE_2' THEN 'A' WHEN 'PRICE_3' THEN 'B' ELSE 'none' END AS sofa_add_on,
                            CASE l.bedframe_tier::text WHEN 'PRICE_2' THEN 'A' WHEN 'PRICE_3' THEN 'B' ELSE 'none' END AS bedframe_add_on
                       FROM scm.fabric_colours o
                       JOIN scm.fabric_library l ON l.company_id = o.company_id AND l.id = o.fabric_id
                       LEFT JOIN (SELECT DISTINCT ON (btrim(x.fabric_code)) btrim(x.fabric_code) AS code, x.series, x.is_active,
                                         x.sofa_price_tier::text AS sofa_price_tier, x.pos_sofa_price_tier, x.pos_bedframe_price_tier
                                    FROM scm.fabric_trackings x
                                   WHERE x.company_id = p_company_id
                                   ORDER BY btrim(x.fabric_code), x.is_active DESC, x.id DESC) t ON t.code = btrim(o.colour_id)
                      WHERE o.company_id = c.id AND btrim(o.colour_id) <> ''
                      ORDER BY btrim(o.colour_id), (o.active AND l.active) DESC, l.sofa_tier::text DESC NULLS LAST, o.fabric_id) f), '[]'::jsonb),
           'promotions', COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
                      'id', q.id, 'name', q.name, 'type', q.type, 'active', true, 'buy', q.buy, 'get', q.get, 'qty', q.qty)
                    ORDER BY q.type, q.n, q.name, q.id)
               FROM (SELECT r.id::text AS id, CASE WHEN r.promo THEN 'Promo ' ELSE 'PWP ' END || r.n AS name,
                            CASE WHEN r.promo THEN 'promo' ELSE 'pwp' END AS type, r.n, b.list AS buy, g.list AS get, r.qty_per_trigger AS qty
                       FROM rules r
                       JOIN said b ON b.rule = r.id::text AND b.side = 'buy'
                       JOIN said g ON g.rule = r.id::text AND g.side = 'get'
                     UNION ALL
                     SELECT f.id::text, f.name, 'free_item', 0, '[]'::jsonb, g.list, f.max_free_qty
                       FROM scm.free_item_campaigns f
                       JOIN said g ON g.rule = f.id::text AND g.side = 'get'
                      WHERE f.company_id = c.id
                     UNION ALL
                     SELECT i.id, COALESCE(NULLIF(btrim(i.g ->> 'campaignName'), ''), 'Free gift with ' || m.name), 'free_gift', 0, b.list,
                            jsonb_build_array(jsonb_build_object('code', p.code, 'name', p.name)), (i.g ->> 'qty')::integer
                       FROM gifts i
                       JOIN on_pos m ON m.id = i.model_id
                       JOIN said b ON b.rule = i.id AND b.side = 'buy'
                       JOIN scm.mfg_products p ON p.company_id = c.id AND p.id::text = i.g ->> 'giftProductId') q), '[]'::jsonb),
           'delivery', (
             SELECT jsonb_build_object('baseSen', d.base_fee * 100, 'crossCategorySen', d.cross_category_fee * 100, 'rules', COALESCE((
                      SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                               'id', s.id, 'label', NULLIF(btrim(s.label), ''), 'on', t.list,
                               'feeSen', NULLIF(s.standalone_fee, 0) * 100, 'crossCategorySen', NULLIF(s.cross_cat_followup_fee, 0) * 100)) ORDER BY s.id)
                        FROM scm.special_delivery_fee_rules s
                        JOIN said t ON t.rule = s.id::text AND t.side = 'on'
                       WHERE s.company_id = c.id AND (s.standalone_fee > 0 OR s.cross_cat_followup_fee > 0)), '[]'::jsonb))
               FROM scm.delivery_fee_config d WHERE d.company_id = c.id LIMIT 1),
           'orderAddOns', COALESCE((
             SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                      'id', a.id, 'name', a.label, 'about', NULLIF(btrim(a.description), ''), 'priceSen', a.myr * 100, 'per', a.per,
                      'freeFloors', CASE WHEN a.per = 'floor_item' THEN 2 END)) ORDER BY a.sort_order, a.id)
               FROM (SELECT x.id, x.label, x.description, x.sort_order,
                            CASE x.kind::text WHEN 'floors_items' THEN x.per_floor_item ELSE x.price END AS myr,
                            CASE x.kind::text WHEN 'floors_items' THEN 'floor_item' WHEN 'qty' THEN 'piece' ELSE 'order' END AS per
                       FROM scm.addons x WHERE x.company_id = c.id AND x.enabled) a
              WHERE a.myr > 0), '[]'::jsonb))
    FROM public.companies c
   WHERE c.id = p_company_id AND c.code = '2990'
$fn$;

COMMENT ON FUNCTION scm.vp_build_retail(bigint) IS
  '2990''s Home''s retail price list as a Venture Portal delivery body: SKUs and POS sofa sets at each price level, the level and Add-on of each fabric, fabric, special and order add-ons, running promotions and delivery fees. Selling columns only, each key named — no cost of any kind. NULL for any other company. Sent by scm/lib/venture-portal-retail.ts.';
