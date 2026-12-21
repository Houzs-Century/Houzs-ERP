-- 20261216T1000_acc_department_showroom_accounts.sql
--
-- WHY. Owner 2026-12-16: the P&L of a company selling in its showrooms, by showroom
-- (「我要可以单看一个showroom，或多个showroom」). A cost counts in the showroom written on
-- its ledger line; an account that is one showroom's own, as its rent is, has no
-- showroom on its lines, so Finance names it once on the Department P&L instead.
--
-- WHAT THIS CHANGES: one nullable jsonb column, scm.acc_department_settings
-- .showroom_accounts — {"<account code>": <Showroom project id>}. null = none. No
-- company gets one here (this repository is public). Read by
-- scm/routes/acc-departments.ts; written by PUT /departments/showroom-accounts.
--
-- Additive, idempotent, schema-qualified. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   ALTER TABLE scm.acc_department_settings DROP COLUMN IF EXISTS showroom_accounts;
--   Revert the code first (scm/routes/acc-departments.ts reads and writes it). No
--   journal entry depends on it. GRANTS: none — a column on an existing table rides
--   its grants.

SET search_path = public, scm;

ALTER TABLE scm.acc_department_settings ADD COLUMN IF NOT EXISTS showroom_accounts jsonb;

NOTIFY pgrst, 'reload schema';
