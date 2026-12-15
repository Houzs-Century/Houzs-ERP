-- 20261215T1200_scm_so_customer_deliver_by_date.sql
--
-- WHY. Owner 2026-12-15: the Sales Order Delivery Date now follows the lorry
-- trip schedule, so nobody can see the date the CUSTOMER says the goods must
-- arrive by. This adds that date, shown as "Deliver Before" on the SO, PO,
-- Delivery Planning and DO screens. Information only: nothing validates, blocks,
-- schedules or allocates on it, and it is not sent to AutoCount.
--
-- 1. customer_deliver_by_date: nullable DATE on the SO header. No backfill, so
--    every existing order starts blank. Not customer_delivery_date (the
--    trip-driven Delivery Date), target_date or sales_exemption_expiry.
-- 2. The SO list reads scm.mfg_sales_orders_with_payment_totals, which names its
--    columns (backend/docs/scm-view-trap-coe.md). CREATE OR REPLACE with the
--    20260911T1500 body verbatim plus the new column APPENDED at the end; every
--    existing column keeps its name, type and position, and the view keeps its
--    owner and every GRANT (service_role, the hyperdrive% roles and the
--    suppliers_with_derived_category grantees re-granted by 20260912T0130).
-- RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   Revert the code first. CREATE OR REPLACE cannot drop a view column, so:
--   DROP VIEW scm.mfg_sales_orders_with_payment_totals CASCADE; re-create it
--   from 20260911T1500's body; re-create the functions that take its row type
--   (20260914T1600 so_line_warehouse_ids / so_has_open_amendment,
--   20261207T2000 so_line_categories) and re-run 20260912T0130 to restore the
--   grants (SELECT to service_role, every hyperdrive% role and the
--   suppliers_with_derived_category grantees; owner as that sibling's);
--   then ALTER TABLE scm.mfg_sales_orders DROP COLUMN IF EXISTS customer_deliver_by_date;
--   No data other than the new column is lost.

SET LOCAL lock_timeout = '5s';
SET search_path = scm, public;

ALTER TABLE scm.mfg_sales_orders
  ADD COLUMN IF NOT EXISTS customer_deliver_by_date DATE;

COMMENT ON COLUMN scm.mfg_sales_orders.customer_deliver_by_date IS
  'Deliver Before: the latest date the customer accepts delivery. Information only, optional, editable on SO create/edit; no lock, approval, cascade or AutoCount write. See docs/modules/dates.md.';

CREATE OR REPLACE VIEW scm.mfg_sales_orders_with_payment_totals AS
 SELECT so.doc_no,
    so.transfer_to,
    so.so_date,
    so.branding,
    so.debtor_code,
    so.debtor_name,
    so.agent,
    so.sales_location,
    so.ref,
    so.venue,
    so.venue_id,
    so.address1,
    so.address2,
    so.address3,
    so.address4,
    so.phone,
    so.mattress_sofa_sen,
    so.bedframe_sen,
    so.accessories_sen,
    so.others_sen,
    so.mattress_sofa_cost_sen,
    so.bedframe_cost_sen,
    so.accessories_cost_sen,
    so.others_cost_sen,
    so.service_sen,
    so.service_cost_sen,
    so.local_total_sen,
    so.balance_sen,
    so.total_cost_sen,
    so.total_revenue_sen,
    so.total_margin_sen,
    so.margin_pct_basis,
    so.line_count,
    so.fabric_tier_addon_sen,
    so.delivery_fee_sen,
    so.cross_category_source_doc_no,
    so.currency,
    so.status,
    so.remark2,
    so.remark3,
    so.remark4,
    so.note,
    so.proceeded_at,
    so.sales_exemption_expiry,
    so.customer_id,
    so.customer_state,
    so.customer_country,
    so.customer_po_image_b64,
    so.customer_so_no,
    so.hub_id,
    so.hub_name,
    so.customer_delivery_date,
    so.processing_date,
    so.linked_do_doc_no,
    so.ship_to_address,
    so.bill_to_address,
    so.install_to_address,
    so.subtotal_sen,
    so.overdue,
    so.email,
    so.customer_type,
    so.salesperson_id,
    so.city,
    so.postcode,
    so.building_type,
    so.emergency_contact_name,
    so.emergency_contact_phone,
    so.emergency_contact_relationship,
    so.target_date,
    so.signature_b64,
    so.slip_key,
    so.slip_state,
    so.payment_method,
    so.installment_months,
    so.merchant_provider,
    so.approval_code,
    so.payment_date,
    so.deposit_sen,
    so.paid_sen,
    so.created_at,
    so.created_by,
    so.updated_at,
    so.priority_rank,
    so.priority_set_at,
    so.priority_set_by,
    so.priority_reason,
    so.allocation_warehouse_id,
    so.slip_image_key,
    so.receipt_image_key,
    so.delivery_state,
    so.possession_date,
    so.house_type,
    so.replacement_disposal,
    so.referral,
    so.amend_date_from_customer,
    so.amended_delivery_date,
    so.amend_reason,
    so.revision,
    so.company_id,
    COALESCE(p.paid_total, 0::bigint) AS paid_total_sen,
    so.local_total_sen - COALESCE(p.paid_total, 0::bigint) AS balance_sen_live,
    so.on_hold,
    so.hold_reason,
    so.held_at,
    so.held_by,
    so.collaborator_staff_ids,
    so.access_staff_ids,
    so.open_to_all,
    so.customer_deliver_by_date
   FROM scm.mfg_sales_orders so
     LEFT JOIN ( SELECT mfg_sales_order_payments.so_doc_no,
            sum(mfg_sales_order_payments.amount_sen) AS paid_total
           FROM scm.mfg_sales_order_payments
          GROUP BY mfg_sales_order_payments.so_doc_no) p ON p.so_doc_no = so.doc_no;
