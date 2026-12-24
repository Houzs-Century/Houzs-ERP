-- 195_mcp_tokens -- D1 test mirror of migrations-pg/20261125T2200_mcp_connector (mcp_tokens only).

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  client_id TEXT NOT NULL,
  access_hash TEXT NOT NULL,
  access_expires_at TEXT NOT NULL,
  refresh_hash TEXT NOT NULL,
  refresh_expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS mcp_tokens_user_idx ON mcp_tokens (user_id);
