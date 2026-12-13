-- 20261207T1800_assr_clear_stale_closed_stamps.sql
-- Data repair. A Service Case moved to Completed / Voided and then back onto a
-- working stage kept its closed_at (and completion_date): transitionStage stamped
-- them on the way in and never cleared them on the way out. Every reader that
-- trusts the stamp then treated the live case as closed: Delivery Planning put its
-- leg straight into Delivered (ASSR/2611-057, owner 2026-12-07), the HC Delivery
-- sheet feed skipped it, and the board refused to schedule it. The code path is
-- fixed in the same change; this clears the rows already wrong.
--
-- At the time (read 2026-12-07) 3 of 117 non-terminal cases matched:
--   id 1683 ASSR/2611-057 pending_delivery_service closed_at 2026-11-18T04:15:14.719Z completion_date NULL
--   id 1596 ASSR/2610-033 pending_supplier_pickup  closed_at 2026-10-19T03:33:33.501Z completion_date NULL
--   id 1580 ASSR/2610-017 pending_delivery_service closed_at 2026-11-24T08:54:41.105Z completion_date 2026-11-24
--
-- No seed here.
--
-- REVERSAL: put the values listed above back by id, e.g.
--   UPDATE public.assr_cases SET closed_at = '2026-11-18T04:15:14.719Z' WHERE id = 1683;
-- (restoring them re-creates the bug; there is no reason to).

UPDATE public.assr_cases
   SET closed_at = NULL,
       completion_date = NULL
 WHERE closed_at IS NOT NULL
   AND stage IS NOT NULL
   AND stage NOT IN ('completed', 'voided');
