// ----------------------------------------------------------------------------
// The commission scheme as 2990's API sends it (apps/api/src/routes/commission.ts). Types
// only: the POS's client (its lib/commission-api.ts), the arithmetic beside this file and the
// AI Connector (owner 2026-12-25) read the same answers. Money is integer centi, rates are bps.
// ----------------------------------------------------------------------------

import type { HrFlagType, HrTier, KpiQtyTier } from '../hr-commission';
import type { OrderBaseline } from '../hr-commission-carry';

export type HrOverrideMode = 'showroom' | 'chain';

export interface CommissionConfigWire {
  baseBps: number;
  personalKpiThresholdCenti: number;
  personalKpiBonusBps: number;
  showroomKpiThresholdCenti: number;
  showroomKpiBonusBps: number;
  overrideBaseBps: number;
  overrideKpiBonusBps: number;
  overrideMode: HrOverrideMode;
  updatedAt?: string;
}

export interface CommissionProfile {
  id: string;
  staffId: string;
  staffName: string;
  staffCode: string;
  tier: HrTier;
  showroomId: string;
  showroomName: string;
  active: boolean;
  /** 0228 — false = this person's sales stay out of their showroom's group total. */
  countsTowardGroup: boolean;
}

/** 0228 — a showroom's own group target. No row = the scheme target. */
export interface ShowroomTargetWire {
  showroomId: string;
  showroomName: string;
  thresholdCenti: number;
  updatedByName: string | null;
  updatedAt: string | null;
}

/** 0235 — a delivery fee not collected on an old order, taken off its product sales. */
export interface DeliveryFeeDeduction {
  docNo: string;
  amountCenti: number;
  reason: string;
}

/** 0239 — an item KPI credited to one named order its rule does not reach, paid
 *  in the period that contains `creditedOn`. */
export interface KpiOrderCredit {
  docNo: string;
  kpiItemId: string;
  staffId: string;
  /** YYYY-MM-DD */
  creditedOn: string;
  reason: string;
}

/** What the next open period compares orders with (GET /payout/locked). */
export interface LockedState {
  /** First day of the period that pays the changes; null while nothing is locked. */
  landsOn: string | null;
  locks: { from: string; to: string }[];
  /** The dates whose orders are re-read; null when no lock recorded orders. */
  readFrom: string | null;
  readTo: string | null;
  baselines: OrderBaseline[];
}

export interface CommissionKpiItem {
  id: string;
  flagType: HrFlagType;
  ref: string;
  /** 0227 — everything the rule pays on when more than `ref` (a fabric series
   *  over several library ids). [] = just `ref`. */
  refs: string[];
  label: string;
  /** Base amount per order — all a rule without tiers ever pays. */
  bonusCenti: number;
  /** 0227 — quantity steps above the base, ascending (owner 2026-11-15). [] = flat. */
  qtyTiers: KpiQtyTier[];
  /** THE OPTION (Loo 2026-08-31). False = earn the fixed amount INSTEAD of the
   *  percentage on the flagged portion. True = earn both, and the amount also
   *  still counts toward the RM 100k / RM 400k gates. */
  countsAsRevenue: boolean;
  /** YYYY-MM-DD; the rule pays only on SOs dated on or after it. Null = always. */
  effectiveFrom: string | null;
  active: boolean;
}

export interface CommissionOverrideLevel {
  id: string;
  level: number;
  rateBps: number;
  label: string;
  active: boolean;
}

export interface PayoutPeriod {
  id: string;
  from: string;
  to: string;
  revision: number;
  status: string;
  engineVersion: string;
  totalCenti: number;
  rowCount: number;
  rows: unknown[];
  closedByName: string | null;
  closedAt: string | null;
  reopenedByName: string | null;
  reopenedAt: string | null;
  reopenReason: string | null;
}
