-- 20261210T1000_scm_crew_change_log.sql
--
-- WHY (owner 2026-12-09, option A). Changing a row's driver, lorry or helper on
-- Delivery Planning (or Last Mile, or the DO form) overwrote the old value and kept
-- no trace: nobody could tell who moved a job to another lorry or driver, or when.
-- This keeps one row per seat change: who, when, which seat, from whom to whom,
-- for the three board row kinds: a Sales Order's DO crew, a service-case leg, and
-- a DP job (both of which ride a lorry run's crew).
--
-- HOW. Triggers, not route code, so every writer is covered (board cells, bulk
-- paste, Last Mile, FleetDay, the DO crew PUT, a lorry run edit):
--   scm.delivery_order_crew  insert/update      -> row_kind 'do'   (per DO)
--   scm.trips                crew columns update -> 'assr' per service-case stop on
--                                                    the run, 'dp' per DP job on it
--   scm.trip_stops           service-case stop added / removed (the leg moved to
--                                                    another run = another lorry)
--   scm.dp_orders            trip_id set / changed (the job moved to another run)
-- WHO comes from the request header x-houzs-user-id that the backend's per-request
-- service client sends (PostgREST exposes it as the request.headers GUC). A write
-- with no header (a script, the SQL editor) records actor_user_id NULL.
--
-- SAFETY. Every logging trigger swallows its own errors (RAISE WARNING): recording a change
-- must never fail the crew write it follows. AFTER triggers, so they never alter
-- the row being written. History is kept (no pruning): a few rows per crew change.
--
-- REVERSAL:
--   DROP TRIGGER IF EXISTS trg_crew_lock_trip ON scm.trips;
--   DROP TRIGGER IF EXISTS trg_crew_lock_do ON scm.delivery_order_crew;
--   DROP TRIGGER IF EXISTS trg_crew_lock_stop ON scm.trip_stops;
--   DROP TRIGGER IF EXISTS trg_crew_lock_dp ON scm.dp_orders;
--   DROP FUNCTION IF EXISTS scm.fn_crew_lock_trip(), scm.fn_crew_lock_do(), scm.fn_crew_lock_stop(), scm.fn_crew_lock_dp(),
--     scm.fn_crew_lock_refuse(text), scm.fn_trip_pay_settled(bigint, date);
--   DROP TRIGGER IF EXISTS trg_crew_log_do ON scm.delivery_order_crew;
--   DROP TRIGGER IF EXISTS trg_crew_log_trip ON scm.trips;
--   DROP TRIGGER IF EXISTS trg_crew_log_stop_ins ON scm.trip_stops;
--   DROP TRIGGER IF EXISTS trg_crew_log_stop_del ON scm.trip_stops;
--   DROP TRIGGER IF EXISTS trg_crew_log_dp ON scm.dp_orders;
--   DROP TRIGGER IF EXISTS trg_crew_log_dp_move ON scm.dp_orders;
--   DROP FUNCTION IF EXISTS scm.fn_crew_log_do(), scm.fn_crew_log_trip(), scm.fn_crew_log_stop(),
--     scm.fn_crew_log_dp(), scm.fn_crew_log_diff(jsonb, jsonb, bigint, bigint, text, uuid, uuid, bigint, bigint, text, uuid),
--     scm.fn_crew_of_trip(uuid), scm.fn_crew_names(uuid, uuid, uuid, uuid), scm.fn_crew_actor();
--   DROP TABLE IF EXISTS scm.crew_change_log;
--   Purely additive: dropping it loses only the change history. GRANTS: only the
--   new table's own (service_role), nothing existing touched.

SET search_path TO scm, public;

CREATE TABLE IF NOT EXISTS scm.crew_change_log (
  id            bigserial   PRIMARY KEY,
  changed_at    timestamptz NOT NULL DEFAULT now(),
  company_id    bigint,
  actor_user_id bigint,
  row_kind      text        NOT NULL CHECK (row_kind IN ('do', 'assr', 'dp')),
  do_id         uuid,
  trip_id       uuid,
  assr_case_id  bigint,
  assr_leg_id   bigint,
  stop_type     text,
  dp_order_id   uuid,
  seat          text        NOT NULL CHECK (seat IN ('driver_1', 'driver_2', 'helper_1', 'helper_2', 'lorry')),
  from_name     text,
  to_name       text
);
CREATE INDEX IF NOT EXISTS crew_change_log_do_idx   ON scm.crew_change_log (do_id) WHERE do_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crew_change_log_assr_idx ON scm.crew_change_log (assr_case_id) WHERE assr_case_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crew_change_log_dp_idx   ON scm.crew_change_log (dp_order_id) WHERE dp_order_id IS NOT NULL;

ALTER TABLE scm.crew_change_log ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON TABLE scm.crew_change_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE scm.crew_change_log_id_seq TO service_role;

COMMENT ON TABLE scm.crew_change_log IS
  'One row per driver / helper / lorry seat change of a Delivery Planning row (DO, '
  'service-case leg, DP job): who (actor_user_id = public.users.id, from the '
  'x-houzs-user-id request header), when, from_name -> to_name. Written only by the '
  'scm.fn_crew_log_* triggers; read by GET /delivery-planning/crew-history.';

CREATE OR REPLACE FUNCTION scm.fn_crew_actor()
RETURNS bigint
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v text;
BEGIN
  v := NULLIF(current_setting('request.headers', true), '')::json->>'x-houzs-user-id';
  IF v ~ '^[0-9]{1,18}$' THEN RETURN v::bigint; END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION scm.fn_crew_names(p_driver uuid, p_helper_1 uuid, p_helper_2 uuid, p_lorry uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = scm, public
AS $$
  SELECT jsonb_build_object(
    'driver_1', (SELECT d.name  FROM scm.drivers d WHERE d.id = p_driver),
    'helper_1', (SELECT h.name  FROM scm.helpers h WHERE h.id = p_helper_1),
    'helper_2', (SELECT h.name  FROM scm.helpers h WHERE h.id = p_helper_2),
    'lorry',    (SELECT l.plate FROM scm.lorries l WHERE l.id = p_lorry)
  );
$$;

CREATE OR REPLACE FUNCTION scm.fn_crew_of_trip(p_trip uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = scm, public
AS $$
  SELECT COALESCE(
    (SELECT scm.fn_crew_names(t.driver_id, t.helper_1_id, t.helper_2_id, t.lorry_id)
       FROM scm.trips t WHERE t.id = p_trip AND t.status::text <> 'CANCELLED'),
    '{}'::jsonb);
$$;

CREATE OR REPLACE FUNCTION scm.fn_crew_log_diff(
  p_from jsonb, p_to jsonb, p_company bigint, p_actor bigint, p_kind text,
  p_do uuid, p_trip uuid, p_case bigint, p_leg bigint, p_stop_type text, p_dp uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = scm, public
AS $$
DECLARE
  s text;
BEGIN
  FOREACH s IN ARRAY ARRAY['driver_1', 'driver_2', 'helper_1', 'helper_2', 'lorry'] LOOP
    IF NULLIF(p_from->>s, '') IS DISTINCT FROM NULLIF(p_to->>s, '') THEN
      INSERT INTO scm.crew_change_log
        (company_id, actor_user_id, row_kind, do_id, trip_id, assr_case_id, assr_leg_id, stop_type, dp_order_id, seat, from_name, to_name)
      VALUES
        (p_company, p_actor, p_kind, p_do, p_trip, p_case, p_leg, p_stop_type, p_dp, s, NULLIF(p_from->>s, ''), NULLIF(p_to->>s, ''));
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION scm.fn_crew_log_do()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = scm, public
AS $$
DECLARE
  o jsonb := '{}'::jsonb;
  n jsonb;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    o := jsonb_build_object('driver_1', OLD.driver_1_name, 'driver_2', OLD.driver_2_name,
      'helper_1', OLD.helper_1_name, 'helper_2', OLD.helper_2_name, 'lorry', OLD.lorry_plate);
  END IF;
  n := jsonb_build_object('driver_1', NEW.driver_1_name, 'driver_2', NEW.driver_2_name,
    'helper_1', NEW.helper_1_name, 'helper_2', NEW.helper_2_name, 'lorry', NEW.lorry_plate);
  PERFORM scm.fn_crew_log_diff(o, n, (to_jsonb(NEW)->>'company_id')::bigint, scm.fn_crew_actor(), 'do',
    NEW.do_id, NULL, NULL, NULL, NULL, NULL);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'fn_crew_log_do: %', SQLERRM;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION scm.fn_crew_log_trip()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = scm, public
AS $$
DECLARE
  o     jsonb;
  n     jsonb;
  actor bigint := scm.fn_crew_actor();
  r     record;
BEGIN
  o := scm.fn_crew_names(OLD.driver_id, OLD.helper_1_id, OLD.helper_2_id, OLD.lorry_id);
  n := scm.fn_crew_names(NEW.driver_id, NEW.helper_1_id, NEW.helper_2_id, NEW.lorry_id);
  FOR r IN
    SELECT COALESCE((to_jsonb(ts)->>'company_id')::bigint, (to_jsonb(NEW)->>'company_id')::bigint) AS co,
           ts.assr_case_id, ts.assr_leg_id, ts.stop_type::text AS stop_type
      FROM scm.trip_stops ts
     WHERE ts.trip_id = NEW.id AND ts.assr_case_id IS NOT NULL AND ts.do_id IS NULL
  LOOP
    PERFORM scm.fn_crew_log_diff(o, n, r.co, actor, 'assr', NULL, NEW.id, r.assr_case_id, r.assr_leg_id, r.stop_type, NULL);
  END LOOP;
  FOR r IN
    SELECT d.id, d.company_id FROM scm.dp_orders d
     WHERE d.trip_id = NEW.id AND d.status <> 'CANCELLED'
  LOOP
    PERFORM scm.fn_crew_log_diff(o, n, r.company_id, actor, 'dp', NULL, NEW.id, NULL, NULL, NULL, r.id);
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'fn_crew_log_trip: %', SQLERRM;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION scm.fn_crew_log_stop()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = scm, public
AS $$
DECLARE
  s     record;
  other uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN s := NEW; ELSE s := OLD; END IF;
  SELECT p.trip_id INTO other FROM scm.trip_stops p
   WHERE p.assr_case_id = s.assr_case_id AND p.stop_type = s.stop_type
     AND p.assr_leg_id IS NOT DISTINCT FROM s.assr_leg_id
     AND p.id <> s.id AND p.trip_id <> s.trip_id
   ORDER BY p.created_at DESC LIMIT 1;
  IF TG_OP = 'INSERT' THEN
    PERFORM scm.fn_crew_log_diff(
      CASE WHEN other IS NULL THEN '{}'::jsonb ELSE scm.fn_crew_of_trip(other) END,
      scm.fn_crew_of_trip(s.trip_id),
      (to_jsonb(s)->>'company_id')::bigint, scm.fn_crew_actor(), 'assr',
      NULL, s.trip_id, s.assr_case_id, s.assr_leg_id, s.stop_type::text, NULL);
  ELSIF other IS NULL THEN
    PERFORM scm.fn_crew_log_diff(scm.fn_crew_of_trip(s.trip_id), '{}'::jsonb,
      (to_jsonb(s)->>'company_id')::bigint, scm.fn_crew_actor(), 'assr',
      NULL, s.trip_id, s.assr_case_id, s.assr_leg_id, s.stop_type::text, NULL);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'fn_crew_log_stop: %', SQLERRM;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION scm.fn_crew_log_dp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = scm, public
AS $$
DECLARE
  o jsonb := '{}'::jsonb;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.trip_id IS NOT NULL THEN o := scm.fn_crew_of_trip(OLD.trip_id); END IF;
  PERFORM scm.fn_crew_log_diff(o,
    CASE WHEN NEW.trip_id IS NULL THEN '{}'::jsonb ELSE scm.fn_crew_of_trip(NEW.trip_id) END,
    NEW.company_id, scm.fn_crew_actor(), 'dp', NULL, NEW.trip_id, NULL, NULL, NULL, NEW.id);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'fn_crew_log_dp: %', SQLERRM;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_crew_log_do ON scm.delivery_order_crew;
CREATE TRIGGER trg_crew_log_do
  AFTER INSERT OR UPDATE ON scm.delivery_order_crew
  FOR EACH ROW EXECUTE FUNCTION scm.fn_crew_log_do();

DROP TRIGGER IF EXISTS trg_crew_log_trip ON scm.trips;
CREATE TRIGGER trg_crew_log_trip
  AFTER UPDATE OF driver_id, helper_1_id, helper_2_id, lorry_id ON scm.trips
  FOR EACH ROW
  WHEN (OLD.driver_id IS DISTINCT FROM NEW.driver_id OR OLD.helper_1_id IS DISTINCT FROM NEW.helper_1_id
     OR OLD.helper_2_id IS DISTINCT FROM NEW.helper_2_id OR OLD.lorry_id IS DISTINCT FROM NEW.lorry_id)
  EXECUTE FUNCTION scm.fn_crew_log_trip();

DROP TRIGGER IF EXISTS trg_crew_log_stop_ins ON scm.trip_stops;
CREATE TRIGGER trg_crew_log_stop_ins
  AFTER INSERT ON scm.trip_stops
  FOR EACH ROW WHEN (NEW.assr_case_id IS NOT NULL AND NEW.do_id IS NULL)
  EXECUTE FUNCTION scm.fn_crew_log_stop();

DROP TRIGGER IF EXISTS trg_crew_log_stop_del ON scm.trip_stops;
CREATE TRIGGER trg_crew_log_stop_del
  AFTER DELETE ON scm.trip_stops
  FOR EACH ROW WHEN (OLD.assr_case_id IS NOT NULL AND OLD.do_id IS NULL)
  EXECUTE FUNCTION scm.fn_crew_log_stop();

DROP TRIGGER IF EXISTS trg_crew_log_dp ON scm.dp_orders;
CREATE TRIGGER trg_crew_log_dp
  AFTER INSERT ON scm.dp_orders
  FOR EACH ROW WHEN (NEW.trip_id IS NOT NULL)
  EXECUTE FUNCTION scm.fn_crew_log_dp();

DROP TRIGGER IF EXISTS trg_crew_log_dp_move ON scm.dp_orders;
CREATE TRIGGER trg_crew_log_dp_move
  AFTER UPDATE OF trip_id ON scm.dp_orders
  FOR EACH ROW WHEN (OLD.trip_id IS DISTINCT FROM NEW.trip_id)
  EXECUTE FUNCTION scm.fn_crew_log_dp();

-- SETTLED-MONTH LOCK (owner 2026-12-09). Once a trip month's payroll is approved
-- (any hr_payslips row of that period past DRAFT, the same test Trip Pay's
-- "Payroll approved" tag uses), the crew of a job run in that month can no longer
-- change: the pay is frozen, so a later change would only make the board disagree
-- with what was paid. Trip month = 23rd to 22nd (hr-trip-pay.ts tripMonthOf).
-- Company 1 also pays company 2's runs (TRIP_PAY_INCLUDES_COMPANIES, owner
-- 2026-11-27), so a company-2 run is settled when either company approved.
-- Fails open: if the check itself errors, the write goes ahead.

CREATE OR REPLACE FUNCTION scm.fn_trip_pay_settled(p_company bigint, p_day date)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = scm, public
AS $$
DECLARE
  per text;
BEGIN
  IF p_day IS NULL THEN RETURN NULL; END IF;
  per := CASE WHEN extract(day FROM p_day) <= 22 THEN to_char(p_day, 'YYYY-MM')
              ELSE to_char(p_day + interval '1 month', 'YYYY-MM') END;
  IF EXISTS (SELECT 1 FROM public.hr_payslips s
              WHERE s.period = per AND s.status <> 'DRAFT'
                AND (s.company_id = p_company OR (p_company = 2 AND s.company_id = 1))) THEN
    RETURN per;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION scm.fn_crew_lock_refuse(p_period text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'crew_locked_settled: payroll for % is approved, so the driver, helper and lorry of this job can no longer change', p_period
    USING ERRCODE = 'P0001', HINT = 'Set that month back to Draft in HR > Payroll first.';
END;
$$;

CREATE OR REPLACE FUNCTION scm.fn_crew_lock_trip()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = scm, public
AS $$
DECLARE
  per text;
BEGIN
  per := COALESCE(scm.fn_trip_pay_settled(OLD.company_id, OLD.trip_date), scm.fn_trip_pay_settled(NEW.company_id, NEW.trip_date));
  IF per IS NOT NULL THEN PERFORM scm.fn_crew_lock_refuse(per); END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION scm.fn_crew_lock_do()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = scm, public
AS $$
DECLARE
  per text;
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.driver_1_id IS NOT DISTINCT FROM NEW.driver_1_id AND OLD.driver_2_id IS NOT DISTINCT FROM NEW.driver_2_id
     AND OLD.helper_1_id IS NOT DISTINCT FROM NEW.helper_1_id AND OLD.helper_2_id IS NOT DISTINCT FROM NEW.helper_2_id
     AND OLD.lorry_id IS NOT DISTINCT FROM NEW.lorry_id THEN
    RETURN NEW;
  END IF;
  SELECT x.per INTO per FROM (
    SELECT scm.fn_trip_pay_settled(t.company_id, t.trip_date) AS per
      FROM scm.trip_stops s JOIN scm.trips t ON t.id = s.trip_id
     WHERE s.do_id = NEW.do_id AND t.status::text <> 'CANCELLED'
    UNION ALL
    SELECT scm.fn_trip_pay_settled(d.company_id, (d.delivered_at::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur')::date)
      FROM scm.delivery_orders d WHERE d.id = NEW.do_id AND d.delivered_at IS NOT NULL
  ) x WHERE x.per IS NOT NULL LIMIT 1;
  IF per IS NOT NULL THEN PERFORM scm.fn_crew_lock_refuse(per); END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION scm.fn_crew_lock_stop()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = scm, public
AS $$
DECLARE
  per text;
BEGIN
  SELECT scm.fn_trip_pay_settled(t.company_id, t.trip_date) INTO per FROM scm.trips t WHERE t.id = NEW.trip_id;
  IF per IS NOT NULL THEN PERFORM scm.fn_crew_lock_refuse(per); END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION scm.fn_crew_lock_dp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = scm, public
AS $$
DECLARE
  per text;
BEGIN
  SELECT x.per INTO per FROM (
    SELECT scm.fn_trip_pay_settled(t.company_id, t.trip_date) AS per FROM scm.trips t WHERE t.id IN (OLD.trip_id, NEW.trip_id)
  ) x WHERE x.per IS NOT NULL LIMIT 1;
  IF per IS NOT NULL THEN PERFORM scm.fn_crew_lock_refuse(per); END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_crew_lock_trip ON scm.trips;
CREATE TRIGGER trg_crew_lock_trip
  BEFORE UPDATE OF driver_id, helper_1_id, helper_2_id, lorry_id ON scm.trips
  FOR EACH ROW
  WHEN (OLD.driver_id IS DISTINCT FROM NEW.driver_id OR OLD.helper_1_id IS DISTINCT FROM NEW.helper_1_id
     OR OLD.helper_2_id IS DISTINCT FROM NEW.helper_2_id OR OLD.lorry_id IS DISTINCT FROM NEW.lorry_id)
  EXECUTE FUNCTION scm.fn_crew_lock_trip();

DROP TRIGGER IF EXISTS trg_crew_lock_do ON scm.delivery_order_crew;
CREATE TRIGGER trg_crew_lock_do
  BEFORE INSERT OR UPDATE ON scm.delivery_order_crew
  FOR EACH ROW EXECUTE FUNCTION scm.fn_crew_lock_do();

DROP TRIGGER IF EXISTS trg_crew_lock_stop ON scm.trip_stops;
CREATE TRIGGER trg_crew_lock_stop
  BEFORE INSERT ON scm.trip_stops
  FOR EACH ROW WHEN (NEW.assr_case_id IS NOT NULL AND NEW.do_id IS NULL)
  EXECUTE FUNCTION scm.fn_crew_lock_stop();

DROP TRIGGER IF EXISTS trg_crew_lock_dp ON scm.dp_orders;
CREATE TRIGGER trg_crew_lock_dp
  BEFORE UPDATE OF trip_id ON scm.dp_orders
  FOR EACH ROW WHEN (OLD.trip_id IS NOT NULL AND NEW.trip_id IS NOT NULL AND OLD.trip_id IS DISTINCT FROM NEW.trip_id)
  EXECUTE FUNCTION scm.fn_crew_lock_dp();
