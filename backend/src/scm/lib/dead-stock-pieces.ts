// ----------------------------------------------------------------------------
// What the Dead & Extra Stock page shows beside each piece (owner 2026-12-15):
// why it is dead (dead-stock-why.ts, from the piece's own documents), the day
// it was first seen dead (scm.dead_stock_seen, written once), and the open
// order lines that now want the same item and variant. One company per call;
// every read carries its company_id predicate.
// ----------------------------------------------------------------------------
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';
import { canonicalVariantKey, computeVariantKey } from '../shared';
import { effectiveSoDelivery } from '../shared/effective-delivery';
import { SO_TERMINAL_STATES } from '../shared/so-terminal-states';
import { deadWhy, type DeadWhy, type WhyEvidence } from './dead-stock-why';
import { isDsBatch } from './dead-stock-tags';

const SO_DONE: ReadonlySet<string> = new Set(SO_TERMINAL_STATES);

const NOT_YET_READY = 'stock_status.is.null,and(stock_status.neq.READY,stock_status.neq.DELIVERED)';

export type PieceSource = {
  key: string; warehouseId: string; itemCode: string; variantKey: string; batchNo: string | null;
  sourceDocType: string | null; sourceDocNo: string | null; sourceDocId: string | null; lacksVariant: boolean;
};

export type WantedLine = { soItemId: string; soDocNo: string; warehouseId: string | null; deliveryDate: string | null; qty: number };

type PoLine = { purchase_order_id: string; item_code: string; item_group: string | null; variants: Record<string, unknown> | null; so_item_id: string | null; qty: number | null; received_qty: number | null };
type SoLine = { id: string; doc_no: string; cancelled: boolean | null; item_group: string | null; variants: Record<string, unknown> | null; qty: number | null };

const vkOf = (g: string | null, v: Record<string, unknown> | null) => canonicalVariantKey(computeVariantKey(g ?? null, (v ?? null) as Parameters<typeof computeVariantKey>[1]));

