-- 20261228T1030_courier_manage_logistic_admin.sql
--
-- WHY. The TMS lets a person use the courier functions only when their position
-- holds scm.do.courier_view or scm.do.courier_manage (Houzs-TMS decision D10).
-- Owner 2026-12-28: Logistic Admin starts first. Courier manage includes
-- everything in Courier view, so one tick is enough. Other positions are ticked
-- in Team > Roles & Permissions > Actions.
-- RE-CHECK THE NUMBER AT MERGE.
--
-- REVERSAL:
--   DELETE FROM public.position_capabilities
--    WHERE capability = 'scm.do.courier_manage'
--      AND position_id IN (SELECT id FROM public.positions WHERE slug = 'logistic');

INSERT INTO public.position_capabilities (position_id, capability)
SELECT p.id, 'scm.do.courier_manage'
FROM public.positions p
WHERE p.slug = 'logistic'
ON CONFLICT (position_id, capability) DO NOTHING;
