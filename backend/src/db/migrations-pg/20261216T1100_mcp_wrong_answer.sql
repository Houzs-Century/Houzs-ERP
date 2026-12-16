-- 20261216T1100_mcp_wrong_answer.sql
--
-- WHY. Owner 2026-12-16 (phase 2, "越用越准"): staff report an AI number that
-- disagrees with the number they see (report_wrong_answer, services/mcp-wrong-answer.ts),
-- and the call log keeps enough to find what goes wrong.
--
--   mcp_calls.question_redacted  the tool's own question / search text, emails, phones,
--                                IC, bank and card numbers, tokens AND values scrubbed,
--                                at most 300 characters. Cleared after 180 days by the
--                                MCP cron (the row stays).
--   mcp_calls.metric_ids         the metric ids an answer was about, where known.
--   mcp_calls.error_class        rate_limited / forbidden / not_found / stale / bad_request /
--                                tool_error / not_configured / no_guide; null when answered.
--   mcp_calls.client_version     the AI app's User-Agent, at most 80 characters.
--   mcp_feedback                 one row per wrong-answer report: the hub ticket code it
--                                became (or why not), both numbers, the reporter. The hub
--                                ticket is the record; this is the local link.
--
-- 白话（老板版）。员工发现 AI 给的数字和 ERP 上看到的不一样，可以一键报给 IT；这里记下报了什么、
-- 变成了哪张 IT 单。问题文字会先去掉电话、IC、银行卡、金额等，半年后自动清掉。
--
-- Additive, idempotent, no data. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS public.mcp_feedback;
--   ALTER TABLE public.mcp_calls DROP COLUMN IF EXISTS question_redacted, DROP COLUMN IF EXISTS metric_ids,
--     DROP COLUMN IF EXISTS error_class, DROP COLUMN IF EXISTS client_version;
--   Revert the code first (services/mcp-store.ts logCall writes the columns). GRANTS: none to re-apply.

ALTER TABLE public.mcp_calls ADD COLUMN IF NOT EXISTS question_redacted text;
ALTER TABLE public.mcp_calls ADD COLUMN IF NOT EXISTS metric_ids text[];
ALTER TABLE public.mcp_calls ADD COLUMN IF NOT EXISTS error_class text;
ALTER TABLE public.mcp_calls ADD COLUMN IF NOT EXISTS client_version text;
CREATE INDEX IF NOT EXISTS mcp_calls_question_idx ON public.mcp_calls (created_at) WHERE question_redacted IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.mcp_feedback (
  id                text        PRIMARY KEY,
  call_id           text,
  kind              text        NOT NULL,
  metric_id         text,
  mcp_value         text,
  staff_value       text,
  staff_id          bigint      NOT NULL,
  company_code      text,
  idempotency_key   text        NOT NULL,
  hub_ticket_code   text,
  status            text        NOT NULL,
  question_redacted text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_feedback_staff_idx ON public.mcp_feedback (staff_id, created_at);
CREATE INDEX IF NOT EXISTS mcp_feedback_key_idx ON public.mcp_feedback (idempotency_key);
ALTER TABLE public.mcp_feedback ENABLE ROW LEVEL SECURITY;
