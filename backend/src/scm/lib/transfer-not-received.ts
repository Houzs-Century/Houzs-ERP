import type { MrpResult } from '../routes/mrp';
import { activeCompanyId, type CompanyScopeCtx } from './companyScope';
import { scmDb, companyIdScope, CENTRALISED } from './scopedDb';

export type TransferInTransit = {
  transferNo: string;
  toWarehouseId: string;
  itemCode: string;
  variantKey: string;
  qty: number;
};

const bucketKey = (warehouseId: string | null, itemCode: string, variantKey: string | null): string =>
  `${warehouseId ?? ''}|${itemCode}|${variantKey ?? ''}`;

/**
 * Order lines whose on-hand cover includes units from a posted transfer that
 * nobody acknowledged yet. Owner 2026-12-15 (option B): a reminder only, stock
 * and readiness are not changed. Returns soItemId -> transfer number.
 */
export function linesAwaitingTransfer(
  mrp: Pick<MrpResult, 'skus' | 'sofaSets'> | null,
  inTransit: readonly TransferInTransit[],
): Map<string, string> {
  const out = new Map<string, string>();
  if (!mrp || inTransit.length === 0) return out;
  const byBucket = new Map<string, { qty: number; transferNo: string }>();
  for (const t of inTransit) {
    const k = bucketKey(t.toWarehouseId, t.itemCode, t.variantKey);
    const cur = byBucket.get(k);
    byBucket.set(k, { qty: (cur?.qty ?? 0) + t.qty, transferNo: cur?.transferNo ?? t.transferNo });
  }
  for (const sku of mrp.skus) {
    const hit = byBucket.get(bucketKey(sku.warehouseId, sku.itemCode, sku.variantKey));
    if (!hit) continue;
    let received = Math.max(0, sku.stock - hit.qty);
    for (const l of sku.lines) {
      if (l.stockQty <= 0) continue;
      if (l.stockQty <= received) { received -= l.stockQty; continue; }
      received = 0;
      out.set(l.soItemId, hit.transferNo);
    }
  }
  for (const s of mrp.sofaSets) {
    if (s.stockQty <= 0) continue;
    const hit = byBucket.get(bucketKey(s.warehouseId, s.itemCode, s.variantKey));
    if (hit) out.set(s.soItemId, hit.transferNo);
  }
  return out;
}

/** The same answer per order: soDocNo -> transfer number. */
export function ordersAwaitingTransfer(
  mrp: Pick<MrpResult, 'skus' | 'sofaSets'> | null,
  inTransit: readonly TransferInTransit[],
): Map<string, string> {
  const lines = linesAwaitingTransfer(mrp, inTransit);
  const out = new Map<string, string>();
  if (!mrp || lines.size === 0) return out;
  for (const sku of mrp.skus) {
    for (const l of sku.lines) {
      const no = lines.get(l.soItemId);
      if (no && !out.has(l.soDocNo)) out.set(l.soDocNo, no);
    }
  }
  for (const s of mrp.sofaSets) {
    const no = lines.get(s.soItemId);
    if (no && !out.has(s.soDocNo)) out.set(s.soDocNo, no);
  }
  return out;
}

/** Lines of this company's posted transfers that still wait for "Acknowledge receipt". Empty on any read failure: the reminder is advisory. */
export async function loadTransfersInTransit(c: CompanyScopeCtx): Promise<TransferInTransit[]> {
  const companyId = activeCompanyId(c);
  if (companyId == null) return [];
  const db = scmDb(c as Parameters<typeof scmDb>[0]);
  const { data: heads, error } = await db.from('stock_transfers', companyIdScope(companyId))
    .select('id, transfer_no, to_warehouse_id')
    .eq('status', 'POSTED').eq('ack_required', true).is('acknowledged_at', null)
    .order('created_at', { ascending: true }).limit(200);
  if (error) return [];
  const headRows = heads as unknown as Array<{ id: string; transfer_no: string; to_warehouse_id: string }>;
  if (headRows.length === 0) return [];
  const byId = new Map(headRows.map((h) => [h.id, h]));
  const { data: lines, error: lineErr } = await db.from('stock_transfer_lines', CENTRALISED(
    'read only for ids the company-scoped header read above returned; a predicate here would also hide pre-0061 lines with a null company_id',
  )).select('stock_transfer_id, item_code, variant_key, qty').in('stock_transfer_id', headRows.map((h) => h.id));
  if (lineErr) return [];
  const out: TransferInTransit[] = [];
  for (const l of lines as unknown as Array<{ stock_transfer_id: string; item_code: string; variant_key: string | null; qty: number | null }>) {
    const h = byId.get(l.stock_transfer_id);
    if (!h) continue;
    out.push({ transferNo: h.transfer_no, toWarehouseId: h.to_warehouse_id, itemCode: l.item_code, variantKey: l.variant_key ?? '', qty: Number(l.qty ?? 0) });
  }
  return out;
}

/** The board's answer: soDocNo -> transfer number. MRP is read only when a transfer is in transit; a failed MRP read is logged and leaves the board unmarked. */
export async function boardOrdersAwaitingTransfer(
  c: CompanyScopeCtx, readMrp: () => Promise<MrpResult>,
): Promise<Map<string, string>> {
  const inTransit = await loadTransfersInTransit(c);
  if (inTransit.length === 0) return new Map();
  try {
    return ordersAwaitingTransfer(await readMrp(), inTransit);
  } catch (e) {
    console.warn('[transfer-not-received] MRP read failed; board left unmarked', e instanceof Error ? e.message : e);
    return new Map();
  }
}
