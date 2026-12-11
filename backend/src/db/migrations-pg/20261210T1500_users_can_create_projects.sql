-- 20261210T1500_users_can_create_projects.sql
-- REVERSAL: ALTER TABLE public.users DROP COLUMN IF EXISTS can_create_projects;
--   Revert the code first: services/auth.ts loads it onto the signed-in user,
--   services/pmsAccess.ts canCreateEvent reads it (New Project, the fair
--   re-assign), routes/users.ts PATCH /:id writes it, and the frontend
--   auth/salesAccess.ts canCreateEvent mirrors it. The rule it replaced (a Role
--   named BD, the Title Owner, or one named account) is in git history.
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHAT THIS CHANGES: one new column on users, 0 for everybody, then 1 for the
-- active accounts that may open a project today: a Role whose name has the
-- word BD, the Title Owner, and two accounts by id (4, named in the 2026-07-24
-- rule; 139, added by the owner on 2026-12-10). On production that is four
-- accounts. The add and the backfill run only when the column is new, so a
-- re-run never re-ticks someone who was unticked since.
--
-- WHY (owner 2026-12-10): who may open a project becomes a tick per member,
-- "Can open projects" on the member page, instead of a rule in the code.
-- Houzs conventions: additive, re-runnable; no inner BEGIN/COMMIT.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'can_create_projects'
  ) THEN
    ALTER TABLE public.users ADD COLUMN can_create_projects integer NOT NULL DEFAULT 0;

    UPDATE public.users u
       SET can_create_projects = 1
     WHERE u.status = 'active'
       AND (
         u.id IN (4, 139)
         OR EXISTS (SELECT 1 FROM public.roles r
                     WHERE r.id = u.role_id AND lower(r.name) ~ '\mbd\M')
         OR EXISTS (SELECT 1 FROM public.positions p
                     WHERE p.id = u.position_id AND lower(btrim(p.name)) = 'owner')
       );
  END IF;
END $$;
