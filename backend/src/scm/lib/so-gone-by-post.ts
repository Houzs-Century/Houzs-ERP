import { isServiceLine } from '../shared/service-sku';
import { scopeToAllowedCompanies, type CompanyScopeCtx } from './companyScope';
import { isPostageDo, lorryDosOnly } from './delivery-type';
import { chunkIn } from './paginate-all';
import { readFailureError } from './read-failure';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
type Sb = any;
type One<T> = T | T[] | null;
type Parent = One<{ status: string | null; delivery_type: string | null }>;
type DoLine = { id: string; so_item_id: string; qty: number | null; parent: Parent };
type SoLine = { id: string; doc_no: string; item_group: string | null; item_code: string | null; qty: number | null };
type Return = { do_item_id: string | null; qty_returned: number | null; parent: One<{ status: string | null }> };

const one = <T>(v: One<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v);
const live = (p: { status: string | null } | null): boolean => !!p && String(p.status ?? '').toUpperCase() !== 'CANCELLED';

type Read = Parameters<typeof chunkIn>[1];
async function rows<T>(values: readonly string[], read: Read): Promise<T[]> {
  const r = await chunkIn<T>([...values], read as Parameters<typeof chunkIn<T>>[1]);
  if (r.error) throw readFailureError('postage_orders', r.error, { in_list_size: values.length });
  if (r.truncated) throw new Error('too many rows to read in full');
  return r.data;
}

/**
 * Which of these sales orders go wholly by courier, so the company's lorries have
 * nothing to bring (spx-03): goods on a postage DO that is not cancelled, no lorry
 * DO, and no goods left on no DO. Service lines are not goods. Goods that came back
 * on a delivery return count as left. A postage DO can hold goods of several orders,
 * so its lines decide, not its header. BOARD_HEAD_SQL's `by_post` is the same rule.
 * Throws on a failed read.
 */
export async function sosGoneByPost(c: CompanyScopeCtx, sb: Sb, docNos: readonly string[]): Promise<Set<string>> {
  const parcels = await rows<{ item: One<{ doc_no: string }> }>([...new Set(docNos)], (batch, from, to) =>
    scopeToAllowedCompanies(sb.from('delivery_order_items')
      .select('id, item:mfg_sales_order_items!inner(doc_no), parent:delivery_orders!inner(status, delivery_type)'), c)
      .in('item.doc_no', batch).eq('parent.delivery_type', 'POSTAGE').neq('parent.status', 'CANCELLED').order('id').range(from, to));
  const docs = [...new Set(parcels.map((p) => one(p.item)?.doc_no).filter((d): d is string => !!d))];
  if (docs.length === 0) return new Set();

  const [soLines, lorryDos] = await Promise.all([
    rows<SoLine>(docs, (batch, from, to) => scopeToAllowedCompanies(sb.from('mfg_sales_order_items')
      .select('id, doc_no, item_group, item_code, qty'), c).in('doc_no', batch).eq('cancelled', false).order('id').range(from, to)),
    rows<{ so_doc_no: string }>(docs, (batch, from, to) => lorryDosOnly<Sb>(scopeToAllowedCompanies(sb.from('delivery_orders')
      .select('id, so_doc_no'), c).in('so_doc_no', batch).neq('status', 'CANCELLED')).order('id').range(from, to)),
  ]);
  const doLines = (await rows<DoLine>(soLines.map((l) => l.id), (batch, from, to) => scopeToAllowedCompanies(sb.from('delivery_order_items')
    .select('id, so_item_id, qty, parent:delivery_orders(status, delivery_type)'), c).in('so_item_id', batch).order('id').range(from, to)))
    .filter((l) => live(one(l.parent)));
  const back = await rows<Return>(doLines.map((l) => l.id), (batch, from, to) => scopeToAllowedCompanies(sb.from('delivery_return_items')
    .select('do_item_id, qty_returned, parent:delivery_returns(status)'), c).in('do_item_id', batch).order('id').range(from, to));

  const onDo = new Map<string, number>();
  const add = (soItemId: string, qty: number) => onDo.set(soItemId, (onDo.get(soItemId) ?? 0) + qty);
  const docOfLine = new Map(soLines.map((l) => [l.id, l.doc_no]));
  const soItemOfDoLine = new Map(doLines.map((l) => [l.id, l.so_item_id]));
  const byLorry = new Set(lorryDos.map((d) => d.so_doc_no));
  for (const l of doLines) {
    add(l.so_item_id, Number(l.qty ?? 0));
    const doc = docOfLine.get(l.so_item_id);
    if (doc && !isPostageDo(one(l.parent)!)) byLorry.add(doc);
  }
  for (const r of back) {
    const soItemId = r.do_item_id ? soItemOfDoLine.get(r.do_item_id) : undefined;
    if (soItemId && live(one(r.parent))) add(soItemId, -Number(r.qty_returned ?? 0));
  }
  const left = new Set(soLines
    .filter((l) => !isServiceLine({ itemGroup: l.item_group, itemCode: l.item_code }) && Number(l.qty ?? 0) > (onDo.get(l.id) ?? 0))
    .map((l) => l.doc_no));
  return new Set(docs.filter((d) => !byLorry.has(d) && !left.has(d)));
}

