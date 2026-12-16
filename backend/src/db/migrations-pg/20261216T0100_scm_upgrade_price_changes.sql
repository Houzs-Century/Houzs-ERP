-- 20261216T0100_scm_upgrade_price_changes.sql
--
-- WHY. Owner 2026-12-15: 2990's upgrade prices (fabric Price 2 / Price 3, which
-- price a series uses, a model's or a compartment's own price, a special add-on's
-- price) had no start date. A change priced the next order at once, and the
-- commission, which takes the add-on out of goods, re-priced every order of the
-- periods still open. Each price now keeps a dated record: the commission reads an
-- order at the prices in force on its SO date, and a change with a later start date
-- waits for that day.
--
-- HOW. The five live tables stay what an order is priced from. A row here is what
-- changed on one item on one day, by column name; the item's price on day D is its
-- rows up to D laid over each other in date order.
--   1. Triggers on the five tables record every change as of today, whoever makes it.
--   2. A change for a later day is a row with applied_at NULL, written by
--      scm.fn_schedule_upgrade_price(). scm.fn_apply_due_upgrade_prices() puts it on
--      the live table when its day comes (cron, every 5 minutes).
--   3. Start state: every price as it stands, from the beginning. 2990 changed its
--      prices on the evening of 2026-12-15 for 2026-12-16, so what stood before is
--      put back up to 2026-12-15: the fabric amounts are the ones the KPI tests
--      carry, the add-ons come from the last add-on snapshot, WEA had no level.
-- RE-CHECK AT MERGE: the number, and part 3 against the live prices.
--
-- REVERSAL: revert the code first; the live prices are untouched.
--   DROP TRIGGER IF EXISTS trg_upgrade_price_log ON scm.fabric_tier_addon_config;
--   DROP TRIGGER IF EXISTS trg_upgrade_price_log ON scm.fabric_library;
--   DROP TRIGGER IF EXISTS trg_upgrade_price_log ON scm.model_fabric_tier_overrides;
--   DROP TRIGGER IF EXISTS trg_upgrade_price_log ON scm.compartment_fabric_tier_overrides;
--   DROP TRIGGER IF EXISTS trg_upgrade_price_log ON scm.special_addons;
--   DROP FUNCTION IF EXISTS scm.fn_apply_due_upgrade_prices();
--   DROP FUNCTION IF EXISTS scm.fn_schedule_upgrade_price(bigint, text, text, date, jsonb);
--   DROP FUNCTION IF EXISTS scm.fn_upgrade_price_log();
--   DROP FUNCTION IF EXISTS scm.fn_upgrade_price_on(bigint, text, text, date);
--   DROP TABLE IF EXISTS scm.upgrade_price_changes;
--   A change still waiting is lost with the table. GRANTS: only the new objects' own.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS scm.upgrade_price_changes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  BIGINT NOT NULL REFERENCES public.companies(id),
  kind        TEXT NOT NULL CHECK (kind IN ('amounts', 'series', 'model', 'compartment', 'special')),
  ref         TEXT NOT NULL,
  starts_on   DATE NOT NULL,
  changes     JSONB NOT NULL CHECK (jsonb_typeof(changes) = 'object'),
  applied_at  TIMESTAMPTZ,
  changed_by  BIGINT,
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT upgrade_price_changes_one_per_day UNIQUE (company_id, kind, ref, starts_on)
);

CREATE INDEX IF NOT EXISTS idx_upgrade_price_changes_waiting
  ON scm.upgrade_price_changes (starts_on) WHERE applied_at IS NULL;

COMMENT ON TABLE scm.upgrade_price_changes IS
  'One row per item and day: the upgrade-price columns that changed that day. ref = '
  'fabric id, model id, compartment id or add-on code (empty for the company amounts). '
  'applied_at NULL = waiting for starts_on. Written by trg_upgrade_price_log and '
  'fn_schedule_upgrade_price; read by the 2990 commission.';

ALTER TABLE scm.upgrade_price_changes ENABLE ROW LEVEL SECURITY;

