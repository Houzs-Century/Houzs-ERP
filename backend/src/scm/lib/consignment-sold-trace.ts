import { isConsignmentBatch, isConsignmentLotSource } from './inventory-movements';
import { chunkIn, paginateAll } from './paginate-all';
import { scopeToCompanyId } from './companyScope';
import { readCompanyLotConsumptions } from './company-lot-consumptions';
import { buildVariantSummary, type VariantAttrs } from '../shared';

export type TraceLot = {
  id: string;
  item_code: string;
  variant_key: string | null;
  batch_no: string | null;
  source_doc_type: string | null;
  source_doc_id: string | null;
  source_doc_no: string | null;
  received_at: string | null;
};

export type TraceConsumption = {
  lot_id: string;
  qty_consumed: number;
  source_doc_type: string | null;
  source_doc_id: string | null;
  item_code: string;
  variant_key: string | null;
  consumed_at: string | null;
};

export type TraceReceiveItem = {
  id: string;
  item_code: string;
  pc_order_item_id: string | null;
  qty_accepted: number;
  variant_label: string | null;
};

export type TraceReceive = {
  id: string;
  receive_number: string;
  pc_order_id: string | null;
  pc_order_no: string | null;
  supplier_id: string | null;
  received_at: string | null;
  status: string | null;
  items: TraceReceiveItem[];
};

export type TraceDo = {
  id: string;
  do_number: string;
  so_doc_no: string | null;
  customer_name: string | null;
  status: string | null;
  do_date?: string | null;
};

/** A DO stock-out movement; read where the DO wrote no lot-consumption row (2990 DOs mostly do not). */
export type TraceDoOutMovement = {
  source_doc_id: string;
  item_code: string;
  variant_key: string | null;
  batch_no: string | null;
  qty: number;
  created_at: string | null;
};

export type TraceSupplier = { id: string; code: string | null; name: string | null };

export type TraceBillingMark = {
  row_key: string;
  supplier_invoice_no: string;
  invoiced_at: string | null;
  qty: number;
  pc_receive_item_id?: string | null;
};

/** A billing of a PC Receive line itself (Transfer to Purchase Invoice from the receive), not of one sold row. */
export const isReceiveLineMark = (m: TraceBillingMark): boolean => !!m.pc_receive_item_id && m.row_key.startsWith('rcvitem|');

export type ConsignmentSoldStatus = 'TO_BILL' | 'INVOICED' | 'RETURNED';

export type ConsignmentSoldRow = {
  key: string;
  deliveryOrderId: string;
  doNumber: string | null;
  doStatus: string | null;
  soDocNo: string | null;
  customerName: string | null;
  shippedAt: string | null;
  itemCode: string;
  variantKey: string;
  variantLabel: string | null;
  qtyShipped: number;
  qtyReturned: number;
  qtySold: number;
  qtyBilled: number;
  qtyToBill: number;
  receiveId: string | null;
  receiveNumber: string | null;
  receiveItemId: string | null;
  pcOrderId: string | null;
  pcOrderNo: string | null;
  pcOrderItemId: string | null;
  supplierId: string | null;
  supplierCode: string | null;
  supplierName: string | null;
  status: ConsignmentSoldStatus;
  supplierInvoiceNo: string | null;
  invoicedAt: string | null;
};

export type TraceInput = {
  lots: TraceLot[];
  consumptions: TraceConsumption[];
  receives: TraceReceive[];
  dos: TraceDo[];
  suppliers: TraceSupplier[];
  returnedByDoItem: Map<string, number>;
  marks: TraceBillingMark[];
  doOutMovements?: TraceDoOutMovement[];
};

type Share = { receiveId: string | null; batch: string | null; weight: number };

const vkOf = (v: string | null | undefined): string => (v ?? '').trim();

/** The row identity a supplier-invoice mark is stored against. */
export function soldRowKey(doId: string, itemCode: string, variantKey: string, receiveId: string | null): string {
  return `${doId}|${itemCode}|${variantKey}|${receiveId ?? ''}`;
}

