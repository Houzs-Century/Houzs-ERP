/* ---------------------------------------------------------------------------
   po-goods-trace — where a Purchase Order's received goods ARE now, by SKU.

   Owner 2026-12-01: 2990-PO-2606-010 was bought for 2990-SO-2606-001 (later
   cancelled). Its goods went out on 2990-DO-2607-012, came back to stock when
   that DO was cancelled, and left again on 2990-DO-2611-008 for
   2990-SO-2610-042. The PO kept naming the cancelled order because the shipped
   trace still counted the cancelled DO's consumption.

   Two hops, both batch-traced (batch_no = the PO number, mig 0120) and both
   company-scoped:
     shipped  — DO OUT movements / lot consumptions of this PO's batch
                (tracePoDeliveredLedger, the one ledger pass the Delivered column
                reads) -> the DO line's SO. A CANCELLED DO did not deliver and a
                CANCELLED SO is never an answer. A CLOSED SO still counts here:
                what was delivered on it stands (docs/modules/sales-order.md).
     reserved — a live READY SO line pinned to this batch
                (readyBatchClaims, the reservations route's batch rule), plus a
                company-1 hard-bound line READY / PARTIAL on this, its own
                received PO with no other batch pin (ownPoReadyClaims).
   Consumers: po-so-coverage (Assigned SO, list + drill + mobile) and
   document-flow (the Relationship Map's "goods shipped on" / "stock held for").
   ------------------------------------------------------------------------- */
import type { Context } from 'hono';
import { activeCompanyId, scopeToCompany } from './companyScope';
import { chunkIn } from './paginate-all';
import { tracePoDeliveredLedger, type PoDeliveredLedger } from './source-po-trace';
import { readDoHeads, type PoPageReads } from './po-page-reads';
import { isLiveReadyClaimStatus, readyBatchClaims, type ReadyBatchClaim } from './ready-batch-claims';
import { isBoundLineForCompany } from './so-stock-allocation';
import { computeVariantKey, effectiveSoDelivery, type VariantAttrs } from '../shared';

export type ShippedHop = {
  itemCode: string;
  soDocNo: string;
  doId: string;
  doNo: string;
  qty: number;
  at: string | null;
};
export type ReservedHop = { itemCode: string; soDocNo: string; soItemId: string; qty: number };
export type PoGoodsWhere = { shipped: ShippedHop[]; reserved: ReservedHop[] };
export type PoGoodsTrace = {
  byPo: Map<string, PoGoodsWhere>;
  deliveryDateBySo: Map<string, string | null>;
};

export type TraceDoHeader = { doNo: string; soDocNo: string | null; status: string | null; at: string | null };
export type TraceDoLine = {
  delivery_order_id: string;
  so_item_id: string | null;
  item_code: string | null;
  item_group: string | null;
  variants: VariantAttrs | null;
  qty: number | null;
};

const isCancelled = (s: string | null | undefined): boolean => (s ?? '').toUpperCase() === 'CANCELLED';

/** Pure: the shipped hops per PO from one ledger pass. `doHeaders` holds only
 *  the active company's DOs (a foreign DO is absent and never counts);
 *  `shippableSos` the SOs that may be named (company-owned, not cancelled).
 *  Qty per (DO, SKU) comes from the ledger and is spread over that DO's lines
 *  in the PO's buckets, line qty first, so a DO merging two SOs splits honestly.
 *  Newest DO first. */
