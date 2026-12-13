import { chunkIn } from './paginate-all';
import { readCompanyLotConsumptions } from './company-lot-consumptions';
import { scopeToCompanyId } from './companyScope';
import { batchNamesPurchaseDoc, loadLotOrigins, type LotOrigin, type OriginLot } from './stock-lot-origin';

export type StockOriginKind = 'grn' | 'po' | 'pco' | 'pcr' | 'sa' | 'other' | 'none';
export type StockStepType = 'po' | 'grn' | 'pco' | 'pcr' | 'sa' | 'st' | 'other' | 'none';

export type DoConsumption = { doId: string; lotId: string; itemCode: string; qty: number };

/** One way units reached a DO: where they first entered stock, the adjustment that named it (if any), and the stock transfers after it, oldest first. */
export type RawStockPath = {
  doId: string;
  itemCode: string;
  qty: number;
  origin: { kind: StockOriginKind; no: string | null; docType: string | null };
  sa: string | null;
  via: string[];
};

export type StockPathStep = { type: StockStepType; id: string | null; label: string; status: string | null };
export type StockPath = { doId: string; itemCode: string; qty: number; steps: StockPathStep[] };

export type DocRef = { id: string; label: string; status: string | null };
export type GrnRef = DocRef & { poNo: string | null };
export type PcrRef = DocRef & { pcoNo: string | null };
export type DocRefs = {
  grn: ReadonlyMap<string, GrnRef>;
  po: ReadonlyMap<string, DocRef>;
  pco: ReadonlyMap<string, DocRef>;
  pcr: ReadonlyMap<string, PcrRef>;
  sa: ReadonlyMap<string, DocRef>;
  st: ReadonlyMap<string, DocRef>;
};

export const NO_SOURCE_LABEL = 'Opening stock / no source document';

const BATCH_KIND: ReadonlyArray<[RegExp, StockOriginKind]> = [
  [/(?:^|-)PCO-/i, 'pco'],
  [/(?:^|-)PCR-/i, 'pcr'],
  [/(?:^|-)GRN-/i, 'grn'],
  [/(?:^|-)PO-/i, 'po'],
];

/** PURE. What a resolved lot origin names as its source document. An adjustment counts as a purchase only when its batch names a PO, GRN, PC Order or PC Receive. */
export function classifyLotOrigin(o: LotOrigin | undefined): { kind: StockOriginKind; no: string | null; docType: string | null; sa: string | null } {
  if (!o) return { kind: 'none', no: null, docType: null, sa: null };
  const t = (o.docType ?? '').toUpperCase();
  const no = (o.docNo ?? '').trim() || null;
  const batch = (o.batchNo ?? '').trim();
  if (t === 'GRN' && no) return { kind: 'grn', no, docType: t, sa: null };
  if (t === 'PC_RECEIVE' && no) return { kind: 'pcr', no, docType: t, sa: null };
  if (t === 'STOCK_TRANSFER' && /(?:^|-)PCR-/i.test(no ?? '')) return { kind: 'pcr', no, docType: t, sa: null };
  if (t === 'ADJUSTMENT') {
    if (batchNamesPurchaseDoc(batch) && batch !== no) {
      const kind = BATCH_KIND.find(([re]) => re.test(batch))?.[1] ?? 'none';
      return { kind, no: batch, docType: t, sa: no };
    }
    return no ? { kind: 'sa', no, docType: t, sa: null } : { kind: 'none', no: null, docType: t, sa: null };
  }
  if (t === 'STOCK_TRANSFER') return { kind: 'none', no: null, docType: t, sa: null };
  if (t === 'OPENING' || !t || !no) return { kind: 'none', no: null, docType: t || null, sa: null };
  return { kind: 'other', no, docType: t, sa: null };
}

