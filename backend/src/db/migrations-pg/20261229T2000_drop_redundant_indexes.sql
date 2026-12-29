-- 20261229T2000_drop_redundant_indexes.sql
-- Drops 31 indexes; no row, column or constraint changes. All were read on production on 2026-12-29:
-- none is unique, a primary key or behind a constraint.
--   28 are the leading columns of a wider full index on the same table, named above each DROP.
--   3 serve text search on public.purchase_order_docs, which no query does (routes/finance.ts reads it by doc_date).
-- lock_timeout: the locks are held until the last DROP, so a wait behind a long query must fail and roll back, not queue readers.
--
-- REVERSAL: recreate any of them with its production definition:
--   CREATE INDEX idx_stock_take_lines_take ON scm.stock_take_lines USING btree (stock_take_id);
--   CREATE INDEX idx_my_localities_country ON scm.my_localities USING btree (country);
--   CREATE INDEX idx_sofa_combo_pricing_lookup ON scm.sofa_combo_pricing USING btree (base_model, tier, customer_id, supplier_id, effective_from);
--   CREATE INDEX idx_state_delivery_regions_state_key ON scm.state_delivery_regions USING btree (state_key);
--   CREATE INDEX idx_products_company_id ON scm.products USING btree (company_id);
--   CREATE INDEX idx_product_dept_configs_company_id ON scm.product_dept_configs USING btree (company_id);
--   CREATE INDEX idx_delivery_planning_regions_company_id ON scm.delivery_planning_regions USING btree (company_id);
--   CREATE INDEX idx_fabrics_company_id ON scm.fabrics USING btree (company_id);
--   CREATE INDEX idx_so_dropdown_options_company_id ON scm.so_dropdown_options USING btree (company_id);
--   CREATE INDEX idx_showrooms_company_id ON scm.showrooms USING btree (company_id);
--   CREATE INDEX idx_hr_commission_config_company_id ON scm.hr_commission_config USING btree (company_id);
--   CREATE INDEX idx_hr_item_kpi_company_id ON scm.hr_item_kpi USING btree (company_id);
--   CREATE INDEX idx_hr_salesperson_profiles_company_id ON scm.hr_salesperson_profiles USING btree (company_id);
--   CREATE INDEX idx_state_warehouse_mappings_company_id ON scm.state_warehouse_mappings USING btree (company_id);
--   CREATE INDEX idx_delivery_residence_rules_company ON scm.delivery_residence_rules USING btree (company_id);
--   CREATE INDEX idx_lorry_work_order_parts_wo ON scm.lorry_work_order_parts USING btree (work_order_id);
--   CREATE INDEX idx_delivery_rate_areas_card ON scm.delivery_rate_areas USING btree (card_id);
--   CREATE INDEX idx_delivery_amend_reasons_company ON scm.delivery_amend_reasons USING btree (company_id);
--   CREATE INDEX idx_legs_source ON scm.delivery_legs USING btree (source_type, source_id);
--   CREATE INDEX idx_udf_values_table ON public.udf_values USING btree (table_name);
--   CREATE INDEX idx_assr_alert_acks_case ON public.assr_alert_acks USING btree (assr_id);
--   CREATE INDEX idx_announcement_files_ann ON public.announcement_files USING btree (announcement_id);
--   CREATE INDEX idx_pos_sales_company ON public.pos_sales USING btree (company_id);
--   CREATE INDEX idx_stock_take_lines_take ON public.stock_take_lines USING btree (stock_take_id);
--   CREATE INDEX idx_sofa_combo_pricing_lookup ON public.sofa_combo_pricing USING btree (base_model, tier, customer_id, supplier_id, effective_from);
--   CREATE INDEX idx_csoaudit_doc ON public.consignment_so_audit_log USING btree (so_doc_no);
--   CREATE INDEX idx_msoaudit_doc ON public.mfg_so_audit_log USING btree (so_doc_no);
--   CREATE INDEX idx_warehouse_racks_warehouse ON public.warehouse_racks USING btree (warehouse_id, rack);
--   CREATE INDEX trgm_pod_creditor ON public.purchase_order_docs USING gin (creditor_name gin_trgm_ops);
--   CREATE INDEX trgm_pod_doc_no ON public.purchase_order_docs USING gin (doc_no gin_trgm_ops);
--   CREATE INDEX trgm_pod_ref ON public.purchase_order_docs USING gin (ref gin_trgm_ops);

