-- 20261204T1200_scm_so_amendment_pair_approved.sql
-- REVERSAL:
--   ALTER TABLE scm.so_amendments DROP COLUMN IF EXISTS pair_approved_at;
--   ALTER TABLE scm.so_amendments DROP COLUMN IF EXISTS pair_approved_by;
--   Both columns are new and nullable. Dropping them loses only which desk
--   already approved one half of a both-dates pair and when; the
--   AMENDMENT_PAIR_APPROVED history row on the Sales Order keeps the same facts.
--   Roll the code back first: the approve route, the queue and the badge read
--   these columns. GRANTS: none touched, ALTER TABLE keeps the ACL.
--
-- WHAT THIS IS FOR (owner 2026-12-04, HC-SO-012127 A10 / A11). A request that
-- sets both the Processing Date and the Delivery Date splits into a Purchaser
-- half and a Logistic half. When either half alone would leave the order with
-- one date (or Processing after Delivery), both desks must approve, in any
-- order. The first approval is recorded here and nothing is applied; the row
-- stays REQUESTED (so the one-open-per-lane index keeps holding). The second
-- approval applies both halves together. Same shape as purchaser_ok_by/at.
--
--   so_amendments.pair_approved_by   scm.staff uuid of the desk that approved first
--   so_amendments.pair_approved_at   when
SET search_path = scm, public;

ALTER TABLE scm.so_amendments ADD COLUMN IF NOT EXISTS pair_approved_by uuid;
ALTER TABLE scm.so_amendments ADD COLUMN IF NOT EXISTS pair_approved_at timestamptz;
