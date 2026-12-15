-- Security audit ERP-01 / ERP-02 (2026-12-15): one atomic guess-counter for the
-- POS PIN door, the POS 2FA step, POS verify-pin and the admin step-up check.
--
-- Its own table: scm.pos_pin_attempts is the 2990 table (staff_id uuid ->
-- scm.staff, count, reset_at; see 0167) and cannot hold device / company /
-- per-user keys. Keys are prefixed text: staff:<uuid>, dev:<terminal>,
-- co:<company>, totp:<user>, stepup:<user>.
--
-- scm.reserve_attempt(key, cap, window, lock_base, lock_max) takes the row lock
-- and decides in one call, so concurrent guesses are serialised:
--   - a locked key is refused and NOT counted again;
--   - otherwise the attempt is counted inside a rolling window of p_window_s;
--   - the attempt that passes the cap locks the key for
--     lock_base * 2^strikes seconds (capped at lock_max), and strikes grows;
--   - strikes decay after 24 hours without activity.
-- The caller refunds a counted slot (UPDATE … fail_count - 1) or clears the key
-- (DELETE) when the guess turns out right.
--
-- REVERSAL:
--   DROP FUNCTION IF EXISTS scm.reserve_attempt(text, integer, integer, integer, integer);
--   DROP TABLE IF EXISTS scm.attempt_guard;

CREATE TABLE IF NOT EXISTS scm.attempt_guard (
  key          text        PRIMARY KEY CHECK (length(key) > 0),
  fail_count   integer     NOT NULL DEFAULT 0 CHECK (fail_count >= 0),
  window_start timestamptz NOT NULL DEFAULT now(),
  strikes      integer     NOT NULL DEFAULT 0 CHECK (strikes >= 0),
  locked_until timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE scm.attempt_guard ENABLE ROW LEVEL SECURITY;
GRANT ALL ON scm.attempt_guard TO service_role;

CREATE OR REPLACE FUNCTION scm.reserve_attempt(
  p_key text,
  p_cap integer,
  p_window_s integer,
  p_lock_base_s integer,
  p_lock_max_s integer
)
RETURNS TABLE (allowed boolean, retry_after integer, newly_locked boolean)
LANGUAGE plpgsql
VOLATILE
AS $fn$
DECLARE
  r scm.attempt_guard%ROWTYPE;
  v_lock integer;
BEGIN
  IF p_key IS NULL OR length(p_key) = 0 OR p_cap < 1 OR p_window_s < 1 OR p_lock_base_s < 1 OR p_lock_max_s < p_lock_base_s THEN
    RAISE EXCEPTION 'reserve_attempt: bad arguments';
  END IF;

  INSERT INTO scm.attempt_guard (key) VALUES (p_key) ON CONFLICT (key) DO NOTHING;
  SELECT * INTO r FROM scm.attempt_guard WHERE key = p_key FOR UPDATE;

  IF r.locked_until IS NOT NULL AND r.locked_until > now() THEN
    RETURN QUERY SELECT false, GREATEST(1, ceil(EXTRACT(EPOCH FROM (r.locked_until - now())))::integer), false;
    RETURN;
  END IF;

  IF r.updated_at < now() - interval '24 hours' THEN
    r.strikes := 0;
  END IF;
  IF r.fail_count = 0 OR now() >= r.window_start + make_interval(secs => p_window_s) THEN
    r.fail_count := 0;
    r.window_start := now();
  END IF;
  r.fail_count := r.fail_count + 1;

  IF r.fail_count > p_cap THEN
    v_lock := LEAST(p_lock_base_s::float8 * power(2, LEAST(r.strikes, 20)), p_lock_max_s::float8)::integer;
    UPDATE scm.attempt_guard
       SET fail_count = 0, window_start = now(), strikes = r.strikes + 1,
           locked_until = now() + make_interval(secs => v_lock), updated_at = now()
     WHERE key = p_key;
    RETURN QUERY SELECT false, v_lock, true;
    RETURN;
  END IF;

  UPDATE scm.attempt_guard
     SET fail_count = r.fail_count, window_start = r.window_start, strikes = r.strikes,
         locked_until = NULL, updated_at = now()
   WHERE key = p_key;
  RETURN QUERY SELECT true, 0, false;
END;
$fn$;

REVOKE ALL ON FUNCTION scm.reserve_attempt(text, integer, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION scm.reserve_attempt(text, integer, integer, integer, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
