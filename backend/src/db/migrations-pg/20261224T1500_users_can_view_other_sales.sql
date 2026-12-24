-- 20261224T1500_users_can_view_other_sales.sql
-- REVERSAL: ALTER TABLE public.users DROP COLUMN IF EXISTS can_view_other_sales;
--   Revert the code first: services/auth.ts loads it onto the signed-in user,
--   scm/lib/houzs-perms.ts canViewAllSalesOrders, routes/pos.ts
--   canTargetSalesperson and the scm.so.viewAll capability read it, and
--   routes/users.ts PATCH /:id writes it.
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHAT THIS CHANGES: one new column on users, 0 for everybody. No backfill:
-- nobody sees more than before until someone who manages members ticks them.
--
-- WHY (ticket 2990-0089): one salesperson helps process other salespersons'
-- Sales Orders. scm.so.view_all is granted to a whole Role; this is a tick per
-- member, "See every salesperson's orders" on the member page, and it opens
-- Sales Orders only.
-- Houzs conventions: additive, re-runnable; no inner BEGIN/COMMIT.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'can_view_other_sales'
  ) THEN
    ALTER TABLE public.users ADD COLUMN can_view_other_sales integer NOT NULL DEFAULT 0;
  END IF;
END $$;
