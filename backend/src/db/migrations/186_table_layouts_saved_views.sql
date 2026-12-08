-- D1 mirror of migrations-pg/20261202T1200_table_layouts_saved_views.sql (test-only).
ALTER TABLE table_layouts ADD COLUMN filters TEXT;
ALTER TABLE table_layouts ADD COLUMN active_view TEXT;
