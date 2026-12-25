-- 20261221T2000 — the reports ask the database for the ledger's totals and for
-- the journals that move money, instead of reading every line.
--
-- WHY. Owner 2026-12-21 「一起改」: Houzs' Dashboard took about 20 seconds. One
--   opening read the whole ledger through PostgREST twice, 1,000 lines a request
--   and one request after another, although the P&L and the Balance Sheet need
--   only each account's total, and the Cash Flow only the journals that touch a
--   bank or a card-clearing account. Every request also sorted the whole ledger
--   first, because the view carries an ORDER BY of its own. And a paged read
--   stops at 50,000 lines: past that, a report over the whole ledger would show
--   figures over a part of it.
--
-- WHAT.
--   1. scm.v_gl_entries — the same columns, joins and books-start rule, without
--      its trailing ORDER BY. A reader that needs an order names it.
--   2. scm.acc_gl_sums — debit and credit per account, and per month when asked,
--      over the lines the books count: posted, inside the company's books and on
--      neither side of a reversal pair (acc/reversal-pairs.ts).
--   3. scm.acc_gl_cash_lines — every counted line of the journals in a range that
--      have a line on one of the accounts named.
--   Both functions only read, and answer one JSON value, which PostgREST's row
--   limit does not cut. No table and no row is changed.
--
-- SHAPE. The view's column list is copied verbatim from 20261028T2100; CREATE OR
--   REPLACE VIEW keeps its columns and its grants (postgres, service_role).
--   plan_cache_mode: the range and the accounts decide the plan, so it is made
--   for the values asked, never for unknown ones.
--
-- REVERSAL: revert the code first (every reader through
--   backend/src/acc/ledger-reads.ts back to its paged read), then:
--     DROP FUNCTION IF EXISTS scm.acc_gl_sums(bigint, boolean, date, date);
--     DROP FUNCTION IF EXISTS scm.acc_gl_cash_lines(bigint, text[], date, date);
--   GRANTS: the EXECUTE below goes with each function. The view: re-run
--   v_gl_entries' block from 20261028T2100 (CREATE OR REPLACE keeps its grants).
--
-- Verified against: tests-pg/ledgerTotals.pg.test.ts (postgres:16).

SET search_path = scm, public;

CREATE OR REPLACE VIEW scm.v_gl_entries AS
 SELECT l.id AS line_id,
    j.je_no,
    j.entry_date,
    j.source_type,
    j.source_doc_no,
    l.line_no,
    l.account_code,
    a.account_name,
    a.account_type,
    l.debit_sen,
    l.credit_sen,
    l.party_type,
    l.party_code,
    l.party_name,
    l.notes,
    j.posted,
    j.posted_at,
    j.company_id,
    j.reversed,
    j.reversed_by_je,
    j.opening
   FROM scm.journal_entry_lines l
     JOIN scm.journal_entries j ON j.id = l.journal_entry_id
     -- BOTH halves of the composite key 0188 created: on account_code alone every
     -- line would match the other company's identically-coded account as well.
     JOIN scm.accounts a
       ON a.account_code = l.account_code
      AND a.company_id = j.company_id
     -- The day the company's books start (a soft launch before it is not in the books).
     LEFT JOIN scm.acc_company_settings bs ON bs.company_id = j.company_id
  WHERE j.posted = true
    AND (bs.books_start_date IS NULL
      OR j.opening
      OR (j.entry_date >= bs.books_start_date
          AND NOT (j.source_type IN ('STOCKADJ', 'STOCKADJ_REVERSAL')
                   AND substring(j.source_doc_no FROM '([0-9]{4}-[0-9]{2})$') < to_char(bs.books_start_date, 'YYYY-MM'))));

CREATE OR REPLACE FUNCTION scm.acc_gl_sums(
  p_company_id bigint, p_by_month boolean, p_from date DEFAULT NULL, p_to date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = scm, public
SET plan_cache_mode = force_custom_plan
AS $$
BEGIN
  RETURN (
    SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.ym, s.code), '[]'::jsonb)
      FROM (
        SELECT CASE WHEN p_by_month THEN to_char(g.entry_date, 'YYYY-MM') END AS ym,
               g.account_code AS code,
               g.account_name AS name,
               g.account_type AS type,
               sum(g.debit_sen) AS debit_sen,
               sum(g.credit_sen) AS credit_sen
          FROM scm.v_gl_entries g
         WHERE g.company_id = p_company_id
           AND g.reversed IS NOT TRUE
           AND g.reversed_by_je IS NULL
           AND (p_from IS NULL OR g.entry_date >= p_from)
           AND (p_to IS NULL OR g.entry_date <= p_to)
         GROUP BY 1, 2, 3, 4
      ) s
  );
END
$$;

CREATE OR REPLACE FUNCTION scm.acc_gl_cash_lines(
  p_company_id bigint, p_codes text[], p_from date, p_to date
)
RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = scm, public
SET plan_cache_mode = force_custom_plan
AS $$
BEGIN
  RETURN (
    SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.line_id), '[]'::jsonb)
      FROM (
        SELECT g.line_id, g.je_no, g.entry_date, g.source_type, g.source_doc_no,
               g.account_code, g.account_name, g.debit_sen, g.credit_sen,
               g.party_code, g.party_name, g.notes
          FROM scm.v_gl_entries g
         WHERE g.company_id = p_company_id
           AND g.entry_date BETWEEN p_from AND p_to
           AND g.reversed IS NOT TRUE
           AND g.reversed_by_je IS NULL
           AND g.je_no IN (
                 SELECT x.je_no
                   FROM scm.v_gl_entries x
                  WHERE x.company_id = p_company_id
                    AND x.entry_date BETWEEN p_from AND p_to
                    AND x.account_code = ANY (p_codes))
      ) s
  );
END
$$;

REVOKE ALL ON FUNCTION scm.acc_gl_sums(bigint, boolean, date, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION scm.acc_gl_cash_lines(bigint, text[], date, date) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION scm.acc_gl_sums(bigint, boolean, date, date) TO service_role;
    GRANT EXECUTE ON FUNCTION scm.acc_gl_cash_lines(bigint, text[], date, date) TO service_role;
  END IF;
END $$;

-- Let PostgREST see the two functions without a manual reload.
NOTIFY pgrst, 'reload schema';