export function shippedHopsFromLedger(
  poNumbers: string[],
  ledger: Pick<PoDeliveredLedger, 'bucketsByPo' | 'qtyByPoDoCode'>,
  doHeaders: Map<string, TraceDoHeader>,
  doLines: TraceDoLine[],
  soDocBySoItem: Map<string, string>,
  shippableSos: Set<string>,
): Map<string, ShippedHop[]> {
  const linesByDo = new Map<string, TraceDoLine[]>();
  for (const l of doLines) {
    const arr = linesByDo.get(l.delivery_order_id) ?? [];
    arr.push(l);
    linesByDo.set(l.delivery_order_id, arr);
  }
  const out = new Map<string, ShippedHop[]>();
  for (const po of poNumbers) {
    const buckets = ledger.bucketsByPo.get(po);
    if (!buckets || buckets.size === 0) continue;
    const variantsByDoCode = new Map<string, Set<string>>();
    for (const k of buckets) {
      const [doId, code, vk = ''] = k.split('::');
      if (!doId || !code) continue;
      const key = `${doId}::${code}`;
      const set = variantsByDoCode.get(key) ?? new Set<string>();
      set.add(vk);
      variantsByDoCode.set(key, set);
    }
    const hops = new Map<string, ShippedHop>();
    for (const [key, vks] of variantsByDoCode) {
      const [doId, code] = key.split('::') as [string, string];
      const hdr = doHeaders.get(doId);
      if (!hdr || isCancelled(hdr.status)) continue;
      let left = Number(ledger.qtyByPoDoCode.get(po)?.get(doId)?.get(code) ?? 0);
      if (left <= 0) continue;
      const lines = (linesByDo.get(doId) ?? []).filter((l) =>
        (l.item_code ?? '').trim() === code
        && vks.has(computeVariantKey(l.item_group, l.variants)));
      const targets: Array<{ soDocNo: string; cap: number }> = [];
      for (const l of lines) {
        const so = (l.so_item_id ? soDocBySoItem.get(l.so_item_id) : null) ?? hdr.soDocNo;
        if (so && shippableSos.has(so)) targets.push({ soDocNo: so, cap: Math.max(Number(l.qty ?? 0), 0) });
      }
      if (targets.length === 0 && lines.length === 0 && hdr.soDocNo && shippableSos.has(hdr.soDocNo)) {
        targets.push({ soDocNo: hdr.soDocNo, cap: left });
      }
      targets.forEach((t, i) => {
        if (left <= 0) return;
        const take = i === targets.length - 1 ? left : Math.min(t.cap, left);
        if (take <= 0) return;
        left -= take;
        const hk = `${code}::${t.soDocNo}::${doId}`;
        const prev = hops.get(hk);
        if (prev) prev.qty += take;
        else hops.set(hk, { itemCode: code, soDocNo: t.soDocNo, doId, doNo: hdr.doNo, qty: take, at: hdr.at });
      });
    }
    if (hops.size > 0) {
      out.set(po, [...hops.values()].sort((a, b) =>
        (b.at ?? '').localeCompare(a.at ?? '') || b.doNo.localeCompare(a.doNo, undefined, { numeric: true })));
    }
  }
  return out;
}

/** Pure: READY batch pins -> reserved hops per PO (the batch IS the PO number). */
export function reservedHopsFromClaims(claims: ReadyBatchClaim[]): Map<string, ReservedHop[]> {
  const out = new Map<string, ReservedHop[]>();
  for (const cl of claims) {
    if (cl.qty <= 0) continue;
    const arr = out.get(cl.batchNo) ?? [];
    arr.push({ itemCode: cl.itemCode, soDocNo: cl.soDocNo, soItemId: cl.soItemId, qty: cl.qty });
    out.set(cl.batchNo, arr);
  }
  return out;
}

export type OwnPoLink = { poNumber: string; soItemId: string };
export type OwnPoLine = {
  id: string;
  doc_no: string;
  item_code: string | null;
  item_group: string | null;
  stock_status: string | null;
  stock_qty_ready: number | null;
  allocated_batch_no: string | null;
  c2_order_bound: boolean | null;
};

/** Pure: hard-bound lines (isBoundLineForCompany: every Houzs bound group; 2990
 *  dining, and its other bound groups on an order from 2026-12-17) READY / PARTIAL on their OWN received PO
 *  (purchase_order_items.so_item_id) -> reserved claims on that PO. The
 *  allocator leaves allocated_batch_no as it was (often NULL) for a line lit by
 *  its own PO, so the batch-pin read alone misses them while the SO line shows
 *  the "PO" label (bindingKindOf). A line pinned to ANOTHER batch is soft-bound
 *  there and is not counted here. `liveSo` = live orders -> delivery date. */
