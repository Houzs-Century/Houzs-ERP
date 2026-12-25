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
--     -- and part 4's policies, which go WITH part 1 and not before it:
--     SELECT 'DROP POLICY houzs_connect_read ON public.'||quote_ident(tablename)||';'
--       FROM pg_policies WHERE schemaname='public' AND policyname='houzs_connect_read';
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

-- Part 1 holds a lock on every table it has reached until the commit, so while it
-- waits for one busy table, everything behind the others waits too. Wait 5 s at
-- most for any table; past that the file rolls back whole and the deploy can be
-- run again. Measured on staging 2026-12-25: 328 tables and the grants, 0.2 s.
SET LOCAL lock_timeout = '5s';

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

-- ---------------------------------------------------------------------------
-- 4. Give `houzs_connect` back the reads it already holds a GRANT for.
--
--    WITHOUT THIS PART, THIS MIGRATION BREAKS A LIVE INTEGRATION. Houzs
--    Connect reads a small number of tables out of this database as the login
--    role `houzs_connect`. That role does NOT carry BYPASSRLS, so part 1 --
--    row level security ON with NO policy -- silently turns its reads into
--    ZERO ROWS. Not an error: zero rows, which is the worst shape, because the
--    integration keeps answering and starts answering wrongly.
--
--    MEASURED, not reasoned, on the staging project with a throwaway role of
--    the same shape (login, NOBYPASSRLS, a SELECT grant on one table, dropped
--    again in the same statement): the owner saw 6 rows, the role saw 0 after
--    part 1, and 6 again with one explicit SELECT policy. Both directions.
--
--    WHY THE STAGING RUN DID NOT CATCH IT, which is the lesson worth keeping:
--    the first verification asked "can privileged reads still work?" and
--    answered yes -- against roles that BYPASS row level security, so the
--    answer was true and about a different question. Staging has no
--    non-bypassing login role at all (`hyperdrive_staging` bypasses), so
--    staging cannot reproduce production's role set. A green staging run is
--    not evidence about production for anything role-shaped.
--
--    This widens NOTHING. The role already holds SELECT on these tables by
--    GRANT; the policy only stops RLS from nulling a grant that exists today.
--    Revoke the grant later and the policy is inert. The GRANT stays the
--    boundary. Driven off the grants rather than a hard-coded table list, so
--    it stays correct if the grants change, and skipped entirely where the
--    role does not exist -- a missing role would fail this migration, and a
--    failed migration blocks every later one until somebody fixes it by hand.
--
--    REVERSAL for this part: DROP POLICY houzs_connect_read ON public.<table>
--    for every table carrying it --
--      SELECT 'DROP POLICY houzs_connect_read ON public.'||quote_ident(tablename)||';'
--        FROM pg_policies WHERE schemaname='public' AND policyname='houzs_connect_read';
--    Dropping them puts the integration back to zero rows, so only do it
--    together with reversing part 1.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r record; made int := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'houzs_connect') THEN
    RAISE NOTICE 'houzs_connect is not a role here; part 4 has nothing to do';
    RETURN;
  END IF;

  FOR r IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'p')
       AND has_table_privilege('houzs_connect', c.oid, 'SELECT')
       AND NOT EXISTS (
             SELECT 1 FROM pg_policies p
              WHERE p.schemaname = 'public'
                AND p.tablename = c.relname
                AND p.policyname = 'houzs_connect_read')
     ORDER BY c.relname
  LOOP
    EXECUTE format(
      'CREATE POLICY houzs_connect_read ON public.%I FOR SELECT TO houzs_connect USING (true)',
      r.relname);
    made := made + 1;
  END LOOP;

  RAISE NOTICE 'part 4: % read policies created for houzs_connect', made;
END $$;