/** PURE. The DO's consumptions grouped by DO, item and path, qty summed. A lot that never resolved reads as no source document. */
export function groupStockPaths(cons: readonly DoConsumption[], originOf: ReadonlyMap<string, LotOrigin>): RawStockPath[] {
  const out = new Map<string, RawStockPath>();
  for (const c of cons) {
    const o = originOf.get(c.lotId);
    const cls = classifyLotOrigin(o);
    const via = [...(o?.via ?? [])];
    if (o && (o.docType ?? '').toUpperCase() === 'STOCK_TRANSFER' && cls.kind === 'none' && o.docNo) via.unshift(o.docNo);
    const key = [c.doId, c.itemCode, cls.kind, cls.no ?? '', cls.sa ?? '', via.join('>')].join('|');
    const prev = out.get(key);
    if (prev) prev.qty += Math.abs(c.qty);
    else out.set(key, { doId: c.doId, itemCode: c.itemCode, qty: Math.abs(c.qty), origin: { kind: cls.kind, no: cls.no, docType: cls.docType }, sa: cls.sa, via });
  }
  return [...out.values()].sort((a, b) => a.doId.localeCompare(b.doId) || a.itemCode.localeCompare(b.itemCode) || (a.origin.no ?? '').localeCompare(b.origin.no ?? ''));
}

const step = (type: StockStepType, no: string, ref: DocRef | undefined): StockPathStep =>
  ({ type, id: ref?.id ?? null, label: ref?.label ?? no, status: ref?.status ?? null });

/** PURE. The clickable steps of one path, origin first. A document that could not be read keeps its number with no id. */
export function stockPathSteps(p: RawStockPath, refs: DocRefs): StockPathStep[] {
  const steps: StockPathStep[] = [];
  const no = p.origin.no;
  if (p.origin.kind === 'grn' && no) {
    const g = refs.grn.get(no);
    if (g?.poNo) steps.push(step('po', g.poNo, refs.po.get(g.poNo)));
    steps.push(step('grn', no, g));
  } else if (p.origin.kind === 'pcr' && no) {
    const r = refs.pcr.get(no);
    if (r?.pcoNo) steps.push(step('pco', r.pcoNo, refs.pco.get(r.pcoNo)));
    steps.push(step('pcr', no, r));
  } else if ((p.origin.kind === 'po' || p.origin.kind === 'pco' || p.origin.kind === 'sa') && no) {
    steps.push(step(p.origin.kind, no, refs[p.origin.kind].get(no)));
  } else if (p.origin.kind === 'other' && no) {
    steps.push({ type: 'other', id: null, label: no, status: null });
  } else {
    steps.push({ type: 'none', id: null, label: NO_SOURCE_LABEL, status: null });
  }
  if (p.sa) steps.push(step('sa', p.sa, refs.sa.get(p.sa)));
  for (const st of p.via) steps.push(step('st', st, refs.st.get(st)));
  return steps;
}

type Sb = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client every scm loader takes
  from: (table: string) => any;
};

const LOT_COLS = 'id, item_code, variant_key, batch_no, source_doc_type, source_doc_id, source_doc_no';
const uniq = (xs: Array<string | null | undefined>): string[] => [...new Set(xs.filter((x): x is string => !!x))];

export type StockPathRead = {
  paths: StockPath[];
  grns: GrnRef[];
  pos: DocRef[];
  pis: Array<DocRef & { grnIds: string[] }>;
  grnPoId: Map<string, string>;
  failed: boolean;
};

async function readIn<T>(sb: Sb, companyId: number, table: string, cols: string, col: string, vals: string[], docType: string | null = null): Promise<T[]> {
  if (vals.length === 0) return [];
  const res = await chunkIn<T>(vals, (b, from, to) => {
    const q = scopeToCompanyId(sb.from(table).select(cols), companyId);
    return (docType ? q.eq('source_doc_type', docType) : q).in(col, b).order('id').range(from, to);
  });
  if (res.error) throw new Error(`${table}: ${res.error.message}`);
  return res.data;
}

