-- 20270102T1330_connect_payment_entered.sql
-- REVERSAL: deploy the previous Worker first (Finance > To do reads and writes the columns), then
--     ALTER TABLE scm.connect_payment_pushes DROP COLUMN IF EXISTS entered_at, DROP COLUMN IF EXISTS entered_by;
--     UPDATE public.roles SET permissions = (SELECT COALESCE(jsonb_agg(DISTINCT k), '[]'::jsonb)::text FROM jsonb_array_elements_text(permissions::jsonb) AS t(k) WHERE k <> 'scm.connect_payment.close')
--      WHERE permissions IS NOT NULL AND permissions::jsonb ? 'scm.connect_payment.close';
--     NOTIFY pgrst, 'reload schema';
--   Lost with it: who marked which customer payment as already entered (audit_events keeps it).
--
-- WHAT THIS CHANGES: two nullable columns with no default (no table rewrite), and one new right for
--   the Finance and Finance Executive roles. No payment, order or ledger row is touched.
--   entered_at / entered_by: a person in Finance said this payment is already on the order.
--   closed_at stays what it was: dealt with in System Health, which does not mean entered.
--
-- RE-RUN: no-op for the columns; the right unions into a set that dedupes.

SET LOCAL lock_timeout = '5s';

ALTER TABLE scm.connect_payment_pushes
  ADD COLUMN IF NOT EXISTS entered_at timestamptz,
  ADD COLUMN IF NOT EXISTS entered_by bigint;

UPDATE public.roles SET permissions = (
  SELECT jsonb_agg(DISTINCT k)::text FROM (
    SELECT jsonb_array_elements_text(permissions::jsonb) AS k
    UNION
    SELECT unnest(ARRAY['scm.connect_payment.close'])
  ) AS u(k)
)
WHERE name IN ('Finance', 'Finance Executive')
  AND permissions IS NOT NULL;

NOTIFY pgrst, 'reload schema';
