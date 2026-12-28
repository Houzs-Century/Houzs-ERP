import { DO_ARRIVED_STATES } from '../shared/do-shipped-states';
import type { DoExecOut } from '../routes/delivery-planning-fields';
import type { BoardDo, SoBoardMaps } from './delivery-board-maps';
import { myDayOf } from './own-fleet-load';

const ARRIVED = new Set<string>(DO_ARRIVED_STATES);

/** One Delivery Planning row of a sales order (owner 2026-12-22: one row per delivery order).
 *  split: null = the whole order on one row. rowKey: the first row keeps the order number, so its colour mark and place stay.
 *  ownDate: planned for this delivery order alone, null follows the sales order. arrived: set on a split row only. */
export type SoRowPart = {
  split: 'do' | 'balance' | null;
  rowKey: string;
  dos: BoardDo[];
  ownDate: string | null;
  arrived: boolean | null;
};

/** The rows of one order: one per live delivery order, plus Balance while goods are on none. */
export function soRowParts(docNo: string, status: string, m: SoBoardMaps): SoRowPart[] {
  const dos = m.doByDoc.get(docNo) ?? [];
  const drafted = m.draftedByDoc.get(docNo) ?? 0;
  const onDos = (m.deliveredByDoc.get(docNo) ?? 0) + drafted;
  const uncovered = (m.remainingByDoc.get(docNo) ?? 0) - drafted;
  const hasBalance = dos.length > 0 && status !== 'DELIVERED' && onDos > 0 && uncovered > 0;
  if (dos.length < 2 && !hasBalance) {
    return [{ split: null, rowKey: docNo, dos, ownDate: dos[0]?.ownDate ?? null, arrived: null }];
  }
  const parts: SoRowPart[] = dos.map((d, i) => ({
    split: 'do', rowKey: i === 0 ? docNo : `${docNo}#${d.id}`, dos: [d], ownDate: d.ownDate, arrived: ARRIVED.has(d.status),
  }));
  if (hasBalance) parts.push({ split: 'balance', rowKey: `${docNo}#BALANCE`, dos: [], ownDate: null, arrived: false });
  return parts;
}

/** Does a delivery order still go by its order's date? Not when it has its own, or it arrived before that date. */
export function doOnSoDate(d: { ownDate: string | null; status: string | null; deliveredAt: string | null; doDate: string | null }, soDate: string): boolean {
  if (d.ownDate) return false;
  const day = ARRIVED.has(String(d.status ?? '').toUpperCase()) ? myDayOf(d.deliveredAt) ?? d.doDate : null;
  return !day || day.slice(0, 10) >= soDate.slice(0, 10);
}

/** Is the order's date still the date of a delivery order, so its Balance has none yet (owner 2026-12-22, "先留空")? */
export function balanceUndated(part: SoRowPart, soDate: string | null, dos: readonly BoardDo[], execById: SoBoardMaps['doExecById']): boolean {
  if (part.split !== 'balance') return false;
  return !soDate || dos.some((d) => {
    const exec = execById.get(d.id);
    return doOnSoDate({ ownDate: d.ownDate, status: d.status, deliveredAt: exec?.delivered_at ?? null, doDate: exec?.do_date ?? null }, soDate);
  });
}

/** The execution facts, trip and DP number a row shows: its own delivery order's when split, else the order's latest. */
export function partFacts(docNo: string, part: SoRowPart, m: SoBoardMaps): { exec: DoExecOut | null; trip: ReturnType<SoBoardMaps['tripByDoc']['get']> | null; dpNo: string | null } {
  if (part.split === null) {
    return { exec: m.doExecByDoc.get(docNo) ?? null, trip: m.tripByDoc.get(docNo) ?? null, dpNo: m.dpNoByDoc.get(docNo) ?? null };
  }
  const id = part.dos[0]?.id;
  if (!id) return { exec: null, trip: null, dpNo: null };
  return { exec: m.doExecById.get(id) ?? null, trip: m.tripByDo.get(id) ?? null, dpNo: m.dpNoByDo.get(id) ?? null };
}

/** Delivered orders are counted from their header, not built: one count per live delivery order, on that one's date,
 *  so the badge equals the rows the Delivered tab opens to. `ownDates` holds only orders with several, or with an own date. */
export function countDeliveredPerDo<T extends { doc_no: string | null; amended_delivery_date?: string | null }>(rows: readonly T[], ownDates: ReadonlyMap<string, ReadonlyArray<string | null>>): T[] {
  return rows.flatMap((r) => {
    const own = ownDates.get(String(r.doc_no ?? ''));
    return own?.length ? own.map((d) => (d ? { ...r, amended_delivery_date: d } : r)) : [r];
  });
}
