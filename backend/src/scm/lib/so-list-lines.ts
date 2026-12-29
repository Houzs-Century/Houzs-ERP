// ----------------------------------------------------------------------------
// so-list-lines — every line of a set of sales orders, as the SO list shows and
// exports them (owner 2026-09-15: the export follows the grid, one row per line,
// values as AutoCount holds them).
//
// ONE reader for both the screen and the file:
//   * GET /mfg-sales-orders?page=  attaches `lines` to the page it returns, so
//     the grid's line columns render;
//   * GET /mfg-sales-orders/export/rows attaches them to EVERY order the list's
//     filter matches (buildSoExportRows below), and the browser writes one row
//     per line with the grid's visible columns.
// Both go through attachSoLines, so a cell on screen and the same cell in the
// file cannot come from two different reads.
//
// A Sales Order has no header uuid: header and lines join on doc_no, and every
// read here carries the company predicate too (CLAUDE.md R105 b).
// ----------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { rowsInCompany, scopeToCompany, type CompanyScopeCtx } from './companyScope';
import { lookupByIds, type ExportWindow } from './document-line-export';
import { chunkIn } from './paginate-all';
import { SO_LINE_READ_COLS, readLineBindings, readLineStaff, readLinkedDos, readLinkedPoLines, readLinkedToLines, type LinkedDoLine, type Sb } from './so-list-line-reads';
import { fromSoList, orderSoList, type SoListRead } from './so-list-read';
import { buildSoListRows, type SoListPrior, type SoListRow } from './so-list-rows';
import { warehouseLabel } from './warehouse-label';
import { doCountsAsDelivered } from '../shared/do-shipped-states';
import { buildVariantSummary } from '../shared/variant-summary';
import { bookSpellingOrOwn } from '../../services/autocount-writeback';
import { LOCATION_MAP } from '../../services/autocount-master-maps';
import { soBookHeaderOf } from './so-book-header';
import { bookLineItem } from '../../services/autocount-book-item';
import { soDeliveredCounts } from './so-deliverable-remaining';
import type { SoListLine } from './so-line-export-columns';

export { SO_LINE_READ_COLS };

type LineRow = {
  id: string;
  doc_no: string;
  line_no: number | null;
  created_at: string | null;
  item_code: string | null;
  description: string | null;
  description2: string | null;
  variants: unknown;
  remark: string | null;
  item_group: string | null;
  uom: string | null;
  location: string | null;
  warehouse_id: string | null;
  qty: number | string | null;
  stock_status: string | null;
  unit_price_sen: number | string | null;
  discount_sen: number | string | null;
  total_sen: number | string | null;
  line_delivery_date: string | null;
};

type Res<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

const num = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const text = (v: string | null | undefined): string | null => String(v ?? '').trim() || null;
const ymd = (v: string | null | undefined): string | null => text(v)?.slice(0, 10) ?? null;

