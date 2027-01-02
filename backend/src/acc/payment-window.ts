import { paginateAll } from '../scm/lib/paginate-all';
import { loadPreviousKeys } from './previous-payments';
import type { resolveRoles } from './rules';

type Sb = Parameters<typeof resolveRoles>[0];
type PaymentRow = Record<string, unknown>;

export const PAYMENT_COLUMNS_SO = 'id, so_doc_no, paid_at, amount_sen, approval_code, method, merchant_provider, collected_by, created_by, account_sheet';
export const PAYMENT_COLUMNS_SI = 'id, sales_invoice_id, paid_at, amount_sen, approval_code, method, merchant_provider, collected_by, created_by, account_sheet';

const shiftDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Every payment both sales panels hold for some days, and the ones marked as previous records. */
export type PaymentWindow = {
  soRows: PaymentRow[];
  siRows: PaymentRow[];
  previousKeys: Set<string>;
};

/** The days a merchant's payments may fall on: the period, widened by its tolerance on each side. */
export const daysWithin = (from: string, to: string, toleranceDays: number): { first: string; last: string } => ({
  first: shiftDays(from, -Math.max(0, toleranceDays)),
  last: shiftDays(to, Math.max(0, toleranceDays)),
});

/** Whether a payment was made on one of those days. */
export const paidWithin = (days: { first: string; last: string }) => (row: PaymentRow): boolean => {
  const day = String(row.paid_at ?? '').slice(0, 10);
  return day >= days.first && day <= days.last;
};

/** Reads the window once, paged. Several merchants' pools can be picked out of one
    window when `toleranceDays` is the widest of theirs. */
export async function loadPaymentWindow(
  sb: Sb, companyId: number, from: string, to: string, toleranceDays: number,
): Promise<{ ok: true; window: PaymentWindow } | { ok: false; reason: string }> {
  const { first, last } = daysWithin(from, to, toleranceDays);
  const read = (table: string, columns: string) => paginateAll<PaymentRow>((lo, hi) => sb
    .from(table).select(columns)
    .eq('company_id', companyId).gte('paid_at', first).lte('paid_at', `${last}T23:59:59.999`)
    .order('id').range(lo, hi));
  const [so, si, previous] = await Promise.all([
    read('mfg_sales_order_payments', PAYMENT_COLUMNS_SO),
    read('sales_invoice_payments', PAYMENT_COLUMNS_SI),
    loadPreviousKeys(sb, companyId),
  ]);
  if (!previous.ok) return previous;
  if (so.error) return { ok: false, reason: `SO payments: ${so.error.message}` };
  if (si.error) return { ok: false, reason: `SI payments: ${si.error.message}` };
  return { ok: true, window: { soRows: so.data ?? [], siRows: si.data ?? [], previousKeys: previous.keys } };
}
