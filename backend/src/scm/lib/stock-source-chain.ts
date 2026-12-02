/* eslint-disable @typescript-eslint/no-explicit-any -- the scm service client and its untyped rows, as in source-po-trace.ts */
/* ---------------------------------------------------------------------------
   stock-source-chain — where the goods on a DO line (or an SO line) came from,
   as a chain of documents (owner 2026-12-02: "a PO is only one source").

     origin  how the goods first entered stock:
               PO          batch_no is a PO number, or a GRN lot's PO
               ADJUSTMENT  a stock adjustment (its SA number is the batch)
               STOCK_TAKE  a stock take gain (its STK number is the batch)
               OTHER       anything older (opening balance, import): the
                           source document the lot itself records
     grn     the goods receipt, when the origin is a PO and the chain reaches it
     via     the documents that moved the goods on since, oldest first:
               STOCK_TRANSFER   the transfer keeps the lot's batch and records
                                its own number as the lot's source document
               DELIVERY_RETURN  goods back from a customer

   Shipped goods are read from what the DO consumed (inventory_lot_consumptions
   -> lots). A lot that came in by transfer or return is walked back to the lot
   it came from (the transfer's / the returned DO's own consumptions), so an
   un-batched lot still finds its GRN. A line with nothing consumed yet falls
   back to its SO line's allocated batch (state 'allocated').

   Every read is one statement per id chunk and per walk step (at most
   MAX_DEPTH steps): the count never grows with the number of lines. Every
   read carries the company predicate; the ids it starts from were read by the
   caller under its own. No resolved company = no chain and no read.
--------------------------------------------------------------------------- */

import { computeVariantKey, type VariantAttrs } from '../shared';
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';
import { pgrestIn } from './pgrest-in-list';
import { poNumbersByGrnId } from './source-po-trace';
import { docBatchKind } from './stock-source-doc';

export type SourceOriginKind = 'PO' | 'ADJUSTMENT' | 'STOCK_TAKE' | 'OTHER';
export type SourceDocRef = { docNo: string | null; docId: string | null };
export type SourceVia = SourceDocRef & { kind: 'STOCK_TRANSFER' | 'DELIVERY_RETURN' };
export type SourceChain = {
  origin: SourceDocRef & { kind: SourceOriginKind; label: string | null };
  grn: SourceDocRef | null;
  via: SourceVia[];
  qty: number;
  state: 'shipped' | 'allocated';
};

type LotRow = {
  id: string; item_code: string | null; variant_key: string | null; batch_no: string | null;
  source_doc_type: string | null; source_doc_id: string | null; source_doc_no: string | null;
};
type ConsRow = { id: string; lot_id: string; source_doc_id: string | null; item_code: string | null; variant_key: string | null; qty_consumed: number | null };

const MAX_DEPTH = 4;
const DR_NO = /(?:^|-)DR-\d{4}-\d+$/i;
const LOT_COLS = 'id, item_code, variant_key, batch_no, source_doc_type, source_doc_id, source_doc_no';
const CONS_COLS = 'id, lot_id, source_doc_id, item_code, variant_key, qty_consumed';

const up = (s: string | null | undefined): string => (s ?? '').toUpperCase();
const sameBucket = (a: { item_code: string | null; variant_key: string | null }, b: { item_code: string | null; variant_key: string | null }): boolean =>
  a.item_code === b.item_code && (a.variant_key ?? '') === (b.variant_key ?? '');

/** How a lot arrived when it is not an origin: a transfer, or a return (a DR
 *  IN, or the ADJUSTMENT a return resync writes under the DR number). */
export function viaKindOf(l: Pick<LotRow, 'source_doc_type' | 'source_doc_no'>): SourceVia['kind'] | null {
  const t = up(l.source_doc_type);
  if (t === 'STOCK_TRANSFER') return 'STOCK_TRANSFER';
  if (t === 'DR') return 'DELIVERY_RETURN';
  if (t === 'ADJUSTMENT' && DR_NO.test(l.source_doc_no ?? '')) return 'DELIVERY_RETURN';
  return null;
}

