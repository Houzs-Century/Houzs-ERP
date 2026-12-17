-- 20261217T0910_mcp_weekly_reports.sql
--
-- WHY. Owner 2026-12-17 (AI Connector, as Hookka PR F): a weekly AI report,
-- built on Monday from 09:00 MYT for the last full Monday-to-Sunday week by
-- the 30-minute alert cron (services/mcp-proactive-weekly.ts). Counts only:
-- questions asked, people, failed calls, questions with no guide, ERP changes
-- proposed and done, alerts sent. No question or answer text is ever read or
-- stored. text_admin (the AI Connector admin) adds the top tools, the most
-- active people and the no-guide counts by tool; text_staff is the numbers
-- only. Nothing is emailed or sent anywhere.
--
--   mcp_weekly_reports  one row per week, id = that Monday (YYYY-MM-DD). A
--                       second run for the same week keeps the first. Rows
--                       are never deleted.
--
-- Additive, idempotent, no data. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS public.mcp_weekly_reports;
--   Revert the code first (the 30-minute cron and routes/mcpAdmin-alerts.ts read it). GRANTS: none to re-apply.

CREATE TABLE IF NOT EXISTS public.mcp_weekly_reports (
  id          text        PRIMARY KEY,
  period_from timestamptz NOT NULL,
  period_to   timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  stats_json  text        NOT NULL,
  text_admin  text        NOT NULL,
  text_staff  text        NOT NULL
);
