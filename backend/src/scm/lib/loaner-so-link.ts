import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM PostgREST client is untyped at every call site in this tree, rows are read loosely as in lot-reprice.ts.
type Sb = any;

function readIn<T>(sb: Sb, companyId: number, table: string, cols: string, col: string, values: readonly string[], orderCol: string) {
  return chunkIn<T>(values, (batch, from, to) => scopeToCompanyId(sb.from(table).select(cols).in(col, batch), companyId).order(orderCol).range(from, to));
}

/** One CO or CN line linked to the SO line it serves (owner 2026-12-07, loaner). */
export type LoanerLink = {
  kind: 'cn' | 'co';
  docId: string;
  docNo: string;
  docStatus: string | null;
  lineId: string;
  itemCode: string;
  description: string | null;
  qty: number;
  soItemId: string;
  soDocNo: string | null;
  soItemCode: string | null;
};

export type SoLineCandidate = {
  soItemId: string;
  soDocNo: string;
  itemCode: string;
  description: string | null;
  qty: number;
  debtorName: string | null;
};

type Res<T> = { ok: true; rows: T } | { ok: false; message: string };

type CnLine = { id: string; consignment_delivery_order_id: string; item_code: string; description: string | null; qty: number | null; so_item_id: string | null };
type CoLine = { id: string; doc_no: string; item_code: string; description: string | null; qty: number | null; so_item_id: string | null };
type SoLine = { id: string; doc_no: string; item_code: string; description: string | null; qty: number | null };

/**
 * PURE. CN and CO lines as loaner links, named by their documents and the SO
 * line each serves. Lines whose document or SO line is not in the maps (another
 * company, deleted) are dropped. A cancelled CN is not "out on loan".
 */
export function toLoanerLinks(
  cnLines: readonly CnLine[],
  coLines: readonly CoLine[],
  cnHeads: ReadonlyMap<string, { do_number: string | null; status: string | null }>,
  coHeads: ReadonlyMap<string, { status: string | null }>,
  soLines: ReadonlyMap<string, SoLine>,
): LoanerLink[] {
  const out: LoanerLink[] = [];
  for (const l of cnLines) {
    const h = cnHeads.get(l.consignment_delivery_order_id);
    const so = l.so_item_id ? soLines.get(l.so_item_id) : undefined;
    if (!h || !l.so_item_id || !so || (h.status ?? '').toUpperCase() === 'CANCELLED') continue;
    out.push({
      kind: 'cn', docId: l.consignment_delivery_order_id, docNo: h.do_number ?? l.consignment_delivery_order_id, docStatus: h.status,
      lineId: l.id, itemCode: l.item_code, description: l.description, qty: Number(l.qty ?? 0),
      soItemId: l.so_item_id, soDocNo: so.doc_no, soItemCode: so.item_code,
    });
  }
  for (const l of coLines) {
    const h = coHeads.get(l.doc_no);
    const so = l.so_item_id ? soLines.get(l.so_item_id) : undefined;
    if (!h || !l.so_item_id || !so || (h.status ?? '').toUpperCase() === 'CANCELLED') continue;
    out.push({
      kind: 'co', docId: l.doc_no, docNo: l.doc_no, docStatus: h.status,
      lineId: l.id, itemCode: l.item_code, description: l.description, qty: Number(l.qty ?? 0),
      soItemId: l.so_item_id, soDocNo: so.doc_no, soItemCode: so.item_code,
    });
  }
  return out.sort((a, b) => a.kind.localeCompare(b.kind) || a.docNo.localeCompare(b.docNo) || a.itemCode.localeCompare(b.itemCode));
}

const CN_COLS = 'id, consignment_delivery_order_id, item_code, description, qty, so_item_id';
const CO_COLS = 'id, doc_no, item_code, description, qty, so_item_id';

async function finish(
  sb: Sb, companyId: number, cn: CnLine[], co: CoLine[],
): Promise<Res<LoanerLink[]>> {
  const cnIds = [...new Set(cn.map((l) => l.consignment_delivery_order_id))];
  const coDocs = [...new Set(co.map((l) => l.doc_no))];
  const soIds = [...new Set([...cn, ...co].map((l) => l.so_item_id).filter((x): x is string => !!x))];
  const [cnH, coH, so] = await Promise.all([
    readIn(sb, companyId, 'consignment_delivery_orders', 'id, do_number, status', 'id', cnIds, 'id'),
    readIn(sb, companyId, 'consignment_sales_orders', 'doc_no, status', 'doc_no', coDocs, 'doc_no'),
    readIn(sb, companyId, 'mfg_sales_order_items', 'id, doc_no, item_code, description, qty', 'id', soIds, 'id'),
  ]);
  const err = cnH.error ?? coH.error ?? so.error;
  if (err) return { ok: false, message: err.message };
  return {
    ok: true,
    rows: toLoanerLinks(
      cn, co,
      new Map((cnH.data as Array<{ id: string; do_number: string | null; status: string | null }>).map((h) => [h.id, h])),
      new Map((coH.data as Array<{ doc_no: string; status: string | null }>).map((h) => [h.doc_no, h])),
      new Map((so.data as SoLine[]).map((s) => [s.id, s])),
    ),
  };
}