const byLinePosition = (a: LineRow, b: LineRow): number => {
  const an = a.line_no ?? Infinity;
  const bn = b.line_no ?? Infinity;
  if (an !== bn) return an < bn ? -1 : 1;
  const ac = a.created_at ?? '';
  const bc = b.created_at ?? '';
  if (ac !== bc) return ac < bc ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

/* "Detail Description 2" is the text composed from the line's variants (owner
   2026-09-15: 「description 2就是组成from variant的那个」), the stored text only
   where the variants compose nothing. */
function lineDescription2(itemGroup: string | null, variants: unknown, stored: string | null): string | null {
  const summary = variants && typeof variants === 'object' && !Array.isArray(variants)
    ? buildVariantSummary(itemGroup, variants as Record<string, unknown>).trim()
    : '';
  return summary || text(stored);
}

type HeaderFields = SoListRow & {
  doc_no?: string;
  customer_delivery_date?: string | null;
  agent?: string | null;
  salesperson_id?: string | null;
  venue?: string | null;
  branding?: string | null;
  debtor_code?: string | null;
  sales_location?: string | null;
};

/**
 * Attach `lines` (SoListLine[], printed order) and the order's AutoCount header
 * spellings (SoBookHeader) to each row. `prior` is what buildSoListRows already
 * read for these orders (delivered / returned / remaining, base-table headers,
 * warehouses, and with its `lines` option the lines and what hangs off them);
 * pass null to read them here.
 */
export async function attachSoLines(
  sbIn: unknown,
  c: CompanyScopeCtx,
  rows: HeaderFields[],
  prior: SoListPrior | null,
): Promise<{ error: string | null; lineCount: number }> {
  const sb = sbIn as Sb;
  const docNos = [...new Set(rows.map((r) => r.doc_no).filter((d): d is string => !!d))];
  if (docNos.length === 0) return { error: null, lineCount: 0 };

  const shared = prior?.shared ?? null;
  const lineRead = shared
    ? { data: rowsInCompany(shared.lines.data as unknown as Array<LineRow & { company_id: number | null }>, c) as LineRow[], error: shared.lines.error }
    : await chunkIn<LineRow>(docNos, (batch, from, to) =>
      scopeToCompany(sb.from('mfg_sales_order_items').select(SO_LINE_READ_COLS), c)
        .in('doc_no', batch).order('doc_no', { ascending: true }).order('id', { ascending: true }).range(from, to) as Res<never>);
  if (lineRead.error) return { error: `lines: ${lineRead.error.message}`, lineCount: 0 };
  const all = lineRead.data;
  const lineIds = all.map((l) => l.id);

  const base = prior?.base?.data && !prior.base.error
    ? { data: prior.base.data, error: null }
    : await chunkIn<{ doc_no: string; linked_ac_docno: string | null }>(docNos, (batch, from, to) =>
      scopeToCompany(sb.from('mfg_sales_orders').select('doc_no, linked_ac_docno'), c)
        .in('doc_no', batch).order('doc_no', { ascending: true }).range(from, to) as Res<never>);
  if (base.error) return { error: `sales order headers: ${base.error.message}`, lineCount: 0 };
  const acDocNo = new Map(base.data.map((b) => [b.doc_no, text(b.linked_ac_docno)]));

  let reading = prior?.deliverable ?? null;
  if (!reading) {
    try {
      reading = await soDeliveredCounts(sb, docNos);
    } catch (e) {
      return { error: `delivered quantities: ${(e as Error).message}`, lineCount: 0 };
    }
  }

  const doLinesProm = shared?.doLines
    .then((r) => ({ data: rowsInCompany(r.data, c), error: r.error }))
    ?? readLinkedToLines<LinkedDoLine>(lineIds, () =>
      scopeToCompany(sb.from('delivery_order_items').select('id, so_item_id, qty, delivery_order_id'), c));
  const [doLines, poLines, staff, bindings] = await Promise.all([
    doLinesProm,
    shared?.poLines ?? readLinkedPoLines(sb, c, lineIds),
    shared?.staff ?? readLineStaff(sb, rows),
    shared?.bindings ?? readLineBindings(sb, c, all.map((l) => l.item_code ?? '')),
  ]);
  if (doLines.error) return { error: `delivery order lines: ${doLines.error}`, lineCount: 0 };
  const knownDos = new Map(rowsInCompany(shared?.dos ?? [], c).map((d) => [d.id, d] as const));
  const dos = await readLinkedDos(sb, c, doLines.data, knownDos);
  if (dos.error) return { error: `delivery orders: ${dos.error}`, lineCount: 0 };
  const doNos = new Map<string, Set<string>>();
  const onDo = new Map<string, number>();
  for (const l of doLines.data) {
    const d = l.delivery_order_id ? dos.data.get(l.delivery_order_id) : undefined;
    if (!l.so_item_id || !d || String(d.status ?? '').toUpperCase() === 'CANCELLED') continue;
    if (d.do_number) doNos.set(l.so_item_id, (doNos.get(l.so_item_id) ?? new Set()).add(d.do_number));
    if (!doCountsAsDelivered(d.status)) onDo.set(l.so_item_id, (onDo.get(l.so_item_id) ?? 0) + Number(l.qty ?? 0));
  }

  if (poLines.error) return { error: poLines.error, lineCount: 0 };
  const poNos = new Map<string, Set<string>>();
  const poDate = new Map<string, string>();
  for (const l of poLines.data) {
    if (!l.so_item_id) continue;
    if (l.po_number) poNos.set(l.so_item_id, (poNos.get(l.so_item_id) ?? new Set()).add(l.po_number));
    const dd = ymd(l.delivery_date);
    const cur = poDate.get(l.so_item_id);
    if (dd && (!cur || dd < cur)) poDate.set(l.so_item_id, dd);
  }

  const wh = prior?.warehouses?.data && !prior.warehouses.error
    ? { error: null, byId: new Map(prior.warehouses.data.map((w) => [w.id, w])) }
    : await lookupByIds<{ id: string; code: string | null; name: string | null }>(
      all.map((l) => l.warehouse_id),
      (batch, from, to) => sb.from('warehouses').select('id, code, name')
        .in('id', batch).order('id', { ascending: true }).range(from, to) as Res<never>);
  if (wh.error) return { error: `warehouses: ${wh.error}`, lineCount: 0 };
  if (staff.error) return { error: `staff: ${staff.error}`, lineCount: 0 };
  if (bindings.error) return { error: `item bindings: ${bindings.error}`, lineCount: 0 };

  const byDoc = new Map<string, LineRow[]>();
  for (const l of all) byDoc.set(l.doc_no, [...(byDoc.get(l.doc_no) ?? []), l]);

  for (const r of rows) {
    const docNo = r.doc_no ?? '';
    const inBook = acDocNo.get(docNo) != null;
    const staffName = r.salesperson_id ? text(staff.data.get(r.salesperson_id)?.name) : null;
    const book = soBookHeaderOf(r, acDocNo.get(docNo) ?? null, staffName);
    const lines: SoListLine[] = [...(byDoc.get(docNo) ?? [])].sort(byLinePosition).map((l) => {
      const item = inBook
        ? bookLineItem({ itemCode: l.item_code, description: l.description, category: l.item_group, uom: l.uom }, null, { bindings: bindings.data })
        : null;
      const d = reading.get(l.id);
      const w = l.warehouse_id ? wh.byId.get(l.warehouse_id) : null;
      return {
        id: l.id,
        line_no: l.line_no,
        item_code: item ? item.itemCode : text(l.item_code),
        erp_item_code: text(l.item_code),
        description: item ? item.description : text(l.description),
        description2: lineDescription2(l.item_group, l.variants, l.description2),
        item_group: item ? item.itemGroup : text(l.item_group),
        uom: item ? item.uom : text(l.uom),
        location: bookSpellingOrOwn(warehouseLabel(w) ?? l.location ?? text(r.sales_location), LOCATION_MAP),
        qty: num(l.qty) ?? 0,
        unit_price_sen: num(l.unit_price_sen),
        discount_sen: num(l.discount_sen),
        total_sen: num(l.total_sen),
        delivery_date: ymd(l.line_delivery_date) ?? ymd(r.customer_delivery_date),
        remark: text(l.remark),
        stock_status: text(l.stock_status),
        delivered_qty: d ? d.delivered : null,
        returned_qty: d ? d.returned : null,
        remaining_qty: d ? d.remaining : null,
        on_delivery_order_qty: onDo.get(l.id) ?? 0,
        do_nos: [...(doNos.get(l.id) ?? [])].sort(),
        po_nos: [...(poNos.get(l.id) ?? [])].sort(),
        po_delivery_date: poDate.get(l.id) ?? null,
      };
    });
    Object.assign(r, book, { lines });
  }
  return { error: null, lineCount: all.length };
}

const ROW_PAGE = 100;

export type SoExportRows =
  | { error: string }
  | { error: null; salesOrders: SoListRow[]; total: number; lineCount: number; next: number | null };

/**
 * One WINDOW of the sales orders the list's filter matches, in the list's own
 * row shape — buildSoListRows, the list handler's builder — each carrying
 * `lines`. `next` is the offset of the following window, null after the last.
 */
export async function buildSoExportRows(
  sb: Variables['supabase'],
  c: Context<{ Bindings: Env; Variables: Variables }>,
  read: Extract<SoListRead, { ok: true }>,
  sort: string | null,
  listCols: string,
  window: ExportWindow,
): Promise<SoExportRows> {
  const head = await orderSoList(read.header(fromSoList(sb, listCols)), sort)
    .range(window.offset, window.offset + window.limit - 1);
  if (head.error) return { error: `sales orders: ${head.error.message}` };
  const rows = (head.data ?? []) as unknown as SoListRow[];
  let lineCount = 0;
  for (let i = 0; i < rows.length; i += ROW_PAGE) {
    const page = rows.slice(i, i + ROW_PAGE);
    const prior = await buildSoListRows(sb, c, page, { lines: true });
    const attached = await attachSoLines(sb, c, page, prior);
    if (attached.error) return { error: attached.error };
    lineCount += attached.lineCount;
  }
  return { error: null, salesOrders: rows, total: rows.length, lineCount, next: rows.length === window.limit ? window.offset + window.limit : null };
}