async function readIn<T>(sb: any, companyId: number, table: string, cols: string, column: string, values: string[], extra?: (q: any) => any): Promise<T[]> {
  const ids = [...new Set(values.filter(Boolean))];
  if (ids.length === 0) return [];
  const { data, error } = await chunkIn<T>(ids, (part, from, to) => {
    let q = scopeToCompanyId(pgrestIn(sb.from(table).select(cols), column, part), companyId);
    if (extra) q = extra(q);
    return q.order('id').range(from, to);
  });
  if (error) throw new Error(`${table}: ${error.message}`);
  return data;
}

type LotOrigin = Omit<SourceChain, 'qty' | 'state'>;

/** Origin chain per lot id. Lots of another company are not read, so they get no chain. */
export async function resolveLotChains(sb: any, companyId: number | null, lotIds: string[]): Promise<Map<string, LotOrigin>> {
  if (companyId == null) return new Map();
  const lotById = new Map<string, LotRow>();
  for (const l of await readIn<LotRow>(sb, companyId, 'inventory_lots', LOT_COLS, 'id', lotIds)) lotById.set(l.id, l);
  const parentOf = new Map<string, string>();

  let frontier = [...lotById.values()];
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth += 1) {
    const moved = frontier.filter((l) => viaKindOf(l) && l.source_doc_id);
    if (moved.length === 0) break;
    const transferIds = moved.filter((l) => viaKindOf(l) === 'STOCK_TRANSFER').map((l) => l.source_doc_id as string);
    const returnIds = moved.filter((l) => viaKindOf(l) === 'DELIVERY_RETURN').map((l) => l.source_doc_id as string);
    const [transferCons, returns] = await Promise.all([
      readIn<ConsRow>(sb, companyId, 'inventory_lot_consumptions', CONS_COLS, 'source_doc_id', transferIds, (q) => q.eq('source_doc_type', 'STOCK_TRANSFER')),
      readIn<{ id: string; delivery_order_id: string | null }>(sb, companyId, 'delivery_returns', 'id, delivery_order_id', 'id', returnIds),
    ]);
    const doByReturn = new Map(returns.map((r) => [r.id, r.delivery_order_id]));
    const returnedDoCons = await readIn<ConsRow>(sb, companyId, 'inventory_lot_consumptions', CONS_COLS, 'source_doc_id',
      returns.map((r) => r.delivery_order_id).filter((x): x is string => !!x), (q) => q.eq('source_doc_type', 'DO'));
    const unseen = [...transferCons, ...returnedDoCons].map((c) => c.lot_id).filter((id) => !lotById.has(id));
    for (const l of await readIn<LotRow>(sb, companyId, 'inventory_lots', LOT_COLS, 'id', unseen)) lotById.set(l.id, l);

    const next: LotRow[] = [];
    for (const l of moved) {
      const kind = viaKindOf(l);
      const docId = kind === 'STOCK_TRANSFER' ? l.source_doc_id : (doByReturn.get(l.source_doc_id as string) ?? null);
      const pool = kind === 'STOCK_TRANSFER' ? transferCons : returnedDoCons;
      const candidates = pool
        .filter((c) => c.source_doc_id === docId && c.lot_id !== l.id && sameBucket(c, l) && lotById.has(c.lot_id))
        .sort((a, b) => Math.abs(Number(b.qty_consumed ?? 0)) - Math.abs(Number(a.qty_consumed ?? 0)) || a.id.localeCompare(b.id));
      const sameBatch = l.batch_no ? candidates.find((c) => lotById.get(c.lot_id)?.batch_no === l.batch_no) : undefined;
      const pick = sameBatch ?? candidates.at(0);
      if (!pick) continue;
      parentOf.set(l.id, pick.lot_id);
      if (!parentOf.has(pick.lot_id)) next.push(lotById.get(pick.lot_id) as LotRow);
    }
    frontier = next;
  }

  const walks = new Map<string, LotRow[]>();
  for (const id of lotIds) {
    const start = lotById.get(id);
    if (!start) continue;
    const walk: LotRow[] = [start];
    const seen = new Set([start.id]);
    let cur = parentOf.get(start.id);
    while (cur && !seen.has(cur) && lotById.has(cur)) {
      seen.add(cur);
      walk.push(lotById.get(cur) as LotRow);
      cur = parentOf.get(cur);
    }
    walks.set(id, walk);
  }

  const terminals = [...walks.values()].map((w) => w[w.length - 1] as LotRow);
  const poByGrn = await poNumbersByGrnId(sb, terminals
    .filter((t) => up(t.source_doc_type) === 'GRN' && t.source_doc_id && !t.batch_no)
    .map((t) => t.source_doc_id as string));

  const out = new Map<string, LotOrigin>();
  for (const [id, walk] of walks) {
    const terminal = walk[walk.length - 1] as LotRow;
    const via: SourceVia[] = walk
      .map((l) => ({ l, kind: viaKindOf(l) }))
      .filter((x): x is { l: LotRow; kind: SourceVia['kind'] } => x.kind != null)
      .map(({ l, kind }) => ({ kind, docNo: l.source_doc_no, docId: l.source_doc_id }))
      .reverse();
    const grnLot = walk.find((l) => up(l.source_doc_type) === 'GRN');
    out.set(id, {
      origin: originOf(walk.find((l) => l.batch_no)?.batch_no ?? null, terminal, poByGrn),
      grn: grnLot ? { docNo: grnLot.source_doc_no, docId: grnLot.source_doc_id } : null,
      via,
    });
  }
  return out;
}

