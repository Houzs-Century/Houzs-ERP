-- 20261208T2200_scm_delivery_invoice_flow.sql
--
-- WHY. Owner 2026-12-08, "DO auto to sales invoice": after the photos the driver
-- presses Delivered or Problem. Delivered (at least one photo) is the sale and
-- the order's one invoice opens once every priced line is delivered. Problem
-- does not deliver and holds the order's invoice until Operation decides:
-- Count as delivered (invoice), Open service case (the case closing counts it
-- delivered), Reschedule (cancel the DO, a new DO, no invoice). Problem reasons
-- are a per-company list Operation edits in Settings. The whole flow stays off
-- per company until he switches it on with a start date
-- (「到时候我确定几时启动才启动」); off = today's behaviour.
--
-- 1. scm.acc_company_settings: delivery_invoice_flow_enabled / _from (off, no date).
-- 2. scm.delivery_issues: holds_invoice and Operation's resolution (which, when, who).
-- 3. scm.delivery_problem_reasons: the editable list; no rows = the built-in list.
-- 4. public.position_capabilities: the new verb scm.do.problems (who gets the
--    Problem notice and settles it), seeded to the Operation desks he was shown
--    on 2026-12-08: Senior Operation Executive (1 user), Operation Executive (3),
--    Logistic Admin (3), plus the Operation Manager seat (0 users today). It is a
--    tick in Roles & Permissions, so who gets it can change without code.
-- New columns are nullable or defaulted; one new empty table. Nothing existing is rewritten.
-- RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS scm.delivery_problem_reasons;
--   DROP INDEX IF EXISTS scm.idx_delivery_issues_open_hold;
--   ALTER TABLE scm.delivery_issues DROP CONSTRAINT IF EXISTS delivery_issues_resolution_shape;
--   ALTER TABLE scm.delivery_issues DROP COLUMN IF EXISTS resolution_note, DROP COLUMN IF EXISTS resolved_by,
--     DROP COLUMN IF EXISTS resolved_at, DROP COLUMN IF EXISTS resolution, DROP COLUMN IF EXISTS holds_invoice;
--   ALTER TABLE scm.acc_company_settings DROP COLUMN IF EXISTS delivery_invoice_flow_from,
--     DROP COLUMN IF EXISTS delivery_invoice_flow_enabled;
--   DELETE FROM public.position_capabilities WHERE capability = 'scm.do.problems';
--   Revert the code first. GRANTS: none to re-apply; the new table rides the scm
--   schema's default privileges (service_role), like scm.delivery_issues.

SET LOCAL lock_timeout = '5s';

ALTER TABLE scm.acc_company_settings
  ADD COLUMN IF NOT EXISTS delivery_invoice_flow_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS delivery_invoice_flow_from DATE;

ALTER TABLE scm.delivery_issues
  ADD COLUMN IF NOT EXISTS holds_invoice BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS resolution TEXT,
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resolved_by BIGINT,
  ADD COLUMN IF NOT EXISTS resolution_note TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'delivery_issues_resolution_shape') THEN
    ALTER TABLE scm.delivery_issues ADD CONSTRAINT delivery_issues_resolution_shape CHECK (
      (resolution IS NULL AND resolved_at IS NULL)
      OR (resolution IN ('counted', 'rescheduled', 'case_closed') AND resolved_at IS NOT NULL)
    );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_delivery_issues_open_hold
  ON scm.delivery_issues (company_id, reported_at)
  WHERE holds_invoice AND resolution IS NULL;

CREATE TABLE IF NOT EXISTS scm.delivery_problem_reasons (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  BIGINT NOT NULL,
  code        TEXT NOT NULL CHECK (code ~ '^[a-z0-9_]{1,40}$'),
  label       TEXT NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 80),
  needs_note  BOOLEAN NOT NULL DEFAULT false,
  active      BOOLEAN NOT NULL DEFAULT true,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by  TEXT,
  CONSTRAINT delivery_problem_reasons_code_unique UNIQUE (company_id, code)
);

INSERT INTO public.position_capabilities (position_id, capability)
SELECT p.id, 'scm.do.problems'
FROM public.positions p
WHERE p.slug IN ('senior_operation_executive', 'ops_executive', 'logistic', 'ops_director')
ON CONFLICT (position_id, capability) DO NOTHING;
