-- 188_project_venue_former_names -- D1 test mirror of
-- migrations-pg/20261210T1800_project_venue_former_names.
-- One row per store rename: the name the store had before.

CREATE TABLE IF NOT EXISTS project_venue_former_names (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL,
  venue_id INTEGER NOT NULL REFERENCES project_venues(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  renamed_by INTEGER,
  renamed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_project_venue_former_names_venue ON project_venue_former_names (company_id, venue_id);