-- An item's price columns as they stand on a day: the latest value of each column wins.
CREATE OR REPLACE FUNCTION scm.fn_upgrade_price_on(p_company bigint, p_kind text, p_ref text, p_day date)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = scm, public
AS $$
  SELECT COALESCE(jsonb_object_agg(e.key, e.value ORDER BY c.starts_on), '{}'::jsonb)
    FROM scm.upgrade_price_changes c
   CROSS JOIN LATERAL jsonb_each(c.changes) e
   WHERE c.company_id = p_company AND c.kind = p_kind AND c.ref = p_ref AND c.starts_on <= p_day
$$;

-- Arguments: the kind, the column the item is known by ('' = one row per company),
-- the price columns. An item seen for the first time is recorded from the beginning;
-- a model's or compartment's own price starts the day it is set, and ends the day it
-- is cleared. A column that only catches up with a due change is not recorded again.
CREATE OR REPLACE FUNCTION scm.fn_upgrade_price_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = scm, public
AS $$
DECLARE
  v_kind  text    := TG_ARGV[0];
  v_own   boolean := TG_ARGV[0] IN ('model', 'compartment');
  v_today date    := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_old   jsonb   := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  v_new   jsonb   := CASE WHEN TG_OP = 'DELETE' THEN '{}'::jsonb ELSE to_jsonb(NEW) END;
  v_row   jsonb   := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  v_co    bigint  := (v_row->>'company_id')::bigint;
  v_ref   text    := CASE WHEN TG_ARGV[1] = '' THEN '' ELSE v_row->>TG_ARGV[1] END;
  v_first boolean;
  v_known jsonb;
  v_diff  jsonb;
BEGIN
  IF TG_OP = 'DELETE' AND NOT v_own THEN RETURN NULL; END IF;
  v_first := NOT v_own AND NOT EXISTS (
    SELECT 1 FROM scm.upgrade_price_changes c WHERE c.company_id = v_co AND c.kind = v_kind AND c.ref = v_ref);
  v_known := scm.fn_upgrade_price_on(v_co, v_kind, v_ref, v_today);
  SELECT jsonb_object_agg(col, COALESCE(v_new->col, 'null'::jsonb)) INTO v_diff
    FROM unnest(string_to_array(TG_ARGV[2], ',')) AS col
   WHERE v_first
      OR ((TG_OP = 'INSERT' OR COALESCE(v_new->col, 'null'::jsonb) <> COALESCE(v_old->col, 'null'::jsonb))
          AND COALESCE(v_new->col, 'null'::jsonb) <> COALESCE(v_known->col, 'null'::jsonb));
  IF v_diff IS NULL THEN RETURN NULL; END IF;
  INSERT INTO scm.upgrade_price_changes AS u (company_id, kind, ref, starts_on, changes, applied_at, changed_by)
  VALUES (v_co, v_kind, v_ref, CASE WHEN v_first THEN DATE '2000-01-01' ELSE v_today END, v_diff, now(), scm.fn_crew_actor())
  ON CONFLICT (company_id, kind, ref, starts_on) DO UPDATE
    SET changes = u.changes || EXCLUDED.changes, changed_by = EXCLUDED.changed_by, changed_at = now();
  RETURN NULL;
END;
$$;

-- Puts a change on a later day. Only what differs from the price before that day is
-- kept: a column repeated unchanged would undo an edit made to it in the meantime.
-- False = no such item in this company.
CREATE OR REPLACE FUNCTION scm.fn_schedule_upgrade_price(
  p_company bigint, p_kind text, p_ref text, p_day date, p_changes jsonb)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = scm, public
AS $$
DECLARE
  v_before jsonb := scm.fn_upgrade_price_on(p_company, p_kind, p_ref, p_day - 1);
  v_next   jsonb;
BEGIN
  IF v_before = '{}'::jsonb AND p_kind NOT IN ('model', 'compartment') THEN RETURN false; END IF;
  SELECT jsonb_object_agg(e.key, e.value) INTO v_next
    FROM jsonb_each(COALESCE((SELECT c.changes FROM scm.upgrade_price_changes c
                               WHERE c.company_id = p_company AND c.kind = p_kind AND c.ref = p_ref
                                 AND c.starts_on = p_day), '{}'::jsonb) || p_changes) e
   WHERE e.value <> COALESCE(v_before->e.key, 'null'::jsonb);
  DELETE FROM scm.upgrade_price_changes c
   WHERE c.company_id = p_company AND c.kind = p_kind AND c.ref = p_ref AND c.starts_on = p_day;
  IF v_next IS NOT NULL THEN
    INSERT INTO scm.upgrade_price_changes (company_id, kind, ref, starts_on, changes, changed_by)
    VALUES (p_company, p_kind, p_ref, p_day, v_next, scm.fn_crew_actor());
  END IF;
  RETURN true;
