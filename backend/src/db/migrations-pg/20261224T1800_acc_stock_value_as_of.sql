-- 20261224T1800 — the stock value a report prints comes added up by the database.
--
-- WHY. Owner 2026-12-16, the Supabase egress goal: a P&L needs the stock value on two
--   dates and read every stock movement of the company to get them.
--
-- WHAT. scm.acc_stock_value_as_of — the value of the company's own goods as of the end of
--   a day, per warehouse, by the rules of acc/stock-close.ts (signedCost, the business date
--   else the keyed time, no consignment goods). It only reads. No table and no row is changed.
--
-- REVERSAL: revert the code first (dbSources.stockByBucket in
--   backend/src/scm/routes/accounting-reports.ts back to the movements read), then:
--     DROP FUNCTION IF EXISTS scm.acc_stock_value_as_of(bigint, date);
--   GRANTS: the EXECUTE below goes with the function.
--
-- Verified against: tests-pg/stockValueAsOf.pg.test.ts.

SET search_path = scm, public;

CREATE OR REPLACE FUNCTION scm.acc_stock_value_as_of(p_company_id bigint, p_date date)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = scm, public
AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.warehouse_id), '[]'::jsonb)
    FROM (
      SELECT m.warehouse_id,
             sum(CASE
                   WHEN m.movement_type::text = 'IN' THEN abs(COALESCE(m.total_cost_sen, 0))
                   WHEN m.movement_type::text = 'OUT' THEN -abs(COALESCE(m.total_cost_sen, 0))
                   WHEN COALESCE(m.qty, 0) = 0 THEN COALESCE(m.total_cost_sen, 0)
                   WHEN m.qty > 0 THEN abs(COALESCE(m.total_cost_sen, 0))
                   ELSE -abs(COALESCE(m.total_cost_sen, 0))
                 END) AS value_sen
        FROM scm.inventory_movements m
       WHERE m.company_id = p_company_id
         AND (m.movement_date <= p_date
              OR (m.movement_date IS NULL
                  AND m.created_at AT TIME ZONE 'UTC' < p_date + time '23:59:59.999'))
         AND upper(COALESCE(m.source_doc_type, '')) NOT IN ('PC_RECEIVE', 'PC_RETURN', 'PURCHASE_CONSIGNMENT_NOTE')
         AND COALESCE(m.source_doc_no, '') !~* '(^|-)PCR-'
       GROUP BY m.warehouse_id
    ) s
$$;

REVOKE ALL ON FUNCTION scm.acc_stock_value_as_of(bigint, date) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION scm.acc_stock_value_as_of(bigint, date) TO service_role;
  END IF;
END $$;

-- Let PostgREST see the function without a manual reload.
NOTIFY pgrst, 'reload schema';