/** Split an integer quantity over weights with the largest-remainder rule, so the parts always add up. */
export function splitByWeight(qty: number, weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0);
  if (qty <= 0 || total <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (qty * w) / total);
  const out = raw.map((r) => Math.floor(r));
  let left = qty - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, rem: r - Math.floor(r) })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (const o of order) {
    if (left <= 0) break;
    out[o.i] += 1;
    left -= 1;
  }
  return out;
}

/**
 * Which PC Receive(s) each consignment lot's units came from. A receive's own lot
 * names the receive directly. A lot opened by a stock transfer inherits from the
 * lots that transfer's OUT drew (same item, variant and batch), through any number
 * of transfers. Any other lot carrying a consignment batch (a customer return)
 * falls back to the receive of that PC Order holding the item.
 */
export function attributeLots(lots: TraceLot[], consumptions: TraceConsumption[], receives: TraceReceive[]): Map<string, Share[]> {
  const lotById = new Map(lots.map((l) => [l.id, l]));
  const receiveById = new Map(receives.map((r) => [r.id, r]));
  const transferOut = new Map<string, TraceConsumption[]>();
  for (const c of consumptions) {
    if ((c.source_doc_type ?? '').toUpperCase() !== 'STOCK_TRANSFER' || !c.source_doc_id) continue;
    if (receiveById.has(c.source_doc_id)) continue;
    const list = transferOut.get(c.source_doc_id) ?? [];
    list.push(c);
    transferOut.set(c.source_doc_id, list);
  }
  const byBatch = (lot: TraceLot): Share[] => {
    const b = (lot.batch_no ?? '').trim();
    if (!b) return [{ receiveId: null, batch: null, weight: 1 }];
    const hits = receives
      .filter((r) => (r.status ?? '').toUpperCase() !== 'CANCELLED')
      .filter((r) => r.pc_order_no === b || r.receive_number === b)
      .filter((r) => r.items.some((it) => it.item_code === lot.item_code))
      .sort((a, z) => String(a.received_at ?? '').localeCompare(String(z.received_at ?? '')) || a.receive_number.localeCompare(z.receive_number));
    return [{ receiveId: hits[0]?.id ?? null, batch: b, weight: 1 }];
  };
  const memo = new Map<string, Share[]>();
  const resolve = (lot: TraceLot, seen: Set<string>): Share[] => {
    const hit = memo.get(lot.id);
    if (hit) return hit;
    const batch = (lot.batch_no ?? '').trim() || null;
    let out: Share[];
    const srcType = (lot.source_doc_type ?? '').toUpperCase();
    if (lot.source_doc_id && receiveById.has(lot.source_doc_id) && (srcType === 'PC_RECEIVE' || srcType === 'STOCK_TRANSFER')) {
      out = [{ receiveId: lot.source_doc_id, batch, weight: 1 }];
    } else if (srcType === 'STOCK_TRANSFER' && lot.source_doc_id && !seen.has(lot.id)) {
      const parents = (transferOut.get(lot.source_doc_id) ?? []).filter((c) => {
        const p = lotById.get(c.lot_id);
        return p && p.id !== lot.id && c.item_code === lot.item_code && vkOf(c.variant_key) === vkOf(lot.variant_key)
          && ((p.batch_no ?? '').trim() || null) === batch;
      });
      if (parents.length === 0) out = byBatch(lot);
      else {
        const next = new Set(seen).add(lot.id);
        const acc = new Map<string, Share>();
        for (const c of parents) {
          for (const s of resolve(lotById.get(c.lot_id)!, next)) {
            const k = s.receiveId ?? '';
            const cur = acc.get(k);
            const w = s.weight * Number(c.qty_consumed);
            if (cur) cur.weight += w;
            else acc.set(k, { receiveId: s.receiveId, batch: s.batch ?? batch, weight: w });
          }
        }
        out = [...acc.values()].filter((s) => s.weight > 0);
        if (out.length === 0) out = byBatch(lot);
      }
    } else {
      out = byBatch(lot);
    }
    memo.set(lot.id, out);
    return out;
  };
  const res = new Map<string, Share[]>();
  for (const l of lots) res.set(l.id, resolve(l, new Set()));
  return res;
}

const ymd = (iso: string | null): string | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Date(t + 8 * 3600_000).toISOString().slice(0, 10);
};

