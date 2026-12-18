-- 20261217T1600_google_cache_expiry_pg_cron.sql
-- REVERSAL:
--   SELECT cron.unschedule('google-cache-expiry');
--   SELECT cron.unschedule('cron-history-trim');
--   DROP FUNCTION IF EXISTS scm.run_google_cache_expiry();
--   DROP EXTENSION IF EXISTS pg_cron;   -- only if no other job uses it (none did before this file)
--   GRANTS: none to re-apply; the function is reached only by pg_cron as postgres.
--   Rows already deleted or cleared are not restored by a reversal: Google's terms
--   forbid keeping them, and the next lookup or route asks Google again.
--
-- WHY (owner 2026-12-17, option B): Google Maps Platform terms keep latitude and
-- longitude from the Routes API (B.20.3) and the Geocoding API (B.6.3.1) at most 30
-- consecutive days; anything else is not cacheable at all (ToS 3.2.3(b)). Two tables
-- held Google results forever. Window: 29 days, one day of margin for a late run.
--   scm.geocode_cache     - an address lookup past the window is deleted; the next
--                           lookup asks Google again (geocode.ts already skips it).
--   scm.lorry_day_routes  - a lorry day past the window keeps distance_m, duration_s
--                           and legs (distance and time per leg, no coordinates) for
--                           Fleet Health and Lorry Capacity; the route line (polyline)
--                           and the stop coordinates (stop_key) are cleared.
--
-- WHO RUNS IT (owner 2026-12-17): the database itself, pg_cron, every night 00:05
-- Malaysia time (16:05 UTC), so the delete does not depend on the Worker. Supersedes
-- the "no pg_cron" note in docs/modules/venture-portal-feed.md for this job only.
-- Every run writes a public.job_runs row like the Worker's jobs, so IT > System Health
-- shows it and the existing job-alerts cron raises the alert on a failed or missed
-- night (JOB_CADENCE_MIN "google-cache-expiry", services/jobHealth.ts).
-- pg_cron keeps its own run log in cron.job_run_details forever; a second job trims
-- it to 30 days.
--
-- WHAT THIS CHANGES on production: installs the pg_cron extension, one function,
-- two schedules. The first night clears every Google result older than 29 days.
-- Off Supabase (plain Postgres without pg_cron) the schedules are skipped.

SET search_path = scm, public;

CREATE OR REPLACE FUNCTION scm.run_google_cache_expiry()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = scm, public
AS $fn$
DECLARE
  v_id      uuid        := gen_random_uuid();
  v_started timestamptz := clock_timestamp();
  v_geocode integer     := 0;
  v_routes  integer     := 0;
BEGIN
  INSERT INTO public.job_runs (id, job, started_at, status)
  VALUES (v_id, 'google-cache-expiry', v_started, 'running');
  BEGIN
    DELETE FROM scm.geocode_cache
     WHERE geocoded_at < now() - interval '29 days';
    GET DIAGNOSTICS v_geocode = ROW_COUNT;

    UPDATE scm.lorry_day_routes
       SET polyline = NULL, stop_key = 'expired'
     WHERE computed_at < now() - interval '29 days'
       AND stop_key <> 'expired';
    GET DIAGNOSTICS v_routes = ROW_COUNT;

    UPDATE public.job_runs
       SET status = 'ok', finished_at = clock_timestamp(),
           duration_ms = (extract(epoch FROM clock_timestamp() - v_started) * 1000)::integer
     WHERE id = v_id;
  EXCEPTION WHEN OTHERS THEN
    UPDATE public.job_runs
       SET status = 'error', finished_at = clock_timestamp(), error = left(SQLERRM, 500),
           duration_ms = (extract(epoch FROM clock_timestamp() - v_started) * 1000)::integer
     WHERE id = v_id;
    RETURN jsonb_build_object('ok', false, 'error', SQLERRM);
  END;
  RETURN jsonb_build_object('ok', true, 'geocodeDeleted', v_geocode, 'routesCleared', v_routes);
END
$fn$;

REVOKE ALL ON FUNCTION scm.run_google_cache_expiry() FROM PUBLIC;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON FUNCTION scm.run_google_cache_expiry() FROM anon; END IF; END $$;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON FUNCTION scm.run_google_cache_expiry() FROM authenticated; END IF; END $$;

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN
      RAISE EXCEPTION 'pg_cron is not available on this Supabase database';
    END IF;
    RAISE NOTICE 'pg_cron not available: google-cache-expiry is not scheduled here';
    RETURN;
  END IF;
  CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
  PERFORM cron.schedule(
  'google-cache-expiry',
  '5 16 * * *',
  'SELECT scm.run_google_cache_expiry()'
  );
  PERFORM cron.schedule(
  'cron-history-trim',
  '20 16 * * *',
  $$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '30 days'$$
  );
END
$do$;
