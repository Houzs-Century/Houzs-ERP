-- 20261216T1100_scm_threepl_logins.sql
-- 3PL company logins (owner 2026-12-16: the Carres 3PL pages, copied to Houzs).
-- A logistics company's own people sign in at /3pl and see only the deliveries
-- on their company's lorries, drivers and helpers, and set the delivery date.
-- These are NOT staff users: their own tables, their own sessions, so a 3PL
-- token never opens a staff route and a staff token never opens a 3PL route.
-- Tokens and links are stored only as their SHA-256. No data is written here.
--
-- REVERSAL: DROP TABLE IF EXISTS scm.threepl_events; DROP TABLE IF EXISTS scm.threepl_links; DROP TABLE IF EXISTS scm.threepl_sessions; DROP TABLE IF EXISTS scm.threepl_users;

SET search_path = scm, public;

CREATE TABLE IF NOT EXISTS scm.threepl_users (
  id                 BIGSERIAL PRIMARY KEY,
  company_id         BIGINT NOT NULL REFERENCES public.companies(id),
  threepl_company_id UUID NOT NULL REFERENCES scm.threepl_companies(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  email              TEXT NOT NULL,
  password_hash      TEXT NULL,
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  last_login_at      TIMESTAMPTZ NULL,
  created_by         TEXT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT threepl_users_email_uq UNIQUE (email),
  CONSTRAINT threepl_users_email_lower CHECK (email = lower(email))
);

CREATE INDEX IF NOT EXISTS idx_threepl_users_company
  ON scm.threepl_users (company_id, threepl_company_id);

CREATE TABLE IF NOT EXISTS scm.threepl_sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES scm.threepl_users(id) ON DELETE CASCADE,
  expires_at   TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip           TEXT NULL,
  user_agent   TEXT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_threepl_sessions_user ON scm.threepl_sessions (user_id);

CREATE TABLE IF NOT EXISTS scm.threepl_links (
  token_hash TEXT PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES scm.threepl_users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('setup', 'reset')),
  created_by TEXT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_threepl_links_user ON scm.threepl_links (user_id) WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS scm.threepl_events (
  id                 BIGSERIAL PRIMARY KEY,
  at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind               TEXT NOT NULL,
  company_id         BIGINT NULL REFERENCES public.companies(id),
  threepl_company_id UUID NULL REFERENCES scm.threepl_companies(id) ON DELETE SET NULL,
  user_id            BIGINT NULL REFERENCES scm.threepl_users(id) ON DELETE SET NULL,
  staff_user_id      TEXT NULL,
  subject            TEXT NULL,
  ip                 TEXT NULL,
  detail             JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_threepl_events_subject ON scm.threepl_events (kind, subject, at);
CREATE INDEX IF NOT EXISTS idx_threepl_events_company ON scm.threepl_events (threepl_company_id, at);

ALTER TABLE scm.threepl_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE scm.threepl_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE scm.threepl_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE scm.threepl_events ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';
