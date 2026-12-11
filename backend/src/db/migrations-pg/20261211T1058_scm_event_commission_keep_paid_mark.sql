-- 20261211T1058_scm_event_commission_keep_paid_mark.sql
-- REVERSAL:
--   Revert the code first (routes/acc-event-commission.ts writes kind
--   'keep_paid'; lib/event-commission.ts reads it). Then:
--   DELETE FROM scm.event_commission_marks WHERE kind = 'keep_paid';
--   DROP INDEX IF EXISTS scm.event_commission_marks_keep_paid_uq;
--   ALTER TABLE scm.event_commission_marks DROP CONSTRAINT event_commission_marks_kind;
--   ALTER TABLE scm.event_commission_marks DROP CONSTRAINT event_commission_marks_month;
--   ALTER TABLE scm.event_commission_marks ADD CONSTRAINT event_commission_marks_kind
--     CHECK (kind IN ('exclude', 'defer', 'exclude_change'));
--   ALTER TABLE scm.event_commission_marks ADD CONSTRAINT event_commission_marks_month
--     CHECK ((kind = 'exclude') = (month IS NULL));
--   Deleting those marks pays the closed months' adjustments they left out in the
--   first open month.
--
-- WHAT THIS CHANGES, and why it is safe to run against production: the two CHECK
-- constraints on scm.event_commission_marks that name `kind` are replaced by
-- wider ones — every row there today (exclude with no month, defer and
-- exclude_change with one) satisfies both — and one partial unique index is
-- added over rows that do not exist yet. No row is read or written.
-- Verified against: staging (Staging Migrations dispatched on the branch, cited
-- in the PR), and the app's mark / refuse / read / close / undo through the
-- handlers in backend/tests/eventCommissionClose.test.ts.
--
-- WHY (owner 2026-12-11, Event Commission, on Closed months — adjustments:
-- 「这些是会算在这个月commission？」 then 「我要可以不算」, then 「做」): a fourth mark
-- on an order,
--   keep_paid  「不算」 a closed month's change after it closed is not paid, and a
--              minus one is not taken back: the order keeps what the closed
--              months paid it, and from then on its later lines count nothing
--              either. One per order, no month; a reason is required.
-- Undo deletes the mark, as for the other three (20261112T1300).

SET search_path = public, scm;

-- The allowed kinds, and which kinds carry a month. Dropped by what they check,
-- as 20261112T1810 does.
DO $$ DECLARE c record; BEGIN FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'scm.event_commission_marks'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%kind%' LOOP EXECUTE format('ALTER TABLE scm.event_commission_marks DROP CONSTRAINT %I', c.conname); END LOOP; END $$;
ALTER TABLE scm.event_commission_marks ADD CONSTRAINT event_commission_marks_kind
  CHECK (kind IN ('exclude', 'defer', 'exclude_change', 'keep_paid'));
ALTER TABLE scm.event_commission_marks ADD CONSTRAINT event_commission_marks_month
  CHECK ((kind IN ('exclude', 'keep_paid')) = (month IS NULL));

-- One "kept at what it was paid" per order.
CREATE UNIQUE INDEX IF NOT EXISTS event_commission_marks_keep_paid_uq
  ON scm.event_commission_marks (company_id, so_doc_no) WHERE kind = 'keep_paid';

NOTIFY pgrst, 'reload schema';
