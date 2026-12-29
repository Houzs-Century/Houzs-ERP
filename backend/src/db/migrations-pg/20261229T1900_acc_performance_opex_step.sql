-- 20261229T1900_acc_performance_opex_step.sql
-- REVERSAL: deploy the previous Worker first, then (a second rate typed on the page lives
--   only here: export the two columns before dropping them)
--     ALTER TABLE scm.acc_company_settings DROP CONSTRAINT IF EXISTS acc_company_settings_opex_above_chk,
--       DROP COLUMN IF EXISTS performance_opex_above_rate_bp, DROP COLUMN IF EXISTS performance_opex_above_sen;
--   The operating rate is then one rate whatever a month sold, as before.
--   GRANTS: none to re-apply, a column rides its table's grants.
--
-- WHAT THIS CHANGES: two nullable columns on scm.acc_company_settings, read together:
--     performance_opex_above_sen      a month whose sales excluding service come to more
--                                     than this many sen pays, for the whole month,
--     performance_opex_above_rate_bp  this rate for operating and logistics in place of
--                                     performance_opex_rate_bp (basis points of those sales).
--   Both NULL = one rate whatever the month sold, as every row reads today. Then ONE row is
--   set: 2990's (company code '2990'), 14% above RM 400,000. The UPDATE touches only a row
--   with neither set, so what is typed on the page before this runs is never overwritten.
--   Houzs's row stays as it is: its operating charge is the Department P&L's own 7%.
--
-- WHY (owner 2026-12-29: 「PNL performance 的operating 和logistics应该不是用actual的吧，
--   应该是用percentage的16%， above 400k 14%」): 2990 is billed for operating and logistics a
--   month behind, on bills naming no showroom. On orders it takes a rate of the month's own
--   sales instead, and the rate falls once the month is above RM 400,000.
--
-- SAFE ON PRODUCTION: nullable, no default, so the table is not rewritten; one row updated;
--   the Worker already live names its own columns and does not read the new ones.
-- RE-RUN: no-op while 2990 has a second rate.
--
-- Verified against: staging (minnapsemfzjmtvnnvdd) by the Staging Migrations run named in the PR.

ALTER TABLE scm.acc_company_settings
  ADD COLUMN IF NOT EXISTS performance_opex_above_sen bigint,
  ADD COLUMN IF NOT EXISTS performance_opex_above_rate_bp integer;

ALTER TABLE scm.acc_company_settings DROP CONSTRAINT IF EXISTS acc_company_settings_opex_above_chk;
ALTER TABLE scm.acc_company_settings
  ADD CONSTRAINT acc_company_settings_opex_above_chk CHECK (
    (performance_opex_above_sen IS NULL AND performance_opex_above_rate_bp IS NULL)
    OR (performance_opex_above_sen > 0 AND performance_opex_above_rate_bp BETWEEN 0 AND 10000
        AND performance_opex_above_sen IS NOT NULL AND performance_opex_above_rate_bp IS NOT NULL)
  );

COMMENT ON COLUMN scm.acc_company_settings.performance_opex_above_sen IS
  'A month whose sales excluding service are above this (sen) takes performance_opex_above_rate_bp for the whole month. NULL = one rate.';
COMMENT ON COLUMN scm.acc_company_settings.performance_opex_above_rate_bp IS
  'The operating and logistics rate (basis points) of a month above performance_opex_above_sen. NULL = one rate.';

UPDATE scm.acc_company_settings s
   SET performance_opex_above_sen = 40000000,
       performance_opex_above_rate_bp = 1400
  FROM public.companies co
 WHERE co.id = s.company_id
   AND co.code = '2990'
   AND s.performance_opex_above_sen IS NULL
   AND s.performance_opex_above_rate_bp IS NULL;

NOTIFY pgrst, 'reload schema';
