// ----------------------------------------------------------------------------
// The Commission tab's figures around a report: the revenue split beside each person's payout,
// the period's totals, and what closing it sends. Shared with the AI Connector (owner
// 2026-12-25), whose close must store exactly what the screen's does.
//
// PURE. No network, no React.
// ----------------------------------------------------------------------------

import type { CarriedChange } from '../hr-commission-carry';
import type { CommissionReport, CommissionReportRow } from './commission-report';
import { splitForRow, type RevenueSplit, type SalespersonRevenue } from './commission-revenue';
import { snapshotRows, storedSplit, type SnapshotRow } from './commission-snapshot';

/** What happened to an order of a closed period after its close. */
export const KIND_LABEL: Record<CarriedChange['kind'], string> = {
  added: 'Added',
  removed: 'Taken back',
  changed: 'Changed',
};

/** What a row's Products would be without the changes carried from a lock:
 *  the figure this period's own orders reconcile with. */
export const ownProductsCenti = (r: CommissionReportRow): number =>
  r.carried ? r.personalGoodsCenti - (r.carried.goodsCenti - r.carried.excludedCenti) : r.personalGoodsCenti;

/** A person's product sales taken off for delivery fees not collected. */
export const deliveryFeeCenti = (r: CommissionReportRow): number =>
  r.orders.reduce((s, o) => s + (o.deliveryFee?.centi ?? 0), 0);

const NO_SALES: SalespersonRevenue = { totalCenti: 0, goodsCenti: 0, goodsKnown: true, orders: 0 };

/** One split per person. `byStaff` is the fold of the period's orders, absent
 *  while it loads or when it failed — splitForRow then reports what it can. A
 *  closed period shows the split stored with its close: its orders may have
 *  changed since, and today's fold would not match its frozen Products. */
export const splitsOf = (
  report: CommissionReport, closed: boolean, byStaff: ReadonlyMap<string, SalespersonRevenue> | undefined,
): Map<string, RevenueSplit> => {
  const m = new Map<string, RevenueSplit>();
  for (const s of report.showrooms) {
    for (const r of s.rows) {
      const products = ownProductsCenti(r);
      /* Absent from a read fold and paid on nothing: they sold nothing, so
         RM 0, not unknown. As unknown, one listed person with no orders
         blanked the Total revenue card for everyone. */
      const fold = byStaff?.get(r.staffId) ?? (byStaff && products === 0 ? NO_SALES : undefined);
      m.set(r.staffId, closed ? storedSplit(r, products) : splitForRow(products, fold));
    }
  }
  return m;
};

export interface CommissionTotals {
  /* revenue — what was sold, by this period's own orders */
  productsCenti: number;
  /** v5 — product sales the percentage is ALSO paid on this period because an
   *  order of a closed period changed after its close. Not sold this period, so
   *  kept out of the revenue card's parts, which add up to Total revenue. */
  carriedCenti: number;
  serviceCenti: number;
  kpiRevenueCenti: number;
  totalRevenueCenti: number;
  /* False as soon as ONE person's figure is missing: a column that is the sum of
     some-but-not-all rows is worse than no column. Split in two because the two
     halves fail INDEPENDENTLY — a caller who may not see the per-category
     columns still gets every order's total, so Total revenue survives while
     Service and KPI item do not. */
  splitComplete: boolean;
  totalComplete: boolean;
  /* payout — what is paid */
  commissionCenti: number;
  overrideCenti: number;
  kpiEarnedCenti: number;
  payoutCenti: number;
  people: number;
  mismatches: number;
}

export const sumReport = (
  report: CommissionReport,
  splits: ReadonlyMap<string, RevenueSplit>,
): CommissionTotals => {
  const t: CommissionTotals = {
    productsCenti: 0, carriedCenti: 0, serviceCenti: 0, kpiRevenueCenti: 0, totalRevenueCenti: 0,
    splitComplete: true, totalComplete: true,
    commissionCenti: 0, overrideCenti: 0, kpiEarnedCenti: 0, payoutCenti: 0, people: 0, mismatches: 0,
  };
  for (const s of report.showrooms) {
    for (const r of s.rows) {
      t.productsCenti += ownProductsCenti(r);
      t.carriedCenti += r.personalGoodsCenti - ownProductsCenti(r);
      t.commissionCenti += r.personalCommissionCenti;
      t.overrideCenti += r.overrideCommissionCenti;
      t.kpiEarnedCenti += r.itemKpiCenti;
      t.payoutCenti += r.totalCenti;
      t.people += 1;

      const sp = splits.get(r.staffId);
      if (sp && sp.serviceCenti !== null && sp.kpiCenti !== null) {
        t.serviceCenti += sp.serviceCenti;
        t.kpiRevenueCenti += sp.kpiCenti;
      } else {
        t.splitComplete = false;
      }
      if (sp && sp.totalCenti !== null) t.totalRevenueCenti += sp.totalCenti;
      else t.totalComplete = false;
      if (sp?.mismatch) t.mismatches += 1;
    }
  }
  return t;
};

export interface CloseBody {
  from: string;
  to: string;
  totalCenti: number;
  rows: SnapshotRow[];
  orders: CommissionReport['baselines'];
}

/** What closing a period sends. The rows go WITH the close: commission is
 *  computed on this side, so what is frozen is a record of what the approver was
 *  looking at. Sending a bare range would leave the server to recompute from
 *  inputs it cannot read. `orders` is what each order put into this payout: the
 *  next period pays any later change against it. */
export const closeBody = (live: CommissionReport, splits: ReadonlyMap<string, RevenueSplit>): CloseBody => ({
  from: live.from,
  to: live.to,
  totalCenti: live.totalCenti,
  rows: snapshotRows(live, splits),
  orders: live.baselines,
});
