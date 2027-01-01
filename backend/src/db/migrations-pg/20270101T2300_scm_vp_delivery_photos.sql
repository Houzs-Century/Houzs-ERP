-- 20270101T2300_scm_vp_delivery_photos.sql
--
-- ERP -> Venture Portal: 2990's delivered sofas with the photos the crew took at the
-- customer's home, for Marketing to choose from (owner 2027-01-01). Receiver: POST
-- /api/erp/v1/delivery-photos, then PUT /api/erp/v1/delivery-photos/<photoId> for each photo
-- it asks for, on the order feed's key. Sender: scm/lib/venture-portal-delivery-photos.ts.
--
-- HOW A CHANGE IS FOUND. As the retail prices (20261224T0100): no trigger, so nothing is added
-- to the driver's Complete. vp_delivery_rows works out what the portal should hold for each
-- delivery now; vp_deliveries_due gives the */5 cron the ones whose digest is not the last one
-- the portal took in full. It compares results, not events, so a photo added later, an undone
-- or cancelled delivery and a repair by hand are all found, whichever route did it.
--
-- WHAT LEAVES: delivery id and number, when it arrived, town, kind of home, photo ids, and the
-- sofa lines' model, parts, seat, fabric, colour, leg and specials, each key named here. Town is
-- the delivery's city only when the locality list knows it. Never a name, phone, email, address,
-- postcode, signature, GPS, price, cost, driver, salesperson or note. The stored file key, the item
-- code, the quantity and the order number stay with the sender, which makes the sofas out of them.
--
-- WITHDRAWN: a delivery in the state table that no longer stands (undone, cancelled, no photo or
-- no sofa left). Any other company, or a renamed 2990, gives nothing at all, never a withdrawal.
--
-- TRIES: refused (400 / 413 / 422) waits for a change or a person; not answered is tried on every
-- run, after six tries once an hour (the order feed's numbers).
--
-- REVERSAL: DROP FUNCTION IF EXISTS scm.vp_delivery_summary(bigint), scm.vp_deliveries_due(bigint, integer),
--   scm.vp_delivery_rows(bigint); DROP TABLE IF EXISTS scm.venture_portal_delivery_state. The Worker
--   treats a missing function as "build failed" and sends nothing. No existing table is altered.
-- GRANTS: none to re-apply.
-- RE-RUN: no-op (CREATE OR REPLACE / IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS scm.venture_portal_delivery_state (
  delivery_order_id uuid        PRIMARY KEY,
  company_id        bigint      NOT NULL,
  do_number         text        NOT NULL,
  sent_digest       text,
  sent_at           timestamptz,
  sent_photos       integer     NOT NULL DEFAULT 0,
  last_digest       text,
  last_outcome      text        CHECK (last_outcome IN ('sent', 'failed', 'retry')),
  last_attempt_at   timestamptz,
  last_http_status  integer,
  last_error        text,
  attempts          integer     NOT NULL DEFAULT 0,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- Staging rehearsed this table before it counted the photos.
ALTER TABLE scm.venture_portal_delivery_state ADD COLUMN IF NOT EXISTS sent_photos integer NOT NULL DEFAULT 0;

COMMENT ON TABLE scm.venture_portal_delivery_state IS
  'ERP -> Venture Portal delivery photos: per delivery order, the digest of the last delivery the portal took in full (null = it may hold something else), how many of its photos the portal took, and the latest attempt. A row is written before the first send, so a delivery the portal may hold can always be withdrawn. Written by scm/lib/venture-portal-delivery-photos.ts.';

ALTER TABLE scm.venture_portal_delivery_state ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION scm.vp_delivery_rows(p_company_id bigint)
RETURNS TABLE (
  delivery_order_id uuid, do_number text, state text, photos integer, digest text, body jsonb,
  sent_digest text, sent_at timestamptz, last_digest text, last_outcome text, last_error text,
  attempts integer, last_attempt_at timestamptz)
LANGUAGE sql
STABLE
SET search_path = scm, public
AS $fn$
  WITH co AS (
    SELECT c.id FROM public.companies c WHERE c.id = p_company_id AND c.code = '2990'
  ), towns AS (
    SELECT lower(btrim(l.city)) AS k, min(btrim(l.city)) AS city FROM scm.my_localities l GROUP BY 1
  ), arrived AS (
    SELECT d.id, d.do_number, d.delivered_at, d.city, d.building_type,
           COALESCE(
             (SELECT jsonb_agg(k.v ORDER BY k.o)
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.pod_photo_keys) = 'array'
                                               THEN d.pod_photo_keys ELSE '[]'::jsonb END) WITH ORDINALITY AS k(v, o)
               WHERE jsonb_typeof(k.v) = 'string' AND k.v <> '""'::jsonb),
             CASE WHEN d.pod_r2_key <> '' THEN jsonb_build_array(d.pod_r2_key) END) AS keys
      FROM scm.delivery_orders d
      JOIN co ON co.id = d.company_id
     WHERE d.status::text IN ('SIGNED', 'DELIVERED', 'INVOICED')
  ), goods AS (
    SELECT i.delivery_order_id,
           jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'itemCode', i.item_code,
             'qty', i.qty,
             'modelId', p.model_id,
             'modelCode', m.model_code,
             'orderNo', s.doc_no,
             'buildKey', i.variants ->> 'buildKey',
             'cellIndex', i.variants -> 'cellIndex',
             'x', i.variants -> 'x',
             'y', i.variants -> 'y',
             'rot', i.variants -> 'rot',
             'seatSize', COALESCE(NULLIF(btrim(i.variants ->> 'seatHeight'), ''), i.variants ->> 'depth'),
             'fabricCode', i.variants ->> 'fabricCode',
             'colour', i.variants ->> 'colourLabel',
             'leg', COALESCE(NULLIF(btrim(i.variants ->> 'legHeight'), ''), i.variants ->> 'sofaLegHeight'),
             'specials', (
               SELECT jsonb_agg(x.v ORDER BY x.o)
                 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(i.variants -> 'specials') = 'array'
                                                THEN i.variants -> 'specials' ELSE '[]'::jsonb END) WITH ORDINALITY AS x(v, o)
                WHERE jsonb_typeof(x.v) = 'string')))
             ORDER BY i.line_no NULLS LAST, i.created_at, i.id) AS lines
      FROM scm.delivery_order_items i
      JOIN arrived a ON a.id = i.delivery_order_id AND a.keys IS NOT NULL
      LEFT JOIN scm.mfg_products p ON p.company_id = p_company_id AND p.code = i.item_code
      LEFT JOIN scm.product_models m ON m.id = p.model_id
      LEFT JOIN scm.mfg_sales_order_items s ON s.id = i.so_item_id
     -- What is sent for now: sofas only. Bed frames join this list when the portal can show them.
     WHERE lower(i.item_group) = ANY (ARRAY['sofa']) AND i.qty > 0
     GROUP BY i.delivery_order_id
  ), standing AS (
    SELECT a.id, a.do_number, jsonb_array_length(a.keys) AS photos,
           jsonb_build_object(
             'deliveryId', a.id,
             'doNo', a.do_number,
             'state', 'delivered',
             'deliveredAt', to_char(a.delivered_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
             'town', COALESCE(t.city, ''),
             'homeType', COALESCE(btrim(a.building_type), ''),
             'photos', (SELECT jsonb_agg(jsonb_build_object(
                                 'photoId', md5('vp-delivery-photo:' || k.v)::uuid, 'n', k.o, 'key', k.v) ORDER BY k.o)
                          FROM jsonb_array_elements_text(a.keys) WITH ORDINALITY AS k(v, o)),
             'lines', g.lines) AS body
      FROM arrived a
      JOIN goods g ON g.delivery_order_id = a.id
      LEFT JOIN towns t ON t.k = lower(btrim(a.city))
  ), wanted AS (
    SELECT h.id, h.do_number, 'delivered'::text AS state, h.photos, md5(h.body::text) AS digest, h.body FROM standing h
    UNION ALL
    SELECT st.delivery_order_id, st.do_number, 'withdrawn', 0, 'withdrawn',
           jsonb_build_object('deliveryId', st.delivery_order_id, 'doNo', st.do_number, 'state', 'withdrawn',
                              'deliveredAt', NULL, 'town', '', 'homeType', '', 'photos', '[]'::jsonb, 'lines', '[]'::jsonb)
      FROM scm.venture_portal_delivery_state st
      JOIN co ON co.id = st.company_id
     WHERE NOT EXISTS (SELECT 1 FROM standing h WHERE h.id = st.delivery_order_id)
  )
  SELECT w.id, w.do_number, w.state, w.photos, w.digest, w.body,
         st.sent_digest, st.sent_at, st.last_digest, st.last_outcome, st.last_error,
         COALESCE(st.attempts, 0), st.last_attempt_at
    FROM wanted w
    LEFT JOIN scm.venture_portal_delivery_state st ON st.delivery_order_id = w.id
$fn$;

COMMENT ON FUNCTION scm.vp_delivery_rows(bigint) IS
  '2990''s deliveries as the Venture Portal should hold them now (delivered with photos and a sofa, or withdrawn once it may hold one that no longer stands), each beside the latest send. Empty for any other company.';

CREATE OR REPLACE FUNCTION scm.vp_deliveries_due(p_company_id bigint, p_limit integer)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = scm, public
AS $fn$
  WITH r AS MATERIALIZED (
    SELECT * FROM scm.vp_delivery_rows(p_company_id) v WHERE v.sent_digest IS DISTINCT FROM v.digest
  ), due AS (
    SELECT r.*, row_number() OVER (ORDER BY r.last_attempt_at NULLS FIRST, r.body ->> 'deliveredAt', r.do_number) AS place
      FROM r
     WHERE r.last_digest IS DISTINCT FROM r.digest
        OR (r.last_outcome IS DISTINCT FROM 'failed'
            AND (r.attempts < 6 OR r.last_attempt_at < now() - interval '1 hour'))
  )
  SELECT jsonb_build_object(
           'snapshotAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'refused', COALESCE((SELECT jsonb_agg(r.do_number ORDER BY r.do_number) FROM r
                                 WHERE r.last_digest = r.digest AND r.last_outcome = 'failed'), '[]'::jsonb),
           'deliveries', COALESCE((
             SELECT jsonb_agg(d.body || jsonb_build_object(
                      'digest', d.digest,
                      'tries', CASE WHEN d.last_digest = d.digest THEN d.attempts ELSE 0 END,
                      'photos', COALESCE((
                        SELECT jsonb_agg(ph.v || jsonb_build_object(
                                 'mime', COALESCE(u.content_type, CASE lower(split_part(ph.v ->> 'key', '.', 2))
                                                                    WHEN 'webp' THEN 'image/webp' WHEN 'png' THEN 'image/png' ELSE 'image/jpeg' END),
                                 'bytes', u.content_size) ORDER BY ph.o)
                          FROM jsonb_array_elements(d.body -> 'photos') WITH ORDINALITY AS ph(v, o)
                          LEFT JOIN scm.pending_slip_uploads u
                            ON u.upload_session_id = split_part(split_part(ph.v ->> 'key', '/', 4), '.', 1)
                           AND u.r2_key = ph.v ->> 'key'), '[]'::jsonb))
                    ORDER BY d.place)
               FROM due d WHERE d.place <= p_limit), '[]'::jsonb))
    FROM public.companies c
   WHERE c.id = p_company_id AND c.code = '2990'
