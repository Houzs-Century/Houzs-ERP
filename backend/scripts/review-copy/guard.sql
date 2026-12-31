-- Holds the store-review account still inside the review database, whatever in
-- the app tries to change it: the next reviewer signs in with the same account.
--
-- Installed by the copy's build, in the review database only, after the rows are
-- seeded and after its grants. Never a migration. Safe to run again.
--   BEGIN;
--   SELECT set_config('review.account_email', '<review sign-in address>', true);
--   \i guard.sql
--   COMMIT;
--
-- Refused: the account's sign-in (address, password, two-step, status), its role,
-- position and department, its companies and crew PIN, and changes to that role,
-- position and department. Sign-in itself still records what it records.
-- A build or repair that means to change one of these says so first:
--   SET LOCAL review.build = 'on';
--
-- REVERSAL: DROP FUNCTION public.review_copy_guard() CASCADE; DROP TABLE public.review_copy_guard;

CREATE TABLE IF NOT EXISTS public.review_copy_guard (user_id integer PRIMARY KEY);
REVOKE ALL ON public.review_copy_guard FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.review_copy_guard TO service_role;

CREATE OR REPLACE FUNCTION public.review_copy_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $guard$
DECLARE
  -- TG_ARGV[0] says what the row belongs to; the rest name the columns held
  -- still on UPDATE (none named: the whole row).
  kind    text := TG_ARGV[0];
  was     jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  becomes jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  changed boolean := TG_OP <> 'UPDATE' OR TG_NARGS < 3;
  held    boolean;
  i       int;
BEGIN
  IF current_setting('review.build', true) IS DISTINCT FROM 'on' THEN
    FOR i IN 2 .. TG_NARGS - 1 LOOP
      changed := changed OR (was -> TG_ARGV[i]) IS DISTINCT FROM (becomes -> TG_ARGV[i]);
    END LOOP;
    IF changed THEN
      SELECT EXISTS (
        SELECT 1 FROM public.review_copy_guard g JOIN public.users u ON u.id = g.user_id
         WHERE CASE kind WHEN 'user' THEN u.id WHEN 'role' THEN u.role_id
                         WHEN 'position' THEN u.position_id ELSE u.department_id END::text
               IN (was ->> TG_ARGV[1], becomes ->> TG_ARGV[1])
      ) INTO held;
      IF held THEN
        RAISE EXCEPTION 'The review account and its access cannot be changed in the review copy.'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$guard$;

DO $install$
DECLARE
  reviewer text := lower(btrim(current_setting('review.account_email', true)));
  spec     text[];
BEGIN
  IF coalesce(reviewer, '') = '' THEN
    RAISE EXCEPTION 'set review.account_email to the review sign-in address first';
  END IF;
  DELETE FROM public.review_copy_guard;
  INSERT INTO public.review_copy_guard SELECT id FROM public.users WHERE lower(email) = reviewer;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the review account is not in this database';
  END IF;

  -- table, events, then the function's arguments. A missing table stops the file.
  FOREACH spec SLICE 1 IN ARRAY ARRAY[
    ['users', 'UPDATE OR DELETE', $a$'user', 'id', 'id', 'email', 'password_hash', 'status', 'role_id', 'position_id', 'department_id', 'totp_enabled', 'totp_secret', 'password_change_required_at'$a$],
    ['user_companies', 'INSERT OR UPDATE OR DELETE', $a$'user', 'user_id'$a$],
    ['user_departments', 'INSERT OR UPDATE OR DELETE', $a$'user', 'user_id'$a$],
    ['user_brands', 'INSERT OR UPDATE OR DELETE', $a$'user', 'user_id'$a$],
    ['field_pins', 'INSERT OR UPDATE OR DELETE', $a$'user', 'user_id', 'user_id', 'pin_hash'$a$],
    ['roles', 'UPDATE OR DELETE', $a$'role', 'id'$a$],
    ['role_page_access', 'INSERT OR UPDATE OR DELETE', $a$'role', 'role_id'$a$],
    ['positions', 'UPDATE OR DELETE', $a$'position', 'id'$a$],
    ['position_policy', 'INSERT OR UPDATE OR DELETE', $a$'position', 'position_id'$a$],
    ['position_capabilities', 'INSERT OR UPDATE OR DELETE', $a$'position', 'position_id'$a$],
    ['departments', 'UPDATE OR DELETE', $a$'department', 'id'$a$]
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS review_copy_guard ON public.%I', spec[1]);
    EXECUTE format('CREATE TRIGGER review_copy_guard BEFORE %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.review_copy_guard(%s)',
                   spec[2], spec[1], spec[3]);
  END LOOP;
END
$install$;