/** Loaner lines (CN and CO) serving any line of these Sales Orders. */
export async function loanerLinksForSos(sb: Sb, companyId: number, soDocNos: readonly string[]): Promise<Res<LoanerLink[]>> {
  if (soDocNos.length === 0) return { ok: true, rows: [] };
  const { data: soItems, error } = await readIn<{ id: string }>(sb, companyId, 'mfg_sales_order_items', 'id', 'doc_no', soDocNos, 'id');
  if (error) return { ok: false, message: error.message };
  const ids = (soItems as Array<{ id: string }>).map((r) => r.id);
  if (ids.length === 0) return { ok: true, rows: [] };
  const [cn, co] = await Promise.all([
    readIn(sb, companyId, 'consignment_delivery_order_items', CN_COLS, 'so_item_id', ids, 'id'),
    readIn(sb, companyId, 'consignment_sales_order_items', CO_COLS, 'so_item_id', ids, 'id'),
  ]);
  const e2 = cn.error ?? co.error;
  if (e2) return { ok: false, message: e2.message };
  return finish(sb, companyId, cn.data as CnLine[], co.data as CoLine[]);
}

/** Loaner links of one Consignment Note's or Consignment Order's lines. */
export async function loanerLinksForDoc(sb: Sb, companyId: number, kind: 'cn' | 'co', id: string): Promise<Res<LoanerLink[]>> {
  const res = kind === 'cn'
    ? await scopeToCompanyId(sb.from('consignment_delivery_order_items').select(CN_COLS).eq('consignment_delivery_order_id', id), companyId)
    : await scopeToCompanyId(sb.from('consignment_sales_order_items').select(CO_COLS).eq('doc_no', id), companyId);
  if (res.error) return { ok: false, message: res.error.message };
  const rows = (res.data ?? []) as Array<CnLine & CoLine>;
  return kind === 'cn' ? finish(sb, companyId, rows, []) : finish(sb, companyId, [], rows);
}

/** Sales Order lines (not cancelled) a loaner line could serve: by SO number / customer text, or by item code. */
export async function soLineCandidates(sb: Sb, companyId: number, q: string, itemCode: string | null): Promise<Res<SoLineCandidate[]>> {
  const text = q.trim().replace(/[,%()*]/g, ' ').trim();
  let heads = scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, debtor_name, status'), companyId)
    .neq('status', 'CANCELLED');
  if (text) heads = heads.or(`doc_no.ilike.%${text}%,debtor_name.ilike.%${text}%`);
  if (!text && !itemCode) return { ok: true, rows: [] };
  const { data: hs, error } = await heads.order('doc_no', { ascending: false }).limit(text ? 30 : 300);
  if (error) return { ok: false, message: error.message };
  const nameByDoc = new Map(((hs ?? []) as Array<{ doc_no: string; debtor_name: string | null }>).map((h) => [h.doc_no, h.debtor_name]));
  if (nameByDoc.size === 0) return { ok: true, rows: [] };
  let lines = scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no, item_code, description, qty').in('doc_no', [...nameByDoc.keys()]), companyId);
  if (itemCode && !text) lines = lines.eq('item_code', itemCode);
  const { data: ls, error: lErr } = await lines.limit(200);
  if (lErr) return { ok: false, message: lErr.message };
  return {
    ok: true,
    rows: ((ls ?? []) as SoLine[])
      .map((l) => ({ soItemId: l.id, soDocNo: l.doc_no, itemCode: l.item_code, description: l.description, qty: Number(l.qty ?? 0), debtorName: nameByDoc.get(l.doc_no) ?? null }))
      .sort((a, b) => Number(b.itemCode === itemCode) - Number(a.itemCode === itemCode) || b.soDocNo.localeCompare(a.soDocNo)),
  };
}

/** The SO line each Consignment Order line serves, so a CN made from it inherits the link. */
export async function soItemIdsOfOrderLines(sb: Sb, companyId: number | null, coLineIds: ReadonlyArray<string | null | undefined>): Promise<Map<string, string>> {
  const ids = [...new Set(coLineIds.filter((x): x is string => !!x))];
  if (companyId == null || ids.length === 0) return new Map();
  const { data, error } = await readIn(sb, companyId, 'consignment_sales_order_items', 'id, so_item_id', 'id', ids, 'id');
  if (error) return new Map();
  return new Map((data as Array<{ id: string; so_item_id: string | null }>)
    .filter((r) => !!r.so_item_id).map((r) => [r.id, r.so_item_id!]));
}

