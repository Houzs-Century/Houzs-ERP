export type ReopenLine = { item_code: string; variant_key: string | null; qty: number; batch_no: string | null; strict_batch: boolean | null };
export type OpenLot = { item_code: string; variant_key: string | null; batch_no: string | null; qty_remaining: number | null };
export type ReopenShortage = { itemCode: string; variantKey: string; batchNo: string | null; requested: number; available: number };

const bucket = (itemCode: string, variantKey: string | null) => `${itemCode}::${variantKey ?? ''}`;

/** What the sending warehouse is missing today for a cancelled transfer to move its lines again.
    Every (item, variant) is checked in total; a strict line also needs its own batch (or, with no
    batch, unbatched units), because fn_stock_transfer_apply refuses a strict line it cannot fill. */
export function reopenShortages(lines: readonly ReopenLine[], lots: readonly OpenLot[]): ReopenShortage[] {
  const openByBucket = new Map<string, number>();
  const openByBatch = new Map<string, number>();
  for (const l of lots) {
    const q = Number(l.qty_remaining ?? 0);
    if (q <= 0) continue;
    const k = bucket(l.item_code, l.variant_key);
    openByBucket.set(k, (openByBucket.get(k) ?? 0) + q);
    const bk = `${k}::${l.batch_no ?? ''}`;
    openByBatch.set(bk, (openByBatch.get(bk) ?? 0) + q);
  }
  const wantByBucket = new Map<string, { itemCode: string; variantKey: string; qty: number }>();
  const wantByBatch = new Map<string, { itemCode: string; variantKey: string; batchNo: string | null; qty: number }>();
  for (const l of lines) {
    const qty = Number(l.qty);
    const k = bucket(l.item_code, l.variant_key);
    const b = wantByBucket.get(k) ?? { itemCode: l.item_code, variantKey: l.variant_key ?? '', qty: 0 };
    b.qty += qty;
    wantByBucket.set(k, b);
    if (l.strict_batch === true) {
      const batchNo = l.batch_no && l.batch_no.trim() ? l.batch_no.trim() : null;
      const bk = `${k}::${batchNo ?? ''}`;
      const s = wantByBatch.get(bk) ?? { itemCode: l.item_code, variantKey: l.variant_key ?? '', batchNo, qty: 0 };
      s.qty += qty;
      wantByBatch.set(bk, s);
    }
  }
  const out: ReopenShortage[] = [];
  for (const [k, w] of wantByBucket) {
    const available = openByBucket.get(k) ?? 0;
    if (w.qty > available) out.push({ itemCode: w.itemCode, variantKey: w.variantKey, batchNo: null, requested: w.qty, available });
  }
  for (const [bk, w] of wantByBatch) {
    const available = openByBatch.get(bk) ?? 0;
    if (w.qty > available) out.push({ itemCode: w.itemCode, variantKey: w.variantKey, batchNo: w.batchNo, requested: w.qty, available });
  }
  return out;
}

const shortageList = (shortages: readonly ReopenShortage[]) =>
  shortages.map((s) => `${s.itemCode}${s.variantKey ? ` (${s.variantKey})` : ''}${s.batchNo ? ` batch ${s.batchNo}` : ''}: needs ${s.requested}, ${s.available} there now`).join('; ');

/** One line per shortage, for the refusal message. */
export function reopenShortageMessage(warehouseName: string, shortages: readonly ReopenShortage[]): string {
  return `${warehouseName} no longer has enough to send, so the transfer was not reopened. ${shortageList(shortages)}.`;
}

export function createShortageMessage(warehouseName: string, shortages: readonly ReopenShortage[]): string {
  return `${warehouseName} does not have enough to send, so nothing was saved. ${shortageList(shortages)}. Lower the quantity, or receive the goods first.`;
}
