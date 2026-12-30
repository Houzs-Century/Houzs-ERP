-- 20261230T1400_scm_so_line_postage_short.sql
-- REVERSAL:
--   Revert the code first (stock allocation writes these columns, the five-minute job reads them). Then:
--     ALTER TABLE scm.mfg_sales_order_items DROP COLUMN IF EXISTS postage_short_at, DROP COLUMN IF EXISTS postage_short_from;
--   The index goes with the column. Only bells that wait to be rung are lost.
--   GRANTS: none to restore (a column add/drop does not touch the table ACL).
--
-- WHY (TMS Phase 1, Backend requirements section 7): when stock set aside for a postage order runs short, the people who
-- manage postage get a bell. The allocation marks the line in the same UPDATE that takes it from READY, so a run that is
-- stopped halfway neither loses the bell nor asks for it twice.
--
-- Additive, nullable, no default, no row written.
-- RE-CHECK THE NUMBER AT MERGE.
-- RE-RUN: no-op.
SET search_path = public, scm;

ALTER TABLE scm.mfg_sales_order_items
  ADD COLUMN IF NOT EXISTS postage_short_at timestamptz,
  ADD COLUMN IF NOT EXISTS postage_short_from integer;

CREATE INDEX IF NOT EXISTS mfg_so_items_postage_short_idx
  ON scm.mfg_sales_order_items (postage_short_at) WHERE postage_short_at IS NOT NULL;

COMMENT ON COLUMN scm.mfg_sales_order_items.postage_short_at IS
  'When the stock allocation took this accessory line from READY; the bell is not rung yet. Empty = nothing to tell.';
COMMENT ON COLUMN scm.mfg_sales_order_items.postage_short_from IS
  'How many were set aside for this line before postage_short_at.';

NOTIFY pgrst, 'reload schema';