/** The origin from the batch the goods carry, else from the oldest lot reached. An
 *  ADJUSTMENT lot under a non-SA number (a DO-cancel add-back) is OTHER. PURE. */
export function originOf(batch: string | null, terminal: LotRow, poByGrn: ReadonlyMap<string, string>): LotOrigin['origin'] {
  const t = up(terminal.source_doc_type);
  const ownDoc = (no: string | null) => (terminal.source_doc_no && terminal.source_doc_no === no ? terminal.source_doc_id : null);
  const docKind = docBatchKind(batch);
  if (docKind) return { kind: docKind, docNo: batch, docId: ownDoc(batch), label: null };
  if (batch) return { kind: 'PO', docNo: batch, docId: null, label: null };
  if (t === 'GRN') {
    const po = terminal.source_doc_id ? poByGrn.get(terminal.source_doc_id) ?? null : null;
    if (po) return { kind: 'PO', docNo: po, docId: null, label: null };
  }
  if (viaKindOf(terminal)) return { kind: 'OTHER', docNo: null, docId: null, label: 'Source not recorded' };
  if (t === 'ADJUSTMENT' && docBatchKind(terminal.source_doc_no) === 'ADJUSTMENT') {
    return { kind: 'ADJUSTMENT', docNo: terminal.source_doc_no, docId: terminal.source_doc_id, label: null };
  }
  if (t === 'STOCK_TAKE') return { kind: 'STOCK_TAKE', docNo: terminal.source_doc_no, docId: terminal.source_doc_id, label: null };
  return { kind: 'OTHER', docNo: terminal.source_doc_no, docId: null, label: terminal.source_doc_type };
}

/** An allocated (not yet shipped) batch read on its own. PURE. */
export function originOfBatch(batch: string): LotOrigin['origin'] {
  const docKind = docBatchKind(batch);
  return { kind: docKind ?? 'PO', docNo: batch, docId: null, label: null };
}

const chainKey = (c: LotOrigin): string =>
  [c.origin.kind, c.origin.docNo ?? c.origin.label ?? '', c.grn?.docNo ?? '', ...c.via.map((v) => `${v.kind}:${v.docNo ?? ''}`)].join('|');

function addChain(into: Map<string, SourceChain>, c: LotOrigin, qty: number, state: SourceChain['state']): void {
  const k = `${state}|${chainKey(c)}`;
  const cur = into.get(k);
  if (cur) cur.qty += qty;
  else into.set(k, { ...c, via: [...c.via], qty, state });
}