SET LOCAL lock_timeout = '5s';

-- covered by stock_take_lines_take_product_variant_unique
DROP INDEX IF EXISTS scm.idx_stock_take_lines_take;
-- covered by my_localities_country_state_city_postcode_key
DROP INDEX IF EXISTS scm.idx_my_localities_country;
-- covered by idx_sofa_combo_pricing_history
DROP INDEX IF EXISTS scm.idx_sofa_combo_pricing_lookup;
-- covered by state_delivery_regions_state_key_country_region_id_key
DROP INDEX IF EXISTS scm.idx_state_delivery_regions_state_key;
-- covered by products_company_sku_unique
DROP INDEX IF EXISTS scm.idx_products_company_id;
-- covered by product_dept_configs_company_pkey
DROP INDEX IF EXISTS scm.idx_product_dept_configs_company_id;
-- covered by delivery_planning_regions_co_c1336794_uq
DROP INDEX IF EXISTS scm.idx_delivery_planning_regions_company_id;
-- covered by fabrics_company_code_unique
DROP INDEX IF EXISTS scm.idx_fabrics_company_id;
-- covered by so_dropdown_options_company_category_value_unique
DROP INDEX IF EXISTS scm.idx_so_dropdown_options_company_id;
-- covered by showrooms_company_code_unique
DROP INDEX IF EXISTS scm.idx_showrooms_company_id;
-- covered by hr_commission_config_company_unique
DROP INDEX IF EXISTS scm.idx_hr_commission_config_company_id;
-- covered by idx_hr_item_kpi_company_active
DROP INDEX IF EXISTS scm.idx_hr_item_kpi_company_id;
-- covered by hr_salesperson_profiles_company_staff_unique
DROP INDEX IF EXISTS scm.idx_hr_salesperson_profiles_company_id;
-- covered by state_warehouse_mappings_co_9ed39e2e_uq
DROP INDEX IF EXISTS scm.idx_state_warehouse_mappings_company_id;
-- covered by delivery_residence_rules_company_type_uq
DROP INDEX IF EXISTS scm.idx_delivery_residence_rules_company;
-- covered by idx_lorry_wo_parts_order
DROP INDEX IF EXISTS scm.idx_lorry_work_order_parts_wo;
-- covered by delivery_rate_areas_name_uq
DROP INDEX IF EXISTS scm.idx_delivery_rate_areas_card;
-- covered by delivery_amend_reasons_company_label_uq
DROP INDEX IF EXISTS scm.idx_delivery_amend_reasons_company;
-- covered by delivery_legs_source_type_source_id_leg_no_key
DROP INDEX IF EXISTS scm.idx_legs_source;
-- covered by udf_values_pkey
DROP INDEX IF EXISTS public.idx_udf_values_table;
-- covered by idx_assr_alert_acks_active
DROP INDEX IF EXISTS public.idx_assr_alert_acks_case;
-- covered by announcement_files_announcement_id_r2_key_key
DROP INDEX IF EXISTS public.idx_announcement_files_ann;
-- covered by uq_pos_sales_receipt
DROP INDEX IF EXISTS public.idx_pos_sales_company;
-- covered by stock_take_lines_take_product_unique
DROP INDEX IF EXISTS public.idx_stock_take_lines_take;
-- covered by idx_sofa_combo_pricing_history
DROP INDEX IF EXISTS public.idx_sofa_combo_pricing_lookup;
-- covered by idx_csoaudit_doc_at
DROP INDEX IF EXISTS public.idx_csoaudit_doc;
-- covered by idx_msoaudit_doc_at
DROP INDEX IF EXISTS public.idx_msoaudit_doc;
-- covered by warehouse_racks_warehouse_rack_key
DROP INDEX IF EXISTS public.idx_warehouse_racks_warehouse;

DROP INDEX IF EXISTS public.trgm_pod_creditor;
DROP INDEX IF EXISTS public.trgm_pod_doc_no;
DROP INDEX IF EXISTS public.trgm_pod_ref;
