-- 20261224T0500_scm_vp_commission.sql
--
-- ERP -> Venture Portal: what Houzs PAID on each sales order, so Houzs Venture can check it collected right
-- (portal contract §14; receiver POST /api/erp/v1/commission; sender scm/lib/venture-portal-commission.ts).
--
-- THE BODY: one company's whole record —
--   months    every closed month (scm.event_commission_closes), each order with what that close paid it "by SO date":
--             paid.so_date, plus the carried.so_date lines Finance did not leave out. Sen, minus = taken back.
--   marks     scm.event_commission_marks: exclude / defer / exclude_change / keep_paid, with the reason
--   invoices  the supplier invoices whose text reads REVENUE TEAM PAYROLL TO COLLECT BACK, by the month it names
--             (acc/commission-bills.ts billMonthOf), not DRAFT or CANCELLED
-- The close's own figures, never scaled to the invoice. Named keys only; no cost, no customer.
--
-- Digest, state and marks exactly as 20261012T1400_scm_vp_sales_attending.sql.
-- REVERSAL: DROP TRIGGER vp_commission_changed ON scm.event_commission_closes, scm.event_commission_marks,
--   scm.ap_invoices (one each); DROP FUNCTION scm.vp_commission_mark_changed(), scm.vp_commission_snapshot(bigint),
--   scm.vp_commission_digest(bigint), scm.vp_build_commission(bigint); DROP TABLE
--   scm.venture_portal_commission_changes, scm.venture_portal_commission_state. No existing table is altered.
-- GRANTS: none to re-apply.
-- RE-RUN: no-op.

CREATE OR REPLACE FUNCTION scm.vp_build_commission(p_company_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = scm, public
AS $fn$
  WITH paid AS (
    SELECT c.month, e.key AS order_no, e.value::bigint AS sen
      FROM scm.event_commission_closes c
     CROSS JOIN LATERAL jsonb_each_text(coalesce(c.paid->'so_date', '{}'::jsonb)) e
     WHERE c.company_id = p_company_id
    UNION ALL
    SELECT c.month, l->>'docNo', (l->>'sen')::bigint
      FROM scm.event_commission_closes c
     CROSS JOIN LATERAL jsonb_array_elements(coalesce(c.carried->'so_date', '[]'::jsonb)) l
     WHERE c.company_id = p_company_id AND l->>'leftOutBy' IS NULL
  ), per_order AS (
    SELECT month, order_no, sum(sen)::bigint AS sen FROM paid GROUP BY month, order_no HAVING sum(sen) <> 0
  ), bill AS (
    SELECT i.invoice_number, i.total_sen, i.status,
           regexp_match(upper(t.txt), '\m(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\s*[''’]?\s*(20\d{2}|\d{2})(?!\d)') AS hit
      FROM scm.ap_invoices i
     CROSS JOIN LATERAL (
       SELECT concat_ws(' ', i.notes, (SELECT string_agg(l.description, ' ' ORDER BY l.line_no) FROM scm.ap_invoice_lines l WHERE l.invoice_id = i.id)) AS txt) t
     WHERE i.company_id = p_company_id
       AND i.status NOT IN ('DRAFT', 'CANCELLED')
       AND t.txt ILIKE '%REVENUE TEAM PAYROLL TO COLLECT BACK%'
  )
  SELECT jsonb_build_object(
    'companyId', p_company_id,
    'months', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'month', to_char(c.month, 'YYYY-MM'),
               'closedAt', c.closed_at,
               'orders', coalesce((SELECT jsonb_agg(jsonb_build_object('orderNo', o.order_no, 'paidSen', o.sen) ORDER BY o.order_no)
                                     FROM per_order o WHERE o.month = c.month), '[]'::jsonb))
             ORDER BY c.month)
        FROM scm.event_commission_closes c WHERE c.company_id = p_company_id), '[]'::jsonb),
    'marks', coalesce((
      SELECT jsonb_agg(jsonb_build_object('orderNo', m.so_doc_no, 'kind', m.kind, 'month', to_char(m.month, 'YYYY-MM'), 'reason', m.reason)
             ORDER BY m.so_doc_no, m.kind, m.month)
        FROM scm.event_commission_marks m WHERE m.company_id = p_company_id), '[]'::jsonb),
    'invoices', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'invoiceNo', b.invoice_number,
               'month', right('20' || b.hit[2], 4) || '-' ||
                        lpad(((strpos('JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC', b.hit[1]) + 2) / 3)::text, 2, '0'),
               'amountSen', b.total_sen, 'status', b.status)
             ORDER BY b.invoice_number)
        FROM bill b WHERE b.hit IS NOT NULL), '[]'::jsonb))
