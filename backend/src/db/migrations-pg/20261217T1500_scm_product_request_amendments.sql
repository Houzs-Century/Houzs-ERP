-- 20261217T1500_scm_product_request_amendments.sql
-- REVERSAL: DROP TABLE IF EXISTS scm.product_request_amendments;
--   Revert the code first (routes/product-request-amendments.ts and its mount).
--   The request lines, PC Order items and PO amendments an approved amendment
--   changed or raised stay as they are; only the amendment trail goes.
--   GRANTS: none to re-apply — the table rides the scm schema's default
--   privileges (service_role), like scm.product_requests; this file grants nothing.
--
-- WHAT THIS CHANGES, and why it is safe to run against production: one new
-- empty table and its indexes. No existing row is written or altered.
--
-- WHY (ticket 2990-0080): a Product Request that is approved, or already has
-- its PC Order or Purchase Order, is amended the way SO and PO amendments
-- work. One row per amendment: REQUESTED -> APPROVED / REJECTED / WITHDRAWN.
-- old_lines is the request's lines when the amendment was raised, new_lines
-- the full set it asks for. On a PO_ISSUED request, approval raises a PO
-- amendment on the linked PO; po_amendment_id / po_amendment_no name it.

SET search_path = public, scm;

CREATE TABLE IF NOT EXISTS scm.product_request_amendments (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  company_id       bigint      NOT NULL,
  request_id       uuid        NOT NULL REFERENCES scm.product_requests(id) ON DELETE CASCADE,
  amendment_no     text        NOT NULL,
  status           text        NOT NULL DEFAULT 'REQUESTED'
                               CHECK (status IN ('REQUESTED', 'APPROVED', 'REJECTED', 'WITHDRAWN')),
  reason           text,
  old_lines        jsonb       NOT NULL,
  new_lines        jsonb       NOT NULL,
  requested_by     bigint      NOT NULL,
  requested_by_name text,
  requested_at     timestamptz NOT NULL DEFAULT now(),
  decided_by       text,
  decided_at       timestamptz,
  decision_note    text,
  po_amendment_id  uuid,
  po_amendment_no  text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pdr_amendment_open ON scm.product_request_amendments (request_id) WHERE status = 'REQUESTED';
CREATE INDEX IF NOT EXISTS idx_pdr_amendments_request ON scm.product_request_amendments (company_id, request_id);
