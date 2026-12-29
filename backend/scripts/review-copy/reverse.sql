-- Puts the earlier content back where it was, undoing archive.sql beside this file.
--
-- Run by backend/scripts/review-copy-setup.mjs (STEP=reverse) as the project's
-- admin, inside ONE transaction. By hand:
--   psql -1 -v ON_ERROR_STOP=1 -f reverse.sql
--
-- What it does, in order:
--   1. the review copy's public and scm are renamed aside (review_retired_*),
--      not dropped;
--   2. the archived schemas get their original names back;
--   3. moved extensions go back to the schema they came from (one that is no
--      longer installed is reported and skipped);
--   4. every grant and the REST schema list recorded in review_copy are restored;
--   5. the review_app login is switched off.
-- Nothing is deleted except the review_copy bookkeeping schema itself.
--
-- REVERSAL: run archive.sql again.

SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';

DO $reverse$
DECLARE
  r     record;
  stamp text := to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');
  aside text;
BEGIN
  IF to_regclass('review_copy.restore') IS NULL THEN
    RAISE EXCEPTION 'there is no record of a move to reverse';
  END IF;

  FOR r IN SELECT nspname FROM pg_namespace WHERE nspname IN ('public', 'scm')
              AND nspowner = 'review_app'::regrole LOOP
    aside := 'review_retired_' || r.nspname || '_' || stamp;
    EXECUTE format('REVOKE ALL ON SCHEMA %I FROM service_role', r.nspname);
    EXECUTE format('ALTER SCHEMA %I RENAME TO %I', r.nspname, aside);
  END LOOP;

  FOR r IN SELECT original, archived FROM review_copy.moved_schema LOOP
    EXECUTE format('ALTER SCHEMA %I RENAME TO %I', r.archived, r.original);
  END LOOP;

  FOR r IN SELECT name, original FROM review_copy.moved_extension LOOP
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = r.name) THEN
      EXECUTE format('ALTER EXTENSION %I SET SCHEMA %I', r.name, r.original);
    ELSE
      RAISE NOTICE 'extension % is no longer installed; nothing to move back', r.name;
    END IF;
  END LOOP;

  FOR r IN SELECT statement FROM review_copy.restore ORDER BY seq LOOP
    EXECUTE r.statement;
  END LOOP;

  EXECUTE format('REVOKE CREATE ON DATABASE %I FROM review_app', current_database());
  ALTER ROLE review_app NOLOGIN;
  DROP SCHEMA review_copy CASCADE;

  NOTIFY pgrst, 'reload config';
  NOTIFY pgrst, 'reload schema';
END
$reverse$;
