-- REVERSAL: ALTER TABLE public.ai_usage_events DROP COLUMN IF EXISTS cache_write_1h_tokens;
--   Additive log column; only the AI Usage report and its IT Hub summary read it.
--
-- Anthropic bills a 1-hour cache write at 2x input and a 5-minute one at 1.25x.
-- cache_write_tokens stays the total of both; this is the 1-hour part of it.
-- The features below have only ever used the 1-hour cache, so their past rows are all 1-hour.
ALTER TABLE public.ai_usage_events
  ADD COLUMN IF NOT EXISTS cache_write_1h_tokens integer NOT NULL DEFAULT 0;

UPDATE public.ai_usage_events
   SET cache_write_1h_tokens = cache_write_tokens
 WHERE feature IN ('scan_so', 'cache_warm', 'scan_gr', 'scan_pi')
   AND cache_write_tokens > 0
   AND cache_write_1h_tokens = 0;
