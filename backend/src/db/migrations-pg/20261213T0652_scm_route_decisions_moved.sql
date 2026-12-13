-- Last Mile "Re-plan at-risk stop": moving an order off a late run onto another lorry (own or 3PL)
-- is kept in scm.route_decisions as decision MOVED, with the lorry it went to. Written by
-- POST /trips/:id/route-decision (body with movedSoDocNo), read by GET /trips/route-decisions.
--
-- REVERSAL:
--   DELETE FROM scm.route_decisions WHERE decision = 'MOVED';
--   ALTER TABLE scm.route_decisions DROP CONSTRAINT IF EXISTS route_decisions_decision_check;
--   ALTER TABLE scm.route_decisions ADD CONSTRAINT route_decisions_decision_check CHECK (decision IN ('APPROVED', 'DECLINED'));
--   ALTER TABLE scm.route_decisions DROP COLUMN IF EXISTS to_lorry_id;

ALTER TABLE scm.route_decisions
  ADD COLUMN IF NOT EXISTS to_lorry_id UUID NULL REFERENCES scm.lorries(id) ON DELETE SET NULL;

-- The 20261209T1400 CHECK was declared inline, so its name is Postgres's choice: drop every CHECK on decision.
DO $drop$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT conname FROM pg_constraint
    WHERE conrelid = 'scm.route_decisions'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%decision%'
  LOOP
    EXECUTE format('ALTER TABLE scm.route_decisions DROP CONSTRAINT %I', r.conname);
  END LOOP;
END
$drop$;

ALTER TABLE scm.route_decisions
  ADD CONSTRAINT route_decisions_decision_check CHECK (decision IN ('APPROVED', 'DECLINED', 'MOVED'));

NOTIFY pgrst, 'reload schema';
