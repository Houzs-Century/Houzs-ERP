
import {
  outstandingCommitments,
  type CommittedShipmentRow,
  type OutstandingCommitment,
} from './ship-commitment';
import { chunkIn } from './paginate-all';
import { readFailureError } from './read-failure';

export const WH_NONE = 'NOWH';
export const composite = (whId: string | null, code: string, vkey: string): string =>
  `${whId ?? WH_NONE}|${code}|${vkey}`;

/** Units of these POs that shipped DOs are still owed. Throws when a read fails: an
 *  empty map means nothing is owed, and MRP would offer the units again. */
export async function loadCommittedShipments(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  scoped: <Q>(q: Q) => Q,
  poNumbers: string[],
): Promise<Map<string, OutstandingCommitment>> {
  const batches = [...new Set(poNumbers.filter(Boolean))];
  if (batches.length === 0) return new Map();
  type MovRow = {
    id: string; movement_type: string; warehouse_id: string | null; item_code: string;
    variant_key: string | null; batch_no: string | null; qty: number; source_doc_id: string | null;
  };
  const { data: ledger, error: movErr } = await chunkIn<MovRow>(batches, (batch, from, to) =>
    scoped(sb.from('inventory_movements')
      .select('id, movement_type, warehouse_id, item_code, variant_key, batch_no, qty, source_doc_id')
      .in('movement_type', ['OUT', 'IN'])
      .eq('source_doc_type', 'DO')
      .in('batch_no', batch))
      .order('id')
      .range(from, to));
  if (movErr) throw readFailureError('shipped_owed', movErr);
  const movs = ledger.filter((m) => m.movement_type === 'OUT');
  const giveBacks = ledger.filter((m) => m.movement_type === 'IN');
  if (movs.length === 0) return new Map();

  const doIds = [...new Set(movs.map((m) => m.source_doc_id).filter((x): x is string => !!x))];
  const movIds = movs.map((m) => m.id);

  type DoRow = { id: string; status: string | null; is_dropship: boolean | null };
  const { data: doRows, error: doErr } = await chunkIn<DoRow>(doIds, (batch, from, to) =>
    scoped(sb.from('delivery_orders').select('id, status, is_dropship').in('id', batch))
      .order('id')
      .range(from, to));
  if (doErr) throw readFailureError('shipped_owed', doErr);
  const doById = new Map(doRows.map((d) => [d.id, d]));

  type LineRow = {
    delivery_order_id: string; item_code: string;
    committed_po_batch_no: string; committed_variant_key: string | null;
  };
  const { data: lineRows, error: lineErr } = await chunkIn<LineRow>(doIds, (batch, from, to) =>
    scoped(sb.from('delivery_order_items')
      .select('delivery_order_id, item_code, committed_po_batch_no, committed_variant_key')
      .in('delivery_order_id', batch)
      .not('committed_po_batch_no', 'is', null))
      .order('delivery_order_id').order('id')
      .range(from, to));
  if (lineErr) throw readFailureError('shipped_owed', lineErr);
  const committedLines = new Set(
    lineRows.map((r) => `${r.delivery_order_id}|${r.item_code}|${r.committed_variant_key ?? ''}|${r.committed_po_batch_no}`),
  );

  type ConsRow = { movement_id: string; qty_consumed: number };
  const { data: cons, error: consErr } = await chunkIn<ConsRow>(movIds, (batch, from, to) =>
    sb.from('inventory_lot_consumptions')
      .select('movement_id, qty_consumed')
      .in('movement_id', batch)
      .order('movement_id').order('id')
      .range(from, to));
  if (consErr) throw readFailureError('shipped_owed', consErr);
  const consumedByMovement = new Map<string, number>();
  for (const r of cons) {
    consumedByMovement.set(r.movement_id, (consumedByMovement.get(r.movement_id) ?? 0) + Number(r.qty_consumed ?? 0));
  }

  type LotRow = { id: string; movement_id: string; qty_remaining: number };
  const { data: lots, error: lotErr } = await chunkIn<LotRow>(giveBacks.map((m) => m.id), (batch, from, to) =>
    scoped(sb.from('inventory_lots').select('id, movement_id, qty_remaining').in('movement_id', batch))
      .order('id')
      .range(from, to));
  if (lotErr) throw readFailureError('shipped_owed', lotErr);
  type LotConsRow = { id: string; lot_id: string; qty_consumed: number };
  const { data: lotCons, error: lotConsErr } = await chunkIn<LotConsRow>(lots.map((l) => l.id), (batch, from, to) =>
    sb.from('inventory_lot_consumptions')
      .select('id, lot_id, qty_consumed')
      .in('lot_id', batch)
      .order('id')
      .range(from, to));
  if (lotConsErr) throw readFailureError('shipped_owed', lotConsErr);
  const heldByReturn = new Map<string, number>();
  const returnOfLot = new Map(lots.map((l) => [l.id, l.movement_id]));
  const hold = (movementId: string, qty: number) =>
    heldByReturn.set(movementId, (heldByReturn.get(movementId) ?? 0) + Number(qty));
  for (const l of lots) hold(l.movement_id, l.qty_remaining);
  for (const c of lotCons) hold(returnOfLot.get(c.lot_id)!, c.qty_consumed);
  const doBucket = (m: MovRow) =>
    `${m.source_doc_id}|${composite(m.warehouse_id, m.item_code, m.variant_key ?? '')}|${m.batch_no}`;
  const returnedByDo = new Map<string, number>();
  for (const m of giveBacks) {
    const offTheOut = Math.max(0, Number(m.qty) - (heldByReturn.get(m.id) ?? 0));
    returnedByDo.set(doBucket(m), (returnedByDo.get(doBucket(m)) ?? 0) + offTheOut);
  }

  const rows: CommittedShipmentRow[] = [];
  for (const m of movs) {
    if (!m.batch_no || !m.source_doc_id) continue;
    const d = doById.get(m.source_doc_id);
    const variantKey = m.variant_key ?? '';
    rows.push({
      doId: m.source_doc_id,
      bucketKey: composite(m.warehouse_id ?? null, m.item_code, variantKey),
      warehouseId: m.warehouse_id ?? null,
      itemCode: m.item_code,
      variantKey,
      batchNo: m.batch_no,
      outQty: Math.abs(Number(m.qty ?? 0)),
      consumedQty: consumedByMovement.get(m.id) ?? 0,
      returnedQty: returnedByDo.get(doBucket(m)) ?? 0,
      cancelled: !d || (d.status ?? '').toUpperCase() === 'CANCELLED',
      headerDropship: d?.is_dropship === true,
      lineCommitted: committedLines.has(`${m.source_doc_id}|${m.item_code}|${variantKey}|${m.batch_no}`),
    });
  }
  return outstandingCommitments(rows);
}
