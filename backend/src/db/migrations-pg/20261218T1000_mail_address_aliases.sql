-- 20261218T1000_mail_address_aliases.sql
-- REVERSAL: DROP TABLE IF EXISTS public.email_address_aliases;
--   Revert the code first (lib/mail-aliases.ts, routes/mail-aliases.ts and the unassigned
--   mail queries read it). Dropping loses the alias list only: no mail and no mailbox is
--   touched, and mail stored under an alias address goes back to the Unassigned folder.
--   GRANTS: none to re-apply; the API roles hold nothing on this table.
--
-- WHAT THIS CHANGES (owner 2026-12-18): a mailbox can have alias addresses. Mail stored
-- under an alias is read by the people who hold the mailbox and is listed under it. The
-- alias is resolved when mail is read; no stored mailbox_address is rewritten. An alias is
-- unique across companies, like a mailbox address, because the address routes inbound mail.

CREATE TABLE IF NOT EXISTS public.email_address_aliases (
  id          text PRIMARY KEY,
  address_id  text NOT NULL REFERENCES public.email_addresses(id) ON DELETE CASCADE,
  alias       text NOT NULL,
  company_id  bigint NOT NULL,
  created_at  text NOT NULL,
  created_by  integer NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_email_address_aliases_alias
  ON public.email_address_aliases (lower(alias));
CREATE INDEX IF NOT EXISTS ix_email_address_aliases_address
  ON public.email_address_aliases (address_id);

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.email_address_aliases FROM %I', r);
    END IF;
  END LOOP;
END $$;
