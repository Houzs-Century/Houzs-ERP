import { scopeToCompany, type CompanyScopeCtx } from './companyScope';
import { eager } from './concurrency';
import { PAGE, paginateAfter } from './paginate-all';

export const LISTING_LINE_COLS = `
        id, doc_no, line_date, debtor_code, debtor_name, agent, item_group, item_code,
        description, description2, uom, location, qty, unit_price_sen, discount_sen,
        total_sen, tax_sen, total_inc_sen, venue,
        branding, remark, cancelled, variants, created_at,
        unit_cost_sen, line_cost_sen, line_margin_sen,
        divan_height_inches, leg_height_inches, custom_specials`;

export const LISTING_ORDER_COLS = `
          doc_no, so_date, debtor_code, debtor_name, agent, branding, venue, ref,
          phone, address1, address2, address3, address4,
          currency, status, remark2, remark3, remark4, note,
          sales_exemption_expiry, approval_code,
          local_total_sen, deposit_sen,
          mattress_sofa_sen, bedframe_sen, accessories_sen, others_sen, service_sen,
          mattress_sofa_cost_sen, bedframe_cost_sen, accessories_cost_sen, others_cost_sen, service_cost_sen,
          total_cost_sen, total_margin_sen, margin_pct_basis,
          customer_delivery_date, customer_deliver_by_date, processing_date, target_date,
          customer_state, customer_country, customer_so_no,
          hub_name`;

export const LISTING_PAYMENT_COLS = 'so_doc_no, amount_sen, paid_at, account_sheet, approval_code, collected_by';

type Row = Record<string, unknown>;
type LineRow = Row & { id: string; doc_no: string; line_date: string | null; line_no: number | null };
type OrderRow = Row & { doc_no: string };
type PaymentRow = Row & { id: string; so_doc_no: string };

export type WholeListing =
  | { ok: true; lines: Array<Row & { doc_no: string; mfg_sales_orders: OrderRow }>; payments: PaymentRow[] }
  | { ok: false; reason: string }
  | { ok: 'too_long' };

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Every order line of the company with its order, newest line date first, and
 * the company's order payments by id. Three reads run together and each page
 * starts after the last key it was given; an order's own columns are read once,
 * not once per line. The orders come back in doc_no order, so the database's own
 * text order places the lines. `too_long`: a table has more rows than one paged
 * read returns, and a read by id would drop any of them instead of the oldest.
 */
export async function readWholeListing(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  c: CompanyScopeCtx,
): Promise<WholeListing> {
  const after = <T extends Row>(table: string, cols: string, key: string) => eager(paginateAfter<T>((last) => {
    const q = scopeToCompany(sb.from(table).select(cols), c);
    return (last === null ? q : q.gt(key, last)).order(key).range(0, PAGE - 1);
  }, (r) => String(r[key])));
  const linesRead = after<LineRow>('mfg_sales_order_items', `${LISTING_LINE_COLS}, line_no`, 'id');
  const ordersRead = after<OrderRow>('mfg_sales_orders', LISTING_ORDER_COLS, 'doc_no');
  const paymentsRead = after<PaymentRow>('mfg_sales_order_payments', `id, ${LISTING_PAYMENT_COLS}`, 'id');
  const lines = (await linesRead)();
  const orders = (await ordersRead)();
  const payments = (await paymentsRead)();
  const failed = lines.error ?? orders.error ?? payments.error;
  if (failed) return { ok: false, reason: failed.message };
  if (lines.truncated || orders.truncated || payments.truncated) return { ok: 'too_long' };

  const orderAt = new Map((orders.data ?? []).map((order, place) => [order.doc_no, { order, place }]));
  const placed = (lines.data ?? []).flatMap((line) => {
    const at = orderAt.get(line.doc_no);
    return at ? [{ line, ...at }] : [];
  });
  placed.sort((a, b) =>
    byText(b.line.line_date ?? '~', a.line.line_date ?? '~')
    || b.place - a.place
    || (a.line.line_no ?? Infinity) - (b.line.line_no ?? Infinity) || byText(a.line.id, b.line.id));
  return {
    ok: true,
    lines: placed.map(({ line: { line_no: _lineNo, ...line }, order }) => ({ ...line, mfg_sales_orders: order })),
    payments: payments.data ?? [],
  };
}
