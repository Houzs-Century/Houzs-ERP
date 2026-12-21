-- 20261211T1200_scm_delivery_tracking_links.sql
--
-- WHY (owner 2026-12-11, option 1): customers get a no-login link to see their
-- delivery's lorry on a Google map while the driver is on the way to them. Each
-- page open costs one Google map load, so every link counts its opens and stops
-- showing the map past a cap (the cap lives in code, scm/lib/delivery-tracking.ts).
--
-- WHAT: `scm.delivery_tracking_links` — one live token per delivery order
-- (partial unique index on do_id where not revoked), `open_count` +
-- `last_opened_at`, `revoked_at` as the kill switch for a leaked link.
-- `scm.delivery_tracking_open(token)` adds one open atomically and returns the
-- link, so two phones opening at once never lose a count.
-- Additive + idempotent; no existing row is touched.
--
-- REVERSAL:
--   DROP FUNCTION IF EXISTS scm.delivery_tracking_open(text);
--   DROP TABLE IF EXISTS scm.delivery_tracking_links;
--   GRANTS: only the new table's and function's own (service_role), nothing existing touched.

SET search_path TO scm, public;

CREATE TABLE IF NOT EXISTS scm.delivery_tracking_links (
  token          text        PRIMARY KEY,
  company_id     bigint      NOT NULL REFERENCES public.companies(id),
  do_id          uuid        NOT NULL REFERENCES scm.delivery_orders(id) ON DELETE CASCADE,
  open_count     integer     NOT NULL DEFAULT 0,
  last_opened_at timestamptz,
  created_by     bigint,
  created_at     timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS delivery_tracking_links_live_do
  ON scm.delivery_tracking_links (do_id) WHERE revoked_at IS NULL;

ALTER TABLE scm.delivery_tracking_links ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON TABLE scm.delivery_tracking_links TO service_role;

CREATE OR REPLACE FUNCTION scm.delivery_tracking_open(p_token text)
RETURNS TABLE (company_id bigint, do_id uuid, open_count integer)
LANGUAGE sql
AS $$
  UPDATE scm.delivery_tracking_links l
     SET open_count = l.open_count + 1, last_opened_at = now()
   WHERE l.token = p_token AND l.revoked_at IS NULL
  RETURNING l.company_id, l.do_id, l.open_count;
$$;

REVOKE ALL ON FUNCTION scm.delivery_tracking_open(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION scm.delivery_tracking_open(text) TO service_role;

COMMENT ON TABLE scm.delivery_tracking_links IS
  'No-login customer delivery tracking links, one live per DO; open_count caps Google map loads (owner 2026-12-11).';