async function fillDocIds(sb: any, companyId: number, chains: SourceChain[]): Promise<void> {
  const want = (kind: SourceOriginKind) => chains.filter((c) => c.origin.kind === kind && c.origin.docNo && !c.origin.docId).map((c) => c.origin.docNo as string);
  const [pos, adjs, takes] = await Promise.all([
    readIn<{ id: string; po_number: string | null }>(sb, companyId, 'purchase_orders', 'id, po_number', 'po_number', want('PO')),
    readIn<{ id: string; adjustment_no: string | null }>(sb, companyId, 'stock_adjustments', 'id, adjustment_no', 'adjustment_no', want('ADJUSTMENT')),
    readIn<{ id: string; take_no: string | null }>(sb, companyId, 'stock_takes', 'id, take_no', 'take_no', want('STOCK_TAKE')),
  ]);
  const poIds = new Map(pos.map((r) => [r.po_number ?? '', r.id]));
  const adjIds = new Map(adjs.map((r) => [r.adjustment_no ?? '', r.id]));
  const takeIds = new Map(takes.map((r) => [r.take_no ?? '', r.id]));
  const idsOf = (kind: SourceOriginKind): Map<string, string> | null =>
    kind === 'PO' ? poIds : kind === 'ADJUSTMENT' ? adjIds : kind === 'STOCK_TAKE' ? takeIds : null;
  for (const c of chains) {
    if (c.origin.docId || !c.origin.docNo) continue;
    c.origin.docId = idsOf(c.origin.kind)?.get(c.origin.docNo) ?? null;
  }
}

const sortChains = (list: SourceChain[]): SourceChain[] =>
  list.sort((a, b) => (a.state === b.state ? 0 : a.state === 'shipped' ? -1 : 1)
    || (a.origin.docNo ?? '').localeCompare(b.origin.docNo ?? '', undefined, { numeric: true }));

export type ChainDoLine = {
  id: string;
  delivery_order_id: string;
  item_code: string | null;
  item_group: string | null;
  variants: VariantAttrs | null;
  so_item_id: string | null;
};

/** Source chains per DO line id. Best-effort: a failed read answers an empty map. */
export async function resolveDoLineSourceChains(sb: any, companyId: number | null, lines: readonly ChainDoLine[]): Promise<Map<string, SourceChain[]>> {
  const out = new Map<string, SourceChain[]>();
  if (lines.length === 0 || companyId == null) return out;
  try {
    const doIds = [...new Set(lines.map((l) => l.delivery_order_id))];
    const cons = (await readIn<ConsRow>(sb, companyId, 'inventory_lot_consumptions', CONS_COLS, 'source_doc_id', doIds, (q) => q.eq('source_doc_type', 'DO')))
      .filter((c) => Math.abs(Number(c.qty_consumed ?? 0)) > 0);
    const lotChains = await resolveLotChains(sb, companyId, cons.map((c) => c.lot_id));
    const byBucket = new Map<string, Map<string, SourceChain>>();
    for (const c of cons) {
      const chain = lotChains.get(c.lot_id);
      if (!chain || !c.source_doc_id) continue;
      const k = `${c.source_doc_id}::${c.item_code ?? ''}::${c.variant_key ?? ''}`;
      addChain(byBucket.get(k) ?? byBucket.set(k, new Map()).get(k)!, chain, Math.abs(Number(c.qty_consumed ?? 0)), 'shipped');
    }
    const bucketOf = (l: ChainDoLine) => `${l.delivery_order_id}::${l.item_code ?? ''}::${computeVariantKey(l.item_group ?? null, l.variants ?? null)}`;
    const unshippedSo = lines.filter((l) => !byBucket.has(bucketOf(l)) && l.so_item_id).map((l) => l.so_item_id as string);
    const batchBySo = await allocatedBatches(sb, companyId, unshippedSo);
    const all: SourceChain[] = [];
    for (const l of lines) {
      const shipped = byBucket.get(bucketOf(l));
      const list = shipped
        ? [...shipped.values()].map((c) => ({ ...c, origin: { ...c.origin }, via: [...c.via] }))
        : allocatedChain(l.so_item_id ? batchBySo.get(l.so_item_id) : undefined);
      if (list.length === 0) continue;
      out.set(l.id, sortChains(list));
      all.push(...list);
    }
    await fillDocIds(sb, companyId, all);
  } catch (e) {
    // eslint-disable-next-line no-console -- a failed read degrades to no chips; the log is the only trace
    console.error('[stock-source-chain] DO line chains unreadable:', e instanceof Error ? e.message : String(e));
    return new Map();
  }
  return out;
}

