-- 187_users_can_create_projects -- D1 test mirror of
-- migrations-pg/20261210T1500_users_can_create_projects.
-- 1 = the member may open a project (the member page's "Can open projects"
-- tick); 0 = may not. Tests set it per fixture; no backfill here.

ALTER TABLE users ADD COLUMN can_create_projects INTEGER NOT NULL DEFAULT 0;
