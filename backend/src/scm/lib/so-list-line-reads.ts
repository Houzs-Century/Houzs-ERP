import { scopeToCompany, type CompanyScopeCtx } from './companyScope';
import { bindingsFor } from './autocount-outbox';
import { lookupByIds } from './document-line-export';
import { chunkIn } from './paginate-all';
import { pageWithTruncation } from './outstanding-po-lines';

type Res<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
export type Q = {
  select(cols: string): Q;
  order(col: string, opts: { ascending: boolean; nullsFirst?: boolean }): Q;
  in(col: string, vals: string[]): Q;
  eq(col: string, val: unknown): Q;
  not(col: string, op: string, val: unknown): Q;
  range(from: number, to: number): Res<unknown>;
};
export type Sb = { from(table: string): Q };

export const SO_LINE_READ_COLS =
  'id, doc_no, line_no, created_at, item_code, description, description2, variants, remark, item_group, uom, ' +
  'location, warehouse_id, qty, stock_status, unit_price_sen, discount_sen, total_sen, line_delivery_date';

const BY_ID_LIMIT = 1000;

export async function readLinkedToLines<T extends { so_item_id: string | null }>(
  lineIds: string[],
  base: () => Q,
): Promise<{ data: T[]; error: string | null }> {
  if (lineIds.length <= BY_ID_LIMIT) {
    const r = await chunkIn<T>(lineIds, (batch, from, to) =>
      base().in('so_item_id', batch).order('id', { ascending: true }).range(from, to) as Res<never>);
    return { data: r.data, error: r.error ? r.error.message : null };
  }
  const wanted = new Set(lineIds);
  const r = await pageWithTruncation<T>((from, to) =>
    base().not('so_item_id', 'is', null).order('id', { ascending: true }).range(from, to));
  if (r.error) return { data: [], error: r.error.message };
  if (r.truncated) return { data: [], error: 'more linked lines than one export can read' };
  return { data: (r.data ?? []).filter((x) => !!x.so_item_id && wanted.has(x.so_item_id)), error: null };
}

export type LinkedDo = { id: string; do_number: string | null; status: string | null };
export type LinkedDoLine = { id: string; so_item_id: string | null; qty: number | null; delivery_order_id: string | null };
export type LinkedPoLine = { so_item_id: string | null; delivery_date: string | null; po_number: string | null };
type Read<T> = { data: T; error: string | null };

/** The delivery orders these lines sit on; `known` are ones already read, so only the rest are asked for. */
export async function readLinkedDos(
  sb: Sb,
  c: CompanyScopeCtx,
  doLines: readonly LinkedDoLine[],
  known: ReadonlyMap<string, LinkedDo>,
): Promise<Read<Map<string, LinkedDo>>> {
  const ids = new Set(doLines.map((l) => l.delivery_order_id));
  const read = await lookupByIds<LinkedDo>(
    [...ids].filter((id) => !!id && !known.has(id)),
    (batch, from, to) => scopeToCompany(sb.from('delivery_orders').select('id, do_number, status'), c)
      .in('id', batch).order('id', { ascending: true }).range(from, to) as Res<never>);
  return { data: new Map([...known, ...read.byId]), error: read.error };
}

/** The lines' purchase order lines with a live purchase order's number. */
export async function readLinkedPoLines(sb: Sb, c: CompanyScopeCtx, lineIds: string[]): Promise<Read<LinkedPoLine[]>> {
  type PoLine = { id: string; so_item_id: string | null; purchase_order_id: string | null; delivery_date: string | null };
  const poLines = await readLinkedToLines<PoLine>(lineIds, () =>
    scopeToCompany(sb.from('purchase_order_items').select('id, so_item_id, purchase_order_id, delivery_date'), c));
  if (poLines.error) return { data: [], error: `purchase order lines: ${poLines.error}` };
  const pos = await lookupByIds<{ id: string; po_number: string | null; status: string | null }>(
    poLines.data.map((l) => l.purchase_order_id),
    (batch, from, to) => scopeToCompany(sb.from('purchase_orders').select('id, po_number, status'), c)
      .in('id', batch).order('id', { ascending: true }).range(from, to) as Res<never>);
  if (pos.error) return { data: [], error: `purchase orders: ${pos.error}` };
  const live = poLines.data.flatMap((l) => {
    const p = l.purchase_order_id ? pos.byId.get(l.purchase_order_id) : undefined;
    if (!p || String(p.status ?? '').toUpperCase() === 'CANCELLED') return [];
    return [{ so_item_id: l.so_item_id, delivery_date: l.delivery_date, po_number: p.po_number }];
  });
  return { data: live, error: null };
}

export async function readLineStaff(sb: Sb, rows: ReadonlyArray<{ salesperson_id?: unknown }>): Promise<Read<Map<string, { id: string; name: string | null }>>> {
  const r = await lookupByIds<{ id: string; name: string | null }>(
    rows.map((x) => (x.salesperson_id as string | null | undefined) ?? null),
    (batch, from, to) => sb.from('staff').select('id, name')
      .in('id', batch).order('id', { ascending: true }).range(from, to) as Res<never>);
  return { data: r.byId, error: r.error };
}

export async function readLineBindings(sb: Sb, c: CompanyScopeCtx, codes: string[]): Promise<Read<Map<string, string>>> {
  try {
    return { data: await bindingsFor(sb as never, (c.get('companyId') as number | undefined) ?? null, codes), error: null };
  } catch (e) {
    return { data: new Map(), error: (e as Error).message };
  }
}
