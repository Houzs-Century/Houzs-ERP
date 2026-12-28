-- 20261225T2100_scm_2990_sofa_prices_to_price_2.sql
-- 2990's usual sofa selling prices move from Price 1 to Price 2: every module in
-- SKU Master, every combo in Combo Pricing (2990 owner 2026-12-25). They were
-- entered at Price 1 before a fabric had a tier, and 2990's ordinary fabrics are
-- Price 2. No sofa sells for a different price afterwards: the Worker already live
-- (#6860) takes a blank Price 1 from Price 2, and prices a sofa with no fabric
-- chosen yet at Price 2. It reads the prices in either place, so nothing is ever
-- priced from where they are not.
--
--   scm.mfg_products.seat_height_prices (2990, SOFA)
--     Each Price 1 selling price goes to the same seat height's Price 2, and
--     Price 1 is cleared. A height that already has a Price 2 selling price keeps
--     both. Costs (priceSen) are not touched. Cleared is an explicit null: that is
--     how trg_mfg_products_retail_price_lock tells it from a price a cost writer
--     dropped, which it would put back.
--   scm.master_price_history
--     Both halves of each move, as an edit in SKU Master records them. The daily
--     check-2990-retail-price-sentinel.mjs compares the grid with this table.
--   scm.pos_sofa_combos (2990)
--     Every version of every combo becomes a Price 2 combo under the id it had:
--     vouchers, free gifts and delivery rules name a combo by its id. The guard
--     allows one change to a combo, retiring it, so it is off for this statement.
--     scm.pos_sofa_combo_audit keeps each row as it was, action 'move_tier'.
--
-- REVERSAL: put each price back from its record: a module's from the
--   scm.master_price_history rows with the reason below, a combo's from the
--   `detail` of its 'move_tier' audit row (with pos_sofa_combos_guard disabled, as
--   here). The Worker and the POS price the same either way.
-- RE-RUN: moves any Price 1 set since on a seat height whose Price 2 is blank, and
--   nothing else.

WITH usual AS (
  SELECT p.id, p.company_id, p.code, s.height, s.sen
    FROM scm.mfg_products p
    JOIN public.companies co ON co.id = p.company_id AND co.code = '2990'
   CROSS JOIN LATERAL (
     SELECT e.slot ->> 'height' AS height,
            (array_agg((e.slot ->> 'sellingPriceSen')::numeric::integer ORDER BY e.ord)
               FILTER (WHERE e.slot ->> 'tier' = 'PRICE_1'))[1] AS sen
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.seat_height_prices) = 'array'
                                      THEN p.seat_height_prices ELSE '[]'::jsonb END) WITH ORDINALITY AS e(slot, ord)
      WHERE jsonb_typeof(e.slot -> 'sellingPriceSen') = 'number'
        AND e.slot ->> 'height' IS NOT NULL
      GROUP BY 1
     HAVING bool_or(e.slot ->> 'tier' = 'PRICE_1')
        AND NOT bool_or(COALESCE(e.slot ->> 'tier', 'PRICE_2') = 'PRICE_2')) s
   WHERE p.category::text = 'SOFA'
), moved AS (
  UPDATE scm.mfg_products p
     SET updated_at = now(),
         seat_height_prices = (
           SELECT jsonb_agg(n.slot ORDER BY n.ord, n.slot ->> 'height')
             FROM (
               SELECT e.ord,
                      CASE
                        WHEN (u.at ? (e.slot ->> 'height')) IS NOT TRUE THEN e.slot
                        WHEN e.slot ->> 'tier' = 'PRICE_1' THEN e.slot || '{"sellingPriceSen": null}'::jsonb
                        WHEN COALESCE(e.slot ->> 'tier', 'PRICE_2') = 'PRICE_2'
                          THEN e.slot || jsonb_build_object('sellingPriceSen', u.at -> (e.slot ->> 'height'))
                        ELSE e.slot
                      END AS slot
                 FROM jsonb_array_elements(p.seat_height_prices) WITH ORDINALITY AS e(slot, ord)
               UNION ALL
               -- a height with nothing at Price 2 yet, not even a cost
               SELECT 1000000, jsonb_build_object('height', a.key, 'tier', 'PRICE_2', 'sellingPriceSen', a.value)
                 FROM jsonb_each(u.at) AS a
                WHERE NOT EXISTS (
                        SELECT 1 FROM jsonb_array_elements(p.seat_height_prices) AS x(slot)
                         WHERE x.slot ->> 'height' = a.key
                           AND COALESCE(x.slot ->> 'tier', 'PRICE_2') = 'PRICE_2')) n)
    FROM (SELECT id, jsonb_object_agg(height, sen) AS at FROM usual GROUP BY id) u
   WHERE p.id = u.id
  RETURNING p.id
)
INSERT INTO scm.master_price_history (company_id, item_code, field, old_value_sen, new_value_sen, reason)
SELECT u.company_id, u.code, 'seat_height_selling:' || u.height || '|' || h.tier, h.old_sen, h.new_sen,
       'Price 1 moved to Price 2 (2990 owner 2026-12-25)'
  FROM usual u
  JOIN moved USING (id)
 CROSS JOIN LATERAL (VALUES ('PRICE_1', u.sen, NULL), ('PRICE_2', NULL, u.sen)) AS h(tier, old_sen, new_sen);

