-- 20261226T1230_scm_drivers_full_name
-- Owner 2026-12-26: a driver has a full name and a short name, the same rule as helpers
-- (20261226T1200). drivers.name stays the short name; the staff-account sync no longer
-- writes over one the office shortened.
-- REVERSAL: re-run the function in 20261226T1200 first, then
--   ALTER TABLE scm.drivers DROP COLUMN IF EXISTS full_name;
--   Revert the code first: scm/routes/drivers.ts and scm/lib/deliveryScope.ts select it.

SET search_path = scm, public;

ALTER TABLE scm.drivers ADD COLUMN IF NOT EXISTS full_name text;

COMMENT ON COLUMN scm.drivers.name IS 'Short name, shown on every picker, board and run-sheet.';
COMMENT ON COLUMN scm.drivers.full_name IS 'Name as on the IC or passport. Null = not recorded.';

UPDATE scm.drivers d
   SET full_name = CASE WHEN lower(btrim(d.name)) = lower(btrim(u.name)) THEN d.name ELSE u.name END
  FROM public.users u
 WHERE u.id = d.user_id AND d.full_name IS NULL AND btrim(coalesce(u.name, '')) <> '';

CREATE OR REPLACE FUNCTION scm.sync_user_to_tms()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  pos text;
  is_driver boolean;
  is_helper boolean;
  v_company bigint;
BEGIN
  -- "Not disabled" (active OR invited): field crew are invited staff who never
  -- log in, so they stay status='invited'; only a soft-deleted user is excluded.
  SELECT lower(p.name) INTO pos FROM public.positions p WHERE p.id = NEW.position_id;

  is_driver := (NEW.status <> 'disabled' AND pos IN ('driver', 'outsource transporter'));
  is_helper := (NEW.status <> 'disabled' AND (pos IN ('helper', 'storekeeper', 'storekeeper supervisor') OR pos LIKE 'warehouse crew%'));

  SELECT id INTO v_company FROM public.companies WHERE code = 'HOUZS';
  v_company := coalesce(v_company, 1);

  -- DRIVER module
  IF is_driver THEN
    UPDATE scm.drivers
      SET name = CASE
            WHEN TG_OP = 'UPDATE' AND NEW.name IS NOT DISTINCT FROM OLD.name THEN name
            WHEN TG_OP = 'UPDATE' AND lower(btrim(name)) <> lower(btrim(coalesce(full_name, OLD.name))) THEN name
            ELSE NEW.name END,
          full_name = CASE
            WHEN TG_OP = 'UPDATE' AND NEW.name IS NOT DISTINCT FROM OLD.name THEN coalesce(full_name, NEW.name)
            ELSE NEW.name END,
          -- Never blank a dispatcher-entered contact: take the account's value
          -- only when it actually has one; otherwise keep what Fleet holds.
          phone = CASE WHEN coalesce(NEW.phone, '') <> '' THEN NEW.phone ELSE phone END,
          ic_number = coalesce(NEW.ic_number, ic_number),
          active = true
      WHERE user_id = NEW.id;
    IF NOT FOUND THEN
      INSERT INTO scm.drivers (user_id, driver_code, name, full_name, phone, ic_number, in_house, active, company_id)
      VALUES (NEW.id, 'DRV-' || lpad(nextval('scm.driver_code_seq')::text, 3, '0'),
              NEW.name, NEW.name, coalesce(NEW.phone, ''), NEW.ic_number, (pos = 'driver'), true, v_company);
    END IF;
  ELSIF NEW.status = 'disabled' THEN
    -- Only an IN-HOUSE driver follows the employee account into retirement. An
    -- outsource / 3PL driver (in_house = false) stays on the Fleet roster even
    -- when its invite account is disabled, so Penang transporters no longer
    -- vanish from the Setup/Dismantle and Delivery Planning crew pickers.
    UPDATE scm.drivers SET active = false
      WHERE user_id = NEW.id AND active AND in_house IS NOT FALSE;
  END IF;

  -- HELPER module (Helper + Storekeeper + Storekeeper Supervisor + Warehouse Crew *)
  IF is_helper THEN
    -- Every right-hand side reads the row as it was, so name still sees the old full_name.
    UPDATE scm.helpers
      SET name = CASE
            WHEN TG_OP = 'UPDATE' AND NEW.name IS NOT DISTINCT FROM OLD.name THEN name
            WHEN TG_OP = 'UPDATE' AND lower(btrim(name)) <> lower(btrim(coalesce(full_name, OLD.name))) THEN name
            ELSE NEW.name END,
          full_name = CASE
            WHEN TG_OP = 'UPDATE' AND NEW.name IS NOT DISTINCT FROM OLD.name THEN coalesce(full_name, NEW.name)
            ELSE NEW.name END,
          contact = CASE WHEN coalesce(NEW.phone, '') <> '' THEN NEW.phone ELSE contact END,
          ic_number = coalesce(NEW.ic_number, ic_number),
          active = true
      WHERE user_id = NEW.id;
    IF NOT FOUND THEN
      INSERT INTO scm.helpers (user_id, helper_code, name, full_name, contact, ic_number, in_house, active, company_id)
      VALUES (NEW.id, 'HLP-' || lpad(nextval('scm.helper_code_seq')::text, 3, '0'),
              NEW.name, NEW.name, NEW.phone, NEW.ic_number, true, true, v_company);
    END IF;
  ELSIF NEW.status = 'disabled' THEN
    -- Same rule for helpers: an outsource helper (in_house = false) is kept.
    UPDATE scm.helpers SET active = false
      WHERE user_id = NEW.id AND active AND in_house IS NOT FALSE;
  END IF;

  RETURN NEW;
END $function$;
