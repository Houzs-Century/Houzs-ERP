-- 192_projects_contractor -- D1 test mirror of
-- migrations-pg/20260902T1224_projects_contractor (the column only; the
-- picker table is not read by any D1 test).

ALTER TABLE projects ADD COLUMN contractor TEXT;