/** PURE. A CN line row with the SO line its Consignment Order line serves. */
export function withServedSoLine<T extends { consignment_so_item_id?: unknown }>(row: T, servesByOrderItem: ReadonlyMap<string, string>): T & { so_item_id: string | null } {
  const coLine = typeof row.consignment_so_item_id === 'string' ? row.consignment_so_item_id : null;
  return { ...row, so_item_id: coLine ? (servesByOrderItem.get(coLine) ?? null) : null };
}

export type LoanerDocLine = {
  lineId: string;
  itemCode: string;
  description: string | null;
  qty: number;
  soItemId: string | null;
  soDocNo: string | null;
  soItemCode: string | null;
};

/** Every line of one CN / CO with the SO line it serves (null = not linked), for the detail pages. */
export async function loanerDocLines(sb: Sb, companyId: number, kind: 'cn' | 'co', id: string): Promise<Res<LoanerDocLine[]>> {
  const res = kind === 'cn'
    ? await scopeToCompanyId(sb.from('consignment_delivery_order_items').select(CN_COLS).eq('consignment_delivery_order_id', id), companyId)
    : await scopeToCompanyId(sb.from('consignment_sales_order_items').select(CO_COLS).eq('doc_no', id), companyId);
  if (res.error) return { ok: false, message: res.error.message };
  const rows = (res.data ?? []) as Array<{ id: string; item_code: string; description: string | null; qty: number | null; so_item_id: string | null }>;
  const soIds = [...new Set(rows.map((r) => r.so_item_id).filter((x): x is string => !!x))];
  const so = await readIn(sb, companyId, 'mfg_sales_order_items', 'id, doc_no, item_code', 'id', soIds, 'id');
  if (so.error) return { ok: false, message: so.error.message };
  const soById = new Map((so.data as Array<{ id: string; doc_no: string; item_code: string }>).map((r) => [r.id, r]));
  return {
    ok: true,
    rows: rows.map((r) => {
      const s = r.so_item_id ? soById.get(r.so_item_id) : undefined;
      return { lineId: r.id, itemCode: r.item_code, description: r.description, qty: Number(r.qty ?? 0), soItemId: s ? r.so_item_id : null, soDocNo: s?.doc_no ?? null, soItemCode: s?.item_code ?? null };
    }),
  };
}

/** PURE. Each document's distinct Sales Order numbers, in first-seen order, from its lines' links. */
export function groupLinkedSoDocNos(
  lines: ReadonlyArray<{ doc: string; so_item_id: string | null }>,
  soDocByItem: ReadonlyMap<string, string>,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const l of lines) {
    const so = l.so_item_id ? soDocByItem.get(l.so_item_id) : undefined;
    if (!so) continue;
    const list = out.get(l.doc) ?? [];
    if (!list.includes(so)) list.push(so);
    out.set(l.doc, list);
  }
  return out;
}

/** The Sales Orders each listed CN (by id) or CO (by doc no) already serves, for the list menus. */
export async function linkedSoDocNosByDoc(sb: Sb, companyId: number, kind: 'cn' | 'co', docKeys: readonly string[]): Promise<Res<Map<string, string[]>>> {
  if (docKeys.length === 0) return { ok: true, rows: new Map() };
  const parentCol = kind === 'cn' ? 'consignment_delivery_order_id' : 'doc_no';
  const table = kind === 'cn' ? 'consignment_delivery_order_items' : 'consignment_sales_order_items';
  const lines = await readIn<Record<string, string | null>>(sb, companyId, table, `id, ${parentCol}, so_item_id`, parentCol, docKeys, 'id');
  if (lines.error) return { ok: false, message: lines.error.message };
  const rows = (lines.data as Array<Record<string, string | null>>)
    .map((r) => ({ doc: String(r[parentCol] ?? ''), so_item_id: r.so_item_id ?? null }))
    .filter((r) => r.so_item_id);
  const soIds = [...new Set(rows.map((r) => r.so_item_id as string))];
  const so = await readIn<{ id: string; doc_no: string }>(sb, companyId, 'mfg_sales_order_items', 'id, doc_no', 'id', soIds, 'id');
  if (so.error) return { ok: false, message: so.error.message };
  const soDocByItem = new Map((so.data as Array<{ id: string; doc_no: string }>).map((r) => [r.id, r.doc_no]));
  return { ok: true, rows: groupLinkedSoDocNos(rows, soDocByItem) };
}
