import type { InventoryReservation } from '../../vendor/scm/lib/inventory-queries';

export type StockGoesTo = { soDocNo: string; qty: number; warehouse: string };
export type LineStockSource = { warehouse: string; origin: string; rack: string; qty: number; draftDoNos: string[] };

const whOf = (l: InventoryReservation): string => l.warehouse_name ?? l.warehouse_code ?? '—';

/** PURE. Where a lot's units first came from, in the words the lot list uses. */
export function lotOriginText(l: InventoryReservation): string {
  const type = (l.origin_doc_type ?? l.source_doc_type ?? '').toUpperCase();
  const no = l.origin_doc_no ?? l.source_doc_no ?? null;
  const via = (l.origin_via ?? []).length > 0 ? ` · via transfer ${(l.origin_via ?? []).join(', ')}` : '';
  if (l.origin_label) return `${l.origin_label}${via}`;
  if (l.is_consignment) return `${no ?? l.batch_no ?? 'PC Receive'} · Consignment${via}`;
  if (type === 'GRN' && no) return `${no}${l.source_po_no ? ` · ${l.source_po_no}` : ''}${via}`;
  if (no) return `${no}${via}`;
  return `${l.batch_no ?? 'No source document'}${via}`;
}

/** PURE. The rack words for a lot: its racks, "likely" when only suggested, else "rack not recorded". */
export function lotRackText(l: InventoryReservation): string {
  const racks = l.racks ?? [];
  if (racks.length === 0) return 'rack not recorded';
  return `rack ${racks.join(', ')}${l.rack_guess ? ' (likely)' : ''}`;
}

/** PURE. The orders the MRP queue gives these lots' units to, one row per SO and warehouse, limited to `soDocNos` when given. */
export function stockGoesTo(lots: readonly InventoryReservation[], soDocNos: ReadonlySet<string> | null): StockGoesTo[] {
  const by = new Map<string, StockGoesTo>();
  for (const l of lots) {
    for (const cl of l.mrp_assigned_to ?? []) {
      if (soDocNos && !soDocNos.has(cl.doc_no)) continue;
      const k = `${cl.doc_no}|${whOf(l)}`;
      const row = by.get(k) ?? { soDocNo: cl.doc_no, qty: 0, warehouse: whOf(l) };
      row.qty += cl.qty;
      by.set(k, row);
    }
  }
  return [...by.values()].sort((a, b) => a.soDocNo.localeCompare(b.soDocNo) || a.warehouse.localeCompare(b.warehouse));
}

/** PURE. The lots the MRP queue gives to one SO: warehouse, origin, rack, units and any draft DO holding them. */
export function lineStockSources(lots: readonly InventoryReservation[], soDocNo: string): LineStockSource[] {
  const out: LineStockSource[] = [];
  for (const l of lots) {
    const claim = (l.mrp_assigned_to ?? []).find((cl) => cl.doc_no === soDocNo);
    if (!claim || claim.qty <= 0) continue;
    out.push({ warehouse: whOf(l), origin: lotOriginText(l), rack: lotRackText(l), qty: claim.qty, draftDoNos: claim.draft_do_nos ?? [] });
  }
  return out;
}

/** PURE. One source as one line of text. */
export function lineStockSourceText(s: LineStockSource): string {
  const held = s.draftDoNos.length > 0 ? ` · held by draft ${s.draftDoNos.join(', ')}` : '';
  return `${s.qty} · ${s.warehouse} · ${s.origin} · ${s.rack}${held}`;
}
