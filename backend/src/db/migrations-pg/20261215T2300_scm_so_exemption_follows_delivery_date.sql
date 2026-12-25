-- 20261215T2300_scm_so_exemption_follows_delivery_date.sql
--
-- WHY. Owner 2026-12-15: the Delivery Planning column "Sales Exemption Expiry
-- Date" showed the FIRST delivery date an order ever had (frozen, BUG-51 /
-- HC-0122), while the Sales Order showed the current Delivery Date. Sales and
-- logistics argued over HC-SO-012836 (SO 2026-12-12, board 2027-01-04). Owner:
-- "if the SO is updated, no other place should keep the old data"; the old date
-- stays readable in the SO change history.
--
-- 1. A BEFORE INSERT/UPDATE trigger copies customer_delivery_date into
--    sales_exemption_expiry whenever the order has a delivery date, so every
--    writer (SO edit, amendment, Delivery Planning, delivery sheet, AutoCount
--    import, scripts) keeps the two equal. An order with no delivery date keeps
--    whatever sales_exemption_expiry it has.
-- 2. Orders not yet DELIVERED / CLOSED / CANCELLED whose two dates differ are
--    aligned now. Each one gets a change-history row (salesExemptionExpiry
--    old -> new) so the old date is not lost.
-- RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TRIGGER IF EXISTS trg_so_exemption_follows_delivery_date ON scm.mfg_sales_orders;
--   DROP FUNCTION IF EXISTS scm.so_exemption_follows_delivery_date();
--   The aligned dates can be restored from scm.mfg_so_audit_log rows with
--   source = 'migration:20261215T2300' (field_changes[0].from).

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION scm.so_exemption_follows_delivery_date()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.customer_delivery_date IS NOT NULL THEN
    NEW.sales_exemption_expiry := NEW.customer_delivery_date;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_so_exemption_follows_delivery_date ON scm.mfg_sales_orders;
CREATE TRIGGER trg_so_exemption_follows_delivery_date
  BEFORE INSERT OR UPDATE OF customer_delivery_date, sales_exemption_expiry ON scm.mfg_sales_orders
  FOR EACH ROW EXECUTE FUNCTION scm.so_exemption_follows_delivery_date();

WITH stale AS (
  SELECT company_id, doc_no, status::text AS status,
         sales_exemption_expiry AS old_date, customer_delivery_date AS new_date
    FROM scm.mfg_sales_orders
   WHERE customer_delivery_date IS NOT NULL
     AND sales_exemption_expiry IS DISTINCT FROM customer_delivery_date
     AND status::text NOT IN ('DELIVERED', 'CLOSED', 'CANCELLED')
),
fixed AS (
  UPDATE scm.mfg_sales_orders so
     SET sales_exemption_expiry = s.new_date
    FROM stale s
   WHERE so.company_id = s.company_id
     AND so.doc_no = s.doc_no
  RETURNING s.company_id, s.doc_no, s.status, s.old_date, s.new_date
)
INSERT INTO scm.mfg_so_audit_log (so_doc_no, company_id, action, actor_name_snapshot, source, status_snapshot, field_changes, note)
SELECT f.doc_no, f.company_id, 'UPDATE_DETAILS', 'System (date follows SO)', 'migration:20261215T2300', f.status,
       jsonb_build_array(jsonb_build_object('field', 'salesExemptionExpiry', 'from', f.old_date::text, 'to', f.new_date::text)),
       'Sales Exemption Expiry now always equals the SO Delivery Date (owner 2026-12-15).'
  FROM fixed f;
