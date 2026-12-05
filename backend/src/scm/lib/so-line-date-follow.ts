import { readSoLineFreeze } from './downstream-lock';

/** The order's effective delivery date, before line overrides. */
export function headerEffectiveDate(amended: string | null, customer: string | null): string | null {
  return (amended ?? customer ?? null)?.slice(0, 10) ?? null;
}

/** A reschedule moves a line only when the line still carries the order's old date;
 *  a line deliberately dated differently keeps its own date (owner 2026-12-05, option A). */
export function rescheduleFollow(oldDate: string | null, newDate: string | null): { from: string; to: string } | null {
  if (!oldDate || !newDate || oldDate === newDate) return null;
  return { from: oldDate, to: newDate };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- same untyped client as the delivery-planning route
export async function followHeaderReschedule(sb: any, docNo: string, companyId: number, oldDate: string | null, newDate: string | null): Promise<number> {
  const move = rescheduleFollow(oldDate, newDate);
  if (!move) return 0;
  const freezeRead = await readSoLineFreeze(sb, docNo);
  if (!freezeRead.ok || freezeRead.freeze.unlinked) return 0;
  const frozen = [...freezeRead.freeze.frozenLineIds];
  let q = sb.from('mfg_sales_order_items')
    .update({ line_delivery_date: move.to })
    .eq('doc_no', docNo)
    .eq('company_id', companyId)
    .eq('line_delivery_date_overridden', true)
    .eq('line_delivery_date', move.from);
  if (frozen.length > 0) q = q.not('id', 'in', `(${frozen.map((id) => `"${id}"`).join(',')})`);
  const { data, error } = await q.select('id');
  if (error) throw new Error(`line date follow failed: ${error.message}`);
  return ((data as unknown[] | null) ?? []).length;
}
