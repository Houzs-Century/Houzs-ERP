-- 20261208T1300_assr_case_legs.sql
-- REVERSAL:
--   ALTER TABLE scm.trip_stops DROP COLUMN IF EXISTS assr_leg_id;
--   DROP TABLE IF EXISTS public.assr_case_legs;
--   Dropping loses only the EXTRA (2nd, 3rd ...) inspection / pickup / delivery
--   trips of a service case; the FIRST of each still lives in its assr_cases
--   columns, so every case keeps its current board + sheet behaviour. GRANTS: none.
--
-- WHY (owner 2026-12-08 "可能会有重复的 pickup / inspection / delivery ... 还需要
-- 分别第几次"). A service case can need the SAME customer-facing fleet leg more
-- than once — inspect again, collect again, deliver again — but each leg's dates
-- lived as SINGLE columns on assr_cases (inspection_visit_at / customer_pickup_at /
-- do_date + their sched_* / actual_* / *_cancelled_at siblings), so the Delivery
-- Planning board showed ONE row per leg type and a repeat overwrote the first.
--
-- HOW THIS TABLE IS USED. The FIRST trip of each leg (seq 1) stays in the
-- assr_cases columns untouched, so the board, the HC Delivery sheet, the WhatsApp
-- arrangement messages, the case form, crew and POD all keep working exactly as
-- today for the common single-trip case. Every EXTRA trip (seq 2..N, added freely
-- from the board / case) is a row here and becomes its own numbered board row
-- ("Inspection #2", "Pickup #2", "Service #2"). This table is the source of truth
-- for the extra trips' dates; seq is per (case, leg_type). No backfill: existing
-- cases have no extra trips, so they start with zero rows here.
--
-- Houzs conventions: additive, IF NOT EXISTS, re-runnable; the pg-migrate runner
-- owns ONE transaction, so NO inner BEGIN/COMMIT and one-line DO blocks. assr_cases
-- lives in PUBLIC (not scm); its id + user columns are BIGINT, so this table
-- matches. trip_stops lives in scm. Timestamp is the next free one over main at
-- write time; RE-PICK IT AT MERGE if a later migration lands first.
SET search_path = public;

CREATE TABLE IF NOT EXISTS public.assr_case_legs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  assr_id         bigint      NOT NULL,
  leg_type        text        NOT NULL,   -- 'customer_pickup' | 'inspection' | 'delivery'
  seq             integer     NOT NULL,   -- 2..N; seq 1 is the assr_cases columns, never a row here
  requested_date  text,                   -- YYYY-MM-DD, Service's requested date for this extra trip
  sched_date      text,                   -- YYYY-MM-DD, Logistics-confirmed date (board "Set job date")
  actual_date     text,                   -- YYYY-MM-DD, stamped Delivered (board mark or crew POD)
  cancelled_at    text,                   -- YYYY-MM-DD, this trip called off -> drops off the board
  time_range      text,                   -- board Time Slot for this trip
  remark          text,                   -- board Remarks for this trip
  amend_reason    text,                   -- why this trip's date moved
  message_status  text,                   -- hand-set Delivery Message Status for this trip
  created_by      bigint,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  archived_at     timestamptz
);

-- Extra trips die with the case (mirrors assr_supplier_returns). Guarded so a re-run is a no-op.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='assr_case_legs_assr_id_fkey') THEN ALTER TABLE public.assr_case_legs ADD CONSTRAINT assr_case_legs_assr_id_fkey FOREIGN KEY (assr_id) REFERENCES public.assr_cases(id) ON DELETE CASCADE; END IF; END $$;

-- One row per (case, leg, seq); the next-seq mint and the board both key on this.
CREATE UNIQUE INDEX IF NOT EXISTS uq_assr_case_legs_case_leg_seq ON public.assr_case_legs (assr_id, leg_type, seq);

COMMENT ON TABLE public.assr_case_legs IS
  'Extra (2nd, 3rd ...) customer-facing fleet trips of a service case: one row per trip (leg_type in customer_pickup|inspection|delivery, seq 2..N). Trip 1 of each leg stays in the assr_cases columns. Each row is its own numbered Delivery Planning board row; scm.trip_stops.assr_leg_id links a stop to the extra trip it serves. See docs/modules/service-case.md.';

-- A trip_stop may serve an EXTRA service-case leg (assr_case_legs.id); NULL = the
-- case's first leg (the assr_cases columns, as before). Soft link, no cross-schema
-- FK (same pattern as scm.trip_stops.assr_case_id). Only extra ASSR stops set it.
ALTER TABLE scm.trip_stops ADD COLUMN IF NOT EXISTS assr_leg_id bigint;
CREATE INDEX IF NOT EXISTS idx_trip_stops_assr_leg ON scm.trip_stops (assr_leg_id) WHERE assr_leg_id IS NOT NULL;
