/* The daily delivered sweep (owner 2026-10-27, 2026-12-21): a local order whose delivery day has passed with a driver on it
   turns DELIVERED and gets its sales invoice, dated the delivery day and raised by the system, oldest delivery first. */
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { DELIVER_DUE_ACTOR, deliverDueShippedOrders } from '../src/scm/lib/deliver-due-shipped';
import { deliveredUninvoiced } from '../src/scm/lib/auto-final-invoice';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/lib/staffCompanyScope';

const CO = 2;
const TODAY = '2026-12-21';
const ALL = { stopAt: Infinity, orders: Infinity };
const acct = (code: string, name: string, type: string, over: Row = {}): Row => ({ company_id: CO, account_code: code, account_name: name, account_type: type, parent_code: null, is_active: true, special_type: null, ...over });

type Order = { n: number; day: string; opened?: string; state?: string; driver?: 'do' | 'crew' | 'none'; orderSen?: number };
const no = (n: number) => `2990-SO-2611-00${n}`;

function world(orders: Order[], missing: Record<string, string[]> = {}) {
  return fakeSb({
    accounts: [acct('300-0000', 'ACCOUNT RECEIVEABLE', 'ASSET', { special_type: 'SDC' }), acct('500-0003', 'SALES OF SOFA', 'INCOME')],
    companies: [{ id: CO, code: '2990', name: '2990' }],
    acc_account_roles: [],
    acc_company_settings: [{ company_id: CO, deposit_invoice_enabled: true, deposit_invoice_from: '2026-09-01' }],
    acc_item_group_accounts: [{ company_id: CO, group_code: 'SOFA', sales_account: '500-0003', purchase_account: '601-0003' }],
    mfg_sales_orders: orders.map((o) => ({
      doc_no: no(o.n), company_id: CO, status: 'SHIPPED', version: 1, edit_lease_token: null, edit_lease_expires_at: null,
      customer_state: o.state ?? 'Selangor', customer_country: 'Malaysia', debtor_code: null, debtor_name: `Customer ${o.n}`, customer_id: `cust-${o.n}`,
      total_revenue_sen: o.orderSen ?? 200_000, local_total_sen: o.orderSen ?? 200_000,
    })),
    delivery_orders: orders.map((o) => ({
      id: `do-${o.n}`, company_id: CO, so_doc_no: no(o.n), do_number: `2990-DO-2611-00${o.n}`, status: 'LOADED', debtor_code: null, debtor_name: `Customer ${o.n}`,
      do_date: o.opened ?? o.day, customer_delivery_date: o.day, delivered_at: null, customer_delivered_date: null, driver_id: (o.driver ?? 'do') === 'do' ? 'drv-1' : null,
      migrated_no_stock: false, currency: 'MYR', local_total_sen: 200_000,
    })),
    delivery_order_crew: orders.filter((o) => o.driver === 'crew').map((o) => ({ do_id: `do-${o.n}`, company_id: CO, driver_1_id: null, driver_2_id: null, driver_1_name: 'Ali', driver_2_name: null })),
    delivery_order_items: orders.map((o) => ({
      id: `doi-${o.n}`, company_id: CO, delivery_order_id: `do-${o.n}`, item_code: 'SOFA-3S', item_group: 'sofa', description: '3-seater', uom: 'UNIT', qty: 1, unit_price_sen: 200_000,
      unit_cost_sen: 100_000, discount_sen: 0, divan_price_sen: 0, leg_price_sen: 0, special_order_price_sen: 0, line_no: 1, created_at: '2026-11-01T01:00:00Z',
    })),
    sales_invoices: [], sales_invoice_items: [], sales_invoice_payments: [], mfg_sales_order_payments: [], mfg_so_status_changes: [], mfg_so_audit_log: [],
    acc_deposit_invoices: [], acc_credit_notes: [], journal_entries: [], journal_entry_lines: [], entity_audit_log: [],
  }, missing, [], ['journal_entry_lines']);
}
const statuses = (sb: ReturnType<typeof world>) => Object.fromEntries((sb.tables.mfg_sales_orders as Row[]).map((o) => [o.doc_no, o.status]));
const invoices = (sb: ReturnType<typeof world>) => (sb.tables.sales_invoices as Row[]).map((s) => [s.so_doc_no, s.invoice_date, s.status, s.created_by]);

