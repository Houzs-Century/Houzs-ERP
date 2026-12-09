-- Last Mile route decisions (weekly plan, TMS row "Record of each route decision"): each
-- time a dispatcher approves or turns down a suggested stop order, one row keeps who
-- decided, when, the order before and after, and the estimated km and late stops of both.
-- Written by POST /trips/:id/route-decision, read by GET /trips/route-decisions?date=.
--
-- REVERSAL:
--   DROP TABLE IF EXISTS scm.route_decisions;

CREATE TABLE IF NOT EXISTS scm.route_decisions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      BIGINT NOT NULL REFERENCES public.companies(id),
  trip_id         UUID NOT NULL REFERENCES scm.trips(id) ON DELETE CASCADE,
  lorry_id        UUID NULL REFERENCES scm.lorries(id) ON DELETE SET NULL,
  route_date      DATE NOT NULL,
  decision        TEXT NOT NULL CHECK (decision IN ('APPROVED', 'DECLINED')),
  before_order    JSONB NOT NULL,
  after_order     JSONB NOT NULL,
  km_before       NUMERIC(8,1) NOT NULL,
  km_after        NUMERIC(8,1) NOT NULL,
  late_before     INTEGER NOT NULL,
  late_after      INTEGER NOT NULL,
  decided_by_id   TEXT NULL,
  decided_by_name TEXT NULL,
  decided_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_route_decisions_date
  ON scm.route_decisions (company_id, route_date);

ALTER TABLE scm.route_decisions ENABLE ROW LEVEL SECURITY;

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT ON scm.route_decisions TO service_role;
  END IF;
END
$grant$;

NOTIFY pgrst, 'reload schema';
