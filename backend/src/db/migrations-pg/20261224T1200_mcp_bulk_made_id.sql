-- WHY. A job card (one card for one piece of work, #6790) may hold a step that
-- hangs on the record an earlier step opens: POST /api/assr then a note on that
-- case. The id exists only once the first step has run, and a job may be cut
-- off between steps by the request limit and continued in a later request, so
-- the id has to outlive the request that learned it.
--
--   mcp_bulk_row_results.made  the id the ERP gave the record this step opened
--                   (nothing for a step that opens no record). A later step of
--                   the SAME card puts it into its own path at Approve time;
--                   it is never shown to the person as a number on the card
--                   before the step has run.
--
-- Additive, idempotent, no data. RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   Revert the code first (services/mcp-bulk-store.ts and mcp-bulk.ts write and read it).
--   ALTER TABLE public.mcp_bulk_row_results DROP COLUMN IF EXISTS made;
--   GRANTS: none to re-apply (row level security on this table has no policy).

ALTER TABLE public.mcp_bulk_row_results ADD COLUMN IF NOT EXISTS made text;