describe('an SO with a parcel still on its way (Houzs-TMS D3)', () => {
  const parcel = (sb: ReturnType<typeof world>, status: string, over: Row = {}) => {
    (sb.tables.delivery_orders as Row[]).push({ id: 'do-p', company_id: CO, so_doc_no: no(1), do_number: '2990-DO-P', status, delivery_type: 'POSTAGE', driver_id: null, do_date: '2026-12-01', customer_delivery_date: '2026-12-01', ...over });
  };

  test.each(['LOADED', 'IN_TRANSIT'])('the parcel is %s: the lorry day passing does not deliver the SO', async (status) => {
    const sb = world([{ n: 1, day: '2026-12-18' }, { n: 2, day: '2026-12-18' }]);
    parcel(sb, status);
    await deliverDueShippedOrders(sb, TODAY, null, ALL);
    expect(statuses(sb)).toEqual({ [no(1)]: 'SHIPPED', [no(2)]: 'DELIVERED' });
  });

  test.each(['DRAFT', 'CANCELLED', 'DELIVERED'])('a %s parcel holds nothing back', async (status) => {
    const sb = world([{ n: 1, day: '2026-12-18' }]);
    parcel(sb, status);
    await deliverDueShippedOrders(sb, TODAY, null, ALL);
    expect(statuses(sb)).toEqual({ [no(1)]: 'DELIVERED' });
  });

  test.each([['POSTAGE', 'DELIVERED'], ['LORRY', 'SHIPPED'], [null, 'SHIPPED']])('another DO of type %s with a later day: the SO is %s today', async (type, status) => {
    const sb = world([{ n: 1, day: '2026-12-18' }]);
    parcel(sb, 'DELIVERED', { delivery_type: type, do_date: '2026-12-30', customer_delivery_date: '2026-12-30' });
    await deliverDueShippedOrders(sb, TODAY, null, ALL);
    expect(statuses(sb)).toEqual({ [no(1)]: status });
  });

  test('the parcel is under another SO but carries goods of this one', async () => {
    const sb = world([{ n: 1, day: '2026-12-18' }]);
    parcel(sb, 'IN_TRANSIT', { so_doc_no: no(7) });
    (sb.tables as Record<string, Row[]>).mfg_sales_order_items = [{ id: 'soi-1', company_id: CO, doc_no: no(1), item_code: 'PILLOW', qty: 1, cancelled: false }];
    (sb.tables.delivery_order_items as Row[]).push({ id: 'doi-p', company_id: CO, delivery_order_id: 'do-p', so_item_id: 'soi-1', item_code: 'PILLOW', qty: 1 });
    await deliverDueShippedOrders(sb, TODAY, null, ALL);
    expect(statuses(sb)).toEqual({ [no(1)]: 'SHIPPED' });
  });
});

