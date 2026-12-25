/* The delivery-to-invoice flow after a person cancels what it raised (owner
   2026-12-16): the invoice the flow raised at delivery is cancelled through the
   real status route, the 10:00 catch-up of the next morning leaves it alone,
   and Not yet billed marks the delivery. Undone and delivered again, the order
   is invoiced as usual. The rules alone: src/scm/lib/delivery-invoice-run.test.ts. */

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { invoiceDeliveredOrders } from '../src/scm/lib/auto-final-invoice';
import { sweepDeliveryInvoices } from '../src/scm/lib/delivery-invoice-run';
import { patchSalesInvoiceStatusHandler } from '../src/scm/routes/sales-invoices';
import { unbilledDeliveries } from '../src/scm/routes/unbilled-deliveries';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));

const CO = 2;
const SO = 'TEST-SO-2612-001';
const acct = (code: string, name: string, type: string, over: Row = {}): Row => ({
  company_id: CO, account_code: code, account_name: name, account_type: type, parent_code: null, is_active: true, special_type: null, ...over,
});

function harness() {
  const sb = fakeSb({
    accounts: [acct('300-0000', 'ACCOUNT RECEIVEABLE', 'ASSET', { special_type: 'SDC' }), acct('500-0003', 'SALES OF SOFA', 'INCOME')],
    companies: [{ id: CO, code: 'TEST', name: 'TEST' }],
    acc_company_settings: [{ company_id: CO, deposit_invoice_enabled: true, deposit_invoice_from: '2026-09-01', delivery_invoice_flow_enabled: true, delivery_invoice_flow_from: '2026-12-16' }],
    acc_item_group_accounts: [{ company_id: CO, group_code: 'SOFA', sales_account: '500-0003', purchase_account: '601-0003' }],
    mfg_sales_orders: [{ doc_no: SO, company_id: CO, status: 'DELIVERED', debtor_code: null, debtor_name: 'Customer A', customer_id: 'cust-a' }],
    mfg_sales_order_items: [{ id: 'so-a', company_id: CO, doc_no: SO, qty: 1, total_sen: 200_000, cancelled: false }],
    delivery_orders: [{
      id: 'do-1', company_id: CO, so_doc_no: SO, do_number: 'TEST-DO-2612-001', status: 'DELIVERED', debtor_code: null, debtor_name: 'Customer A',
      customer_delivery_date: '2026-12-16', customer_delivered_date: '2026-12-16', delivered_at: '2026-12-16T06:00:00Z', do_date: '2026-12-16',
      pod_r2_key: 'p/1.jpg', pod_photo_keys: ['p/1.jpg'], currency: 'MYR', migrated_no_stock: false,
    }],
    delivery_order_items: [{
      id: 'di-a', company_id: CO, delivery_order_id: 'do-1', so_item_id: 'so-a', item_code: 'SOFA-3S', item_group: 'sofa', description: '3-seater',
      uom: 'UNIT', qty: 1, unit_price_sen: 200_000, unit_cost_sen: 100_000, discount_sen: 0, line_no: 1, created_at: '2026-12-16T01:00:00Z',
    }],
    sales_invoices: [], sales_invoice_items: [], entity_audit_log: [], journal_entries: [], journal_entry_lines: [],
  }, {}, [], ['journal_entry_lines']);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('user' as never, { id: 'u-fin' } as never);
    c.set('houzsUser' as never, { id: 7, name: 'Finance', permissions: ['*'], permissions_set: new Set(['*']) } as never);
    await next();
  });
  app.patch('/sales-invoices/:id/status', patchSalesInvoiceStatusHandler as never);
  app.route('/unbilled-deliveries', unbilledDeliveries as never);
  const invoices = () => (sb.tables.sales_invoices as Row[]).map((s) => `${s.status} ${s.invoice_date}`);
  const press = async (status: string) => {
    const id = String((sb.tables.sales_invoices as Row[]).at(-1)!.id);
    const r = await app.request(`/sales-invoices/${id}/status`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status }) }, {});
    expect(r.status).toBe(200);
  };
  const notYetBilled = async () => {
    const r = await app.request('/unbilled-deliveries', {}, {});
    expect(r.status).toBe(200);
    return ((await r.json()) as { rows: Row[] }).rows.map((x) => [x.do_number, x.unbilled_sen, x.invoice_cancelled]);
  };
  return { sb, invoices, press, notYetBilled, delivery: () => (sb.tables.delivery_orders as Row[])[0]! };
}

const at = (iso: string) => { vi.setSystemTime(new Date(iso)); };
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); });

describe('an invoice the flow raised and a person cancelled', () => {
  test('is not raised again the next morning, nor by Invoice them now, which says why', async () => {
    const h = harness();
    at('2026-12-16T06:01:00Z');
    expect(await h.notYetBilled()).toEqual([['TEST-DO-2612-001', 200_000, false]]);
    expect((await sweepDeliveryInvoices(h.sb, '2026-12-16')).invoiced).toHaveLength(1);
    expect(h.invoices()).toEqual(['SENT 2026-12-16']);
    expect(await h.notYetBilled()).toEqual([]);
    at('2026-12-16T08:00:00Z');
    await h.press('CANCELLED');

    at('2026-12-17T02:00:00Z');
    expect(await sweepDeliveryInvoices(h.sb, '2026-12-17')).toEqual({ companies: 1, orders: 1, invoiced: [], failed: 0 });
    expect(await invoiceDeliveredOrders(h.sb, CO, 'u-fin', { stopAt: Infinity, orders: Infinity })).toEqual({ ok: true, invoiced: [], skipped: [{ docNo: SO, why: 'invoice_cancelled' }], left: 0 });
    expect(h.invoices()).toEqual(['CANCELLED 2026-12-16']);
    expect(await h.notYetBilled()).toEqual([['TEST-DO-2612-001', 200_000, true]]);

    await h.press('SENT');
    expect(h.invoices()).toEqual(['SENT 2026-12-16']);
    expect((await sweepDeliveryInvoices(h.sb, '2026-12-18')).invoiced).toEqual([]);
  });

  test('is raised again when the delivery was undone and delivered again', async () => {
    const h = harness();
    at('2026-12-16T06:01:00Z');
    await sweepDeliveryInvoices(h.sb, '2026-12-16');
    at('2026-12-16T08:00:00Z');
    await h.press('CANCELLED');
    Object.assign(h.delivery(), { status: 'LOADED', delivered_at: null, customer_delivered_date: null, pod_r2_key: null, pod_photo_keys: [] });
    at('2026-12-17T02:00:00Z');
    expect((await sweepDeliveryInvoices(h.sb, '2026-12-17')).invoiced).toEqual([]);

    Object.assign(h.delivery(), { status: 'DELIVERED', delivered_at: '2026-12-18T05:00:00Z', customer_delivered_date: '2026-12-18', pod_r2_key: 'p/2.jpg', pod_photo_keys: ['p/2.jpg'] });
    at('2026-12-19T02:00:00Z');
    expect((await sweepDeliveryInvoices(h.sb, '2026-12-19')).invoiced).toHaveLength(1);
    expect(h.invoices()).toEqual(['CANCELLED 2026-12-16', 'SENT 2026-12-18']);
  });
});
