-- 20261225T0200_views_security_invoker.sql
--
-- REVERSAL:
--   ALTER VIEW public.inventory_balances     RESET (security_invoker);
--   ALTER VIEW public.v_inventory_lots_open  RESET (security_invoker);
--   ALTER VIEW public.v_inventory_value      RESET (security_invoker);
--   ALTER VIEW public.v_cogs_entries         RESET (security_invoker);
--   ALTER VIEW public.trips                  RESET (security_invoker);
--   ALTER VIEW public.lorries                RESET (security_invoker);
--   Those six, by name, because MEASURED on production 2026-12-25 all six --
--   which is every view in `public` -- were owner-side going in, so RESET on
--   all of them returns the schema exactly to where it started. Part 0 also
--   records each view's prior setting, when the record table from
--   20261225T0100 is present, so a later view added invoker-side is not reset
--   by mistake: prefer that record over this list if it is there.
--   GRANTS: none to restore, and that is the whole point of doing it this way.
--   ALTER VIEW ... SET (...) changes an option on the EXISTING object; it does
--   not drop and recreate it, so the ACL is never emptied. Migration 0189 did
--   DROP VIEW + CREATE VIEW, the recreated view came back with an empty ACL,
--   the Sales Order list went down for every user, and 0190 and 0191 were
--   needed to repair it because nobody had written the grants down. MEASURED on
--   staging before and after this change: owner still postgres, ACL still
--   postgres + service_role + the Hyperdrive role, service_role still reads.
--   Nothing was lost. (It also records the prior setting first -- see part 0.)
--
-- WHAT THIS CHANGES: six views in `public` run as their OWNER today, which is
-- what a view does by default in Postgres. An owner bypasses row level
-- security, so a view is a hole in RLS that the tables underneath it cannot
-- close: 20261225T0100 enabling RLS on those tables does NOT govern a read
-- that arrives through one of these. This makes them run as the CALLER instead,
-- which is what `security_invoker` means, so the caller's own access decides.
--   inventory_balances, v_inventory_lots_open, v_inventory_value,
--   v_cogs_entries, trips, lorries
-- -- inventory valuation, cost of goods, and the fleet.
--
-- WHY IT IS SAFE, established on production before this was written. A view
-- that runs as the caller needs the CALLER to hold SELECT on everything it
-- reads, so the question is whether the application's roles do:
--   - the roles the application reaches the database as are `postgres`
--     (Hyperdrive, and the migration runner) and `service_role` (PostgREST).
--     Both hold SELECT on EVERY table these six views read -- including
--     scm.trips and scm.lorries, which two of them cross into -- and both carry
--     BYPASSRLS, so the switch changes nothing about what they can see.
--   - `anon` and `authenticator` hold SELECT on NONE of those sources and
--     neither bypasses RLS, which is the behaviour this migration exists to
--     make true through the views as well.
--   - the dependency walk found 10 source relations across the six views and
--     ZERO that service_role cannot read.
-- Verified end to end on the staging project first: all six switched, all six
-- still readable afterwards, none reverted, ACL unchanged on every one.
--
-- 20261225T0100 (REVOKE) already closed the EXPOSURE through these views by
-- taking the two roles' privileges away. This closes the MECHANISM, so a future
-- grant -- a default privilege, a new role, a hand-run GRANT -- cannot reopen
-- it. The database linter reports the current state as 6 ERRORs of
-- `security_definer_view`; this is what clears them.
--
-- Houzs conventions: additive, re-runnable; no inner BEGIN/COMMIT.

-- Inventory and fleet screens read these views. Wait 5 s at most for any of them;
-- past that the file rolls back whole and the deploy can be run again.
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Record the prior setting, in the same table 20261225T0100 created, so the
--    reversal names exactly the views this migration changed and not the ones
--    that were already invoker-side.
--
--    Conditional on that table EXISTING. This migration must not depend on
--    20261225T0100 having run: the two are numbered in order and so apply in
--    order when both are on main, but if this one reaches production first, an
--    unconditional UPDATE against a missing table fails the migration -- and a
--    failed migration blocks every later one until somebody fixes it by hand.
--    The REVERSAL header above stands on its own for exactly this reason.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.security_lockdown_20261225') IS NOT NULL THEN
    ALTER TABLE public.security_lockdown_20261225
      ADD COLUMN IF NOT EXISTS was_security_invoker boolean;

    UPDATE public.security_lockdown_20261225 s
       SET was_security_invoker = COALESCE(
             (SELECT option_value = 'true'
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace,
                     pg_options_to_table(c.reloptions)
               WHERE n.nspname = 'public' AND c.relname = s.obj
                 AND option_name = 'security_invoker'),
             false)
     WHERE s.kind = 'v'
       AND s.was_security_invoker IS NULL;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Make every view in public run as the caller. Re-runnable: a view that is
--    already invoker-side is skipped, so a second run is a no-op.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind = 'v'
       AND COALESCE(
             (SELECT option_value
                FROM pg_options_to_table(c.reloptions)
               WHERE option_name = 'security_invoker'),
             'false') <> 'true'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
     ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER VIEW public.%I SET (security_invoker = true)', r.relname);
  END LOOP;
END $$;