describe('the daily delivered sweep', () => {
  test('delivers and invoices what has arrived, oldest delivery first, dated the delivery day and raised by the system', async () => {
    const sb = world([{ n: 1, day: '2026-12-18' }, { n: 2, day: '2026-11-28', driver: 'crew' }, { n: 3, day: '2026-12-10' }]);
    expect(await deliverDueShippedOrders(sb, TODAY, null, ALL)).toEqual({ scanned: 3, delivered: 3, skipped: 0 });
    expect(Object.values(statuses(sb))).toEqual(['DELIVERED', 'DELIVERED', 'DELIVERED']);
    expect(invoices(sb)).toEqual([
      [no(2), '2026-11-28', 'SENT', SCM_SYSTEM_STAFF_ID],
      [no(3), '2026-12-10', 'SENT', SCM_SYSTEM_STAFF_ID],
      [no(1), '2026-12-18', 'SENT', SCM_SYSTEM_STAFF_ID],
    ]);
    expect((sb.tables.journal_entries as Row[]).filter((j) => j.source_type === 'SI').map((j) => j.entry_date)).toEqual(['2026-11-28', '2026-12-10', '2026-12-18']);
    expect((sb.tables.mfg_so_status_changes as Row[]).map((r) => [r.doc_no, r.from_status, r.to_status, r.company_id])).toEqual([[no(2), 'SHIPPED', 'DELIVERED', CO], [no(3), 'SHIPPED', 'DELIVERED', CO], [no(1), 'SHIPPED', 'DELIVERED', CO]]);
    expect((sb.tables.mfg_so_audit_log as Row[]).map((r) => r.actor_name_snapshot)).toEqual([DELIVER_DUE_ACTOR, DELIVER_DUE_ACTOR, DELIVER_DUE_ACTOR]);
  });

  test('an order whose delivery charges another amount than the order is delivered, and its invoice is left to a person, as the rest of the run leaves it', async () => {
    const sb = world([{ n: 1, day: '2026-12-08', orderSen: 180_000 }, { n: 2, day: '2026-12-10' }]);
    (sb.tables.delivery_orders as Row[]).push({ ...(sb.tables.delivery_orders as Row[])[1], id: 'do-gone', status: 'CANCELLED' });
    expect(await deliverDueShippedOrders(sb, TODAY, null, ALL)).toEqual({ scanned: 2, delivered: 2, skipped: 0 });
    expect(new Set(Object.values(statuses(sb)))).toEqual(new Set(['DELIVERED']));
    expect(invoices(sb)).toEqual([[no(2), '2026-12-10', 'SENT', SCM_SYSTEM_STAFF_ID]]);
    expect(await deliveredUninvoiced(sb, CO)).toMatchObject({ ok: true, orders: [{ docNo: no(1), leftToPerson: 'delivery_price_differs_from_order' }] });
  });

  test('leaves today\'s delivery, one with no driver, and East Malaysia', async () => {
    const sb = world([{ n: 1, day: TODAY }, { n: 2, day: '2026-12-10', driver: 'none' }, { n: 3, day: '2026-12-10', state: 'Sabah' }]);
    expect(await deliverDueShippedOrders(sb, TODAY, null, ALL)).toEqual({ scanned: 2, delivered: 0, skipped: 2 });
    expect(new Set(Object.values(statuses(sb)))).toEqual(new Set(['SHIPPED']));
    expect(invoices(sb)).toEqual([]);
  });

  test('a delivery order opened early waits for the day the delivery is planned for, and the last one planned decides', async () => {
    const sb = world([
      { n: 1, opened: '2026-12-20', day: TODAY }, { n: 2, opened: '2026-12-18', day: '2026-12-20' },
      { n: 3, opened: '2026-12-18', day: '2026-12-28' }, { n: 4, opened: '2026-12-18', day: '2026-12-24' },
    ]);
    const dos = sb.tables.delivery_orders as Row[];
    dos.push({ ...dos[3], id: 'do-4b', do_date: '2026-12-20', customer_delivery_date: '2026-12-20' });
    expect(await deliverDueShippedOrders(sb, TODAY, null, ALL)).toEqual({ scanned: 4, delivered: 1, skipped: 3 });
    expect(statuses(sb)).toEqual({ [no(1)]: 'SHIPPED', [no(2)]: 'DELIVERED', [no(3)]: 'SHIPPED', [no(4)]: 'SHIPPED' });
    expect(invoices(sb)).toEqual([[no(2), '2026-12-20', 'SENT', SCM_SYSTEM_STAFF_ID]]);
  });

  test('starts no new order once its time is up, nor past the number it may take: the oldest go first, the rest tomorrow', async () => {
    const sb = world([{ n: 1, day: '2026-12-10' }, { n: 2, day: '2026-12-08' }, { n: 3, day: '2026-12-12' }]);
    expect(await deliverDueShippedOrders(sb, TODAY, null, { stopAt: Date.now() - 1, orders: 9 })).toEqual({ scanned: 3, delivered: 0, skipped: 3 });
    expect(new Set(Object.values(statuses(sb)))).toEqual(new Set(['SHIPPED']));
    expect(await deliverDueShippedOrders(sb, TODAY, null, { stopAt: Infinity, orders: 2 })).toEqual({ scanned: 3, delivered: 2, skipped: 1 });
    expect(statuses(sb)).toEqual({ [no(1)]: 'DELIVERED', [no(2)]: 'DELIVERED', [no(3)]: 'SHIPPED' });
    expect(await deliverDueShippedOrders(sb, TODAY, null, { stopAt: Infinity, orders: 2 })).toEqual({ scanned: 1, delivered: 1, skipped: 0 });
  });

  test('a read that fails is a failed run, not a quiet day', async () => {
    const sb = world([{ n: 1, day: '2026-12-10' }], { delivery_orders: ['driver_id'] });
    await expect(deliverDueShippedOrders(sb, TODAY, null, ALL)).rejects.toThrow(/deliveries of company 2/);
    expect(statuses(sb)).toEqual({ [no(1)]: 'SHIPPED' });
  });
});