END;
$$;

-- Writes every due change to its live table. Each item stands alone: one that fails
-- stays waiting and is named in the answer, the others go through. An item deleted in
-- the meantime has no row left to write to.
CREATE OR REPLACE FUNCTION scm.fn_apply_due_upgrade_prices()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = scm, public
AS $$
DECLARE
  v_today  date    := (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date;
  v_done   integer := 0;
  v_failed jsonb   := '[]'::jsonb;
  v        jsonb;
  r        record;
BEGIN
  FOR r IN
    SELECT DISTINCT c.company_id, c.kind, c.ref FROM scm.upgrade_price_changes c
     WHERE c.applied_at IS NULL AND c.starts_on <= v_today ORDER BY 1, 2, 3
  LOOP
    BEGIN
      v := scm.fn_upgrade_price_on(r.company_id, r.kind, r.ref, v_today);
      IF r.kind = 'amounts' THEN
        UPDATE scm.fabric_tier_addon_config t
           SET (sofa_tier2_delta, sofa_tier3_delta, bedframe_tier2_delta, bedframe_tier3_delta, updated_at)
             = (SELECT p.sofa_tier2_delta, p.sofa_tier3_delta, p.bedframe_tier2_delta, p.bedframe_tier3_delta, now()
                  FROM jsonb_populate_record(t, v) p)
         WHERE t.company_id = r.company_id;
      ELSIF r.kind = 'series' THEN
        UPDATE scm.fabric_library t
           SET (sofa_tier, bedframe_tier) = (SELECT p.sofa_tier, p.bedframe_tier FROM jsonb_populate_record(t, v) p)
         WHERE t.company_id = r.company_id AND t.id = r.ref;
      ELSIF r.kind = 'special' THEN
        UPDATE scm.special_addons t
           SET (selling_price_sen, option_groups, compartment_prices, updated_at)
             = (SELECT p.selling_price_sen, p.option_groups, p.compartment_prices, now() FROM jsonb_populate_record(t, v) p)
         WHERE t.company_id = r.company_id AND t.code = r.ref;
      ELSIF r.kind = 'model' THEN
        IF v->>'tier2_delta' IS NULL AND v->>'tier3_delta' IS NULL THEN
          DELETE FROM scm.model_fabric_tier_overrides t WHERE t.company_id = r.company_id AND t.model_id = r.ref::uuid;
        ELSE
          INSERT INTO scm.model_fabric_tier_overrides (company_id, model_id, tier2_delta, tier3_delta, updated_at)
          SELECT m.company_id, m.id, (v->>'tier2_delta')::int, (v->>'tier3_delta')::int, now()
            FROM scm.product_models m WHERE m.company_id = r.company_id AND m.id = r.ref::uuid
          ON CONFLICT (model_id) DO UPDATE
            SET tier2_delta = EXCLUDED.tier2_delta, tier3_delta = EXCLUDED.tier3_delta, updated_at = now();
        END IF;
      ELSIF v->>'tier2_delta' IS NULL AND v->>'tier3_delta' IS NULL THEN
        DELETE FROM scm.compartment_fabric_tier_overrides t WHERE t.company_id = r.company_id AND t.compartment_id = r.ref;
      ELSE
        INSERT INTO scm.compartment_fabric_tier_overrides (company_id, compartment_id, tier2_delta, tier3_delta, updated_at)
        SELECT r.company_id, l.id, (v->>'tier2_delta')::int, (v->>'tier3_delta')::int, now()
          FROM scm.compartment_library l WHERE l.id = r.ref
        ON CONFLICT (compartment_id, company_id) DO UPDATE
          SET tier2_delta = EXCLUDED.tier2_delta, tier3_delta = EXCLUDED.tier3_delta, updated_at = now();
      END IF;
      UPDATE scm.upgrade_price_changes c SET applied_at = now()
       WHERE c.company_id = r.company_id AND c.kind = r.kind AND c.ref = r.ref
         AND c.applied_at IS NULL AND c.starts_on <= v_today;
      v_done := v_done + 1;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed || jsonb_build_array(r.kind || ' ' || r.ref || ': ' || SQLERRM);
    END;
  END LOOP;
  RETURN jsonb_build_object('applied', v_done, 'failed', v_failed);
END;
$$;

-- The triggers lock the five tables until commit, so no change slips in between the
-- start state below and the first recorded change.
DROP TRIGGER IF EXISTS trg_upgrade_price_log ON scm.fabric_tier_addon_config;
CREATE TRIGGER trg_upgrade_price_log
  AFTER INSERT OR UPDATE ON scm.fabric_tier_addon_config
  FOR EACH ROW EXECUTE FUNCTION scm.fn_upgrade_price_log(
    'amounts', '', 'sofa_tier2_delta,sofa_tier3_delta,bedframe_tier2_delta,bedframe_tier3_delta');

DROP TRIGGER IF EXISTS trg_upgrade_price_log ON scm.fabric_library;
CREATE TRIGGER trg_upgrade_price_log
  AFTER INSERT OR UPDATE ON scm.fabric_library
  FOR EACH ROW EXECUTE FUNCTION scm.fn_upgrade_price_log('series', 'id', 'sofa_tier,bedframe_tier');

DROP TRIGGER IF EXISTS trg_upgrade_price_log ON scm.model_fabric_tier_overrides;
CREATE TRIGGER trg_upgrade_price_log
  AFTER INSERT OR UPDATE OR DELETE ON scm.model_fabric_tier_overrides
  FOR EACH ROW EXECUTE FUNCTION scm.fn_upgrade_price_log('model', 'model_id', 'tier2_delta,tier3_delta');

DROP TRIGGER IF EXISTS trg_upgrade_price_log ON scm.compartment_fabric_tier_overrides;
CREATE TRIGGER trg_upgrade_price_log
  AFTER INSERT OR UPDATE OR DELETE ON scm.compartment_fabric_tier_overrides
  FOR EACH ROW EXECUTE FUNCTION scm.fn_upgrade_price_log('compartment', 'compartment_id', 'tier2_delta,tier3_delta');

DROP TRIGGER IF EXISTS trg_upgrade_price_log ON scm.special_addons;
CREATE TRIGGER trg_upgrade_price_log
  AFTER INSERT OR UPDATE ON scm.special_addons
  FOR EACH ROW EXECUTE FUNCTION scm.fn_upgrade_price_log(
    'special', 'code', 'selling_price_sen,option_groups,compartment_prices');

INSERT INTO scm.upgrade_price_changes (company_id, kind, ref, starts_on, changes, applied_at)
SELECT company_id, 'amounts', '', DATE '2000-01-01',
       jsonb_build_object('sofa_tier2_delta', sofa_tier2_delta, 'sofa_tier3_delta', sofa_tier3_delta,
                          'bedframe_tier2_delta', bedframe_tier2_delta, 'bedframe_tier3_delta', bedframe_tier3_delta), now()
  FROM scm.fabric_tier_addon_config
UNION ALL
SELECT company_id, 'series', id, DATE '2000-01-01',
       jsonb_build_object('sofa_tier', sofa_tier, 'bedframe_tier', bedframe_tier), now()
  FROM scm.fabric_library
UNION ALL
SELECT company_id, 'model', model_id::text, DATE '2000-01-01',
       jsonb_build_object('tier2_delta', tier2_delta, 'tier3_delta', tier3_delta), now()
  FROM scm.model_fabric_tier_overrides
UNION ALL
SELECT company_id, 'compartment', compartment_id, DATE '2000-01-01',
       jsonb_build_object('tier2_delta', tier2_delta, 'tier3_delta', tier3_delta), now()
  FROM scm.compartment_fabric_tier_overrides
UNION ALL
SELECT company_id, 'special', code, DATE '2000-01-01',
       jsonb_build_object('selling_price_sen', selling_price_sen, 'option_groups', option_groups,
                          'compartment_prices', compartment_prices), now()
  FROM scm.special_addons
ON CONFLICT (company_id, kind, ref, starts_on) DO NOTHING;

-- 2990 up to 2026-12-15. Only what differs from today's price is written back, and
-- today's price then starts on 2026-12-16.
WITH co AS (
  SELECT id FROM public.companies WHERE code = '2990'
), was AS (
  SELECT co.id AS company_id, p.kind, p.ref, p.v
    FROM co CROSS JOIN (VALUES
      ('amounts',     '',    '{"sofa_tier2_delta": 125, "sofa_tier3_delta": 250}'::jsonb),
      ('compartment', 'CNR', '{"tier2_delta": 250, "tier3_delta": 500}'::jsonb),
      ('series',      'WEA', '{"sofa_tier": null, "bedframe_tier": null}'::jsonb)) AS p(kind, ref, v)
  UNION ALL
  SELECT s.company_id, 'special', a.value->>'code',
         jsonb_build_object('selling_price_sen', COALESCE(a.value->'sellingPriceSen', '0'::jsonb),
                            'option_groups', COALESCE(a.value->'optionGroups', '[]'::jsonb),
                            'compartment_prices', COALESCE(a.value->'compartmentPrices', '[]'::jsonb))
    FROM (SELECT h.company_id, h.addons FROM scm.special_addons_history h JOIN co ON co.id = h.company_id
           WHERE h.created_at < TIMESTAMPTZ '2026-12-15 00:00:00+08'
           ORDER BY h.effective_from DESC, h.created_at DESC LIMIT 1) s
   CROSS JOIN LATERAL jsonb_array_elements(s.addons) a
   WHERE EXISTS (SELECT 1 FROM scm.special_addons l WHERE l.company_id = s.company_id AND l.code = a.value->>'code')
), differs AS (
  SELECT w.company_id, w.kind, w.ref, jsonb_object_agg(e.key, e.value) AS before,
         jsonb_object_agg(e.key, COALESCE(b.changes->e.key, 'null'::jsonb)) AS after
    FROM was w
   CROSS JOIN LATERAL jsonb_each(w.v) e
    LEFT JOIN scm.upgrade_price_changes b
      ON b.company_id = w.company_id AND b.kind = w.kind AND b.ref = w.ref AND b.starts_on = DATE '2000-01-01'
   WHERE e.value <> COALESCE(b.changes->e.key, 'null'::jsonb)
     AND (b.id IS NOT NULL OR w.kind = 'compartment')
   GROUP BY w.company_id, w.kind, w.ref
), started AS (
  INSERT INTO scm.upgrade_price_changes (company_id, kind, ref, starts_on, changes, applied_at)
  SELECT company_id, kind, ref, DATE '2026-12-16', after, now() FROM differs
  ON CONFLICT (company_id, kind, ref, starts_on) DO NOTHING
  RETURNING 1
)
INSERT INTO scm.upgrade_price_changes AS u (company_id, kind, ref, starts_on, changes, applied_at)
SELECT company_id, kind, ref, DATE '2000-01-01', before, now() FROM differs
ON CONFLICT (company_id, kind, ref, starts_on) DO UPDATE SET changes = u.changes || EXCLUDED.changes;

REVOKE ALL ON FUNCTION scm.fn_upgrade_price_on(bigint, text, text, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION scm.fn_schedule_upgrade_price(bigint, text, text, date, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION scm.fn_apply_due_upgrade_prices() FROM PUBLIC;
DO $grant$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN GRANT SELECT, INSERT, UPDATE, DELETE ON scm.upgrade_price_changes TO service_role; GRANT EXECUTE ON FUNCTION scm.fn_upgrade_price_on(bigint, text, text, date) TO service_role; GRANT EXECUTE ON FUNCTION scm.fn_schedule_upgrade_price(bigint, text, text, date, jsonb) TO service_role; GRANT EXECUTE ON FUNCTION scm.fn_apply_due_upgrade_prices() TO service_role; END IF; END $grant$;

NOTIFY pgrst, 'reload schema';
