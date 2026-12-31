import { fmtDate } from '../shared/format';
import { scopeToCompany } from './companyScope';
import { paginateAll } from './paginate-all';


type CompanyScopeCtx = Parameters<typeof scopeToCompany>[1];
type Receipt = { id: string; grn_number: string; received_at: string | null; status: string | null; delivery_note_ref: string | null };

/** Capitals, spaces and leading or trailing marks do not count: "#DO 7." is "do7". */
export const supplierDoKey = (v: unknown): string =>
  (typeof v === 'string' ? v : '').toUpperCase().replace(/\s+/g, '').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

const NAMED = 2;

/** A supplier's delivery order number already on another of its receipts usually means one delivery keyed in twice, which books stock and bill twice. One delivery order can truly belong to two receipts, so this only asks: `receiveAnyway: true` saves. */
export async function supplierDoReceivedTwice(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  c: CompanyScopeCtx,
  supplierId: unknown,
  doNo: unknown,
  exceptGrnId: string | null = null,
): Promise<{ status: 409 | 503; body: Record<string, unknown> } | null> {
  const wanted = supplierDoKey(doNo);
  if (!wanted || typeof supplierId !== 'string' || !supplierId) return null;
  const { data, error } = await paginateAll<Receipt>((from, to) => scopeToCompany(sb.from('grns')
    .select('id, grn_number, received_at, status, delivery_note_ref')
    .eq('supplier_id', supplierId)
    .not('delivery_note_ref', 'is', null), c)
    .order('id').range(from, to));
  if (error) {
    return { status: 503, body: { error: 'supplier_do_unavailable', message: 'Nothing was saved: the other receipts of this supplier could not be read to check its delivery order number. Please try again.' } };
  }
  const receipts = (data ?? [])
    .filter((r) => r.id !== exceptGrnId && String(r.status ?? '').toUpperCase() !== 'CANCELLED' && supplierDoKey(r.delivery_note_ref) === wanted)
    .sort((a, b) => a.grn_number.localeCompare(b.grn_number));
  if (receipts.length === 0) return null;
  const named = receipts.slice(0, NAMED).map((r) => (r.received_at ? `${r.grn_number} (${fmtDate(r.received_at)})` : r.grn_number)).join(', ');
  const more = receipts.length > NAMED ? ` and ${receipts.length - NAMED} more` : '';
  return {
    status: 409,
    body: {
      error: 'supplier_do_received_twice',
      message: `This supplier's delivery order number is already on ${named}${more}. Nothing was saved.`,
      receipts: receipts.map((r) => r.grn_number),
    },
  };
}