async function allocatedBatches(sb: any, companyId: number, soItemIds: string[]): Promise<Map<string, { batch: string; qty: number }>> {
  const rows = await readIn<{ id: string; allocated_batch_no: string | null; qty: number | null }>(
    sb, companyId, 'mfg_sales_order_items', 'id, allocated_batch_no, qty', 'id', soItemIds);
  return new Map(rows.filter((r) => (r.allocated_batch_no ?? '').trim())
    .map((r) => [r.id, { batch: (r.allocated_batch_no as string).trim(), qty: Math.max(1, Number(r.qty ?? 1)) }]));
}

const allocatedChain = (a: { batch: string; qty: number } | undefined): SourceChain[] =>
  a ? [{ origin: originOfBatch(a.batch), grn: null, via: [], qty: a.qty, state: 'allocated' }] : [];

/** Source chains per SO line id: what its DOs shipped, plus the allocated batch
 *  of a line not fully shipped (not repeated when a shipment already names it). */
export async function resolveSoLineSourceChains(
  sb: any,
  companyId: number | null,
  soLines: ReadonlyArray<{ id: string; allocated_batch_no?: string | null; qty?: number | null; remaining_qty?: number | null }>,
): Promise<Map<string, SourceChain[]>> {
  const out = new Map<string, SourceChain[]>();
  if (soLines.length === 0 || companyId == null) return out;
  try {
    const doLines = await readIn<ChainDoLine>(sb, companyId, 'delivery_order_items',
      'id, delivery_order_id, item_code, item_group, variants, so_item_id', 'so_item_id', soLines.map((l) => l.id));
    const byDoLine = await resolveDoLineSourceChains(sb, companyId, doLines.map((d) => ({ ...d, so_item_id: null })));
    const shippedBySo = new Map<string, Map<string, { chain: SourceChain; qtyByDo: Map<string, number> }>>();
    for (const d of doLines) {
      if (!d.so_item_id) continue;
      const acc = shippedBySo.get(d.so_item_id) ?? shippedBySo.set(d.so_item_id, new Map()).get(d.so_item_id)!;
      for (const c of byDoLine.get(d.id) ?? []) {
        const k = chainKey(c);
        const cur = acc.get(k) ?? acc.set(k, { chain: { ...c }, qtyByDo: new Map() }).get(k)!;
        const sameDoBucketCountedOnce = Math.max(cur.qtyByDo.get(d.delivery_order_id) ?? 0, c.qty);
        cur.qtyByDo.set(d.delivery_order_id, sameDoBucketCountedOnce);
      }
    }
    const extra: SourceChain[] = [];
    for (const l of soLines) {
      const shipped = [...(shippedBySo.get(l.id)?.values() ?? [])].map(({ chain, qtyByDo }) => ({
        ...chain, qty: [...qtyByDo.values()].reduce((s, q) => s + q, 0),
      }));
      const batch = (l.allocated_batch_no ?? '').trim();
      const open = l.remaining_qty == null || l.remaining_qty > 0;
      const named = shipped.some((c) => c.origin.docNo === batch);
      const allocated = batch && open && !named
        ? allocatedChain({ batch, qty: Math.max(1, Number(l.remaining_qty ?? l.qty ?? 1)) })
        : [];
      extra.push(...allocated);
      const list = [...shipped, ...allocated];
      if (list.length > 0) out.set(l.id, sortChains(list));
    }
    await fillDocIds(sb, companyId, extra);
  } catch (e) {
    // eslint-disable-next-line no-console -- a failed read degrades to no chips; the log is the only trace
    console.error('[stock-source-chain] SO line chains unreadable:', e instanceof Error ? e.message : String(e));
    return new Map();
  }
  return out;
}
