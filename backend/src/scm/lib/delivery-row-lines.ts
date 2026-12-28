import { scopeToAllowedCompanies, type CompanyScopeCtx } from './companyScope';
import { chunkIn } from './paginate-all';
import { liveDosOfSo } from './do-own-date';

type SoLine = { id: string; qty: number | null };
type DoLine = { delivery_order_id: string; so_item_id: string | null; qty: number | null };

/** The goods of one row of a split order: `part` is its delivery order, or BALANCE for what is on no delivery order.
 *  A delivery order whose lines are not linked to the order's lines answers the whole order, as before the split. */
export function rowLines<T extends SoLine>(lines: readonly T[], doLines: readonly DoLine[], part: string): T[] {
  const onPart = new Map<string, number>();
  for (const d of doLines) {
    if (d.so_item_id && (part === 'BALANCE' || d.delivery_order_id === part)) onPart.set(d.so_item_id, (onPart.get(d.so_item_id) ?? 0) + Number(d.qty ?? 0));
  }
  const own = lines.flatMap((l) => {
    const qty = part === 'BALANCE' ? Number(l.qty ?? 0) - (onPart.get(l.id) ?? 0) : onPart.get(l.id) ?? 0;
    return qty > 0 ? [{ ...l, qty }] : [];
  });
  return own.length > 0 ? own : [...lines];
}

/** `rowLines` for one order, reading its live delivery orders' lines. Throws on a failed read. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
export async function linesOfRow<T extends SoLine>(c: CompanyScopeCtx, sb: any, docNo: string, part: string, lines: readonly T[]): Promise<T[]> {
  const live = await liveDosOfSo(c, sb, docNo, 'both');
  const { data, error } = await chunkIn<DoLine>(live.map((d) => d.id), (ids, from, to) =>
    scopeToAllowedCompanies(sb.from('delivery_order_items').select('delivery_order_id, so_item_id, qty').in('delivery_order_id', ids), c).order('id').range(from, to));
  if (error) throw new Error(error.message);
  return rowLines(lines, data, part);
}
