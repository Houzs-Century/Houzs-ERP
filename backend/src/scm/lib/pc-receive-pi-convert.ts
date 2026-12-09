import type { ConsignmentSoldRow, ReceiveLineSummary, TraceReceive } from './consignment-sold-trace';

/** One PC Receive line as the "Transfer to Purchase Invoice" picker shows it. */
export type OutstandingPcReceiveItem = {
  receiveItemId: string;
  receiveId: string;
  receiveNumber: string;
  pcOrderNo: string | null;
  supplierId: string | null;
  supplierCode: string | null;
  supplierName: string | null;
  receivedAt: string | null;
  currency: string;
  itemCode: string;
  description: string | null;
  itemGroup: string | null;
  variants: Record<string, unknown> | null;
  unitPriceSen: number;
  received: number;
  returnedToSupplier: number;
  sold: number;
  billed: number;
  toBill: number;
  billable: number;
  soldTo: string[];
  soldDates: string[];
};

export type ReceiveItemDetail = {
  id: string;
  material_name: string | null;
  description: string | null;
  unit_price_sen: number | null;
  item_group: string | null;
  variants: Record<string, unknown> | null;
};

export type ReceiveHeadExtra = { currency: string | null };

/**
 * PURE. Every live PC Receive line still held (received less returned to the
 * supplier above 0). `toBill` is its SOLD units not billed yet (owner
 * 2026-12-08: only sold units are billed, never twice), the picker's default and
 * its ceiling; a line with toBill 0 is listed so the picker can show it greyed.
 */
export function outstandingPcReceiveItems(
  receives: readonly TraceReceive[],
  lines: readonly ReceiveLineSummary[],
  rows: readonly ConsignmentSoldRow[],
  suppliers: ReadonlyMap<string, { code: string | null; name: string | null }>,
  details: ReadonlyMap<string, ReceiveItemDetail>,
  heads: ReadonlyMap<string, ReceiveHeadExtra>,
): OutstandingPcReceiveItem[] {
  const rcvById = new Map(receives.map((r) => [r.id, r]));
  const soldByLine = new Map<string, ConsignmentSoldRow[]>();
  for (const r of rows) {
    if (!r.receiveItemId || r.qtySold <= 0) continue;
    const list = soldByLine.get(r.receiveItemId) ?? [];
    list.push(r);
    soldByLine.set(r.receiveItemId, list);
  }
  const out: OutstandingPcReceiveItem[] = [];
  for (const l of lines) {
    const rcv = rcvById.get(l.receiveId);
    if (!rcv || (rcv.status ?? '').toUpperCase() === 'CANCELLED' || l.received - l.returnedToSupplier <= 0) continue;
    const d = details.get(l.receiveItemId);
    const sup = rcv.supplier_id ? suppliers.get(rcv.supplier_id) : undefined;
    const sold = soldByLine.get(l.receiveItemId) ?? [];
    out.push({
      receiveItemId: l.receiveItemId, receiveId: rcv.id, receiveNumber: rcv.receive_number, pcOrderNo: rcv.pc_order_no,
      supplierId: rcv.supplier_id, supplierCode: sup?.code ?? null, supplierName: sup?.name ?? null,
      receivedAt: rcv.received_at, currency: (heads.get(rcv.id)?.currency ?? '').trim() || 'MYR',
      itemCode: l.itemCode, description: d?.description ?? d?.material_name ?? null,
      itemGroup: d?.item_group ?? null, variants: d?.variants ?? null,
      unitPriceSen: Math.max(0, Number(d?.unit_price_sen ?? 0)),
      received: l.received, returnedToSupplier: l.returnedToSupplier, sold: l.sold,
      billed: l.billed, toBill: Math.max(0, Math.min(l.toBill, l.billable)), billable: l.billable,
      soldTo: [...new Set(sold.map((r) => r.soDocNo).filter((x): x is string => !!x))],
      soldDates: [...new Set(sold.map((r) => r.shippedAt).filter((x): x is string => !!x))].sort(),
    });
  }
  return out.sort((a, b) => String(b.receivedAt ?? '').localeCompare(String(a.receivedAt ?? '')) || a.receiveNumber.localeCompare(b.receiveNumber));
}

