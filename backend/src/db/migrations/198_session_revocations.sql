-- 198_session_revocations -- D1 test mirror of
-- migrations-pg/20270101T1500_session_revocations.

CREATE TABLE IF NOT EXISTS session_revocations (
  user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revoked_at_ms INTEGER NOT NULL
);
