-- 20261218T1600_grant_order_costs_fill.sql
-- Owner 2026-12-18: Order costs moves to Procurement and purchasing fills it;
-- 「销售员这一个你先做吧，但是我可能到时候再确定要不要」 so the salespeople get it too,
-- for now. `scm.order_costs.fill` (services/permissions.ts) goes to the Purchaser
-- and Sales Person roles; the owner unticks a role in Team > Roles when he decides.
-- Finance keeps it through scm.payment_voucher.post; Owner / Super Admin carry "*".
-- Granted by role name, as 20261012T1210 does. RE-CHECK THE NUMBER AT MERGE.
--
-- Idempotent: the key unions into a set that dedupes. permissions is a TEXT
-- column holding a JSON array (services/auth.ts parsePermissions).
--
-- REVERSAL:
--   UPDATE public.roles SET permissions = (SELECT COALESCE(jsonb_agg(DISTINCT k), '[]'::jsonb)::text FROM jsonb_array_elements_text(permissions::jsonb) AS t(k) WHERE k <> 'scm.order_costs.fill')
--   WHERE permissions IS NOT NULL AND permissions::jsonb ? 'scm.order_costs.fill';

UPDATE public.roles SET permissions = (
  SELECT jsonb_agg(DISTINCT k)::text FROM (
    SELECT jsonb_array_elements_text(permissions::jsonb) AS k
    UNION
    SELECT unnest(ARRAY['scm.order_costs.fill'])
  ) AS u(k)
)
WHERE name IN ('Purchaser', 'Sales Person')
  AND permissions IS NOT NULL;