/** Every consignment unit a delivery order shipped, one row per (DO, item, variant, PC Receive). */
export function buildConsignmentSoldRows(input: TraceInput): ConsignmentSoldRow[] {
  const fromMoves = movementConsumptions(input);
  const consignLots = [...input.lots, ...fromMoves.lots].filter((l) => isConsignmentLotSource(l.source_doc_type, l.source_doc_no, l.batch_no));
  const lotIds = new Set(consignLots.map((l) => l.id));
  const allCons = [...input.consumptions, ...fromMoves.consumptions];
  const shares = attributeLots(consignLots, allCons.filter((c) => lotIds.has(c.lot_id)), input.receives);
  const receiveById = new Map(input.receives.map((r) => [r.id, r]));
  const doById = new Map(input.dos.map((d) => [d.id, d]));
  const supplierById = new Map(input.suppliers.map((s) => [s.id, s]));
  const markByKey = new Map(input.marks.filter((m) => !isReceiveLineMark(m)).map((m) => [m.row_key, m]));

  type Acc = { doId: string; itemCode: string; vk: string; receiveId: string | null; batch: string | null; qty: number; shippedAt: string | null };
  const acc = new Map<string, Acc>();
  for (const c of allCons) {
    if ((c.source_doc_type ?? '').toUpperCase() !== 'DO' || !c.source_doc_id || !lotIds.has(c.lot_id)) continue;
    const parts = shares.get(c.lot_id) ?? [];
    const split = splitByWeight(Number(c.qty_consumed), parts.map((p) => p.weight));
    parts.forEach((p, i) => {
      const q = split[i] ?? 0;
      if (q <= 0) return;
      const vk = vkOf(c.variant_key);
      const k = soldRowKey(c.source_doc_id!, c.item_code, vk, p.receiveId);
      const cur = acc.get(k);
      const at = c.consumed_at ?? null;
      if (cur) {
        cur.qty += q;
        if (at && (!cur.shippedAt || at < cur.shippedAt)) cur.shippedAt = at;
      } else {
        acc.set(k, { doId: c.source_doc_id!, itemCode: c.item_code, vk, receiveId: p.receiveId, batch: p.batch, qty: q, shippedAt: at });
      }
    });
  }

  const returnLeft = new Map(input.returnedByDoItem);
  const rows: ConsignmentSoldRow[] = [];
  const ordered = [...acc.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [key, a] of ordered) {
    const rk = `${a.doId}|${a.itemCode}`;
    const avail = returnLeft.get(rk) ?? 0;
    const returned = Math.min(avail, a.qty);
    if (returned > 0) returnLeft.set(rk, avail - returned);
    const sold = a.qty - returned;
    const rcv = a.receiveId ? receiveById.get(a.receiveId) ?? null : null;
    const rItem = rcv?.items.find((it) => it.item_code === a.itemCode) ?? null;
    const sup = rcv?.supplier_id ? supplierById.get(rcv.supplier_id) ?? null : null;
    const d = doById.get(a.doId) ?? null;
    const mark = markByKey.get(key) ?? null;
    const billed = sold <= 0 || !mark ? 0 : Math.min(sold, Number(mark.qty) > 0 ? Number(mark.qty) : sold);
    rows.push({
      key,
      deliveryOrderId: a.doId,
      doNumber: d?.do_number ?? null,
      doStatus: d?.status ?? null,
      soDocNo: d?.so_doc_no ?? null,
      customerName: d?.customer_name ?? null,
      shippedAt: d?.do_date ? String(d.do_date).slice(0, 10) : ymd(a.shippedAt),
      itemCode: a.itemCode,
      variantKey: a.vk,
      variantLabel: rItem?.variant_label ?? null,
      qtyShipped: a.qty,
      qtyReturned: returned,
      qtySold: sold,
      qtyBilled: billed,
      qtyToBill: Math.max(0, sold - billed),
      receiveId: rcv?.id ?? null,
      receiveNumber: rcv?.receive_number ?? null,
      receiveItemId: rItem?.id ?? null,
      pcOrderId: rcv?.pc_order_id ?? null,
      pcOrderNo: rcv?.pc_order_no ?? a.batch ?? null,
      pcOrderItemId: rItem?.pc_order_item_id ?? null,
      supplierId: sup?.id ?? rcv?.supplier_id ?? null,
      supplierCode: sup?.code ?? null,
      supplierName: sup?.name ?? null,
      status: 'TO_BILL',
      supplierInvoiceNo: mark?.supplier_invoice_no ?? null,
      invoicedAt: mark?.invoiced_at ?? null,
    });
  }
  applyReceiveLineMarks(rows, input.marks.filter(isReceiveLineMark));
  for (const r of rows) r.status = r.qtySold <= 0 ? 'RETURNED' : r.qtyToBill <= 0 ? 'INVOICED' : 'TO_BILL';
  return rows.sort((a, b) => String(b.shippedAt ?? '').localeCompare(String(a.shippedAt ?? '')) || a.key.localeCompare(b.key));
}