export function ownPoReadyClaims(
  links: OwnPoLink[],
  lines: OwnPoLine[],
  liveSo: Map<string, string | null>,
  companyId: number | null,
): ReadyBatchClaim[] {
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const out: ReadyBatchClaim[] = [];
  const seen = new Set<string>();
  for (const link of links) {
    const l = lineById.get(link.soItemId);
    if (!l || (l.stock_status !== 'READY' && l.stock_status !== 'PARTIAL')) continue;
    if (!liveSo.has(l.doc_no) || !isBoundLineForCompany(companyId, l.item_group, l.item_code, l.c2_order_bound)) continue;
    if (l.allocated_batch_no && l.allocated_batch_no !== link.poNumber) continue;
    const itemCode = (l.item_code ?? '').trim();
    const qty = Number(l.stock_qty_ready ?? 0);
    const key = `${l.id}::${link.poNumber}`;
    if (!itemCode || qty <= 0 || seen.has(key)) continue;
    seen.add(key);
    out.push({ soItemId: l.id, soDocNo: l.doc_no, itemCode, batchNo: link.poNumber, qty, deliveryDate: liveSo.get(l.doc_no) ?? null });
  }
  return out;
}

/** The batch pins plus the own-PO claims, one claim per (line, PO); a batch pin wins. */
export function mergeReadyClaims(pinned: ReadyBatchClaim[], own: ReadyBatchClaim[]): ReadyBatchClaim[] {
  const keys = new Set(pinned.map((cl) => `${cl.soItemId}::${cl.batchNo}`));
  return [...pinned, ...own.filter((cl) => !keys.has(`${cl.soItemId}::${cl.batchNo}`))];
}

async function readOwnPoLinks(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Hono route context; only the company var is read
  c: Context<any>,
  poNumbers: string[],
): Promise<OwnPoLink[]> {
  const pos = await chunkIn<{ id: string; po_number: string | null }>(poNumbers, (batch, from, to) => scopeToCompany(
    sb.from('purchase_orders').select('id, po_number'), c,
  ).in('po_number', batch).order('id').range(from, to));
  if (pos.error) throw new Error(`own PO read failed: ${pos.error.message}`);
  const poNoById = new Map<string, string>();
  for (const p of pos.data) if (p.po_number) poNoById.set(p.id, p.po_number);
  if (poNoById.size === 0) return [];
  const poLines = await chunkIn<{ id: string; purchase_order_id: string; so_item_id: string | null }>([...poNoById.keys()], (batch, from, to) => scopeToCompany(
    sb.from('purchase_order_items').select('id, purchase_order_id, so_item_id'), c,
  ).in('purchase_order_id', batch).gt('received_qty', 0).not('so_item_id', 'is', null).order('id').range(from, to));
  if (poLines.error) throw new Error(`own PO line read failed: ${poLines.error.message}`);
  const links: OwnPoLink[] = [];
  for (const r of poLines.data) {
    const poNumber = poNoById.get(r.purchase_order_id);
    if (poNumber && r.so_item_id) links.push({ poNumber, soItemId: r.so_item_id });
  }
  return links;
}

async function sharedOwnPoLinks(shared: PoPageReads): Promise<OwnPoLink[]> {
  const [heads, lines] = await Promise.all([shared.heads, shared.lines]);
  if (heads.error) throw new Error(`own PO read failed: ${heads.error.message}`);
  if (lines.error) throw new Error(`own PO line read failed: ${lines.error.message}`);
  const poNoById = new Map(heads.data.map((p) => [p.id, p.po_number]));
  return lines.data.flatMap((l) => {
    const poNumber = poNoById.get(l.purchase_order_id);
    return poNumber && l.so_item_id && Number(l.received_qty ?? 0) > 0 ? [{ poNumber, soItemId: l.so_item_id }] : [];
  });
}

/** Reads ownPoReadyClaims' inputs for `poNumbers` in the active company; both
 *  companies bind (owner 2026-12-18: "两个系统都统一"). Throws on a failed read. */
