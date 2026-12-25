-- 20261224T0110_scm_vp_resend_2990_orders.sql
--
-- Send the Venture Portal again the 2990 orders it answered `skipped` before it
-- kept them.
--
-- WHY. Until 2026-12-13 the portal took only the Fair team's 2990 orders and
-- answered every other one 200 `skipped`, keeping nothing. Since about 13:55 UTC
-- that day it keeps every 2990 order for its 2990 Sales screen, but the earlier
-- ones have not been saved here since, so nothing sends them again: on
-- 2026-12-24 its own delivery log named 324 of them (June to December 2026; 38 of
-- December's 112). The orders were delivered, so the reconcile
-- (vp_requeue_undelivered) rightly does not see them.
--
-- WHAT. One pending row per 2990 order whose LAST delivery was answered
-- `skipped` before 2026-12-13 14:00 UTC. op = 'RECONCILE', which the drain takes only
-- after every live row, so a bill saved meanwhile is never behind these. The
-- portal's answer stays `skipped` for commission; its report keeps the order.
-- No sales order is changed. The feed's switch and scope still decide.
--
-- REVERSAL: DELETE FROM scm.venture_portal_outbox WHERE op = 'RECONCILE' AND
--   status = 'pending' (the half-hourly reconcile re-creates its own). A
--   delivery already made is the same order state the portal is entitled to.
-- RE-RUN: no-op while they are pending, and after: their last delivery is then
--   later than the cut-off.

INSERT INTO scm.venture_portal_outbox (doc_no, op)
SELECT so.doc_no, 'RECONCILE'
  FROM scm.mfg_sales_orders so
  JOIN public.companies c ON c.id = so.company_id AND c.code = '2990'
 CROSS JOIN LATERAL (
   SELECT o.portal_outcome, o.sent_at
     FROM scm.venture_portal_outbox o
    WHERE o.doc_no = so.doc_no AND o.status = 'sent'
    ORDER BY o.sent_at DESC NULLS LAST
    LIMIT 1) last
 WHERE last.portal_outcome = 'skipped'
   AND last.sent_at < '2026-12-13 14:00:00+00'
ON CONFLICT (doc_no) WHERE status = 'pending' DO NOTHING;