/**
 * A DO stock-out that wrote no lot-consumption row for that item still shipped
 * the units its movement names. Where the movement's batch is a PC Order or PC
 * Receive number, it becomes a consumption of a stand-in lot carrying that
 * batch, so the units trace to the receive by batch like any other lot.
 */
export function movementConsumptions(input: TraceInput): { lots: TraceLot[]; consumptions: TraceConsumption[] } {
  const moves = input.doOutMovements ?? [];
  if (moves.length === 0) return { lots: [], consumptions: [] };
  const consumed = new Set(input.consumptions
    .filter((c) => (c.source_doc_type ?? '').toUpperCase() === 'DO' && c.source_doc_id)
    .map((c) => `${c.source_doc_id}|${c.item_code}`));
  const cancelled = new Set(input.dos.filter((d) => (d.status ?? '').toUpperCase() === 'CANCELLED').map((d) => d.id));
  const lots = new Map<string, TraceLot>();
  const consumptions: TraceConsumption[] = [];
  for (const m of moves) {
    const batch = (m.batch_no ?? '').trim();
    if (!isConsignmentBatch(batch) || Number(m.qty) <= 0) continue;
    if (cancelled.has(m.source_doc_id) || consumed.has(`${m.source_doc_id}|${m.item_code}`)) continue;
    const id = `mv|${batch}|${m.item_code}|${vkOf(m.variant_key)}`;
    if (!lots.has(id)) {
      lots.set(id, { id, item_code: m.item_code, variant_key: vkOf(m.variant_key), batch_no: batch, source_doc_type: 'DO_MOVEMENT', source_doc_id: null, source_doc_no: null, received_at: null });
    }
    consumptions.push({ lot_id: id, qty_consumed: Number(m.qty), source_doc_type: 'DO', source_doc_id: m.source_doc_id, item_code: m.item_code, variant_key: m.variant_key, consumed_at: m.created_at });
  }
  return { lots: [...lots.values()], consumptions };
}

/** A receive-line billing covers that line's sold rows oldest first; what is left over was billed ahead of the sale. */
export function applyReceiveLineMarks(rows: ConsignmentSoldRow[], lineMarks: TraceBillingMark[]): void {
  const byLine = new Map<string, TraceBillingMark[]>();
  for (const m of lineMarks) {
    const list = byLine.get(m.pc_receive_item_id!) ?? [];
    list.push(m);
    byLine.set(m.pc_receive_item_id!, list);
  }
  for (const [lineId, marks] of byLine) {
    let left = marks.reduce((a, m) => a + Math.max(0, Number(m.qty)), 0);
    const mine = rows.filter((r) => r.receiveItemId === lineId && r.qtyToBill > 0)
      .sort((a, b) => String(a.shippedAt ?? '').localeCompare(String(b.shippedAt ?? '')) || a.key.localeCompare(b.key));
    for (const r of mine) {
      if (left <= 0) break;
      const take = Math.min(left, r.qtyToBill);
      r.qtyBilled += take;
      r.qtyToBill -= take;
      left -= take;
      if (!r.supplierInvoiceNo) { r.supplierInvoiceNo = marks[0]!.supplier_invoice_no; r.invoicedAt = marks[0]!.invoiced_at; }
    }
  }
}

