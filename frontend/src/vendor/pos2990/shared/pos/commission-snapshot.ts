// ----------------------------------------------------------------------------
// A closed payout period, shown as it was approved.
//
// A close stores the report rows the approver was looking at
// (apps/api/src/routes/commission.ts, rows_json). Shown again, they are NOT
// recalculated: a rate edit cannot rewrite an approved payout, and since v5
// (owner 2026-12-09) a change to one of its orders after the close is paid in
// the next open period instead — showing it here as well would look like paying
// it twice.
//
// PURE. No network, no React.
// ----------------------------------------------------------------------------

import type {
  CommissionReport, CommissionReportRow, CommissionReportShowroom,
} from './commission-report';
import type { RevenueSplit } from './commission-revenue';

/** A row's revenue split as it was shown at the close. */
export type StoredSplit = Omit<RevenueSplit, 'productsCenti'>;

/** A closed period's stored row: the report row and its showroom's figures. */
export interface SnapshotRow extends CommissionReportRow {
  showroomId: string;
  showroomName: string;
  /** v5 — the group total, target and result as they stood at the close. A row
   *  closed before v5 has none of the three. */
  showroomGoodsCenti?: number;
  targetCenti?: number;
  showroomKpiHit?: boolean;
  /** The Service / KPI item / Total split as shown at the close. Its orders may
   *  change after the close, so a split folded from today's orders would not
   *  match the frozen Products. Absent on a row closed before it was stored. */
  split?: StoredSplit;
}

/** What a close stores as its rows: each row with its showroom's figures and
 *  the revenue split on screen, so the period can be shown again exactly as it
 *  was approved. */
export const snapshotRows = (report: CommissionReport, splits: ReadonlyMap<string, RevenueSplit>): SnapshotRow[] =>
  report.showrooms.flatMap((sr) => sr.rows.map((r) => {
    const s = splits.get(r.staffId);
    return {
      ...r,
      showroomId: sr.showroomId,
      showroomName: sr.showroomName,
      showroomGoodsCenti: sr.showroomGoodsCenti,
      targetCenti: sr.targetCenti,
      showroomKpiHit: sr.showroomKpiHit,
      ...(s ? { split: { serviceCenti: s.serviceCenti, kpiCenti: s.kpiCenti, totalCenti: s.totalCenti, mismatch: s.mismatch } } : {}),
    };
  }));

/** A closed row's revenue split: the one stored with the close, never one
 *  folded from today's orders. Unknown for a row closed before it was stored. */
export const storedSplit = (row: CommissionReportRow, productsCenti: number): RevenueSplit => {
  const s = (row as SnapshotRow).split;
  return s
    ? { productsCenti, serviceCenti: s.serviceCenti, kpiCenti: s.kpiCenti, totalCenti: s.totalCenti, mismatch: s.mismatch }
    : { productsCenti, serviceCenti: null, kpiCenti: null, totalCenti: null, mismatch: false };
};

/** A closed period as it was approved: its stored rows, regrouped by showroom.
 *  Nothing is recalculated, so neither a rate edit nor a later order change
 *  moves it — the change is paid in the next period instead. */
export const snapshotReport = (
  period: { from: string; to: string; totalCenti: number; rows: unknown[] },
  config: CommissionReport['config'],
): CommissionReport => {
  const byRoom = new Map<string, SnapshotRow[]>();
  for (const raw of period.rows) {
    const r = raw as SnapshotRow;
    const arr = byRoom.get(r.showroomId) ?? [];
    arr.push({
      ...r,
      kpiDetail: r.kpiDetail ?? [],
      countsTowardGroup: r.countsTowardGroup ?? true,
      carried: r.carried ?? null,
      // A close stores each row's orders from 2026-12-10; an older one has none.
      orders: r.orders ?? [],
    });
    byRoom.set(r.showroomId, arr);
  }
  const showrooms: CommissionReportShowroom[] = [...byRoom.entries()].map(([sid, rows]) => {
    const first = rows[0];
    const goods = first?.showroomGoodsCenti ?? rows.reduce((s, r) => s + r.personalGoodsCenti, 0);
    const target = first?.targetCenti ?? config.showroomKpiThresholdCenti;
    return {
      showroomId: sid,
      showroomName: first?.showroomName || sid,
      showroomGoodsCenti: goods,
      targetCenti: target,
      showroomKpiHit: first?.showroomKpiHit ?? goods >= target,
      rows,
    };
  });
  const changes = showrooms.flatMap((sr) => sr.rows.flatMap((r) => r.carried?.changes ?? []));
  return {
    from: period.from,
    to: period.to,
    config,
    showrooms,
    warnings: [],
    totalCenti: period.totalCenti,
    carry: changes.length > 0 ? { landsOn: period.from, changes } : null,
    baselines: [],
  };
};