export type PcReceivePiLine = {
  receiveItemId: string;
  receiveId: string;
  itemCode: string;
  description: string | null;
  qty: number;
  unitPriceSen: number;
  itemGroup: string | null;
  variants: Record<string, unknown> | null;
  notes: string;
};

export type PcReceivePiPlan =
  | { ok: true; supplierId: string; currency: string; receiveNumbers: string[]; lines: PcReceivePiLine[] }
  | { ok: false; status: 400 | 409; body: { error: string; message: string } };

/**
 * PURE. The draft Purchase Invoice for the picked PC Receive lines: one supplier,
 * one currency, each quantity a whole number from 1 up to the line's To Bill
 * (sold, not yet billed). Never more.
 */
export function planPcReceivePi(
  outstanding: readonly OutstandingPcReceiveItem[],
  picks: ReadonlyArray<{ receiveItemId: string; qty: number }>,
): PcReceivePiPlan {
  const byId = new Map(outstanding.map((o) => [o.receiveItemId, o]));
  const seen = new Set<string>();
  const lines: PcReceivePiLine[] = [];
  for (const p of picks) {
    if (seen.has(p.receiveItemId)) return { ok: false, status: 400, body: { error: 'duplicate_line', message: 'A receive line was picked twice.' } };
    seen.add(p.receiveItemId);
    const o = byId.get(p.receiveItemId);
    if (!o || o.toBill <= 0) return { ok: false, status: 409, body: { error: 'nothing_to_bill', message: 'A picked receive line reads To Bill 0 on a fresh read of its sold, billed and returned units, or its receive is cancelled. Reload and pick again.' } };
    if (!Number.isInteger(p.qty) || p.qty <= 0) return { ok: false, status: 400, body: { error: 'bad_qty', message: `${o.receiveNumber} / ${o.itemCode}: the quantity must be a whole number above 0.` } };
    if (p.qty > o.toBill) {
      return { ok: false, status: 409, body: { error: 'over_to_bill', message: `${o.receiveNumber} / ${o.itemCode}: only ${o.toBill} can be billed (sold ${o.sold}, already billed ${o.billed}). Only sold units are billed.` } };
    }
    lines.push({
      receiveItemId: o.receiveItemId, receiveId: o.receiveId, itemCode: o.itemCode, description: o.description,
      qty: p.qty, unitPriceSen: o.unitPriceSen, itemGroup: o.itemGroup, variants: o.variants,
      notes: `Consignment receive ${o.receiveNumber}${o.soldTo.length > 0 ? ` / sold on ${o.soldTo.join(', ')}` : ''}`,
    });
  }
  if (lines.length === 0) return { ok: false, status: 400, body: { error: 'no_lines', message: 'Pick at least one receive line to bill.' } };
  const picked = lines.map((l) => byId.get(l.receiveItemId)!);
  const suppliers = new Set(picked.map((o) => o.supplierId ?? ''));
  if (suppliers.has('')) return { ok: false, status: 409, body: { error: 'supplier_unknown', message: 'A picked receive has no supplier, so it cannot be billed.' } };
  if (suppliers.size > 1) return { ok: false, status: 400, body: { error: 'one_supplier', message: 'Pick lines of one supplier only: one Purchase Invoice is for one supplier.' } };
  const currencies = new Set(picked.map((o) => o.currency));
  if (currencies.size > 1) return { ok: false, status: 400, body: { error: 'one_currency', message: 'Pick lines in one currency only.' } };
  return {
    ok: true, supplierId: [...suppliers][0]!, currency: [...currencies][0]!,
    receiveNumbers: [...new Set(picked.map((o) => o.receiveNumber))], lines,
  };
}

/** The billing-mark row key of one receive line on one Purchase Invoice. */
export const receiveLineMarkKey = (receiveItemId: string, purchaseInvoiceId: string): string => `rcvitem|${receiveItemId}|${purchaseInvoiceId}`;
