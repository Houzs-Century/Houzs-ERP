-- 20261225T1510_users_second_full_access_granter.sql
-- REVERSAL: UPDATE public.users SET can_grant_full_access = 0 WHERE id = 90;
--
-- Ticks the second account the owner named (id 90, 2026-12-25), so two people
-- may give full access from the first day. Data only, one row. A separate file
-- because 20261225T1500 has already been applied on staging.

UPDATE public.users SET can_grant_full_access = 1 WHERE id = 90 AND status = 'active';
