-- 20261225T0100_public_schema_deny_anon.sql
--
-- REVERSAL: read public.security_lockdown_20261225, which this migration fills
--   BEFORE it changes anything, and put back exactly what it records:
--     DO $$ DECLARE r record; BEGIN
--       FOR r IN SELECT obj FROM public.security_lockdown_20261225 WHERE had_anon_grants LOOP
--         EXECUTE format('GRANT ALL ON public.%I TO anon, authenticated', r.obj);
--       END LOOP; END $$;
--     DO $$ DECLARE r record; BEGIN
--       FOR r IN SELECT obj FROM public.security_lockdown_20261225
--                 WHERE NOT had_rls AND kind IN ('r','p') LOOP
--         EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', r.obj);
--       END LOOP; END $$;
--     ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
--       GRANT ALL ON TABLES TO anon, authenticated;
--   GRANTS: the record table is why this is reversible. Migration 0189 recreated
--   a view, nobody had written its grants down, and that took the Sales Order
--   list down for every user and needed 0190 and 0191 to repair. Every object
--   this touches is written down first, with its exact prior state.
--
-- WHAT THIS CHANGES: brings schema `public` to the posture `scm` and `connect`
-- already hold, and that HRMS migration 0056 applied there on 2026-12-19 after
-- the same database-linter finding: row level security on, no policies, and no
-- privileges for the `anon` or `authenticated` roles. Supabase's default grants
-- had left those two roles holding privileges they are never used with here.
--
-- WHY IT IS SAFE, established on production before this was written:
--   - roles that bypass RLS include postgres and service_role. The Worker
--     reaches the database as service_role (PostgREST) and postgres
--     (Hyperdrive), and every table in `public` is OWNED by postgres, so RLS
--     never applies to the application.
--   - no table in `public` carries FORCE ROW LEVEL SECURITY, so an owner or a
--     BYPASSRLS role is never filtered.
--   - 24h of request logs: service_role and supabase_admin only. ZERO requests
--     as `anon`, ZERO as `authenticated`.
--   - frontend/package.json has no @supabase/supabase-js and the SPA never
--     calls createClient: it talks to the Worker only. SUPABASE_ANON_KEY is
--     declared in backend/src/types.ts and read nowhere in backend/src.
--   Nothing in this system uses either role, so removing their access cannot
--   break it. Verified end to end against the staging project first.
--
-- Part 2 is not redundant with part 1 and must not be dropped: a SECURITY
-- DEFINER view runs as its owner and therefore bypasses RLS, so enabling RLS on
-- the tables beneath such a view does not govern reads through it. Part 2 also
-- removes TRUNCATE, which row level security does not restrict.
--
-- Houzs conventions: additive, re-runnable; no inner BEGIN/COMMIT.

-- ---------------------------------------------------------------------------
-- 0. Write down what we are about to change, so the reversal above is exact.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.security_lockdown_20261225 (
  obj              text PRIMARY KEY,
  kind             "char"      NOT NULL,
  had_rls          boolean     NOT NULL,
  had_anon_grants  boolean     NOT NULL,
  anon_privileges  text,
  auth_privileges  text,
  recorded_at      timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.security_lockdown_20261225
      (obj, kind, had_rls, had_anon_grants, anon_privileges, auth_privileges)
SELECT c.relname,
       c.relkind,
       c.relrowsecurity,
       has_table_privilege('anon', c.oid, 'SELECT')
         OR has_table_privilege('anon', c.oid, 'INSERT')
         OR has_table_privilege('anon', c.oid, 'UPDATE')
         OR has_table_privilege('anon', c.oid, 'DELETE'),
       (SELECT string_agg(DISTINCT g.privilege_type, ',' ORDER BY g.privilege_type)
          FROM information_schema.role_table_grants g
         WHERE g.table_schema = 'public' AND g.table_name = c.relname AND g.grantee = 'anon'),
       (SELECT string_agg(DISTINCT g.privilege_type, ',' ORDER BY g.privilege_type)
          FROM information_schema.role_table_grants g
         WHERE g.table_schema = 'public' AND g.table_name = c.relname AND g.grantee = 'authenticated')
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public'
   AND c.relkind IN ('r', 'p', 'v', 'm')
   AND c.relname <> 'security_lockdown_20261225'
    ON CONFLICT (obj) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1. Row level security, with NO policy, on every table in public that has it
--    off. Deny-all for anon and authenticated; the application's roles bypass
--    RLS, as established above.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'p')
       AND NOT c.relrowsecurity
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
     ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.relname);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Take the anon and authenticated privileges away across the schema. See the
--    note above on why this is not redundant with part 1. service_role,
--    postgres and supabase_admin are untouched.
-- ---------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Keep it closed. Without this, Supabase's default privileges hand anon and
--    authenticated privileges on the next table any migration creates, and the
--    sweep above decays into a one-off. A new table in public still needs its
--    own ENABLE ROW LEVEL SECURITY line; this only stops the grants returning.
-- ---------------------------------------------------------------------------
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated;
