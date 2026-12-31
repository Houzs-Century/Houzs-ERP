-- 70 empty tables in `public` that share a name with the live table in `scm`.
-- The first copy of the 2990 supply chain (deleted migrations 0024-0033, 2026-06-17/18) made them;
-- the ERP reads and writes scm. An unqualified name resolves here first: 0267 failed a deploy on public.grns.
--
-- The four views, three functions and one trigger over them go too. Any row, or any other dependent, stops the file.
--
-- REVERSAL: the shape comes back from git, there are no rows to bring back. In a new migration, in this order:
--   1. the bodies of `git show dfa1111a1^:backend/src/db/migrations-pg/<file>` for 0024_suppliers to
--      0033_products_maintenance (ten files, replayed over the tables that stay);
--   2. ALTER TABLE public.consignment_so_audit_log ADD CONSTRAINT consignment_so_audit_log_so_doc_no_fkey
--        FOREIGN KEY (so_doc_no) REFERENCES public.consignment_sales_orders(doc_no) ON DELETE CASCADE;
--      ALTER TABLE public.mfg_purchase_order_items ADD CONSTRAINT mfg_purchase_order_items_binding_id_fkey
--        FOREIGN KEY (binding_id) REFERENCES public.supplier_material_bindings(id) ON DELETE SET NULL;
--   3. ALTER TABLE public.<table> ENABLE ROW LEVEL SECURITY for each table (20261225T0100);
--   4. ALTER VIEW public.<view> SET (security_invoker = on) and GRANT ALL ON public.<view> TO service_role
--      for inventory_balances, v_inventory_lots_open, v_inventory_value, v_cogs_entries.

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  shell text;
  found boolean;
BEGIN
  FOREACH shell IN ARRAY ARRAY[
    'addons',
    'bedframe_colours',
    'bedframe_options',
    'bundle_library',
    'categories',
    'compartment_library',
    'consignment_delivery_order_items',
    'consignment_delivery_order_payments',
    'consignment_delivery_orders',
    'consignment_delivery_return_items',
    'consignment_delivery_returns',
    'consignment_sales_order_items',
    'consignment_sales_order_payments',
    'consignment_sales_orders',
    'delivery_order_items',
    'delivery_return_items',
    'delivery_returns',
    'fabric_colours',
    'fabric_library',
    'fabric_trackings',
    'fabrics',
    'grn_items',
    'grns',
    'inventory_lot_consumptions',
    'inventory_lots',
    'inventory_movements',
    'maintenance_config_history',
    'master_price_history',
    'mfg_products',
    'mfg_sales_order_items',
    'mfg_sales_order_payments',
    'mfg_so_audit_log',
    'mfg_so_price_overrides',
    'mfg_so_status_changes',
    'model_default_free_gifts',
    'model_fabric_tier_overrides',
    'model_special_delivery_fees',
    'product_bedframe_colours',
    'product_bundles',
    'product_compartments',
    'product_dept_configs',
    'product_fabrics',
    'product_models',
    'product_size_variants',
    'products',
    'purchase_consignment_receive_items',
    'purchase_consignment_receives',
    'purchase_consignment_return_items',
    'purchase_consignment_returns',
    'purchase_invoice_items',
    'purchase_invoices',
    'purchase_return_items',
    'purchase_returns',
    'pwp_codes',
    'pwp_rules',
    'sales_invoice_items',
    'sales_invoice_payments',
    'series',
    'size_library',
    'sofa_combo_pricing',
    'sofa_quick_picks',
    'special_addons',
    'stock_take_lines',
    'stock_takes',
    'stock_transfer_lines',
    'stock_transfers',
    'supplier_material_bindings',
    'warehouse_rack_items',
    'warehouse_rack_movements',
    'warehouse_racks'
  ] LOOP
    CONTINUE WHEN to_regclass('public.' || quote_ident(shell)) IS NULL;
    IF to_regclass('scm.' || quote_ident(shell)) IS NULL THEN
      RAISE EXCEPTION 'scm.% does not exist, so public.% is not a leftover copy. Nothing was dropped.', shell, shell;
    END IF;
    EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE', shell);
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)', shell) INTO found;
    IF found THEN
      RAISE EXCEPTION 'public.% has rows. Nothing was dropped.', shell;
    END IF;
  END LOOP;
END
$$;

DROP VIEW IF EXISTS public.v_cogs_entries, public.v_inventory_value, public.v_inventory_lots_open, public.inventory_balances;

ALTER TABLE IF EXISTS public.consignment_so_audit_log DROP CONSTRAINT IF EXISTS consignment_so_audit_log_so_doc_no_fkey;

ALTER TABLE IF EXISTS public.mfg_purchase_order_items DROP CONSTRAINT IF EXISTS mfg_purchase_order_items_binding_id_fkey;

DROP TABLE IF EXISTS
  public.addons,
  public.bedframe_colours,
  public.bedframe_options,
  public.bundle_library,
  public.categories,
  public.compartment_library,
  public.consignment_delivery_order_items,
  public.consignment_delivery_order_payments,
  public.consignment_delivery_orders,
  public.consignment_delivery_return_items,
  public.consignment_delivery_returns,
  public.consignment_sales_order_items,
  public.consignment_sales_order_payments,
  public.consignment_sales_orders,
  public.delivery_order_items,
  public.delivery_return_items,
  public.delivery_returns,
  public.fabric_colours,
  public.fabric_library,
  public.fabric_trackings,
  public.fabrics,
  public.grn_items,
  public.grns,
  public.inventory_lot_consumptions,
  public.inventory_lots,
  public.inventory_movements,
  public.maintenance_config_history,
  public.master_price_history,
  public.mfg_products,
  public.mfg_sales_order_items,
  public.mfg_sales_order_payments,
  public.mfg_so_audit_log,
  public.mfg_so_price_overrides,
  public.mfg_so_status_changes,
  public.model_default_free_gifts,
  public.model_fabric_tier_overrides,
  public.model_special_delivery_fees,
  public.product_bedframe_colours,
  public.product_bundles,
  public.product_compartments,
  public.product_dept_configs,
  public.product_fabrics,
  public.product_models,
  public.product_size_variants,
  public.products,
  public.purchase_consignment_receive_items,
  public.purchase_consignment_receives,
  public.purchase_consignment_return_items,
  public.purchase_consignment_returns,
  public.purchase_invoice_items,
  public.purchase_invoices,
  public.purchase_return_items,
  public.purchase_returns,
  public.pwp_codes,
  public.pwp_rules,
  public.sales_invoice_items,
  public.sales_invoice_payments,
  public.series,
  public.size_library,
  public.sofa_combo_pricing,
  public.sofa_quick_picks,
  public.special_addons,
  public.stock_take_lines,
  public.stock_takes,
  public.stock_transfer_lines,
  public.stock_transfers,
  public.supplier_material_bindings,
  public.warehouse_rack_items,
  public.warehouse_rack_movements,
  public.warehouse_racks;

DROP FUNCTION IF EXISTS public.fn_inventory_movement_fifo();

DROP FUNCTION IF EXISTS public.fn_consume_fifo(uuid, text, text, integer, text, uuid, text, uuid, integer);

DROP FUNCTION IF EXISTS public.fn_consume_fifo_batch(uuid, text, text, integer, text, text, uuid, text, uuid, integer);
