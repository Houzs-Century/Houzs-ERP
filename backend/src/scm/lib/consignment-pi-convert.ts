import type { ConsignmentSoldRow } from './consignment-sold-trace';

export type ReceiveItemPrice = {
  id: string;
  item_code: string;
  material_name: string | null;
  unit_price_sen: number | null;
  item_group: string | null;
  variants: Record<string, unknown> | null;
};

export type ConsignmentPiLine = {
  itemCode: string;
  materialName: string | null;
  qty: number;
  unitPriceSen: number;
  itemGroup: string | null;
  variants: Record<string, unknown> | null;
  notes: string;
};

export type ConsignmentPiPlan =
  | { ok: true; supplierId: string; rows: ConsignmentSoldRow[]; lines: ConsignmentPiLine[] }
  | { ok: false; status: 400 | 409; body: { error: string; message: string } };

/**
 * PURE. The Purchase Invoice for the picked sold rows: one supplier, every row
 * still "To bill", one line per PC Receive line at its received price, the
 * quantity capped at what was sold (net of delivery returns).
 */
export function planConsignmentPi(
  all: readonly ConsignmentSoldRow[],
  keys: readonly string[],
  priceByReceiveItem: ReadonlyMap<string, ReceiveItemPrice>,
): ConsignmentPiPlan {
  const want = new Set(keys);
  const rows = all.filter((r) => want.has(r.key));
  if (rows.length === 0 || rows.length !== want.size) {
    return { ok: false, status: 409, body: { error: 'rows_changed', message: 'Some picked rows are no longer in the sold list. Reload and pick again.' } };
  }
  const notToBill = rows.find((r) => r.status !== 'TO_BILL' || r.qtyToBill <= 0);
  if (notToBill) {
    return { ok: false, status: 409, body: { error: 'not_to_bill', message: `${notToBill.doNumber ?? 'A row'} / ${notToBill.itemCode} is not "To bill" any more. Reload the list.` } };
  }
  const suppliers = new Set(rows.map((r) => r.supplierId ?? ''));
  if (suppliers.has('')) return { ok: false, status: 409, body: { error: 'supplier_unknown', message: 'A picked row has no supplier (its PC Receive could not be found), so it cannot be billed.' } };
  if (suppliers.size > 1) return { ok: false, status: 400, body: { error: 'one_supplier', message: 'Pick rows of one supplier only: one Purchase Invoice is for one supplier.' } };
  const byLine = new Map<string, ConsignmentPiLine>();
  for (const r of rows) {
    const price = r.receiveItemId ? priceByReceiveItem.get(r.receiveItemId) : undefined;
    if (!price) return { ok: false, status: 409, body: { error: 'receive_line_unknown', message: `${r.itemCode} on ${r.doNumber ?? 'a delivery order'} has no PC Receive line to take its price from.` } };
    const k = price.id;
    const cur = byLine.get(k);
    const ref = [r.receiveNumber, r.doNumber].filter(Boolean).join(' / ');
    if (cur) {
      cur.qty += r.qtyToBill;
      if (!cur.notes.includes(ref)) cur.notes = `${cur.notes}, ${ref}`;
    } else {
      byLine.set(k, {
        itemCode: price.item_code, materialName: price.material_name, qty: r.qtyToBill,
        unitPriceSen: Math.max(0, Number(price.unit_price_sen ?? 0)), itemGroup: price.item_group, variants: price.variants,
        notes: `Consignment sold: ${ref}`,
      });
    }
  }
  return { ok: true, supplierId: [...suppliers][0]!, rows, lines: [...byLine.values()] };
}
