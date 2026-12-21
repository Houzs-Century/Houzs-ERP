-- 20261221T1600_scm_do_delivery_type.sql
--
-- WHY. TMS Phase 1 (courier parcels, SPX first). A postage DO is a delivery order
-- sent by courier instead of by our lorry. Houzs-TMS decision record D4 and task
-- erp-01: the ERP owns the enum scm.delivery_type (LORRY, POSTAGE) and the column
-- delivery_type on scm.delivery_orders. Every DO that exists today is LORRY;
-- Convert to postage sets POSTAGE.
--
-- ORDER (D20). This must run before the TMS repo's grants migration, on staging
-- and on production, because those grants name this column.
--
-- MULTI-COMPANY. A column on a company-scoped table; no data from one company is
-- read or written for another.
--
-- HOUSE STYLE. Additive, idempotent, schema-qualified. A constant default, so
-- adding the column rewrites no rows. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL: only while no TMS grant names the column and no DO is POSTAGE:
--   ALTER TABLE scm.delivery_orders DROP COLUMN IF EXISTS delivery_type;
--   DROP TYPE IF EXISTS scm.delivery_type;

DO $$ BEGIN
  CREATE TYPE scm.delivery_type AS ENUM ('LORRY', 'POSTAGE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE scm.delivery_orders
  ADD COLUMN IF NOT EXISTS delivery_type scm.delivery_type NOT NULL DEFAULT 'LORRY';

COMMENT ON COLUMN scm.delivery_orders.delivery_type IS
  'LORRY: delivered by our own lorry. POSTAGE: sent by courier (TMS owns the courier_* columns). Set to POSTAGE at Convert to postage.';

NOTIFY pgrst, 'reload schema';
