import { DO_ARRIVED_STATES } from '../shared/do-shipped-states';
import type { DoExecOut } from '../routes/delivery-planning-fields';
import type { BoardDo, SoBoardMaps } from './delivery-board-maps';

const ARRIVED = new Set<string>(DO_ARRIVED_STATES);

/** One Delivery Planning row of a sales order (owner 2026-12-22: one row per delivery order). */
export type SoRowPart = {
  /** null = the whole order on one row, as before. */
  split: 'do' | 'balance' | null;
  /** Unique per row; the first row keeps the order number, so its colour mark and place stay. */
  rowKey: string;
  dos: BoardDo[];
  /** The date planned for this delivery order alone; null = follows the sales order. */
  ownDate: string | null;
  /** Set on a split row: has this row's delivery arrived? */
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
