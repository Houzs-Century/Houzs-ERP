-- Free-tier counters for paid map APIs, one row per <name>:<period>.
-- Written only by scm.reserve_api_quota (Google matrix, Geoapify plans).
--
-- REVERSAL:
--   DROP FUNCTION IF EXISTS scm.reserve_api_quota(text[], integer[], integer[]);
--   DROP TABLE IF EXISTS scm.api_quota_usage;

CREATE TABLE IF NOT EXISTS scm.api_quota_usage (
  counter    text        PRIMARY KEY CHECK (length(counter) > 0),
  used       integer     NOT NULL DEFAULT 0 CHECK (used >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE scm.api_quota_usage ENABLE ROW LEVEL SECURITY;
GRANT ALL ON scm.api_quota_usage TO service_role;

CREATE OR REPLACE FUNCTION scm.reserve_api_quota(p_counters text[], p_units integer[], p_caps integer[])
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
AS $fn$
BEGIN
  IF coalesce(array_length(p_counters, 1), 0) = 0
     OR array_length(p_counters, 1) <> coalesce(array_length(p_units, 1), -1)
     OR array_length(p_counters, 1) <> coalesce(array_length(p_caps, 1), -1) THEN
    RAISE EXCEPTION 'reserve_api_quota: counters, units and caps must be non-empty and the same length';
  END IF;

  INSERT INTO scm.api_quota_usage (counter)
  SELECT unnest(p_counters)
  ON CONFLICT (counter) DO NOTHING;

  PERFORM 1 FROM scm.api_quota_usage
   WHERE counter = ANY (p_counters)
   ORDER BY counter
   FOR UPDATE;

  IF EXISTS (
    SELECT 1
      FROM unnest(p_counters, p_units, p_caps) AS r(counter, units, cap)
      JOIN scm.api_quota_usage u ON u.counter = r.counter
     WHERE u.used + r.units > r.cap
  ) THEN
    RETURN false;
  END IF;

  UPDATE scm.api_quota_usage u
     SET used = u.used + r.units, updated_at = now()
    FROM unnest(p_counters, p_units, p_caps) AS r(counter, units, cap)
   WHERE u.counter = r.counter;

  RETURN true;
END
$fn$;

REVOKE ALL ON FUNCTION scm.reserve_api_quota(text[], integer[], integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION scm.reserve_api_quota(text[], integer[], integer[]) TO service_role;

NOTIFY pgrst, 'reload schema';