ALTER TABLE scm.pos_sofa_combo_audit DROP CONSTRAINT IF EXISTS pos_sofa_combo_audit_action_check;
ALTER TABLE scm.pos_sofa_combo_audit ADD CONSTRAINT pos_sofa_combo_audit_action_check
  CHECK (action IN ('create', 'retire', 'import', 'move_tier'));

ALTER TABLE scm.pos_sofa_combos DISABLE TRIGGER pos_sofa_combos_guard;

-- s2, w2: the selling and PWP prices a combo has at Price 2 already. Those seat
-- heights keep both tiers: s1 and w1 are what stays at Price 1.
WITH before AS (
  SELECT k.*, two.s2, two.w2,
         (SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
            FROM jsonb_each(jsonb_strip_nulls(k.selling_prices_by_height)) AS e WHERE two.s2 ? e.key) AS s1,
         (SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
            FROM jsonb_each(jsonb_strip_nulls(k.pwp_prices_by_height)) AS e WHERE (two.s2 || two.w2) ? e.key) AS w1
    FROM scm.pos_sofa_combos k
    JOIN public.companies co ON co.id = k.company_id AND co.code = '2990'
   CROSS JOIN LATERAL (
     SELECT jsonb_strip_nulls(COALESCE(k.tier_prices #> '{PRICE_2,selling_prices_by_height}', '{}'::jsonb)) AS s2,
            jsonb_strip_nulls(COALESCE(k.tier_prices #> '{PRICE_2,pwp_prices_by_height}', '{}'::jsonb)) AS w2) two
   WHERE k.tier = 'PRICE_1'
), moved AS (
  UPDATE scm.pos_sofa_combos k
     SET tier = 'PRICE_2',
         selling_prices_by_height = b.selling_prices_by_height || b.s2,
         pwp_prices_by_height = (b.pwp_prices_by_height - ARRAY(SELECT jsonb_object_keys(b.s2))) || b.w2,
         tier_prices = (b.tier_prices - 'PRICE_2') || CASE
           WHEN b.s1 || b.w1 = '{}'::jsonb THEN '{}'::jsonb
           ELSE jsonb_build_object('PRICE_1', jsonb_build_object('selling_prices_by_height', b.s1, 'pwp_prices_by_height', b.w1))
         END
    FROM before b
   WHERE k.id = b.id
  RETURNING k.id
)
INSERT INTO scm.pos_sofa_combo_audit (company_id, combo_id, action, actor_name, detail)
SELECT b.company_id, b.id, 'move_tier', 'migration 20261225T2100',
       jsonb_build_object('tier', b.tier,
                          'selling_prices_by_height', b.selling_prices_by_height,
                          'pwp_prices_by_height', b.pwp_prices_by_height,
                          'tier_prices', b.tier_prices)
  FROM before b
  JOIN moved USING (id);

ALTER TABLE scm.pos_sofa_combos ENABLE TRIGGER pos_sofa_combos_guard;
