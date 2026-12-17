-- 20261217T1500_fabric_library_per_company.sql
-- REVERSAL: only while no series or colour id is held by two companies.
--   1. Delete the second company's rows first: the backfill below wrote them.
--   2. Then drop the composite keys and put the single-column keys back:
--        ALTER TABLE scm.fabric_colours DROP CONSTRAINT fabric_colours_company_fabric_fk;
--        ALTER TABLE scm.product_fabrics DROP CONSTRAINT product_fabrics_company_fabric_fk;
--        ALTER TABLE scm.fabric_colours DROP CONSTRAINT fabric_colours_company_fabric_colour_pk;
--        ALTER TABLE scm.fabric_library DROP CONSTRAINT fabric_library_company_id_pk;
--        ALTER TABLE scm.fabric_library ADD CONSTRAINT fabric_library_pkey PRIMARY KEY (id);
--        ALTER TABLE scm.fabric_colours ADD CONSTRAINT fabric_colours_fabric_id_colour_id_pk PRIMARY KEY (fabric_id, colour_id);
--        ALTER TABLE scm.fabric_colours ADD CONSTRAINT fabric_colours_fabric_id_fabric_library_id_fk
--          FOREIGN KEY (fabric_id) REFERENCES scm.fabric_library(id) ON DELETE CASCADE;
--        ALTER TABLE scm.product_fabrics ADD CONSTRAINT product_fabrics_fabric_id_fabric_library_id_fk
--          FOREIGN KEY (fabric_id) REFERENCES scm.fabric_library(id);
--   Revert the code first: routes/fabric-tracking.ts upserts ON CONFLICT on the
--   composite keys. GRANTS: none to restore (keys do not touch the table ACL).
--
-- WHAT THIS CHANGES:
--   - The keys of scm.fabric_library and scm.fabric_colours become per company:
--     (company_id, id) and (company_id, fabric_id, colour_id). This matches
--     scm.fabric_trackings, which became per company earlier.
--   - The two foreign keys that pointed at fabric_library.id now point at
--     (company_id, id).
--   - A backfill gives a company the library and colour rows it lost to the old
--     global key.
--
-- WHY: the old global key let only one company own a series or colour id.
-- 2990's Fabric Converter has ORION-01..13, but Houzs already owned the series
-- "ORION" (all 14 colours inactive). So the Converter's sync was silently
-- skipped, and 2990 could never offer ORION on a Model or an SO line.
--
-- BACKFILL SCOPE: only the colour codes that another company already held, i.e.
-- exactly the rows the old key refused. On 2026-12-17 that was 13 colours and
-- 1 series for company 2. Nothing else is inserted.
--
-- Houzs conventions: re-runnable (every step checks the current state); no inner
-- BEGIN/COMMIT.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fabric_colours_fabric_id_fabric_library_id_fk') THEN
    ALTER TABLE scm.fabric_colours DROP CONSTRAINT fabric_colours_fabric_id_fabric_library_id_fk;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_fabrics_fabric_id_fabric_library_id_fk') THEN
    ALTER TABLE scm.product_fabrics DROP CONSTRAINT product_fabrics_fabric_id_fabric_library_id_fk;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fabric_library_pkey' AND conrelid = 'scm.fabric_library'::regclass) THEN
    ALTER TABLE scm.fabric_library DROP CONSTRAINT fabric_library_pkey;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fabric_library_company_id_pk') THEN
    ALTER TABLE scm.fabric_library ADD CONSTRAINT fabric_library_company_id_pk PRIMARY KEY (company_id, id);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fabric_colours_fabric_id_colour_id_pk') THEN
    ALTER TABLE scm.fabric_colours DROP CONSTRAINT fabric_colours_fabric_id_colour_id_pk;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fabric_colours_company_fabric_colour_pk') THEN
    ALTER TABLE scm.fabric_colours ADD CONSTRAINT fabric_colours_company_fabric_colour_pk PRIMARY KEY (company_id, fabric_id, colour_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fabric_colours_company_fabric_fk') THEN
    ALTER TABLE scm.fabric_colours ADD CONSTRAINT fabric_colours_company_fabric_fk
      FOREIGN KEY (company_id, fabric_id) REFERENCES scm.fabric_library(company_id, id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_fabrics_company_fabric_fk') THEN
    ALTER TABLE scm.product_fabrics ADD CONSTRAINT product_fabrics_company_fabric_fk
      FOREIGN KEY (company_id, fabric_id) REFERENCES scm.fabric_library(company_id, id);
  END IF;
END $$;

WITH refused AS (
  SELECT DISTINCT t.company_id, other.fabric_id, btrim(t.fabric_code) AS colour_id,
         CASE WHEN position(' ' IN btrim(coalesce(t.fabric_description, ''))) > 0
              THEN btrim(substr(btrim(t.fabric_description), position(' ' IN btrim(t.fabric_description)) + 1))
              ELSE btrim(t.fabric_code) END AS label
    FROM scm.fabric_trackings t
    JOIN scm.fabric_colours other
      ON other.colour_id = btrim(t.fabric_code) AND other.company_id <> t.company_id
   WHERE t.is_active
     AND NOT EXISTS (SELECT 1 FROM scm.fabric_colours own
                      WHERE own.company_id = t.company_id AND own.colour_id = btrim(t.fabric_code))
), series AS (
  INSERT INTO scm.fabric_library (company_id, id, label, tier, default_surcharge, active, sort_order)
  SELECT DISTINCT r.company_id, r.fabric_id, r.fabric_id, 'standard', 0, true, 0
    FROM refused r
  ON CONFLICT (company_id, id) DO NOTHING
  RETURNING company_id, id
)
INSERT INTO scm.fabric_colours (company_id, fabric_id, colour_id, label, swatch_hex, active, sort_order)
SELECT r.company_id, r.fabric_id, r.colour_id, r.label, NULL, true, 0
  FROM refused r
 WHERE EXISTS (SELECT 1 FROM series s WHERE s.company_id = r.company_id AND s.id = r.fabric_id)
    OR EXISTS (SELECT 1 FROM scm.fabric_library l WHERE l.company_id = r.company_id AND l.id = r.fabric_id)
ON CONFLICT (company_id, fabric_id, colour_id) DO NOTHING;
