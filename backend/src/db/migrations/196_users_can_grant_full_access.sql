-- 196_users_can_grant_full_access -- D1 test mirror of
-- migrations-pg/20261225T1500_users_can_grant_full_access. No tick here.

ALTER TABLE users ADD COLUMN can_grant_full_access INTEGER NOT NULL DEFAULT 0;
