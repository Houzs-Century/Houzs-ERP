-- 20261230T1200_scm_acc_old_orders.sql
-- REVERSAL: deploy the previous Worker first (the Performance P&L reads this table, and
--   PUT /acc-events/departments/old-orders writes it), then (the marks live only here:
--   export them before dropping it)
--     DROP TABLE IF EXISTS scm.acc_old_orders;
--   Every marked order then counts in Performance again, in the month of its SO date.
--   GRANTS to restore with the table: SELECT, INSERT, UPDATE, DELETE to service_role.
--
-- WHAT THIS CHANGES: one new empty table; nothing existing is altered. A row says one
--   sales order is old: sold before the company's books start
--   (scm.acc_company_settings.books_start_date) and keyed in again after it.
--
-- WHY (owner 2026-12-29: 「感觉不可能 net profit 这么高啊！」; 2026-12-30: 「要，开始做」): when
--   Houzs moved to the ERP, orders sold before 1 September 2026 were keyed in again with a
--   September date, so the Performance P&L read September as if they were sold in it. It
--   counts only the orders sold from the books' start on. The day an order was sold cannot
--   be told from its fields, so Finance marks the old ones, and takes a mark away, on the
--   list a Performance figure opens. Each change is in the order's own History
--   (scm.mfg_so_audit_log). The order itself, its SO date and every other report stay.
--
-- SAFE ON PRODUCTION: a new table, empty; the Worker already live does not read it.
-- RE-RUN: no-op once the table is there.
--
-- Verified against: staging (minnapsemfzjmtvnnvdd) by the Staging Migrations run named in the PR.

CREATE TABLE IF NOT EXISTS scm.acc_old_orders (
  company_id  bigint      NOT NULL REFERENCES public.companies(id),
  so_doc_no   text        NOT NULL,
  marked_by   text        NULL,
  marked_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, so_doc_no)
);

-- Same as 20261112T1300: RLS on, no policies; the Worker's service_role bypasses RLS.
ALTER TABLE scm.acc_old_orders ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE scm.acc_old_orders TO service_role;

NOTIFY pgrst, 'reload schema';
