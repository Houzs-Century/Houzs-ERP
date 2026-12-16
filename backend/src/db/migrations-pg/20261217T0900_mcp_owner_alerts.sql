-- 20261217T0900_mcp_owner_alerts.sql
--
-- WHY. Owner 2026-12-17 (AI Connector, as Hookka PR D): alerts go to the person
-- responsible for a document (SO -> salesperson, PO -> who raised it, sales
-- invoice -> salesperson, service case -> the person assigned) through the ERP
-- notification bell, once a day, at most 10 per person per day, each document
-- once per status. The AI Connector admin switches each type on (default off);
-- each person may turn a type off for themselves. Read as the recipient through
-- the connector (services/mcp-alerts-run.ts), so nobody is told about a document
-- they cannot open.
--
--   mcp_alert_types    the admin's switch per type (missing row = off).
--   mcp_alert_prefs    one row per person + type they set (off = true: they turned it off).
--   mcp_alert_ledger   dedupe: per person + type + document, the fingerprint
--                      (type|id|status) last alerted and the MYT day (the daily cap counts it).
--   mcp_alert_runs     one row per MYT day + person: the claim (so two runs never
--                      alert a person twice) and the counts. Never a notice text.
--
-- The older mcp_alert_sent (20261127T0400, the opt-in email alerts) is untouched.
-- Additive, idempotent, no data. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS public.mcp_alert_runs;
--   DROP TABLE IF EXISTS public.mcp_alert_ledger;
--   DROP TABLE IF EXISTS public.mcp_alert_prefs;
--   DROP TABLE IF EXISTS public.mcp_alert_types;
--   Revert the code first (the 30-minute cron and routes/mcpAdmin-alerts.ts read them). GRANTS: none to re-apply.

CREATE TABLE IF NOT EXISTS public.mcp_alert_types (
  alert_type text        PRIMARY KEY,
  enabled    boolean     NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by bigint
);

CREATE TABLE IF NOT EXISTS public.mcp_alert_prefs (
  user_id    bigint      NOT NULL,
  alert_type text        NOT NULL,
  off        boolean     NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, alert_type)
);

CREATE TABLE IF NOT EXISTS public.mcp_alert_ledger (
  user_id     bigint      NOT NULL,
  alert_type  text        NOT NULL,
  item_id     text        NOT NULL,
  fingerprint text        NOT NULL,
  day         text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, alert_type, item_id)
);
CREATE INDEX IF NOT EXISTS mcp_alert_ledger_user_day_idx ON public.mcp_alert_ledger (user_id, day);

CREATE TABLE IF NOT EXISTS public.mcp_alert_runs (
  day         text        NOT NULL,
  user_id     bigint      NOT NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  sent        integer,
  deferred    integer,
  hidden      integer,
  note        text,
  PRIMARY KEY (day, user_id)
);
