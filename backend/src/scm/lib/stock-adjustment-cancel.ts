import { pairReversalRows, type DocMove } from './reversal-pairing';

export type AdjMove = DocMove & { product_name?: string | null; reason_code?: string | null };

export type UndoRow = {
  movement_type: 'ADJUSTMENT';
  warehouse_id: string;
  item_code: string;
  variant_key: string;
  batch_no: string | null;
  product_name: string | null;
  reason_code: string | null;
  qty: number;
  reverses_movement_id?: string | null;
};

const bucketKey = (m: { warehouse_id: string; item_code: string; variant_key?: string | null; batch_no?: string | null }) =>
  `${m.warehouse_id}\u0000${m.item_code}\u0000${m.variant_key ?? ''}\u0000${m.batch_no ?? ''}`;

/**
 * PURE. HC-0294 cancel: what the adjustment still nets per (warehouse, item,
 * variant, batch) is moved the other way, split across the movements it undoes
 * (reverses_movement_id), so the FIFO trigger takes found stock out of the very
 * lot it created and puts written-off stock back into the very lots it came
 * from. A bucket that already nets 0 writes nothing, so a second run is a no-op.
 * Stock going back in comes first, as on create.
 */
export function adjustmentUndoRows(moves: ReadonlyArray<AdjMove>): UndoRow[] {
  const byBucket = new Map<string, { net: number; last: AdjMove }>();
  for (const m of moves) {
    if (m.movement_type !== 'ADJUSTMENT') continue;
    const k = bucketKey(m);
    const cur = byBucket.get(k) ?? { net: 0, last: m };
    cur.net += Number(m.qty) || 0;
    cur.last = m;
    byBucket.set(k, cur);
  }
  const opposite: UndoRow[] = [];
  for (const { net, last } of byBucket.values()) {
    if (net === 0) continue;
    opposite.push({
      movement_type: 'ADJUSTMENT',
      warehouse_id: last.warehouse_id,
      item_code: last.item_code,
      variant_key: last.variant_key ?? '',
      batch_no: last.batch_no ?? null,
      product_name: last.product_name ?? null,
      reason_code: last.reason_code ?? null,
      qty: -net,
    });
  }
  return pairReversalRows(opposite, moves).sort((a, b) => Number(b.qty > 0) - Number(a.qty > 0));
}

export type HeldSoLine = {
  doc_no: string; item_code: string; qty: number | null; warehouse_id: string | null;
  allocated_batch_no: string | null; stock_status: string | null; cancelled: boolean | null;
};
export type SoLoss = { soDocNo: string; itemCode: string; qty: number };

/**
 * PURE. Sales orders that may lose stock they were holding when the cancel
 * takes stock out: a live line holding the same item in the same warehouse, on
 * the same batch when the stock coming off has one.
 */
export function soLinesLosingStock(rows: ReadonlyArray<UndoRow>, lines: ReadonlyArray<HeldSoLine>): SoLoss[] {
  const off = rows.filter((r) => r.qty < 0);
  const out = new Map<string, SoLoss>();
  for (const l of lines) {
    if (l.cancelled || !['READY', 'PARTIAL'].includes(String(l.stock_status ?? ''))) continue;
    const hit = off.some((r) => r.item_code === l.item_code && r.warehouse_id === l.warehouse_id
      && (r.batch_no == null || (l.allocated_batch_no ?? null) === r.batch_no));
    if (!hit) continue;
    const k = `${l.doc_no}\u0000${l.item_code}`;
    const cur = out.get(k) ?? { soDocNo: l.doc_no, itemCode: l.item_code, qty: 0 };
    cur.qty += Number(l.qty ?? 0);
    out.set(k, cur);
  }
  return [...out.values()].sort((a, b) => a.soDocNo.localeCompare(b.soDocNo) || a.itemCode.localeCompare(b.itemCode));
}

/** PURE. The stock a cancel moves, one line per bucket, for the dialog. */
export function undoSummary(rows: ReadonlyArray<UndoRow>): Array<{ itemCode: string; batchNo: string | null; qty: number }> {
  const out = new Map<string, { itemCode: string; batchNo: string | null; qty: number }>();
  for (const r of rows) {
    const k = `${r.item_code}\u0000${r.variant_key}\u0000${r.batch_no ?? ''}`;
    const cur = out.get(k) ?? { itemCode: r.item_code, batchNo: r.batch_no, qty: 0 };
    cur.qty += r.qty;
    out.set(k, cur);
  }
  return [...out.values()].filter((s) => s.qty !== 0);
}