/**
 * The source chain of every unit the given DOs consumed (one company): the lot
 * each consumption drew, walked back through stock transfers to where it first
 * entered stock, and the PO / GRN / Purchase Invoice, PC Order / Receive, Stock
 * Adjustment and Stock Transfer documents on that path. Nothing is guessed: a
 * lot with no source document says so.
 */
export async function loadStockPaths(sb: Sb, companyId: number, doIds: readonly string[], consumerType: 'DO' | 'STOCK_TRANSFER' = 'DO'): Promise<StockPathRead> {
  const empty: StockPathRead = { paths: [], grns: [], pos: [], pis: [], grnPoId: new Map(), failed: false };
  if (doIds.length === 0) return empty;
  try {
    type ConsRow = { lot_id: string; source_doc_id: string | null; item_code: string | null; qty_consumed: number | null };
    const consRows = await readCompanyLotConsumptions<ConsRow>(sb, companyId, 'id, lot_id, source_doc_id, item_code, qty_consumed', 'source_doc_id', [...doIds], (q) => q.eq('source_doc_type', consumerType));
    const doSet = new Set(doIds);
    const cons: DoConsumption[] = consRows
      .filter((r) => r.source_doc_id && doSet.has(r.source_doc_id) && r.item_code)
      .map((r) => ({ doId: r.source_doc_id as string, lotId: r.lot_id, itemCode: (r.item_code as string).trim(), qty: Number(r.qty_consumed ?? 0) }));
    const lots = await readIn<OriginLot>(sb, companyId, 'inventory_lots', LOT_COLS, 'id', uniq(cons.map((c) => c.lotId)));
    const origins = await loadLotOrigins(sb, companyId, lots);
    const raw = groupStockPaths(cons, origins);

    const nosOf = (kind: StockOriginKind) => uniq(raw.filter((p) => p.origin.kind === kind).map((p) => p.origin.no));
    type GrnRow = { id: string; grn_number: string | null; status: string | null; purchase_order_id: string | null };
    const grnRows = await readIn<GrnRow>(sb, companyId, 'grns', 'id, grn_number, status, purchase_order_id', 'grn_number', nosOf('grn'));
    type PcrRow = { id: string; receive_number: string | null; status: string | null; purchase_consignment_order_id: string | null };
    const pcrRows = await readIn<PcrRow>(sb, companyId, 'purchase_consignment_receives', 'id, receive_number, status, purchase_consignment_order_id', 'receive_number', nosOf('pcr'));
    type PoRow = { id: string; po_number: string | null; status: string | null };
    const poById = await readIn<PoRow>(sb, companyId, 'purchase_orders', 'id, po_number, status', 'id', uniq(grnRows.map((g) => g.purchase_order_id)));
    const poByNo = await readIn<PoRow>(sb, companyId, 'purchase_orders', 'id, po_number, status', 'po_number', nosOf('po'));
    type PcoRow = { id: string; pc_number: string | null; status: string | null };
    const pcoById = await readIn<PcoRow>(sb, companyId, 'purchase_consignment_orders', 'id, pc_number, status', 'id', uniq(pcrRows.map((r) => r.purchase_consignment_order_id)));
    const pcoByNo = await readIn<PcoRow>(sb, companyId, 'purchase_consignment_orders', 'id, pc_number, status', 'pc_number', nosOf('pco'));
    type SaRow = { id: string; adjustment_no: string | null };
    const saRows = await readIn<SaRow>(sb, companyId, 'stock_adjustments', 'id, adjustment_no', 'adjustment_no', uniq([...nosOf('sa'), ...raw.map((p) => p.sa)]));
    type StRow = { id: string; transfer_no: string | null; status: string | null };
    const stRows = await readIn<StRow>(sb, companyId, 'stock_transfers', 'id, transfer_no, status', 'transfer_no', uniq(raw.flatMap((p) => p.via)));

    const poRefs = new Map<string, DocRef>();
    const poNoById = new Map<string, string>();
    for (const p of [...poById, ...poByNo]) {
      if (!p.po_number) continue;
      poRefs.set(p.po_number, { id: p.id, label: p.po_number, status: p.status ?? null });
      poNoById.set(p.id, p.po_number);
    }
    const grnRefs = new Map<string, GrnRef>();
    const grnPoId = new Map<string, string>();
    for (const g of grnRows) {
      if (!g.grn_number) continue;
      grnRefs.set(g.grn_number, { id: g.id, label: g.grn_number, status: g.status ?? null, poNo: g.purchase_order_id ? poNoById.get(g.purchase_order_id) ?? null : null });
      if (g.purchase_order_id) grnPoId.set(g.id, g.purchase_order_id);
    }
    const pcoRefs = new Map<string, DocRef>();
    const pcoNoById = new Map<string, string>();
    for (const p of [...pcoById, ...pcoByNo]) {
      if (!p.pc_number) continue;
      pcoRefs.set(p.pc_number, { id: p.id, label: p.pc_number, status: p.status ?? null });
      pcoNoById.set(p.id, p.pc_number);
    }
    const pcrRefs = new Map<string, PcrRef>();
    for (const r of pcrRows) {
      if (r.receive_number) pcrRefs.set(r.receive_number, { id: r.id, label: r.receive_number, status: r.status ?? null, pcoNo: r.purchase_consignment_order_id ? pcoNoById.get(r.purchase_consignment_order_id) ?? null : null });
    }
    const saRefs = new Map<string, DocRef>(saRows.filter((s) => s.adjustment_no).map((s) => [s.adjustment_no as string, { id: s.id, label: s.adjustment_no as string, status: null }]));
    const stRefs = new Map<string, DocRef>(stRows.filter((s) => s.transfer_no).map((s) => [s.transfer_no as string, { id: s.id, label: s.transfer_no as string, status: s.status ?? null }]));
    const refs: DocRefs = { grn: grnRefs, po: poRefs, pco: pcoRefs, pcr: pcrRefs, sa: saRefs, st: stRefs };

    const grnIds = grnRows.map((g) => g.id);
    type GrnItemRow = { id: string; grn_id: string };
    const grnItems = await readIn<GrnItemRow>(sb, companyId, 'grn_items', 'id, grn_id', 'grn_id', grnIds);
    const grnOfItem = new Map(grnItems.map((r) => [r.id, r.grn_id]));
    type PiLine = { purchase_invoice_id: string; grn_item_id: string | null };
    const piLines = await readIn<PiLine>(sb, companyId, 'purchase_invoice_items', 'id, purchase_invoice_id, grn_item_id', 'grn_item_id', grnItems.map((r) => r.id));
    type PiRow = { id: string; invoice_number: string | null; status: string | null; grn_id: string | null };
    const piByHeader = await readIn<PiRow>(sb, companyId, 'purchase_invoices', 'id, invoice_number, status, grn_id', 'grn_id', grnIds);
    const knownPi = new Set(piByHeader.map((p) => p.id));
    const piByLine = await readIn<PiRow>(sb, companyId, 'purchase_invoices', 'id, invoice_number, status, grn_id', 'id', uniq(piLines.map((l) => l.purchase_invoice_id)).filter((id) => !knownPi.has(id)));
    const grnsOfPi = new Map<string, Set<string>>();
    for (const l of piLines) {
      const g = l.grn_item_id ? grnOfItem.get(l.grn_item_id) : undefined;
      if (!g) continue;
      const set = grnsOfPi.get(l.purchase_invoice_id) ?? new Set<string>();
      set.add(g);
      grnsOfPi.set(l.purchase_invoice_id, set);
    }
    const pis = [...piByHeader, ...piByLine]
      .filter((p) => (p.status ?? '').toUpperCase() !== 'CANCELLED')
      .map((p) => ({ id: p.id, label: p.invoice_number ?? p.id, status: p.status ?? null, grnIds: grnsOfPi.get(p.id)?.size ? [...(grnsOfPi.get(p.id) as Set<string>)] : uniq([p.grn_id]) }));

    return {
      paths: raw.map((p) => ({ doId: p.doId, itemCode: p.itemCode, qty: p.qty, steps: stockPathSteps(p, refs) })),
      grns: [...grnRefs.values()],
      pos: [...poRefs.values()],
      pis,
      grnPoId,
      failed: false,
    };
  } catch (e) {
    console.error('[document-flow] stock path read failed:', e instanceof Error ? e.message : e);
    return { ...empty, failed: true };
  }
}

