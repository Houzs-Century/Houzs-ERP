// ----------------------------------------------------------------------------
// One salesperson's orders, listed under their line on the Commission report.
//
// Owner 2026-12-10: 「现在只能看到KPI，看不到goods是由哪里一些组成」 — the KPI
// list showed which orders earned the fixed amounts, but not which orders made
// up the Products the percentage is paid on. Each row is one order: what it put
// into Products, Service, KPI item and Total, its share of the revenue
// commission, and the KPI amounts it earned.
//
// The rows add up to the person's line. The commission is the person's figure
// shared out by Products, the leftover cents placed by largest remainder, so
// the column sums to it to the cent instead of drifting by rounding.
// ----------------------------------------------------------------------------

import type { CarriedChange } from '../hr-commission-carry';
import type { CommissionKpiDetail } from './commission-kpi-units';
import type { DeliveryFeeTaken } from './commission-revenue';

export interface CommissionOrderRow {
  docNo: string;
  soDate: string | null;
  /** Goods less the KPI-item exclusion: what the percentage is paid on. */
  productsCenti: number;
  /** Delivery and service lines. Null when this reader cannot see the split. */
  serviceCenti: number | null;
  /** The goods a KPI item took out of Products. */
  kpiItemCenti: number;
  /** The order's total revenue. Null when unknown (a change carried from a
   *  closed period records goods only). */
  totalCenti: number | null;
  /** The KPI items it counted under: 1 for each rule that paid. */
  kpiUnits: number;
  kpiEarnedCenti: number;
  /** This order's share of the person's revenue commission. */
  commissionCenti: number;
  /** Set on a change to an order of a closed period, paid in this one. */
  carried: CarriedChange['kind'] | null;
  /** The delivery fee not collected that Products is already less of. Absent on
   *  an order without one, and on a period closed before 0235. */
  deliveryFee?: DeliveryFeeTaken | null;
  /** Why an order of another period is listed: only its KPI is credited here
   *  (0239). Absent on every other row. */
  kpiCredit?: string;
}

export interface OrderRowInput {
  docNo: string;
  soDate: string | null;
  goodsCenti: number;
  excludedCenti: number;
  /** The order's total revenue, null when unknown. */
  totalCenti: number | null;
  /** False when the goods columns were hidden from this reader. */
  goodsKnown: boolean;
  carried: CarriedChange['kind'] | null;
  deliveryFee?: DeliveryFeeTaken | null;
  kpiCredit?: string;
}

/**
 * `totalCenti` shared out in proportion to `weights`, in whole cents that sum
 * to it exactly (largest remainder). All zeros when there is nothing to share
 * or no positive weight to share it by.
 */
export const shareByWeight = (totalCenti: number, weights: number[]): number[] => {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (totalCenti === 0 || sum <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (totalCenti * w) / sum);
  const out = exact.map((x) => Math.floor(x));
  let left = totalCenti - out.reduce((s, x) => s + x, 0);
  const byRemainder = exact
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of byRemainder) {
    if (left <= 0) break;
    out[i] = (out[i] ?? 0) + 1;
    left -= 1;
  }
  return out;
};

/**
 * The rows under one person: their own orders newest first, then the changes
 * carried from a closed period. `commissionCenti` is the person's revenue
 * commission; `kpiDetail` is what their KPI rules paid, per order.
 */
export const buildOrderRows = (
  inputs: OrderRowInput[],
  kpiDetail: CommissionKpiDetail[],
  commissionCenti: number,
): CommissionOrderRow[] => {
  const units = new Map<string, number>();
  const earned = new Map<string, number>();
  for (const d of kpiDetail) {
    for (const o of d.orders) {
      units.set(o.docNo, (units.get(o.docNo) ?? 0) + o.qty);
      earned.set(o.docNo, (earned.get(o.docNo) ?? 0) + o.lineCenti);
    }
  }
  const sorted = [...inputs].sort((a, b) =>
    Number(a.carried !== null) - Number(b.carried !== null)
    || (b.soDate ?? '').localeCompare(a.soDate ?? '')
    || b.docNo.localeCompare(a.docNo));
  const products = sorted.map((o) => o.goodsCenti - o.excludedCenti);
  const shares = shareByWeight(commissionCenti, products);
  return sorted.map((o, i) => ({
    docNo: o.docNo,
    soDate: o.soDate,
    productsCenti: products[i] ?? 0,
    serviceCenti: o.goodsKnown && o.totalCenti !== null ? o.totalCenti - o.goodsCenti : null,
    kpiItemCenti: o.excludedCenti,
    totalCenti: o.totalCenti,
    kpiUnits: units.get(o.docNo) ?? 0,
    kpiEarnedCenti: earned.get(o.docNo) ?? 0,
    commissionCenti: shares[i] ?? 0,
    carried: o.carried,
    ...(o.deliveryFee ? { deliveryFee: o.deliveryFee } : {}),
    ...(o.kpiCredit ? { kpiCredit: o.kpiCredit } : {}),
  }));
};
