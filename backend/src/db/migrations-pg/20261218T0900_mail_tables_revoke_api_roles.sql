-- 20261218T0900_mail_tables_revoke_api_roles.sql
-- REVERSAL:
--   GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
--     ON public.email_address_access, public.email_addresses, public.email_attachments,
--        public.email_labels, public.email_log, public.email_message_acks, public.email_messages,
--        public.email_outbox, public.email_thread_reads, public.email_threads,
--        public.mail_access_changes, public.mail_address_requests, public.mail_scope_departments,
--        public.mail_thread_replying, public.mail_user_scope
--     TO anon, authenticated;
--   GRANTS: the seven privileges above on each of the fifteen tables, to anon and to
--   authenticated, are what production held before this file. Nothing else changes: no row,
--   no column, no policy, and the postgres and service_role grants are untouched.
--
-- WHY: these tables hold staff and supplier mail. Row level security is off on all fifteen
-- and the Supabase API roles (anon, authenticated) held every privilege, so the public REST
-- endpoint could read and write them with the publishable key. The ERP never uses that path:
-- the Worker reads mail as postgres through Hyperdrive, no code calls a Supabase client on a
-- mail table, and pg_stat_statements in production shows no statement on them from anon,
-- authenticated or service_role. Revoking closes the path without changing the app.
DO $$
DECLARE
  t text;
  r text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'email_address_access', 'email_addresses', 'email_attachments', 'email_labels', 'email_log',
    'email_message_acks', 'email_messages', 'email_outbox', 'email_thread_reads', 'email_threads',
    'mail_access_changes', 'mail_address_requests', 'mail_scope_departments',
    'mail_thread_replying', 'mail_user_scope'
  ] LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      CONTINUE;
    END IF;
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', t, r);
      END IF;
    END LOOP;
  END LOOP;
END $$;
