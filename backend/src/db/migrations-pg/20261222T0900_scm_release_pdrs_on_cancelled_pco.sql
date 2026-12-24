-- 20261222T0900_scm_release_pdrs_on_cancelled_pco.sql
-- REVERSAL:
--   Re-point each released request at the PC Order its audit row names. The audit row
--   for request <id> holds the field_changes entry {"field":"pcoNumber","from":"<pc_number>"}:
--     UPDATE scm.product_requests r
--        SET status = 'PCO_ISSUED', pco_id = o.id, updated_at = now()
--       FROM scm.entity_audit_log a
--       CROSS JOIN LATERAL jsonb_array_elements(a.field_changes) fc,
--            scm.purchase_consignment_orders o
--      WHERE fc->>'field' = 'pcoNumber' AND o.pc_number = fc->>'from'
--        AND o.company_id = r.company_id AND a.entity_type = 'PRODUCT_REQUEST'
--        AND a.source = 'migration' AND a.entity_id = r.id::text AND r.status = 'APPROVED';
--   (The audit row is kept; a reversal writes its own row.)
--
-- WHY (ticket 2990-0088): PR 6754 frees a request when its PC Order is cancelled from now on.
-- A PC Order cancelled BEFORE that code shipped left its request at PCO_ISSUED, pointing at a
-- CANCELLED order, so no new PC Order could be raised from it. This releases those rows once.
--
-- WHAT THIS CHANGES, company-scoped:
--   scm.product_requests rows where status = 'PCO_ISSUED' AND the linked PC Order (same
--   company_id) has status = 'CANCELLED'. Each such row: status -> 'APPROVED', pco_id -> NULL,
--   updated_at -> now(). Each one gets one scm.entity_audit_log row, shaped as
--   releaseRequestFromCancelledOrder writes it (lib/product-request-link.ts).
--   PO_ISSUED rows on a cancelled PO are NOT touched here; the PO path already releases them.
--
-- IDEMPOTENT: a second run finds no PCO_ISSUED row on a CANCELLED order, so it writes nothing.
-- IRREVERSIBLE data edit is not claimed: the REVERSAL block above restores it from the audit row.
-- GRANTS: none (no DDL).
-- RE-RUN: no-op.
-- Timestamp chosen over main at write time; RE-PICK at merge if a later migration lands first.
SET search_path = public, scm;

WITH stuck AS (
  SELECT r.id, r.company_id, r.request_no, r.pco_id, o.pc_number
    FROM scm.product_requests r
    JOIN scm.purchase_consignment_orders o
      ON o.id = r.pco_id AND o.company_id = r.company_id
   WHERE r.status = 'PCO_ISSUED'
     AND o.status = 'CANCELLED'
),
freed AS (
  UPDATE scm.product_requests r
     SET status = 'APPROVED', pco_id = NULL, updated_at = now()
    FROM stuck s
   WHERE r.id = s.id
     AND r.company_id = s.company_id
     AND r.status = 'PCO_ISSUED'
     AND r.pco_id = s.pco_id
  RETURNING r.id, r.company_id, r.request_no, s.pc_number
)
INSERT INTO scm.entity_audit_log
  (company_id, entity_type, entity_id, entity_doc_no, action, actor_name_snapshot,
   field_changes, status_snapshot, source, note)
SELECT f.company_id,
       'PRODUCT_REQUEST',
       f.id::text,
       f.request_no,
       'UPDATE',
       'Migration 2990-0088',
       jsonb_build_array(
         jsonb_build_object('field', 'status', 'from', 'PCO_ISSUED', 'to', 'APPROVED'),
         jsonb_build_object('field', 'pcoNumber', 'from', f.pc_number, 'to', NULL)
       ),
       'APPROVED',
       'migration',
       f.pc_number || ' cancelled'
  FROM freed f;