/** Why each piece is dead, by piece key. Reads fail soft to "Unknown". */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
export async function loadDeadWhy(sb: any, companyId: number, pieces: readonly PieceSource[], displayWarehouses: ReadonlySet<string>): Promise<Map<string, DeadWhy[]>> {
  const out = new Map<string, DeadWhy[]>();
  const poNos = [...new Set(pieces.map((p) => p.batchNo).filter((b): b is string => !!b && !isDsBatch(b)))];
  const pos = poNos.length ? await chunkIn<{ id: string; po_number: string }>(poNos, (b, f, t) => scopeToCompanyId(sb.from('purchase_orders').select('id, po_number'), companyId).in('po_number', b).order('id').range(f, t)) : { data: [], error: null };
  const poById = new Map((pos.error ? [] : pos.data).map((p) => [String(p.id), String(p.po_number)]));
  const poIdByNo = new Map([...poById].map(([id, no]) => [no, id]));
  const poLines = poById.size ? await chunkIn<PoLine>([...poById.keys()], (b, f, t) => scopeToCompanyId(sb.from('purchase_order_items')
    .select('purchase_order_id, item_code, item_group, variants, so_item_id, qty, received_qty'), companyId).in('purchase_order_id', b).order('id').range(f, t)) : { data: [], error: null };
  const lines = poLines.error ? [] : poLines.data;
  const soIds = [...new Set(lines.map((l) => l.so_item_id).filter((x): x is string => !!x))];
  const soLines = soIds.length ? await chunkIn<SoLine>(soIds, (b, f, t) => scopeToCompanyId(sb.from('mfg_sales_order_items')
    .select('id, doc_no, cancelled, item_group, variants, qty'), companyId).in('id', b).order('id').range(f, t)) : { data: [], error: null };
  const soById = new Map((soLines.error ? [] : soLines.data).map((s) => [s.id, s]));
  const docs = [...new Set([...soById.values()].map((s) => s.doc_no))];
  const heads = docs.length ? await chunkIn<{ doc_no: string; status: string | null }>(docs, (b, f, t) => scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, status'), companyId).in('doc_no', b).order('doc_no').range(f, t)) : { data: [], error: null };
  const closed = new Set((heads.error ? [] : heads.data).filter((h) => SO_DONE.has(String(h.status ?? '').toUpperCase())).map((h) => h.doc_no));
  const stIds = [...new Set(pieces.filter((p) => (p.sourceDocType ?? '').toUpperCase() === 'STOCK_TRANSFER' && p.sourceDocId).map((p) => p.sourceDocId as string))];
  const sts = stIds.length ? await chunkIn<{ id: string; from_warehouse_id: string }>(stIds, (b, f, t) => scopeToCompanyId(sb.from('stock_transfers').select('id, from_warehouse_id'), companyId).in('id', b).order('id').range(f, t)) : { data: [], error: null };
  const stFrom = new Map((sts.error ? [] : sts.data).map((s) => [s.id, s.from_warehouse_id]));

  for (const p of pieces) {
    const poId = p.batchNo ? poIdByNo.get(p.batchNo) ?? null : null;
    const vk = canonicalVariantKey(p.variantKey);
    const mine = poId ? lines.filter((l) => String(l.purchase_order_id) === poId && l.item_code === p.itemCode) : [];
    const poLine = mine.find((l) => vkOf(l.item_group, l.variants) === vk) ?? mine.at(0) ?? null;
    const so = poLine?.so_item_id ? soById.get(poLine.so_item_id) ?? null : null;
    const evidence: WhyEvidence = {
      lacksVariant: p.lacksVariant,
      sourceDocType: p.sourceDocType, sourceDocNo: p.sourceDocNo, sourceDocId: p.sourceDocId,
      transferFromDisplay: !!(p.sourceDocId && displayWarehouses.has(stFrom.get(p.sourceDocId) ?? '')),
      po: poLine && p.batchNo ? {
        poNo: p.batchNo, poId, qty: Number(poLine.qty ?? 0), receivedQty: Number(poLine.received_qty ?? 0), hasSoLink: !!poLine.so_item_id,
        soLine: so ? { docNo: so.doc_no, cancelled: !!so.cancelled, docClosed: closed.has(so.doc_no), sameVariant: vkOf(so.item_group, so.variants) === vkOf(poLine.item_group, poLine.variants), qty: Number(so.qty ?? 0) } : null,
      } : null,
    };
    out.set(p.key, deadWhy(evidence));
  }
  return out;
}

/** The first-seen key of one dead-list row: warehouse code, item, canonical variant. */
export const deadSeenKey = (warehouseCode: string, itemCode: string, variantKey: string): string =>
  `${warehouseCode}|${itemCode}|${canonicalVariantKey(variantKey)}`;

/** The first-seen keys of a Procurement Overview dead list (`deadStock.top`). */
export const deadSeenKeysOf = (rows: ReadonlyArray<Record<string, unknown>>): string[] =>
  rows.filter((r) => Number(r.qty ?? 0) > 0).map((r) => deadSeenKey(String(r.warehouse ?? ''), String(r.itemCode ?? ''), String(r.variantKey ?? '')));

/** The day each piece key was first seen dead; new keys are recorded today and
 *  an existing date is never moved (insert ... on conflict do nothing). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
export async function firstSeenDead(sb: any, companyId: number, keys: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const uniq = [...new Set(keys)];
  if (!uniq.length) return out;
  const readDays = async (wanted: string[]): Promise<void> => {
    const seen = await chunkIn<{ piece_key: string; first_seen: string }>(wanted, (b, f, t) => scopeToCompanyId(sb.from('dead_stock_seen').select('piece_key, first_seen'), companyId).in('piece_key', b).order('piece_key').range(f, t));
    if (seen.error) return;
    for (const r of seen.data) out.set(r.piece_key, String(r.first_seen).slice(0, 10));
  };
  await readDays(uniq);
  const unstamped = uniq.filter((k) => !out.has(k));
  if (!unstamped.length) return out;
  for (let i = 0; i < unstamped.length; i += 300) {
    const part = unstamped.slice(i, i + 300);
    // eslint-disable-next-line no-await-in-loop -- a few chunks of keys
    await sb.from('dead_stock_seen').upsert(part.map((k) => ({ company_id: companyId, piece_key: k })), { onConflict: 'company_id,piece_key', ignoreDuplicates: true });
  }
  await readDays(unstamped);
  return out;
}

/** The company's first stamping day. Everything stamped that day was already
 *  dead when the sweep started (a baseline), so it is never "new" (owner review
 *  2026-12-16). Null before the first stamp. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
export async function seenBaselineDay(sb: any, companyId: number): Promise<string | null> {
  const { data, error } = await scopeToCompanyId(sb.from('dead_stock_seen').select('first_seen'), companyId)
    .order('first_seen', { ascending: true }).limit(1);
  if (error) throw new Error(`dead first-seen baseline read failed: ${error.message}`);
  const row = ((data ?? []) as Array<{ first_seen: string }>).at(0);
  return row ? String(row.first_seen).slice(0, 10) : null;
}

/** PURE. The day a piece counts as new from, or null when it was dead at the baseline. */
export const newSinceDay = (firstSeen: string | null, baseline: string | null): string | null =>
  firstSeen && baseline && firstSeen > baseline ? firstSeen : null;

/** Open order lines (live, Processing Date set, not on hold, not yet READY) of
 *  these items, by `item|canonical variant`, earliest delivery first. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
export async function wantedLines(sb: any, companyId: number, itemCodes: readonly string[]): Promise<Map<string, WantedLine[]>> {
  const out = new Map<string, WantedLine[]>();
  const codes = [...new Set(itemCodes)];
  if (!codes.length) return out;
  const res = await chunkIn<{ id: string; doc_no: string; item_code: string; item_group: string | null; variants: Record<string, unknown> | null; qty: number | null; stock_status: string | null; warehouse_id: string | null; line_delivery_date: string | null; line_delivery_date_overridden: boolean | null }>(
    codes, (b, f, t) => scopeToCompanyId(sb.from('mfg_sales_order_items')
      .select('id, doc_no, item_code, item_group, variants, qty, stock_status, warehouse_id, line_delivery_date, line_delivery_date_overridden'), companyId)
      .in('item_code', b).eq('cancelled', false).or(NOT_YET_READY).order('id').range(f, t));
  if (res.error) return out;
  const open = res.data;
  const docs = [...new Set(open.map((l) => l.doc_no))];
  const heads = await chunkIn<{ doc_no: string; status: string | null; on_hold: boolean | null; processing_date: string | null; customer_delivery_date: string | null; amended_delivery_date: string | null }>(
    docs, (b, f, t) => scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, status, on_hold, processing_date, customer_delivery_date, amended_delivery_date'), companyId)
      .in('doc_no', b).order('doc_no').range(f, t));
  if (heads.error) return out;
  const headBy = new Map(heads.data.map((h) => [h.doc_no, h]));
  for (const l of open) {
    const h = headBy.get(l.doc_no);
    if (!h || h.on_hold || !h.processing_date || SO_DONE.has(String(h.status ?? '').toUpperCase())) continue;
    const k = `${l.item_code}|${vkOf(l.item_group, l.variants)}`;
    const arr = out.get(k) ?? [];
    arr.push({ soItemId: l.id, soDocNo: l.doc_no, warehouseId: l.warehouse_id, qty: Number(l.qty ?? 0),
      deliveryDate: effectiveSoDelivery({ ...l, customer_delivery_date: h.customer_delivery_date, amended_delivery_date: h.amended_delivery_date }) });
    out.set(k, arr);
  }
  for (const arr of out.values()) arr.sort((a, b) => String(a.deliveryDate ?? '9999').localeCompare(String(b.deliveryDate ?? '9999')));
  return out;
}
