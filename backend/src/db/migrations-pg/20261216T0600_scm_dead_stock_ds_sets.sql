-- 20261216T0600_scm_dead_stock_ds_sets.sql
-- REVERSAL: ALTER TABLE scm.dead_stock_tags DROP CONSTRAINT IF EXISTS dead_stock_tags_company_ds_seq_key;
--           ALTER TABLE scm.dead_stock_tags ADD CONSTRAINT dead_stock_tags_company_id_ds_no_key UNIQUE (company_id, ds_no);
--           ALTER TABLE scm.dead_stock_tags DROP COLUMN IF EXISTS set_seq, DROP COLUMN IF EXISTS set_size, DROP COLUMN IF EXISTS qty;
--           (the old UNIQUE only re-adds while no DS number is shared by a set; split or void those first.)
--           No grants change: columns and constraints carry none.
--
-- DS numbers (owner 2026-12-16, option A), follow-up to 20261216T0400 (renamed from T0100/T0200/T0300 at merge so they sort after main's 20261216T0100_scm_upgrade_price_changes; all three are idempotent).
--
-- WHY
--   A sofa set gets ONE DS number, the way Hookka's FG packing sticker numbers one set: the
--   compartments that came from one set share HC-DS010 and each sticker prints its piece
--   counter (1/2, 2/2). Each compartment stays its own tag row, so (company, ds_no) is no
--   longer unique; (company, ds_no, set_seq) is.
--
-- WHAT
--   dead_stock_tags.set_seq (1..set_size) and set_size (pieces in the set, 1 for a single
--   piece). Every existing row is a single piece: 1 of 1. The unique key moves from
--   (company_id, ds_no) to (company_id, ds_no, set_seq). No other row is touched.
--   dead_stock_tags.qty: pieces under one tag. 1 for sofa / bedframe / mattress / dining (one
--   tag per piece); a bulk category (accessories, bedlines, ...) carries one tag per lot bucket
--   with its quantity (owner 2026-12-16, bulk option A). Every existing row is 1.

ALTER TABLE scm.dead_stock_tags ADD COLUMN IF NOT EXISTS set_seq integer NOT NULL DEFAULT 1 CHECK (set_seq >= 1);
ALTER TABLE scm.dead_stock_tags ADD COLUMN IF NOT EXISTS set_size integer NOT NULL DEFAULT 1 CHECK (set_size >= 1);
ALTER TABLE scm.dead_stock_tags DROP CONSTRAINT IF EXISTS dead_stock_tags_company_id_ds_no_key;
ALTER TABLE scm.dead_stock_tags DROP CONSTRAINT IF EXISTS dead_stock_tags_company_ds_seq_key;
ALTER TABLE scm.dead_stock_tags ADD CONSTRAINT dead_stock_tags_company_ds_seq_key UNIQUE (company_id, ds_no, set_seq);
ALTER TABLE scm.dead_stock_tags ADD COLUMN IF NOT EXISTS qty integer NOT NULL DEFAULT 1 CHECK (qty >= 1);