export async function readOwnPoReadyClaims(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Hono route context; only the company var is read
  c: Context<any>,
  poNumbers: string[],
  shared: PoPageReads | null,
): Promise<ReadyBatchClaim[]> {
  const companyId = activeCompanyId(c);
  if (companyId == null || poNumbers.length === 0) return [];
  const links = shared ? await sharedOwnPoLinks(shared) : await readOwnPoLinks(sb, c, poNumbers);
  if (links.length === 0) return [];
  const lines = await chunkIn<OwnPoLine>([...new Set(links.map((l) => l.soItemId))], (batch, from, to) => scopeToCompany(
    sb.from('mfg_sales_order_items')
      .select('id, doc_no, item_code, item_group, stock_status, stock_qty_ready, allocated_batch_no, c2_order_bound')
      .in('stock_status', ['READY', 'PARTIAL'])
      .eq('cancelled', false), c,
  ).in('id', batch).order('id').range(from, to));
  if (lines.error) throw new Error(`own PO SO line read failed: ${lines.error.message}`);
  if (lines.data.length === 0) return [];
  const heads = await chunkIn<SoHeader>([...new Set(lines.data.map((l) => l.doc_no))], (batch, from, to) => scopeToCompany(
    sb.from('mfg_sales_orders').select('doc_no, status, customer_delivery_date, amended_delivery_date'), c,
  ).in('doc_no', batch).order('doc_no').range(from, to));
  if (heads.error) throw new Error(`own PO SO read failed: ${heads.error.message}`);
  const liveSo = new Map<string, string | null>();
  for (const h of heads.data) if (isLiveReadyClaimStatus(h.status)) liveSo.set(h.doc_no, effectiveSoDelivery(h));
  return ownPoReadyClaims(links, lines.data, liveSo, companyId);
}

type SoHeader = { doc_no: string; status: string | null; customer_delivery_date: string | null; amended_delivery_date: string | null };

/** Where each PO's goods are now. Batched across `poNumbers` (one pass for a
 *  whole list page); every DO / SO read is company-scoped. Throws on a failed
 *  read so the caller can tell "unknown" from "nowhere". */
export async function tracePoGoods(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Hono route context; only the company var is read
  c: Context<any>,
  poNumbers: string[],
  shared: PoPageReads | null,
): Promise<PoGoodsTrace> {
  const pos = [...new Set(poNumbers.filter(Boolean))];
  const byPo = new Map<string, PoGoodsWhere>();
  const deliveryDateBySo = new Map<string, string | null>();
  if (pos.length === 0) return { byPo, deliveryDateBySo };

  const [ledger, pinned, own] = await Promise.all([
    shared?.ledger ?? tracePoDeliveredLedger(sb, pos),
    readyBatchClaims(sb, c, pos),
    readOwnPoReadyClaims(sb, c, pos, shared),
  ]);
  const claims = mergeReadyClaims(pinned, own);

  const doIds = [...ledger.doIds];
  const doHeaders = new Map<string, TraceDoHeader>();
  const doLines: TraceDoLine[] = [];
  if (doIds.length > 0) {
    const [hdrRes, lineRes] = await Promise.all([
      shared?.doHeads ?? readDoHeads(sb, c, doIds),
      chunkIn<TraceDoLine & { id: string }>(
        doIds, (batch, from, to) => scopeToCompany(
          sb.from('delivery_order_items').select('id, delivery_order_id, so_item_id, item_code, item_group, variants, qty'), c,
        ).in('delivery_order_id', batch).order('id').range(from, to)),
    ]);
    if (hdrRes.error) throw new Error(`delivery_orders read failed: ${hdrRes.error.message}`);
    if (lineRes.error) throw new Error(`delivery_order_items read failed: ${lineRes.error.message}`);
    for (const d of hdrRes.data) {
      doHeaders.set(d.id, { doNo: d.do_number ?? d.id, soDocNo: d.so_doc_no, status: d.status, at: d.do_date ?? d.created_at });
    }
    for (const l of lineRes.data) if (doHeaders.has(l.delivery_order_id)) doLines.push(l);
  }

  const soItemIds = [...new Set(doLines.map((l) => l.so_item_id).filter((x): x is string => !!x))];
  const soDocBySoItem = new Map<string, string>();
  if (soItemIds.length > 0) {
    const { data, error } = await chunkIn<{ id: string; doc_no: string | null }>(soItemIds, (batch, from, to) => scopeToCompany(
      sb.from('mfg_sales_order_items').select('id, doc_no'), c,
    ).in('id', batch).order('id').range(from, to));
    if (error) throw new Error(`mfg_sales_order_items read failed: ${error.message}`);
    for (const r of data) if (r.doc_no) soDocBySoItem.set(r.id, r.doc_no);
  }

  const wantedSos = [...new Set([
    ...soDocBySoItem.values(),
    ...[...doHeaders.values()].map((h) => h.soDocNo).filter((x): x is string => !!x),
  ])];
  const shippableSos = new Set<string>();
  if (wantedSos.length > 0) {
    const { data, error } = await chunkIn<SoHeader>(wantedSos, (batch, from, to) => scopeToCompany(
      sb.from('mfg_sales_orders').select('doc_no, status, customer_delivery_date, amended_delivery_date'), c,
    ).in('doc_no', batch).order('doc_no').range(from, to));
    if (error) throw new Error(`mfg_sales_orders read failed: ${error.message}`);
    for (const h of data) {
      if (isCancelled(h.status)) continue;
      shippableSos.add(h.doc_no);
      deliveryDateBySo.set(h.doc_no, effectiveSoDelivery(h));
    }
  }
  for (const cl of claims) deliveryDateBySo.set(cl.soDocNo, cl.deliveryDate);

  const shipped = shippedHopsFromLedger(pos, ledger, doHeaders, doLines, soDocBySoItem, shippableSos);
  const reserved = reservedHopsFromClaims(claims);
  for (const po of pos) {
    const s = shipped.get(po) ?? [];
    const r = reserved.get(po) ?? [];
    if (s.length > 0 || r.length > 0) byPo.set(po, { shipped: s, reserved: r });
  }
  return { byPo, deliveryDateBySo };
}