/** Units already billed per PC Receive line: its sold-row marks plus its receive-line marks. */
export function billedByReceiveLine(rows: readonly ConsignmentSoldRow[], marks: readonly TraceBillingMark[]): Map<string, number> {
  const rowByKey = new Map(rows.map((r) => [r.key, r]));
  const out = new Map<string, number>();
  const add = (k: string | null | undefined, q: number) => { if (k && q > 0) out.set(k, (out.get(k) ?? 0) + q); };
  for (const m of marks) {
    if (isReceiveLineMark(m)) add(m.pc_receive_item_id, Number(m.qty));
    else add(m.pc_receive_item_id ?? rowByKey.get(m.row_key)?.receiveItemId, Number(m.qty));
  }
  return out;
}

export type ReceiveLineSummary = {
  receiveItemId: string;
  receiveId: string;
  pcOrderItemId: string | null;
  itemCode: string;
  received: number;
  sold: number;
  returnedToSupplier: number;
  withUs: number;
  billed: number;
  toBill: number;
  billable: number;
};

/** Per PC Receive line: received, sold (net of customer returns), sent back to the supplier, still here. */
export function summarizeReceiveLines(
  receives: TraceReceive[],
  rows: ConsignmentSoldRow[],
  returnedToSupplierByItem: Map<string, number>,
  billedByItem: ReadonlyMap<string, number> = new Map(),
): ReceiveLineSummary[] {
  const soldByRcvCode = new Map<string, number>();
  for (const r of rows) {
    if (!r.receiveId || r.qtySold <= 0) continue;
    const k = `${r.receiveId}|${r.itemCode}`;
    soldByRcvCode.set(k, (soldByRcvCode.get(k) ?? 0) + r.qtySold);
  }
  const out: ReceiveLineSummary[] = [];
  for (const rcv of receives) {
    const byCode = new Map<string, TraceReceiveItem[]>();
    for (const it of rcv.items) {
      const list = byCode.get(it.item_code) ?? [];
      list.push(it);
      byCode.set(it.item_code, list);
    }
    for (const [code, items] of byCode) {
      let left = soldByRcvCode.get(`${rcv.id}|${code}`) ?? 0;
      items.forEach((it, i) => {
        const back = returnedToSupplierByItem.get(it.id) ?? 0;
        const room = Math.max(0, it.qty_accepted - back);
        const sold = i === items.length - 1 ? left : Math.min(left, room);
        left -= sold;
        const billed = billedByItem.get(it.id) ?? 0;
        out.push({
          receiveItemId: it.id,
          receiveId: rcv.id,
          pcOrderItemId: it.pc_order_item_id,
          itemCode: code,
          received: it.qty_accepted,
          sold,
          returnedToSupplier: back,
          withUs: Math.max(0, it.qty_accepted - back - sold),
          billed,
          toBill: Math.max(0, sold - billed),
          billable: Math.max(0, it.qty_accepted - back - billed),
        });
      });
    }
  }
  return out;
}

type Sb = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- the PostgREST client every scm loader takes

export const SUPPLIER_BILLING_TABLE = 'consignment_supplier_billings';

const LOT_COLS = 'id, item_code, variant_key, batch_no, source_doc_type, source_doc_id, source_doc_no, received_at';
const CONSIGNMENT_LOT_FILTER = 'source_doc_type.in.(PC_RECEIVE,PC_RETURN,PURCHASE_CONSIGNMENT_NOTE),source_doc_no.ilike.*PCR-*,batch_no.ilike.*PCO-*,batch_no.ilike.*PCR-*';

export type TraceLoad =
  | { ok: true; rows: ConsignmentSoldRow[]; receives: TraceReceive[]; returnedToSupplierByItem: Map<string, number>; billedByReceiveItem: Map<string, number>; suppliers: TraceSupplier[] }
  | { ok: false; reason: string };

