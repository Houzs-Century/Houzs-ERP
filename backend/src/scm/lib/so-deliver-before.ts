/* eslint-disable @typescript-eslint/no-explicit-any -- the untyped supabase-js client this SCM tree passes around (see companyScope.ts header). */
import { scopeToAllowedCompanies, scopeToCompany, type CompanyScopeCtx } from './companyScope';
import { chunkIn } from './paginate-all';
import { SO_LINK_DEAD_SQL } from './release-so-po-allocations';

/** The earliest non-empty YYYY-MM-DD in `dates`, or null when there is none. */
export function earliestDeliverBefore(dates: Iterable<string | null | undefined>): string | null {
  let best: string | null = null;
  for (const raw of dates) {
    const d = (raw ?? '').slice(0, 10);
    if (!d) continue;
    if (best === null || d < best) best = d;
  }
  return best;
}

/** Deliver Before (`customer_deliver_by_date`) per SO doc number, read under the
 *  active company. Cancelled / closed orders and orders without the date are left
 *  out, so a doc number missing from the map shows blank. */
export async function soDeliverBeforeByDoc(sb: any, c: CompanyScopeCtx, docNos: Iterable<string | null | undefined>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const wanted = [...new Set([...docNos].filter((d): d is string => !!d))];
  if (wanted.length === 0) return out;
  const { data, error } = await chunkIn<{ doc_no: string; customer_deliver_by_date: string | null }>(wanted, (batch, from, to) => scopeToCompany(
    sb.from('mfg_sales_orders').select('doc_no, customer_deliver_by_date'), c,
  ).in('doc_no', batch).not('status', 'in', SO_LINK_DEAD_SQL).order('doc_no').range(from, to));
  if (error) throw new Error(`mfg_sales_orders read failed: ${error.message}`);
  for (const r of data) {
    const d = earliestDeliverBefore([r.customer_deliver_by_date]);
    if (d) out.set(r.doc_no, d);
  }
  return out;
}

/** SO doc number of each SO line id. */
async function soDocBySoItem(sb: any, soItemIds: Iterable<string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(soItemIds)];
  if (ids.length === 0) return out;
  const { data, error } = await chunkIn<{ id: string; doc_no: string | null }>(ids, (batch, from, to) =>
    sb.from('mfg_sales_order_items').select('id, doc_no').in('id', batch).order('id').range(from, to));
  if (error) throw new Error(`mfg_sales_order_items read failed: ${error.message}`);
  for (const r of data) if (r.doc_no) out.set(r.id, r.doc_no);
  return out;
}

/** One PO line and the SO lines it is sourced from or allocated to. */
export type PoLineSoLinks = { poItemId: string; soItemIds: Array<string | null | undefined> };

/** The earliest Deliver Before of the SOs behind each PO line. A line with no SO
 *  link, or whose SOs carry no Deliver Before, is absent from the map. */
export async function poLineDeliverBefore(sb: any, c: CompanyScopeCtx, lines: PoLineSoLinks[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const soItemIds = lines.flatMap((l) => l.soItemIds.filter((x): x is string => !!x));
  if (soItemIds.length === 0) return out;
  const docBySoItem = await soDocBySoItem(sb, soItemIds);
  const dateByDoc = await soDeliverBeforeByDoc(sb, c, docBySoItem.values());
  for (const l of lines) {
    const d = earliestDeliverBefore(l.soItemIds.map((id) => (id ? dateByDoc.get(docBySoItem.get(id) ?? '') : null)));
    if (d) out.set(l.poItemId, d);
  }
  return out;
}

/** The earliest Deliver Before of the SOs each PO is linked to (line source
 *  `so_item_id` or an SO allocation), for the PO list. Keyed by PO id. */
export async function poListDeliverBefore(sb: any, c: CompanyScopeCtx, poIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(poIds.filter(Boolean))];
  if (ids.length === 0) return out;
  const { data: items, error: itemErr } = await chunkIn<{ id: string; purchase_order_id: string; so_item_id: string | null }>(ids, (batch, from, to) =>
    sb.from('purchase_order_items').select('id, purchase_order_id, so_item_id').in('purchase_order_id', batch).order('id').range(from, to));
  if (itemErr) throw new Error(`purchase_order_items read failed: ${itemErr.message}`);
  const { data: allocs, error: allocErr } = await chunkIn<{ purchase_order_item_id: string; so_item_id: string | null }>(items.map((i) => i.id), (batch, from, to) =>
    sb.from('purchase_order_item_allocations').select('purchase_order_item_id, so_item_id').in('purchase_order_item_id', batch).order('purchase_order_item_id').range(from, to));
  if (allocErr) throw new Error(`purchase_order_item_allocations read failed: ${allocErr.message}`);
  const lines = poLinesWithAllocations(items, allocs);
  const byLine = await poLineDeliverBefore(sb, c, lines);
  const poByLine = new Map(items.map((i) => [i.id, i.purchase_order_id]));
  const perPo = new Map<string, string[]>();
  for (const [lineId, d] of byLine) {
    const po = poByLine.get(lineId);
    if (po) perPo.set(po, [...(perPo.get(po) ?? []), d]);
  }
  for (const [po, dates] of perPo) {
    const d = earliestDeliverBefore(dates);
    if (d) out.set(po, d);
  }
  return out;
}

