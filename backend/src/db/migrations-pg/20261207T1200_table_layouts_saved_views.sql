-- 20261207T1200_table_layouts_saved_views.sql
-- REVERSAL:
--   ALTER TABLE table_layouts DROP COLUMN IF EXISTS active_view;
--   ALTER TABLE table_layouts DROP COLUMN IF EXISTS filters;
--   Every saved column layout keeps working after the reversal: the rows are untouched.
--
-- SAVED VIEWS (owner 2026-12-02). A user's named layout becomes a VIEW: the
-- columns it already holds plus, from now on, the filters that go with them.
--
--   filters      on a named user row: JSON text
--                  { page: { state, region, ... }, sort, funnels, search }
--                NULL = a layout saved before views existed (columns only). Opening
--                one keeps whatever filters are on screen (owner decision).
--   active_view  on the user's live row (name IS NULL): JSON text
--                  { "<company id>": "<view ref>" }
--                the view that user last opened on this table, per company, so the
--                board reopens on it.
--
-- TEXT, not jsonb, like `layout`: the D1 shim double-serialises jsonb parameters.
-- No data is written or moved: existing named layouts simply read as views.
ALTER TABLE table_layouts ADD COLUMN IF NOT EXISTS filters text;
ALTER TABLE table_layouts ADD COLUMN IF NOT EXISTS active_view text;

COMMENT ON COLUMN table_layouts.filters IS
  'Named user rows only: the saved view''s filters as JSON text {page, sort, funnels, search}. NULL = a columns-only layout saved before views existed.';
COMMENT ON COLUMN table_layouts.active_view IS
  'Live user row (name IS NULL) only: JSON text {"<company id>": "<view ref>"} = the view this user last opened on this table, per company.';