async function loadReceives(sb: Sb, companyId: number): Promise<{ receives: TraceReceive[]; suppliers: TraceSupplier[] } | string> {
  const head = await paginateAll<{ id: string; receive_number: string; purchase_consignment_order_id: string | null; pc_order_no: string | null; supplier_id: string | null; received_at: string | null; status: string | null }>((from, to) =>
    scopeToCompanyId(sb.from('purchase_consignment_receives')
      .select('id, receive_number, purchase_consignment_order_id, pc_order_no, supplier_id, received_at, status'), companyId)
      .order('id').range(from, to));
  if (head.error) return `the PC receives: ${head.error.message}`;
  const heads = head.data ?? [];
  const ids = heads.map((h) => h.id);
  const items = await chunkIn<{ id: string; pc_receive_id: string; item_code: string; pc_order_item_id: string | null; qty_accepted: number | null; variants: VariantAttrs | null; item_group: string | null }>(ids, (batch, from, to) =>
    sb.from('purchase_consignment_receive_items')
      .select('id, pc_receive_id, item_code, pc_order_item_id, qty_accepted, variants, item_group')
      .in('pc_receive_id', batch).order('id').range(from, to));
  if (items.error) return `the PC receive lines: ${items.error.message}`;
  const byRcv = new Map<string, TraceReceiveItem[]>();
  for (const it of items.data) {
    const list = byRcv.get(it.pc_receive_id) ?? [];
    let label: string | null = null;
    try { label = it.variants ? buildVariantSummary(it.item_group, it.variants) || null : null; } catch { label = null; }
    list.push({ id: it.id, item_code: it.item_code, pc_order_item_id: it.pc_order_item_id, qty_accepted: Number(it.qty_accepted ?? 0), variant_label: label });
    byRcv.set(it.pc_receive_id, list);
  }
  const supplierIds = [...new Set(heads.map((h) => h.supplier_id).filter((x): x is string => !!x))];
  const sups = await chunkIn<TraceSupplier>(supplierIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('suppliers').select('id, code, name'), companyId).in('id', batch).order('id').range(from, to));
  if (sups.error) return `the suppliers: ${sups.error.message}`;
  return {
    receives: heads.map((h) => ({
      id: h.id, receive_number: h.receive_number, pc_order_id: h.purchase_consignment_order_id, pc_order_no: h.pc_order_no,
      supplier_id: h.supplier_id, received_at: h.received_at, status: h.status, items: byRcv.get(h.id) ?? [],
    })),
    suppliers: sups.data,
  };
}

async function loadReturnsToSupplier(sb: Sb, companyId: number): Promise<Map<string, number> | string> {
  const heads = await paginateAll<{ id: string }>((from, to) =>
    scopeToCompanyId(sb.from('purchase_consignment_returns').select('id'), companyId).neq('status', 'CANCELLED').order('id').range(from, to));
  if (heads.error) return `the PC returns: ${heads.error.message}`;
  const items = await chunkIn<{ pc_receive_item_id: string | null; qty_returned: number | null }>((heads.data ?? []).map((h) => h.id), (batch, from, to) =>
    sb.from('purchase_consignment_return_items').select('pc_receive_item_id, qty_returned')
      .in('purchase_consignment_return_id', batch).order('id').range(from, to));
  if (items.error) return `the PC return lines: ${items.error.message}`;
  const out = new Map<string, number>();
  for (const it of items.data) {
    if (!it.pc_receive_item_id) continue;
    out.set(it.pc_receive_item_id, (out.get(it.pc_receive_item_id) ?? 0) + Number(it.qty_returned ?? 0));
  }
  return out;
}

/** The DO ids among `doIds` that shipped at least one consignment unit; cheap pre-check for the DO / SO detail pages. */
export async function dosWithConsignmentUnits(sb: Sb, companyId: number, doIds: string[]): Promise<Set<string> | string> {
  const out = new Set<string>();
  if (doIds.length === 0) return out;
  let consRows: Array<{ lot_id: string; source_doc_id: string }>;
  try {
    consRows = await readCompanyLotConsumptions(sb, companyId, 'lot_id, source_doc_id', 'source_doc_id', doIds, (q) => q.eq('source_doc_type', 'DO'));
  } catch (e) {
    return `the stock-out records: ${e instanceof Error ? e.message : String(e)}`;
  }
  const cons = { data: consRows };
  const lotIds = [...new Set(cons.data.map((c) => c.lot_id))];
  const lots = await chunkIn<{ id: string; source_doc_type: string | null; source_doc_no: string | null; batch_no: string | null }>(lotIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('inventory_lots').select('id, source_doc_type, source_doc_no, batch_no'), companyId)
      .in('id', batch).order('id').range(from, to));
  if (lots.error) return `the stock lots: ${lots.error.message}`;
  const consign = new Set(lots.data.filter((l) => isConsignmentLotSource(l.source_doc_type, l.source_doc_no, l.batch_no)).map((l) => l.id));
  for (const c of cons.data) if (consign.has(c.lot_id)) out.add(c.source_doc_id);
  const moves = await chunkIn<{ source_doc_id: string; batch_no: string | null }>(doIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('inventory_movements').select('source_doc_id, batch_no'), companyId)
      .eq('movement_type', 'OUT').eq('source_doc_type', 'DO').in('source_doc_id', batch).order('id').range(from, to));
  if (moves.error) return `the delivery order stock-outs: ${moves.error.message}`;
  for (const m of moves.data) if (isConsignmentBatch(m.batch_no)) out.add(m.source_doc_id);
  return out;
}