$fn$;

CREATE OR REPLACE FUNCTION scm.vp_commission_digest(p_company_id bigint)
RETURNS text LANGUAGE sql STABLE SET search_path = scm, public
AS $fn$ SELECT md5(scm.vp_build_commission(p_company_id)::text) $fn$;

CREATE OR REPLACE FUNCTION scm.vp_commission_snapshot(p_company_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = scm, public
AS $fn$
DECLARE
  body jsonb := scm.vp_build_commission(p_company_id);
BEGIN
  RETURN jsonb_build_object('digest', md5(body::text), 'body', body || jsonb_build_object('snapshotAt', now()));
END
$fn$;

CREATE TABLE IF NOT EXISTS scm.venture_portal_commission_state (
  company_id        bigint      PRIMARY KEY,
  delivered_digest  text,
  delivered_at      timestamptz,
  portal_result     jsonb,
  last_digest       text,
  last_outcome      text        CHECK (last_outcome IN ('sent', 'failed', 'retry')),
  last_attempt_at   timestamptz,
  last_http_status  integer,
  last_error        text,
  last_bytes        integer,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS scm.venture_portal_commission_changes (
  id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source      text        NOT NULL,
  changed_at  timestamptz NOT NULL DEFAULT now()
);

-- Swallows its own failure: closing a month must never fail because of the portal; the cron sends it instead.
CREATE OR REPLACE FUNCTION scm.vp_commission_mark_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = scm, public
AS $fn$
BEGIN
  BEGIN
    INSERT INTO scm.venture_portal_commission_changes (source) VALUES (TG_TABLE_NAME);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS vp_commission_changed ON scm.event_commission_closes;
CREATE TRIGGER vp_commission_changed AFTER INSERT OR UPDATE OR DELETE ON scm.event_commission_closes
  FOR EACH STATEMENT EXECUTE FUNCTION scm.vp_commission_mark_changed();
DROP TRIGGER IF EXISTS vp_commission_changed ON scm.event_commission_marks;
CREATE TRIGGER vp_commission_changed AFTER INSERT OR UPDATE OR DELETE ON scm.event_commission_marks
  FOR EACH STATEMENT EXECUTE FUNCTION scm.vp_commission_mark_changed();
DROP TRIGGER IF EXISTS vp_commission_changed ON scm.ap_invoices;
CREATE TRIGGER vp_commission_changed AFTER INSERT OR DELETE OR UPDATE OF notes, total_sen, status ON scm.ap_invoices
  FOR EACH STATEMENT EXECUTE FUNCTION scm.vp_commission_mark_changed();

DO $grant$
DECLARE
  g  record;
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['scm.vp_build_commission(bigint)', 'scm.vp_commission_digest(bigint)', 'scm.vp_commission_snapshot(bigint)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
    END IF;
    FOR g IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'hyperdrive%' LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', fn, g.rolname);
    END LOOP;
  END LOOP;
  REVOKE ALL ON FUNCTION scm.vp_commission_mark_changed() FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON scm.venture_portal_commission_state TO service_role;
    GRANT SELECT, DELETE ON scm.venture_portal_commission_changes TO service_role;
  END IF;
END
$grant$;

NOTIFY pgrst, 'reload schema';