const MAX_HOPS = 8;

/**
 * The DOs that drew units first received on the given GRNs (one company), through
 * any number of stock transfers: the reverse of loadStockPaths. A transfer's lot
 * is followed only when it is the same item, variant and batch as the lot the
 * transfer drew. Throws on a failed read.
 */
export async function loadDoIdsFromGrnLots(sb: Sb, companyId: number, grnIds: readonly string[]): Promise<string[]> {
  return loadDoIdsFromLots(sb, companyId, 'GRN', grnIds);
}

export type LotSourceDocType = 'GRN' | 'STOCK_TRANSFER' | 'ADJUSTMENT' | 'PC_RECEIVE';

/** The DOs that drew units first put into stock by the given documents of one source type, through any number of later stock transfers. Throws on a failed read. */
export async function loadDoIdsFromLots(sb: Sb, companyId: number, sourceDocType: LotSourceDocType, docIds: readonly string[]): Promise<string[]> {
  if (docIds.length === 0) return [];
  type LotRow = { id: string; item_code: string; variant_key: string | null; batch_no: string | null; source_doc_id: string | null };
  const vk = (v: string | null | undefined) => (v ?? '').trim();
  const bt = (v: string | null | undefined) => (v ?? '').trim();
  let frontier = await readIn<LotRow>(sb, companyId, 'inventory_lots', 'id, item_code, variant_key, batch_no, source_doc_id', 'source_doc_id', [...docIds], sourceDocType);
  const seen = new Set(frontier.map((l) => l.id));
  const doIds = new Set<string>();
  for (let hop = 0; hop < MAX_HOPS && frontier.length > 0; hop++) {
    const byId = new Map(frontier.map((l) => [l.id, l]));
    type ConsRow = { lot_id: string; source_doc_type: string | null; source_doc_id: string | null };
    const cons = await readCompanyLotConsumptions<ConsRow>(sb, companyId, 'id, lot_id, source_doc_type, source_doc_id', 'lot_id', [...byId.keys()], null);
    const wanted = new Map<string, Set<string>>();
    for (const c of cons) {
      const t = (c.source_doc_type ?? '').toUpperCase();
      if (!c.source_doc_id) continue;
      if (t === 'DO') doIds.add(c.source_doc_id);
      else if (t === 'STOCK_TRANSFER') {
        const l = byId.get(c.lot_id);
        if (!l) continue;
        const set = wanted.get(c.source_doc_id) ?? new Set<string>();
        set.add(`${l.item_code}|${vk(l.variant_key)}|${bt(l.batch_no)}`);
        wanted.set(c.source_doc_id, set);
      }
    }
    if (wanted.size === 0) break;
    const children = await readIn<LotRow>(sb, companyId, 'inventory_lots', 'id, item_code, variant_key, batch_no, source_doc_id', 'source_doc_id', [...wanted.keys()], 'STOCK_TRANSFER');
    frontier = children.filter((l) => !seen.has(l.id)
      && !!l.source_doc_id && !!wanted.get(l.source_doc_id)?.has(`${l.item_code}|${vk(l.variant_key)}|${bt(l.batch_no)}`));
    for (const l of frontier) seen.add(l.id);
  }
  return [...doIds];
}