type Draft = { qty: number | null; item: One<{ doc_no: string; cancelled: boolean | null }>; parent: Parent };

/** Goods of these orders on DOs still in draft, per order: what waits for the courier, and what waits for a lorry. Throws on a failed read. */
export async function draftQtyByDoc(c: CompanyScopeCtx, sb: Sb, docNos: readonly string[]): Promise<{ postage: Map<string, number>; lorry: Map<string, number> }> {
  const lines = await rows<Draft>([...new Set(docNos)], (batch, from, to) =>
    scopeToAllowedCompanies(sb.from('delivery_order_items')
      .select('id, qty, item:mfg_sales_order_items!inner(doc_no, cancelled), parent:delivery_orders!inner(status, delivery_type)'), c)
      .in('item.doc_no', batch).eq('item.cancelled', false).eq('parent.status', 'DRAFT').order('id').range(from, to));
  const out = { postage: new Map<string, number>(), lorry: new Map<string, number>() };
  for (const l of lines) {
    const doc = one(l.item)?.doc_no;
    const kind = isPostageDo(one(l.parent)!) ? out.postage : out.lorry;
    if (doc) kind.set(doc, (kind.get(doc) ?? 0) + Number(l.qty ?? 0));
  }
  return out;
}

/** Take the goods waiting on draft postage DOs out of what is left to bring. Two drafts may cover the same goods, so
 *  what a lorry DO in draft holds always stays left. */
export function lessDraftPostage(remainingByDoc: ReadonlyMap<string, number>, postage: ReadonlyMap<string, number>, lorry: ReadonlyMap<string, number>): Map<string, number> {
  return new Map([...remainingByDoc].map(([doc, qty]) => [doc, Math.max(qty - (postage.get(doc) ?? 0), Math.min(qty, lorry.get(doc) ?? 0))]));
}

/** An order's lines without the goods a postage DO took: what one row of the whole order has for a lorry. Goods that came
 *  back count as left, and what a lorry DO holds always stays. An order gone wholly by courier answers its lines unchanged.
 *  Throws on a failed read. */
export async function linesNotPosted<T extends { id: string; qty: number | null }>(c: CompanyScopeCtx, sb: Sb, lines: readonly T[]): Promise<T[]> {
  const doLines = await rows<DoLine>(lines.map((l) => l.id), (batch, from, to) => scopeToAllowedCompanies(sb.from('delivery_order_items')
    .select('id, so_item_id, qty, parent:delivery_orders!inner(status, delivery_type)'), c)
    .in('so_item_id', batch).neq('parent.status', 'CANCELLED').order('id').range(from, to));
  const posted = doLines.filter((l) => isPostageDo(one(l.parent)!));
  if (posted.length === 0) return [...lines];
  const back = await rows<Return>(posted.map((l) => l.id), (batch, from, to) => scopeToAllowedCompanies(sb.from('delivery_return_items')
    .select('do_item_id, qty_returned, parent:delivery_returns(status)'), c).in('do_item_id', batch).order('id').range(from, to));
  const gone = new Map<string, number>();
  const onLorry = new Map<string, number>();
  const soItemOf = new Map(posted.map((l) => [l.id, l.so_item_id]));
  for (const l of doLines) {
    const kind = isPostageDo(one(l.parent)!) ? gone : onLorry;
    kind.set(l.so_item_id, (kind.get(l.so_item_id) ?? 0) + Number(l.qty ?? 0));
  }
  for (const r of back) {
    const soItemId = r.do_item_id ? soItemOf.get(r.do_item_id) : undefined;
    if (soItemId && live(one(r.parent))) gone.set(soItemId, (gone.get(soItemId) ?? 0) - Number(r.qty_returned ?? 0));
  }
  const left = lines.flatMap((l) => {
    const taken = gone.get(l.id) ?? 0;
    const all = Number(l.qty ?? 0);
    const qty = Math.max(all - taken, Math.min(all, onLorry.get(l.id) ?? 0));
    return taken <= 0 ? [l] : qty > 0 ? [{ ...l, qty }] : [];
  });
  return left.length > 0 ? left : [...lines];
}
