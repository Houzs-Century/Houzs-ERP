import { netInBuckets } from './stock-reverse-guard';
import { pairReversalRows, type DocMove } from './reversal-pairing';

export type PcReceiveStockMove = DocMove & { unit_cost_sen: number | null; product_name: string | null };

export type PcReceiveRelocationRow = {
  movement_type: 'IN' | 'OUT';
  warehouse_id: string;
  item_code: string;
  variant_key: string;
  product_name: string | null;
  qty: number;
  unit_cost_sen?: number;
  reverses_movement_id?: string | null;
  source_doc_type: 'STOCK_TRANSFER';
  source_doc_id: string;
  source_doc_no: string;
  batch_no?: string | null;
  performed_by: string | null;
  notes: string;
};

export const PC_RECEIVE_GOODS_LEFT_MESSAGE =
  'Receive Into was not changed: some of these goods have already left the old warehouse. Use a Stock Transfer for what is still there.';

/** The warehouse a PATCH body asks for: undefined = not sent, null = cleared. */
export function requestedWarehouseId(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined;
  const s = typeof raw === 'string' ? raw.trim() : '';
  return s ? s : null;
}

/**
 * The movements that carry a posted PC Receive's stock to another warehouse:
 * for every unit the receive still holds outside the new warehouse, an OUT of
 * where it sits (naming the IN it empties, so that receive's own lot is drawn)
 * followed by an IN to the new warehouse at that IN's cost and batch. Both keep
 * the receive as their source document, so the new lot stays this receive's
 * consignment stock. Empty when nothing has to move.
 */
export function planPcReceiveRelocation(
  moves: ReadonlyArray<PcReceiveStockMove>,
  args: { receiveId: string; receiveNo: string; newWarehouseId: string; performedBy: string | null },
): PcReceiveRelocationRow[] {
  const byId = new Map(moves.map((m) => [m.id, m]));
  const outs: PcReceiveRelocationRow[] = netInBuckets(moves)
    .filter((b) => b.warehouse_id !== args.newWarehouseId)
    .map((b) => ({
      movement_type: 'OUT',
      warehouse_id: b.warehouse_id,
      item_code: b.item_code,
      variant_key: b.variant_key,
      product_name: moves.find((m) => m.item_code === b.item_code && (m.variant_key ?? '') === b.variant_key && m.product_name)?.product_name ?? null,
      qty: b.need,
      source_doc_type: 'STOCK_TRANSFER',
      source_doc_id: args.receiveId,
      source_doc_no: args.receiveNo,
      ...(b.batch_no ? { batch_no: b.batch_no } : {}),
      performed_by: args.performedBy,
      notes: 'PC Receive warehouse changed: out of the old warehouse',
    }));

  const bucketCost = (row: PcReceiveRelocationRow): number => {
    const ins = moves
      .filter((m) => m.movement_type === 'IN' && m.warehouse_id === row.warehouse_id && m.item_code === row.item_code
        && (m.variant_key ?? '') === row.variant_key && (m.batch_no ?? null) === (row.batch_no ?? null))
      .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
    return Number(ins[0]?.unit_cost_sen ?? 0) || 0;
  };

  return pairReversalRows(outs, moves).flatMap((out) => {
    const source = out.reverses_movement_id ? byId.get(out.reverses_movement_id) : undefined;
    const into: PcReceiveRelocationRow = {
      ...out,
      movement_type: 'IN',
      warehouse_id: args.newWarehouseId,
      reverses_movement_id: null,
      unit_cost_sen: source ? Number(source.unit_cost_sen ?? 0) || 0 : bucketCost(out),
      notes: 'PC Receive warehouse changed: into the new warehouse',
    };
    return [out, into];
  });
}
