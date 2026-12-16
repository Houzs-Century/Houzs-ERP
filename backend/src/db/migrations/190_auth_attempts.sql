-- 190_auth_attempts -- D1 test mirror of migrations-pg/20261216T1100_auth_attempts.

CREATE TABLE IF NOT EXISTS auth_attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_attempts_window_start_idx ON auth_attempts (window_start);
