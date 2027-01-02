import { chunkIn } from './paginate-all';
import { loadTransferRacks, racksOfLot } from './mrp-transfer-stock';

export type LotRackRow = { id: string; warehouse_id: string; item_code: string; variant_key: string | null; batch_no: string | null };

/** The racks each lot sits on (`guess` = only suggested), one batched read. A failed read gives no racks, never a failed screen. */
export async function loadLotRacks(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client loadTransferRacks takes
  sb: any,
  lots: readonly LotRackRow[],
): Promise<Map<string, { racks: string[]; guess: boolean }>> {
  const out = new Map<string, { racks: string[]; guess: boolean }>();
  if (lots.length === 0) return out;
  try {
    const racks = await loadTransferRacks(sb, lots.map((l) => ({ warehouseId: l.warehouse_id, itemCode: l.item_code })));
    for (const l of lots) {
      out.set(l.id, racksOfLot(racks, { warehouseId: l.warehouse_id, itemCode: l.item_code, variantKey: l.variant_key ?? '', batchNo: l.batch_no }));
    }
  } catch {
    return new Map();
  }
  return out;
}

/** PURE. SO doc no -> the draft DO numbers that carry this item for it. */
export function draftDosBySo(
  dos: ReadonlyArray<{ id: string; do_number: string | null; so_doc_no: string | null }>,
  lines: ReadonlyArray<{ delivery_order_id: string }>,
): Map<string, string[]> {
  const withItem = new Set(lines.map((l) => l.delivery_order_id));
  const out = new Map<string, string[]>();
  for (const d of dos) {
    if (!d.so_doc_no || !d.do_number || !withItem.has(d.id)) continue;
    out.set(d.so_doc_no, [...new Set([...(out.get(d.so_doc_no) ?? []), d.do_number])].sort());
  }
  return out;
}

/** The draft DOs of these SOs that carry `itemCode`. Throws on a failed read. */
export async function loadDraftDosBySo(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client
  sb: any,
  scoped: <Q>(q: Q) => Q,
  itemCode: string,
  soDocNos: readonly string[],
): Promise<Map<string, string[]>> {
  const docs = [...new Set(soDocNos.filter(Boolean))];
  if (docs.length === 0) return new Map();
  const dos = await chunkIn<{ id: string; do_number: string | null; so_doc_no: string | null }>(docs, (part, from, to) =>
    scoped(sb.from('delivery_orders').select('id, do_number, so_doc_no').eq('status', 'DRAFT').in('so_doc_no', part)).order('id').range(from, to));
  if (dos.error) throw new Error(`draft DOs read failed: ${dos.error.message}`);
  if (dos.data.length === 0) return new Map();
  const lines = await chunkIn<{ delivery_order_id: string }>(dos.data.map((d) => d.id), (part, from, to) =>
    scoped(sb.from('delivery_order_items').select('delivery_order_id').eq('item_code', itemCode).in('delivery_order_id', part)).order('delivery_order_id').order('id').range(from, to));
  if (lines.error) throw new Error(`draft DO lines read failed: ${lines.error.message}`);
  return draftDosBySo(dos.data, lines.data);
}