/** Read the ledger for one company and trace every consignment unit a delivery order shipped. */
export async function loadConsignmentSold(sb: Sb, companyId: number): Promise<TraceLoad> {
  const lotsR = await paginateAll<TraceLot>((from, to) =>
    scopeToCompanyId(sb.from('inventory_lots').select(LOT_COLS), companyId)
      .or(CONSIGNMENT_LOT_FILTER).order('id').range(from, to));
  if (lotsR.error) return { ok: false, reason: `the stock lots: ${lotsR.error.message}` };
  if (lotsR.truncated) return { ok: false, reason: 'the stock lot read hit the page cap' };
  const lots = (lotsR.data ?? []).filter((l) => isConsignmentLotSource(l.source_doc_type, l.source_doc_no, l.batch_no));

  let consData: TraceConsumption[];
  try {
    consData = await readCompanyLotConsumptions<TraceConsumption>(sb, companyId,
      'lot_id, qty_consumed, source_doc_type, source_doc_id, item_code, variant_key, consumed_at', 'lot_id', lots.map((l) => l.id),
      (q) => q.in('source_doc_type', ['DO', 'STOCK_TRANSFER']));
  } catch (e) {
    return { ok: false, reason: `the stock-out records: ${e instanceof Error ? e.message : String(e)}` };
  }
  const consR = { data: consData };

  const rcv = await loadReceives(sb, companyId);
  if (typeof rcv === 'string') return { ok: false, reason: rcv };
  const back = await loadReturnsToSupplier(sb, companyId);
  if (typeof back === 'string') return { ok: false, reason: back };

  const movesR = await paginateAll<TraceDoOutMovement>((from, to) =>
    scopeToCompanyId(sb.from('inventory_movements').select('source_doc_id, item_code, variant_key, batch_no, qty, created_at'), companyId)
      .eq('movement_type', 'OUT').eq('source_doc_type', 'DO').or('batch_no.ilike.*PCO-*,batch_no.ilike.*PCR-*')
      .order('id').range(from, to));
  if (movesR.error) return { ok: false, reason: `the delivery order stock-outs: ${movesR.error.message}` };
  if (movesR.truncated) return { ok: false, reason: 'the delivery order stock-out read hit the page cap' };
  const moveDoIds = [...new Set((movesR.data ?? []).map((m) => m.source_doc_id).filter(Boolean))];
  let moveCons: Array<{ lot_id: string; source_doc_id: string; item_code: string }>;
  try {
    moveCons = await readCompanyLotConsumptions(sb, companyId, 'lot_id, source_doc_id, item_code', 'source_doc_id', moveDoIds, (q) => q.eq('source_doc_type', 'DO'));
  } catch (e) {
    return { ok: false, reason: `the stock-out records of those delivery orders: ${e instanceof Error ? e.message : String(e)}` };
  }
  const consumedDoItem = new Set(moveCons.map((c) => `${c.source_doc_id}|${c.item_code}`));
  const doOutMovements = (movesR.data ?? []).filter((m) => !consumedDoItem.has(`${m.source_doc_id}|${m.item_code}`));

  const doIds = [...new Set([
    ...consR.data.filter((c) => (c.source_doc_type ?? '').toUpperCase() === 'DO' && c.source_doc_id).map((c) => c.source_doc_id as string),
    ...doOutMovements.map((m) => m.source_doc_id),
  ])];
  const dosR = await chunkIn<{ id: string; do_number: string; so_doc_no: string | null; debtor_name: string | null; status: string | null; do_date: string | null }>(doIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, so_doc_no, debtor_name, status, do_date'), companyId)
      .in('id', batch).order('id').range(from, to));
  if (dosR.error) return { ok: false, reason: `the delivery orders: ${dosR.error.message}` };
  const doItemsR = await chunkIn<{ id: string; delivery_order_id: string; item_code: string }>(doIds, (batch, from, to) =>
    sb.from('delivery_order_items').select('id, delivery_order_id, item_code').in('delivery_order_id', batch).order('id').range(from, to));
  if (doItemsR.error) return { ok: false, reason: `the delivery order lines: ${doItemsR.error.message}` };
  const doItemById = new Map(doItemsR.data.map((d) => [d.id, d]));
  const drItemsR = await chunkIn<{ do_item_id: string | null; qty_returned: number | null; delivery_return_id: string }>([...doItemById.keys()], (batch, from, to) =>
    sb.from('delivery_return_items').select('do_item_id, qty_returned, delivery_return_id').in('do_item_id', batch).order('id').range(from, to));
  if (drItemsR.error) return { ok: false, reason: `the delivery return lines: ${drItemsR.error.message}` };
  const drIds = [...new Set(drItemsR.data.map((r) => r.delivery_return_id))];
  const drR = await chunkIn<{ id: string }>(drIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_returns').select('id'), companyId).neq('status', 'CANCELLED').in('id', batch).order('id').range(from, to));
  if (drR.error) return { ok: false, reason: `the delivery returns: ${drR.error.message}` };
  const liveDr = new Set(drR.data.map((d) => d.id));
  const returnedByDoItem = new Map<string, number>();
  for (const r of drItemsR.data) {
    if (!liveDr.has(r.delivery_return_id) || !r.do_item_id) continue;
    const di = doItemById.get(r.do_item_id);
    if (!di) continue;
    const k = `${di.delivery_order_id}|${di.item_code}`;
    returnedByDoItem.set(k, (returnedByDoItem.get(k) ?? 0) + Number(r.qty_returned ?? 0));
  }

  const marksR = await paginateAll<TraceBillingMark & { purchase_invoice_id: string | null }>((from, to) =>
    scopeToCompanyId(sb.from(SUPPLIER_BILLING_TABLE).select('row_key, supplier_invoice_no, invoiced_at, qty, purchase_invoice_id, pc_receive_item_id'), companyId)
      .order('row_key').range(from, to));
  if (marksR.error) return { ok: false, reason: `the supplier invoice marks: ${marksR.error.message}` };
  const piIds = [...new Set((marksR.data ?? []).map((m) => m.purchase_invoice_id).filter((x): x is string => !!x))];
  const cancelledPi = new Set<string>();
  if (piIds.length > 0) {
    const pis = await chunkIn<{ id: string; status: string | null }>(piIds, (batch, from, to) =>
      scopeToCompanyId(sb.from('purchase_invoices').select('id, status'), companyId).in('id', batch).order('id').range(from, to));
    if (pis.error) return { ok: false, reason: `the purchase invoices of sold units: ${pis.error.message}` };
    for (const p of pis.data) if ((p.status ?? '').toUpperCase() === 'CANCELLED') cancelledPi.add(p.id);
  }
  const liveMarks = (marksR.data ?? []).filter((m) => !m.purchase_invoice_id || !cancelledPi.has(m.purchase_invoice_id));

  const rows = buildConsignmentSoldRows({
    lots,
    consumptions: consR.data,
    receives: rcv.receives,
    dos: dosR.data.map((d) => ({ id: d.id, do_number: d.do_number, so_doc_no: d.so_doc_no, customer_name: d.debtor_name, status: d.status, do_date: d.do_date })),
    suppliers: rcv.suppliers,
    returnedByDoItem,
    marks: liveMarks,
    doOutMovements,
  });
  return { ok: true, rows, receives: rcv.receives, returnedToSupplierByItem: back, billedByReceiveItem: billedByReceiveLine(rows, liveMarks), suppliers: rcv.suppliers };
}
