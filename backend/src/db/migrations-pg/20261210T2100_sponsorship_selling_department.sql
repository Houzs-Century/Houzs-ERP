-- 20261210T2100_sponsorship_selling_department.sql
-- REVERSAL:
--   UPDATE scm.accounts SET department_row = NULL
--     WHERE account_code = '591-0000' AND department_row = 'sales';
--   The supplier's sponsorship and rebate credit notes then count in G&A's other
--   income again, as before this migration. GRANTS: none (no object is created or
--   dropped).
--
-- WHY (owner 2026-12-10, 「有时other income还是会分错department」, then 「可以，做吧」).
-- 591-0000 SPONSORSHIP carries a supplier's monthly booth rental sponsor and sales
-- rebate credit notes. The account had no department, so the Department P&L put
-- that money in G&A, while the Performance view estimates the same rebates for the
-- selling department. The Chart of Accounts' Department column now takes a plain
-- department on an income account (backend/src/scm/routes/accounting-chart.ts), and
-- SPONSORSHIP is the selling department's: Exhibition for Houzs, Showroom for 2990
-- (each company's plan, scm.acc_department_settings.plan, resolves 'sales').
--
-- Every company's 591-0000 row: the chart is one list of codes, and the Chart of
-- Accounts screen sets a code's Department for every company carrying it. Only an
-- INCOME row with no department yet is set, so a choice Finance made on the
-- screen is never overwritten. No ledger line, document or balance changes; the
-- Department P&L reads the column on every request.
--
-- Houzs conventions: data only, re-runnable (a second run finds nothing to set).

UPDATE scm.accounts
   SET department_row = 'sales'
 WHERE account_code = '591-0000'
   AND upper(coalesce(account_type, '')) = 'INCOME'
   AND department_row IS NULL;