/** Each PO line with its own source SO line plus every SO line it is allocated to. */
export function poLinesWithAllocations(
  items: Array<{ id: string; so_item_id?: string | null }>,
  allocs: Array<{ purchase_order_item_id: string; so_item_id: string | null }>,
): PoLineSoLinks[] {
  const allocByLine = new Map<string, string[]>();
  for (const a of allocs) {
    if (!a.so_item_id) continue;
    allocByLine.set(a.purchase_order_item_id, [...(allocByLine.get(a.purchase_order_item_id) ?? []), a.so_item_id]);
  }
  return items.map((i) => ({ poItemId: i.id, soItemIds: [i.so_item_id ?? null, ...(allocByLine.get(i.id) ?? [])] }));
}

/** Stamp `customer_deliver_by_date` on each row from the SO its `so_doc_no` names
 *  (DO list and detail). Display only: a failed read leaves the field blank. */
export async function stampDeliverBeforeFromSo(sb: any, c: CompanyScopeCtx, rows: Array<Record<string, unknown>>): Promise<void> {
  for (const r of rows) r.customer_deliver_by_date = null;
  try {
    const byDoc = await soDeliverBeforeByDoc(sb, c, rows.map((r) => (typeof r.so_doc_no === 'string' ? r.so_doc_no : null)));
    for (const r of rows) r.customer_deliver_by_date = typeof r.so_doc_no === 'string' ? byDoc.get(r.so_doc_no) ?? null : null;
  } catch (e) {
    console.error('[so-deliver-before] Deliver Before read failed, the field shows blank:', e instanceof Error ? e.message : e);
  }
}

/** As {@link stampDeliverBeforeFromSo}, for a read that spans every company the
 *  user may see (`scopeToAllowedCompanies`): each row is matched to the SO of its
 *  own `company_id`, so two companies' equal doc numbers never mix. */
export async function stampDeliverBeforeFromSoAllowed(sb: any, c: CompanyScopeCtx, rows: Array<Record<string, unknown>>): Promise<void> {
  for (const r of rows) r.customer_deliver_by_date = null;
  const key = (company: unknown, doc: unknown) => `${String(company)}|${String(doc)}`;
  const wanted = [...new Set(rows.map((r) => (typeof r.so_doc_no === 'string' && r.so_doc_no ? r.so_doc_no : null)).filter((d): d is string => !!d))];
  if (wanted.length === 0) return;
  try {
    const { data, error } = await chunkIn<{ doc_no: string; company_id: number; customer_deliver_by_date: string | null }>(wanted, (batch, from, to) => scopeToAllowedCompanies(
      sb.from('mfg_sales_orders').select('doc_no, company_id, customer_deliver_by_date'), c,
    ).in('doc_no', batch).not('status', 'in', SO_LINK_DEAD_SQL).order('doc_no').range(from, to));
    if (error) throw new Error(`mfg_sales_orders read failed: ${error.message}`);
    const byKey = new Map<string, string>();
    for (const r of data) {
      const d = earliestDeliverBefore([r.customer_deliver_by_date]);
      if (d) byKey.set(key(r.company_id, r.doc_no), d);
    }
    for (const r of rows) r.customer_deliver_by_date = typeof r.so_doc_no === 'string' ? byKey.get(key(r.company_id, r.so_doc_no)) ?? null : null;
  } catch (e) {
    console.error('[so-deliver-before] Deliver Before read failed, the field shows blank:', e instanceof Error ? e.message : e);
  }
}
