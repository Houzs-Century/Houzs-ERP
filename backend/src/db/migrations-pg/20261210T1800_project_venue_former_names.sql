-- 20261210T1800_project_venue_former_names.sql
-- REVERSAL:
--   DROP TABLE IF EXISTS public.project_venue_former_names;
--   Dropping forgets the names stores had before a rename: a Showroom project then
--   counts only the orders written under its store's current name, as it did
--   before this migration. Store names, projects, warehouses and orders are not
--   touched by this migration or by its reversal. GRANTS: none.
--
-- WHY (owner 2026-12-10, 「有没有办法做同一改一遍，或至少门店名单和门店项目的地点名字
-- 是连接的」, then 「要自动改」). Renaming a store in Projects > Project Maintenance >
-- Venues now also renames, in the store's company, the Showroom projects and the
-- showroom warehouses' Venue name that carry the old name. Orders are never
-- rewritten: an order keeps the venue it was sold under (a changed order venue
-- re-sends it to the Venture Portal), so the old name is kept here and a Showroom
-- project also counts the orders written under its store's former names.
--
-- HOW THIS TABLE IS USED. One row per rename: the store (venue_id), its company,
-- the name it had before (name), who renamed it and when. Written by PATCH
-- /api/projects/venues/:id in the same transaction as the rename
-- (backend/src/scm/lib/venue-rename.ts); read by loadShowrooms
-- (backend/src/scm/lib/showroom-project.ts), which ignores a former name that
-- another active store of the same company carries now. No backfill: nothing
-- recorded earlier renames, so the table starts empty.
--
-- Houzs conventions: additive, IF NOT EXISTS, re-runnable; the runner owns the
-- transaction, so no inner BEGIN/COMMIT and one-line DO blocks. project_venues.id
-- and company_id are BIGINT, so this table matches. Timestamp is the next free one
-- over main at write time; RE-PICK IT AT MERGE if a later migration lands first.
-- RE-RUN: no-op (IF NOT EXISTS; the constraint is guarded).
SET search_path = public;

CREATE TABLE IF NOT EXISTS public.project_venue_former_names (
  id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id  bigint      NOT NULL,
  venue_id    bigint      NOT NULL,
  name        text        NOT NULL,
  renamed_by  bigint,
  renamed_at  timestamptz NOT NULL DEFAULT now()
);

-- A store's former names go with the store.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='project_venue_former_names_venue_id_fkey') THEN ALTER TABLE public.project_venue_former_names ADD CONSTRAINT project_venue_former_names_venue_id_fkey FOREIGN KEY (venue_id) REFERENCES public.project_venues(id) ON DELETE CASCADE; END IF; END $$;

CREATE INDEX IF NOT EXISTS idx_project_venue_former_names_venue ON public.project_venue_former_names (company_id, venue_id);

COMMENT ON TABLE public.project_venue_former_names IS
  'Names a store (project_venues) had before it was renamed in Project Maintenance > Venues: one row per rename. A Showroom project counts the orders written under its store''s former names too (backend/src/scm/lib/showroom-project.ts). See docs/modules/projects-pms.md.';
