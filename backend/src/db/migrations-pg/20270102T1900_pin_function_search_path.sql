-- 20270102T1900_pin_function_search_path.sql
-- REVERSAL: give any of them back the caller's search_path; no body, grant, trigger or row is changed:
--   ALTER FUNCTION scm.canonicalize_venue(text) RESET search_path;
--   and the same for each signature in the list below.
--
-- WHAT THIS CHANGES: the 27 functions in scm and public that still ran under whatever search_path the caller had
--   now run with an empty one. Each body was read on production on 2027-01-02: every table, type, sequence and
--   function it names is written with its schema, and everything else is built in (pg_catalog is always searched),
--   so an empty path is all any of them needs. Bodies are not touched. A function that is not there is skipped.
-- The four in schema connect belong to the Connect repository and are left alone.
-- scm.lorry_latest_fixes is a SQL function the planner could fold into its caller; with a setting it runs as a
--   function instead. It is called on its own (one row per lorry), so the plan inside it is the same.

DO $$
DECLARE
  sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.announcements_no_hard_delete()',
    'public.memos_no_hard_delete()',
    'scm.acc_rename_account(text, text)',
    'scm.canonicalize_my_state(text)',
    'scm.canonicalize_venue(text)',
    'scm.fn_crew_actor()',
    'scm.fn_crew_lock_refuse(text)',
    'scm.fn_do_item_shipped_from_write_once()',
    'scm.lorry_latest_fixes(timestamp with time zone)',
    'scm.mfg_products_retail_price_lock()',
    'scm.mfg_sales_orders_canonicalize_venue()',
    'scm.mfg_so_sync_access_staff_ids()',
    'scm.next_doc_no_n(text, integer)',
    'scm.packed_step(bytea[], anyelement)',
    'scm.pos_sofa_combo_audit_guard()',
    'scm.pos_sofa_combos_guard()',
    'scm.project_venues_canonicalize_name()',
    'scm.projects_canonicalize_venue()',
    'scm.reserve_api_quota(text[], integer[], integer[])',
    'scm.so_exemption_follows_delivery_date()',
    'scm.so_has_open_amendment(scm.mfg_sales_orders_with_payment_totals)',
    'scm.so_line_categories(scm.mfg_sales_orders_with_payment_totals)',
    'scm.so_line_warehouse_ids(scm.mfg_sales_orders_with_payment_totals)',
    'scm.sync_user_to_staff()',
    'scm.sync_user_to_tms()',
    'scm.warehouse_sync_is_showroom()',
    'scm.warehouses_canonicalize_venue_name()'
  ]
  LOOP
    IF to_regprocedure(sig) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = %L', to_regprocedure(sig), '');
    END IF;
  END LOOP;
END $$;
