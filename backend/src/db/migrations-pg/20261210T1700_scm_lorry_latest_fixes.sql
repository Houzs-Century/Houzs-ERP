-- 20261210T1700 — the live lorry map reads one GPS fix per lorry, not a whole day.
--
-- WHY. GET /lorries/positions/latest is polled every 60 s by every open map. It
-- paged through every scm.lorry_positions row of the last 24 h (943 rows for 4
-- lorries on 10 Dec, read from production through /lorries/:id/track) only to
-- keep the newest row per lorry in the Worker. Supabase egress is over quota.
--
-- WHAT. One new read-only function: for each lorry, its newest fix at or after
-- p_since, found by a backward scan of the existing UNIQUE (lorry_id,
-- recorded_at) index. Same columns the route read before. No table, row or
-- existing object is changed.
--
-- REVERSAL: revert the code first (backend/src/scm/routes/lorries.ts
-- latestFixPerLorry back to the paged lorry_positions read), then:
--   DROP FUNCTION IF EXISTS scm.lorry_latest_fixes(timestamptz);
--   GRANTS: the EXECUTE below goes with the function.

SET search_path = public;

CREATE OR REPLACE FUNCTION scm.lorry_latest_fixes(p_since timestamptz)
RETURNS TABLE (
  lorry_id uuid, lat double precision, lng double precision, speed_kmh double precision,
  heading double precision, ignition boolean, street text, recorded_at timestamptz, received_at timestamptz
)
LANGUAGE sql STABLE
AS $$
  SELECT p.lorry_id, p.lat, p.lng, p.speed_kmh, p.heading, p.ignition, p.street, p.recorded_at, p.received_at
    FROM scm.lorries l
    CROSS JOIN LATERAL (
      SELECT * FROM scm.lorry_positions x
       WHERE x.lorry_id = l.id AND x.recorded_at >= p_since
       ORDER BY x.recorded_at DESC
       LIMIT 1
    ) p
$$;

REVOKE ALL ON FUNCTION scm.lorry_latest_fixes(timestamptz) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION scm.lorry_latest_fixes(timestamptz) TO service_role;
  END IF;
END $$;
