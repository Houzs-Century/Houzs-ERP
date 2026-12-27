-- Drop 13 exactly-duplicate indexes (same table, same column, both plain
-- btree), found by the Supabase performance advisor on 2026-12-27 and verified
-- identical against live pg_indexes before this file was written. A duplicate
-- index stores every row twice and is paid for on every INSERT/UPDATE; one of
-- each pair keeps every read exactly as fast. The survivor of each pair is the
-- one following the newer naming convention (idx_scm_*) where one exists.
--
-- REVERSAL: recreate any dropped index with its verified live definition:
--   CREATE INDEX idx_do_so ON scm.delivery_orders USING btree (so_doc_no);
--   CREATE INDEX idx_dr_do ON scm.delivery_returns USING btree (delivery_order_id);
--   CREATE INDEX idx_grn_items_grn ON scm.grn_items USING btree (grn_id);
--   CREATE INDEX idx_grn_supplier ON scm.grns USING btree (supplier_id);
--   CREATE INDEX idx_mso_items_doc ON scm.mfg_sales_order_items USING btree (doc_no);
--   CREATE INDEX idx_si_so ON scm.sales_invoices USING btree (so_doc_no);
--   CREATE INDEX idx_pcri_receive ON public.purchase_consignment_receive_items USING btree (pc_receive_id);
--   CREATE INDEX idx_pcr_pco ON public.purchase_consignment_receives USING btree (purchase_consignment_order_id);
--   CREATE INDEX idx_pct_items_return ON public.purchase_consignment_return_items USING btree (purchase_consignment_return_id);
--   CREATE INDEX idx_pct_pco ON public.purchase_consignment_returns USING btree (pc_order_id);
--   CREATE INDEX idx_pct_receive ON public.purchase_consignment_returns USING btree (pc_receive_id);
--   CREATE INDEX idx_pct_status ON public.purchase_consignment_returns USING btree (status);
--   CREATE INDEX idx_pct_supplier ON public.purchase_consignment_returns USING btree (supplier_id);

DROP INDEX IF EXISTS scm.idx_do_so;
DROP INDEX IF EXISTS scm.idx_dr_do;
DROP INDEX IF EXISTS scm.idx_grn_items_grn;
DROP INDEX IF EXISTS scm.idx_grn_supplier;
DROP INDEX IF EXISTS scm.idx_mso_items_doc;
DROP INDEX IF EXISTS scm.idx_si_so;

DROP INDEX IF EXISTS public.idx_pcri_receive;
DROP INDEX IF EXISTS public.idx_pcr_pco;
DROP INDEX IF EXISTS public.idx_pct_items_return;
DROP INDEX IF EXISTS public.idx_pct_pco;
DROP INDEX IF EXISTS public.idx_pct_receive;
DROP INDEX IF EXISTS public.idx_pct_status;
DROP INDEX IF EXISTS public.idx_pct_supplier;
