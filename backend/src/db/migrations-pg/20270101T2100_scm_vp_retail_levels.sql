-- 20270101T2100_scm_vp_retail_levels.sql
--
-- ERP -> Venture Portal, 2990's retail price list (20261224T0100): what each SKU and each
-- sofa set costs at the six price levels, and the level and Add-on of every fabric. The
-- portal's Lead View AI Agent answers prices from it. Owner 2027-01-01.
--
-- KEYS ARE ONLY ADDED. Everything sent before keeps its name, value and order: the 2990
-- Sales page reads it (vpRetailPrices.pg.test.ts compares the two bodies).
--   products[].levelPrices  [{height, level, priceSen, pwpPriceSen}]. A sofa module's own
--     selling price per seat height and level; a bedframe's per level (Price 2 is
--     sell_price_sen and pwp_price_sen, the others pos_tier_prices); everything else one
--     row without a level, for a fabric does not price it.
--   combos[].levelPricesSen, levelPwpPricesSen  {level: {height: sen}}.
--   combos[].pickOrder  1 first, within one baseModel: the order the POS tries the sets in
--     when more than one fits a sofa (rankComboMatches: most pieces included, newest start
--     date, newest row). Without it two sets that start on the same day cannot be told apart.
--   combos[].includes  [{modelId, model, qty}]: the cushions the set's price covers AND
--     needs. A sofa without them does not get the set.
--   fabrics  [{series, code, name, active, sofaLevel, bedframeLevel, sofaAddOn,
--     bedframeAddOn}], one per colour code the POS offers, read the way
--     scm/lib/sofa-fabric-tiers.ts reads a level. An Add-on is none, A or B; the amounts
--     stay in `fabric`, where A is tier PRICE_2 and B is PRICE_3.
-- A level with no row is not for sale there (2990 owner 2026-12-27). None stands in for it.
-- PRICE_4 is the POS's Price 5 and PRICE_HTL its Price 4.
--
-- NO COST LEAVES. Every key is still named one by one and reads a SELLING column. Beside
-- them stay cost_price_sen, base_price_sen, price1_sen, seat_height_prices[].priceSen and a
-- fabric's price_sen and supplier. venturePortalRetailNoCost.test.ts stops a merge that
-- reads one.
--
-- REVERSAL: run the CREATE OR REPLACE FUNCTION scm.vp_build_retail of 20261224T0100 again.
--   The digest moves, so the list without these keys goes to the portal within five minutes,
--   and the portal counts a key that is missing as none. No table, column or grant changes.
-- RE-RUN: no-op (CREATE OR REPLACE).

CREATE OR REPLACE FUNCTION scm.vp_build_retail(p_company_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = scm, public
AS $fn$
  WITH lv(level, n) AS (VALUES ('PRICE_1', 1), ('PRICE_2', 2), ('PRICE_3', 3), ('PRICE_HTL', 4), ('PRICE_4', 5), ('PRICE_FTL', 6))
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
                       FROM (SELECT DISTINCT ON (x.base_model, x.tier, slots.k, x.accessories) x.*
                       FROM scm.pos_sofa_combos x
                      CROSS JOIN LATERAL (
                        SELECT string_agg(v.slot::text, '|' ORDER BY v.slot::text COLLATE "C") AS k
                          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(x.modules) = 'array'
                                                         THEN x.modules ELSE '[]'::jsonb END) AS v(slot)) slots
                      WHERE x.company_id = c.id
                        AND x.deleted_at IS NULL
                        AND x.effective_from <= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
                      ORDER BY x.base_model, x.tier, slots.k, x.accessories, x.effective_from DESC, x.created_at DESC, x.id) d) k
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
              WHERE f.myr > 0), '[]'::jsonb),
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
                      ORDER BY btrim(o.colour_id), (o.active AND l.active) DESC, l.sofa_tier::text DESC NULLS LAST, o.fabric_id) f), '[]'::jsonb))
    FROM public.companies c
   WHERE c.id = p_company_id AND c.code = '2990'
$fn$;

COMMENT ON FUNCTION scm.vp_build_retail(bigint) IS
  '2990''s Home''s retail price list as a Venture Portal delivery body: SKUs and POS sofa sets at each price level, the level and Add-on of each fabric, fabric and special add-ons. Selling columns only, each key named — no cost of any kind. NULL for any other company. Sent by scm/lib/venture-portal-retail.ts.';