/** Units of a PO's batch still on a shelf, per SKU and warehouse — the
 *  "Stock (KL SERVICE)" answer when nothing holds them. Company-scoped. */
export type ShelfStock = { itemCode: string; warehouse: string; qty: number };

/** Pure: open lots of one batch -> per (SKU, warehouse) quantities. */
export function shelfStockFromLots(
  lots: Array<{ item_code: string | null; warehouse_id: string | null; qty_remaining: number | null }>,
  warehouseNameById: Map<string, string>,
): ShelfStock[] {
  const byKey = new Map<string, ShelfStock>();
  for (const l of lots) {
    const itemCode = (l.item_code ?? '').trim();
    const qty = Number(l.qty_remaining ?? 0);
    if (!itemCode || qty <= 0) continue;
    const warehouse = (l.warehouse_id ? warehouseNameById.get(l.warehouse_id) : null) ?? 'Unknown warehouse';
    const key = `${itemCode}::${warehouse}`;
    const prev = byKey.get(key);
    if (prev) prev.qty += qty;
    else byKey.set(key, { itemCode, warehouse, qty });
  }
  return [...byKey.values()].sort((a, b) => a.itemCode.localeCompare(b.itemCode) || a.warehouse.localeCompare(b.warehouse));
}

/** Where a PO's batch sits on the shelf now. Throws on a failed read. */
export async function shelfStockOfPo(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Hono route context; only the company var is read
  c: Context<any>,
  poNumber: string,
): Promise<ShelfStock[]> {
  if (!poNumber) return [];
  const lots = await chunkIn<{ id: string; item_code: string | null; warehouse_id: string | null; qty_remaining: number | null }>(
    [poNumber], (batch, from, to) => scopeToCompany(
      sb.from('v_inventory_lots_open').select('id, item_code, warehouse_id, qty_remaining').gt('qty_remaining', 0), c,
    ).in('batch_no', batch).order('id').range(from, to));
  if (lots.error) throw new Error(`open lots read failed: ${lots.error.message}`);
  const whIds = [...new Set(lots.data.map((l) => l.warehouse_id).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (whIds.length > 0) {
    const whs = await chunkIn<{ id: string; code: string | null; name: string | null }>(whIds, (batch, from, to) => scopeToCompany(
      sb.from('warehouses').select('id, code, name'), c,
    ).in('id', batch).order('id').range(from, to));
    if (whs.error) throw new Error(`warehouses read failed: ${whs.error.message}`);
    for (const w of whs.data) names.set(w.id, (w.name ?? '').trim() || (w.code ?? '').trim() || w.id);
  }
  return shelfStockFromLots(lots.data, names);
}