$fn$;

COMMENT ON FUNCTION scm.vp_deliveries_due(bigint, integer) IS
  'The next deliveries to send to the Venture Portal, never tried first, and the numbers of those it refused. NULL for a company that sends none.';

CREATE OR REPLACE FUNCTION scm.vp_delivery_summary(p_company_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = scm, public
AS $fn$
  WITH r AS MATERIALIZED (
    SELECT v.*, v.last_outcome = 'failed' AND v.last_digest = v.digest AS refused, COALESCE(st.sent_photos, 0) AS sent_photos
      FROM scm.vp_delivery_rows(p_company_id) v
      LEFT JOIN scm.venture_portal_delivery_state st ON st.delivery_order_id = v.delivery_order_id
  )
  SELECT jsonb_build_object(
           'sentDeliveries', count(*) FILTER (WHERE r.state = 'delivered' AND r.sent_digest = r.digest),
           'sentPhotos', COALESCE(sum(r.sent_photos) FILTER (WHERE r.state = 'delivered' AND r.sent_digest = r.digest), 0),
           'waitingDeliveries', count(*) FILTER (WHERE r.sent_digest IS DISTINCT FROM r.digest),
           'waitingPhotos', COALESCE(sum(r.photos) FILTER (WHERE r.sent_digest IS DISTINCT FROM r.digest), 0),
           'refusedDeliveries', count(*) FILTER (WHERE r.refused),
           'lastSentAt', max(r.sent_at),
           'notes', COALESCE((
             SELECT jsonb_agg(jsonb_build_object('deliveryId', n.delivery_order_id, 'doNo', n.do_number,
                      'outcome', n.last_outcome, 'note', n.last_error, 'at', n.last_attempt_at)
                      ORDER BY n.place)
               FROM (SELECT r.*, row_number() OVER (ORDER BY r.last_outcome = 'sent', r.last_outcome = 'retry', r.last_attempt_at DESC, r.do_number) AS place
                       FROM r WHERE r.last_error IS NOT NULL) n
              WHERE n.place <= 50 OR n.last_outcome = 'failed'), '[]'::jsonb))
    FROM r
$fn$;

COMMENT ON FUNCTION scm.vp_delivery_summary(bigint) IS
  'How many deliveries and photos the Venture Portal took, how many wait, and what went wrong (refused ones first, and all of them), for the Venture Portal Feed page.';

DO $grant$
DECLARE
  g  record;
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'scm.vp_delivery_rows(bigint)',
    'scm.vp_deliveries_due(bigint, integer)',
    'scm.vp_delivery_summary(bigint)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
    END IF;
    FOR g IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'hyperdrive%' LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', fn, g.rolname);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON scm.venture_portal_delivery_state TO service_role;
  END IF;
END
$grant$;

NOTIFY pgrst, 'reload schema';
