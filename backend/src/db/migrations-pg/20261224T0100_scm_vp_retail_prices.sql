-- 20261224T0100_scm_vp_retail_prices.sql
--
-- ERP -> Venture Portal: what 2990's Home CHARGES — each SKU's retail price, the
-- POS's sofa sets and the add-ons — for the portal's 2990 Sales screen.
-- Receiver: POST /api/erp/v1/retail-prices, on the same key as the order feed.
--
-- WHY. Loo (2026-12-24): Marketing sees the ads, the enquiries and the orders in
-- the portal, but not what a product sells for. The POS has priced from this
-- database since 2026-07-21, so the price is taken here, not from the old POS one.
--
-- RETAIL ONLY, 2990 ONLY. Loo asked for the retail price and not the cost, and
-- the cost sits beside it: base_price_sen, price1_sen, cost_price_sen,
-- seat_height_prices[].priceSen, special_addons.cost_price_sen, an option's
-- priceSen / costSen. Every key below is named one by one and reads a SELLING
-- column; nothing is passed through whole. Any other company gets NULL, which
-- the sender treats as "nothing to send". The catalogue feed (20260923T1843)
-- stays price-free and is not touched.
--
-- THE BODY. products: every SKU, onSale = what the POS lists (pos_active, ACTIVE,
-- its model active), priceSen the flat price, seatPrices a sofa module's selling
-- price per seat height. combos: scm.pos_sofa_combos (never sofa_combo_pricing,
-- which is Houzs's cost), the version in force today of each set. fabric: the
-- whole-MYR tier add-ons, in sen here. extras: special add-ons, their dearer
-- price with a listed compartment, their choices, and the priced options.
-- Deterministic, so its md5 is the digest: the */5 cron sends when it moved.
--
-- REVERSAL: DROP FUNCTION IF EXISTS scm.vp_retail_snapshot(bigint),
--   scm.vp_retail_digest(bigint), scm.vp_build_retail(bigint);
--   DROP TABLE IF EXISTS scm.venture_portal_retail_state. The Worker treats a
--   missing function as "build failed" and sends nothing. No existing table's
--   data, columns or grants are altered.
-- RE-RUN: no-op (CREATE OR REPLACE / IF NOT EXISTS).

CREATE OR REPLACE FUNCTION scm.vp_build_retail(p_company_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = scm, public
AS $fn$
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
                         WHERE jsonb_typeof(s.e -> 'sellingPriceSen') = 'number')))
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
                      'pricesSen', k.selling_prices_by_height)) ORDER BY k.id)
               FROM (SELECT DISTINCT ON (x.base_model, x.tier, slots.k, x.accessories) x.*
                       FROM scm.pos_sofa_combos x
                      CROSS JOIN LATERAL (
                        SELECT string_agg(v.slot::text, '|' ORDER BY v.slot::text COLLATE "C") AS k
                          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(x.modules) = 'array'
                                                         THEN x.modules ELSE '[]'::jsonb END) AS v(slot)) slots
                      WHERE x.company_id = c.id
                        AND x.deleted_at IS NULL
                        AND x.effective_from <= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
                      ORDER BY x.base_model, x.tier, slots.k, x.accessories, x.effective_from DESC, x.created_at DESC, x.id) k), '[]'::jsonb),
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
              WHERE jsonb_typeof(e.sen) = 'number' AND (e.sen #>> '{}')::numeric > 0), '[]'::jsonb))
    FROM public.companies c
   WHERE c.id = p_company_id AND c.code = '2990'
$fn$;

COMMENT ON FUNCTION scm.vp_build_retail(bigint) IS
  '2990''s Home''s retail price list as a Venture Portal delivery body: SKUs, POS sofa sets, fabric and special add-ons. Selling columns only, each key named — no cost of any kind. NULL for any other company. Sent by scm/lib/venture-portal-retail.ts.';

CREATE OR REPLACE FUNCTION scm.vp_retail_digest(p_company_id bigint)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = scm, public
AS $fn$
  SELECT md5(scm.vp_build_retail(p_company_id)::text)
$fn$;

COMMENT ON FUNCTION scm.vp_retail_digest(bigint) IS
  'md5 of scm.vp_build_retail(p_company_id)::text — changes exactly when the price list the portal would receive changes. NULL for a company that sends none.';

CREATE OR REPLACE FUNCTION scm.vp_retail_snapshot(p_company_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = scm, public
AS $fn$
DECLARE
  body jsonb := scm.vp_build_retail(p_company_id);
BEGIN
  RETURN jsonb_build_object('digest', md5(body::text), 'body', body || jsonb_build_object('snapshotAt', now()));
END
$fn$;

COMMENT ON FUNCTION scm.vp_retail_snapshot(bigint) IS
  '{digest, body} from ONE vp_build_retail call (body with snapshotAt added after the digest).';

CREATE TABLE IF NOT EXISTS scm.venture_portal_retail_state (
  company_id        bigint      PRIMARY KEY,
  delivered_digest  text,
  delivered_at      timestamptz,
  portal_result     jsonb,
  last_digest       text,
  last_outcome      text        CHECK (last_outcome IN ('sent', 'failed', 'retry')),
  last_attempt_at   timestamptz,
  last_http_status  integer,
  last_error        text,
  last_bytes        integer,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE scm.venture_portal_retail_state IS
  'ERP -> Venture Portal retail price push: per company, the digest of the last list the portal accepted, and the outcome of the latest attempt. Written by scm/lib/venture-portal-retail.ts.';

DO $grant$
DECLARE
  g  record;
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'scm.vp_build_retail(bigint)',
    'scm.vp_retail_digest(bigint)',
    'scm.vp_retail_snapshot(bigint)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
    END IF;
    FOR g IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'hyperdrive%' LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', fn, g.rolname);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON scm.venture_portal_retail_state TO service_role;
  END IF;
END
$grant$;
