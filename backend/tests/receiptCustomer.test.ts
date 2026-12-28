/* The customer details of ONE official receipt (owner 2026-12-28: 只改这张收据; 名字、电话、
   地址, 再加 Email). Pinned:
     • a save writes the receipt's own columns and nothing else: its order, the order's other
       receipts, the payment and its journal stay byte for byte;
     • the Trail row says who, on which receipt, from what to what — and with no such row
       nothing is saved;
     • a field the save does not name is left alone, and so is a value somebody else has
       changed since it was read;
     • cancelled receipts, another company's and callers without the receipts' own key are
       refused, each with a sentence the screen can show. */

import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { fakeRunScmPgCommand } from './lib/fake-scm-command';

vi.mock('../src/scm/lib/pg-supabase-transaction', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runScmPgCommand: fakeRunScmPgCommand,
}));
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { receiptCustomerSave, receiptDetail, receiptsList } from '../src/scm/routes/accounting-receipts';

const CO = 2;
const OTHER = 1;
const ID = 21;

const receipt = (over: Row): Row => ({
  company_id: CO, status: 'FORMAL', payment_source: 'SOPAY', payment_id: 'p-1', doc_no: '2990-SO-2612-900', customer_name: 'Tan Ah Kow',
  customer_phone: null, customer_address: null, customer_email: null, method: 'merchant', amount_sen: 123_400, paid_at: '2026-12-08',
  channel_account_code: '310-0001', issued_at: '2026-12-09T08:00:00Z', issued_by: 'Finance Ana', created_at: '2026-12-08T03:00:00Z', created_by: 'Ivy',
  cancelled_at: null, cancelled_by: null, cancel_reason: null, replaced_by_id: null, ...over,
});
const world = (): Record<string, Row[]> => ({
  acc_official_receipts: [
    receipt({ id: ID, or_number: '2990-HOR-2612-901' }),
    receipt({ id: 22, or_number: '2990-HOR-2612-902', payment_id: 'p-2' }),
    receipt({ id: 23, or_number: '2990-HOR-2612-903', payment_id: 'p-3', status: 'CANCELLED', cancelled_at: '2026-12-15T00:00:00Z' }),
    receipt({ id: 24, or_number: '2990-DraftOR-2612-904', payment_id: 'p-4', status: 'DRAFT', doc_no: '2990-SO-2612-901', customer_name: 'Lim Mei Mei', issued_at: null, issued_by: null }),
    receipt({ id: 70, company_id: OTHER, or_number: 'HC-HOR-2612-070', payment_id: 'x-1' }),
  ],
  mfg_sales_orders: [
    {
      doc_no: '2990-SO-2612-900', company_id: CO, salesperson_id: null, debtor_name: 'Tan Ah Kow', phone: '+60123456789', email: 'ahkow@example.com',
      address1: 'No. 5, Jalan Bunga Raya', address2: 'Taman Bunga', city: 'Puchong', postcode: '47100', customer_state: 'Selangor',
    },
    { doc_no: '2990-SO-2612-901', company_id: CO, salesperson_id: null, debtor_name: 'Lim Mei Mei', phone: '+60198765432', email: null, address1: null, address2: null, city: null, postcode: null, customer_state: null },
  ],
  mfg_sales_order_payments: [{ id: 'p-1', company_id: CO, so_doc_no: '2990-SO-2612-900', paid_at: '2026-12-08', method: 'merchant', amount_sen: 123_400 }],
  journal_entries: [{ id: 'je-1', company_id: CO, je_no: '2990-JE-2612-9900', entry_date: '2026-12-08', source_type: 'SOPAY', source_doc_no: 'p-1', reversed: false, created_at: '2026-12-08T03:00:00Z' }],
  staff: [{ id: 'staff-ana', user_id: 41, name: 'Finance Ana' }],
  entity_audit_log: [],
});

type World = ReturnType<typeof world>;
const harness = (tables: World, over: { perms?: string[]; missing?: Record<string, string[]>; before?: (tables: World, table: string) => void; refused?: Row } = {}) => {
  const sb = fakeSb(tables, over.missing ?? {}, [], ['acc_official_receipts']);
  const from = sb.from;
  sb.from = (table: string) => {
    over.before?.(tables, table);
    const q = from(table);
    return over.refused && table === 'acc_official_receipts' ? Object.assign(q, { update: () => over.refused }) : q;
  };
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('houzsUser' as never, { id: 41, name: 'Finance Ana', permissions_set: new Set(over.perms ?? ['scm.payment_voucher.post']) } as never);
    await next();
  });
  app.get('/receipts', receiptsList as never);
  app.get('/receipts/:id', receiptDetail as never);
  app.patch('/receipts/:id/customer', receiptCustomerSave as never);
  return app;
};
type Body = Record<string, any>;
const send = async (app: Hono, path: string, init?: RequestInit): Promise<{ status: number; body: Body }> => {
  const res = await app.request(path, init);
  return { status: res.status, body: await res.json() as Body };
};
const save = (app: Hono, body: unknown, id = ID) =>
  send(app, `/receipts/${id}/customer`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const row = (t: World, id = ID): Row => t.acc_official_receipts!.find((r) => r.id === id)!;

const ORDERS_ADDRESS = ['No. 5, Jalan Bunga Raya', 'Taman Bunga', '47100 Puchong', 'Selangor'];

describe('a receipt that was never changed reads its order', () => {
  test('phone and address are the order\'s, its Email is not printed, and the order\'s own details ride along', async () => {
    const { body } = await send(harness(world()), `/receipts/${ID}`);
    expect(body.receipt).toMatchObject({ customer_name: 'Tan Ah Kow', phone: '+60123456789', address_lines: ORDERS_ADDRESS, email: null });
    expect(body.orderCustomer).toEqual({ name: 'Tan Ah Kow', phone: '+60123456789', addressLines: ORDERS_ADDRESS, email: 'ahkow@example.com' });
  });

  test('an order that cannot be read is said, not shown as a customer with no phone', async () => {
    const { status, body } = await send(harness(world(), { missing: { mfg_sales_orders: ['phone'] } }), `/receipts/${ID}`);
    expect(status).toBe(500);
    expect(body).toMatchObject({ error: 'load_failed', reason: expect.stringContaining('customer details') });
  });
});

describe('PATCH /accounting/receipts/:id/customer', () => {
  test('all four change on this receipt alone; order, other receipts, payment and journal stay as they were', async () => {
    const t = world();
    const before = copy(t);
    const app = harness(t);
    const { status, body } = await save(app, { name: ' Tan  Ah Kow Sdn Bhd ', phone: '019-876 5432', address: 'Lot 9, Jalan Kilang\n\n  Shah Alam ', email: 'Accounts@Example.com' });
    expect({ status, body }).toEqual({ status: 200, body: { ok: true } });

    expect(row(t)).toEqual({
      ...row(before), customer_name: 'TAN AH KOW SDN BHD', customer_phone: '+60198765432', customer_address: 'LOT 9, JALAN KILANG\nSHAH ALAM', customer_email: 'Accounts@Example.com',
    });
    for (const table of ['mfg_sales_orders', 'mfg_sales_order_payments', 'journal_entries']) expect(t[table]).toEqual(before[table]);
    expect(t.acc_official_receipts!.filter((r) => r.id !== ID)).toEqual(before.acc_official_receipts!.filter((r) => r.id !== ID));

    const detail = await send(app, `/receipts/${ID}`);
    const said = { customer_name: 'TAN AH KOW SDN BHD', phone: '+60198765432', address_lines: ['LOT 9, JALAN KILANG', 'SHAH ALAM'], email: 'Accounts@Example.com' };
    expect(detail.body.receipt).toMatchObject(said);
    expect(detail.body.orderCustomer).toMatchObject({ name: 'Tan Ah Kow', phone: '+60123456789' });
    const list = await send(app, '/receipts?all=1');
    expect(list.body.receipts.find((r: Row) => r.id === ID)).toMatchObject(said);
    expect(list.body.receipts.find((r: Row) => r.id === 22)).toMatchObject({ customer_name: 'Tan Ah Kow', phone: '+60123456789', address_lines: ORDERS_ADDRESS, email: null });
  });

  test('the Trail says who, on which receipt, and each value from what to what', async () => {
    const t = world();
    await save(harness(t), { name: 'Tan Ah Seng', phone: '0198765432', address: 'Lot 9', email: 'a@example.com' });
    expect(t.entity_audit_log).toHaveLength(1);
    expect(t.entity_audit_log![0]).toMatchObject({
      entity_type: 'OFFICIAL_RECEIPT', entity_id: String(ID), entity_doc_no: '2990-HOR-2612-901', company_id: CO, action: 'UPDATE',
      actor_id: 'staff-ana', actor_name_snapshot: 'Finance Ana', status_snapshot: 'FORMAL',
      field_changes: [
        { field: 'customerName', from: 'Tan Ah Kow', to: 'TAN AH SENG' },
        { field: 'phone', from: '+60123456789', to: '+60198765432' },
        { field: 'address', from: ORDERS_ADDRESS.join('\n'), to: 'LOT 9' },
        { field: 'email', from: null, to: 'a@example.com' },
      ],
    });
  });

  test('only what is sent is changed: a new name leaves phone and address following the order', async () => {
    const t = world();
    const app = harness(t);
    await save(app, { name: 'Tan Ah Seng' });
    expect(row(t)).toMatchObject({ customer_name: 'TAN AH SENG', customer_phone: null, customer_address: null, customer_email: null });
    t.mfg_sales_orders![0]!.phone = '+60111111111';
    expect((await send(app, `/receipts/${ID}`)).body.receipt).toMatchObject({ customer_name: 'TAN AH SENG', phone: '+60111111111' });
  });

  test('the order\'s own phone and address again: the receipt goes back to following the order', async () => {
    const t = world();
    const app = harness(t);
    await save(app, { phone: '0198765432', address: 'Lot 9' });
    await save(app, { phone: '012-345 6789', address: ORDERS_ADDRESS.join('\n') });
    expect(row(t)).toMatchObject({ customer_phone: null, customer_address: null });
    expect(t.entity_audit_log!.at(-1)!.field_changes).toEqual([
      { field: 'phone', from: '+60198765432', to: '+60123456789' }, { field: 'address', from: 'LOT 9', to: ORDERS_ADDRESS.join('\n') },
    ]);
  });

  test('a cleared phone, address or Email is left out of the receipt, and stays out', async () => {
    const t = world();
    const app = harness(t);
    await save(app, { email: 'a@example.com' });
    await save(app, { phone: '', address: ' \n ', email: '' });
    expect(row(t)).toMatchObject({ customer_phone: '', customer_address: '', customer_email: null });
    expect((await send(app, `/receipts/${ID}`)).body.receipt).toMatchObject({ phone: null, address_lines: [], email: null });
  });

  test('a draft takes them too', async () => {
    const t = world();
    expect((await save(harness(t), { address: 'Lot 9' }, 24)).status).toBe(200);
    expect(row(t, 24)).toMatchObject({ status: 'DRAFT', customer_address: 'LOT 9', customer_phone: null });
  });

  test('nothing really changed: nothing is written and the Trail stays empty', async () => {
    const t = world();
    const before = copy(t);
    const same = { name: ' Tan Ah Kow ', phone: '012-3456789', address: `${ORDERS_ADDRESS.join('\r\n')}\n`, email: '' };
    expect(await save(harness(t), same)).toEqual({ status: 200, body: { ok: true, unchanged: true } });
    expect(await save(harness(t), {})).toEqual({ status: 200, body: { ok: true, unchanged: true } });
    expect(t).toEqual(before);
  });

  test.each([
    ['a blank name', { name: '  ' }, 'name_required'],
    ['half a phone number', { phone: '01234' }, 'bad_phone'],
    ['two phone numbers', { phone: '012-3456789 / 019-8765432' }, 'bad_phone'],
    ['half an Email', { email: 'ahkow@' }, 'bad_email'],
    ['an address longer than the paper', { address: Array.from({ length: 9 }, (_, i) => `Line ${i + 1}`).join('\n') }, 'too_long_for_paper'],
    ['a name longer than the paper', { name: 'Persatuan '.repeat(40) }, 'too_long_for_paper'],
  ])('%s is refused with a sentence the screen shows, and nothing moves', async (_what, patch, error) => {
    const t = world();
    const before = copy(t);
    const got = await save(harness(t), { email: 'ok@example.com', ...patch });
    expect(got).toMatchObject({ status: 400, body: { error } });
    const said = String(got.body.message);
    expect(said.length).toBeLessThan(200);
    expect(said).not.toMatch(/violates|constraint|null value|column|relation|syntax|PGRST|\b\d{5}\b/i);
    expect(t).toEqual(before);
  });

  test('a receipt already longer than the paper still takes a change that makes it no longer', async () => {
    const t = world();
    t.mfg_sales_orders![0]!.address1 = 'Block A, Level 12, Unit 12-3A, Menara Bunga Raya Permai, Jalan Bunga Raya 3/45, Persiaran Bunga Raya, Seksyen 7';
    t.mfg_sales_orders![0]!.address2 = 'Taman Perindustrian Bunga Raya Permai, Bandar Baru Bunga Raya Permai, Off Lebuhraya Persekutuan Bunga';
    expect((await save(harness(t), { name: 'Tan Ah Lee' })).status).toBe(200);
    expect(await save(harness(t), { email: 'a@example.com' })).toMatchObject({ status: 400, body: { error: 'too_long_for_paper' } });
  });

  test('a cancelled receipt, another company\'s and one that does not exist are refused', async () => {
    const t = world();
    const before = copy(t);
    expect(await save(harness(t), { name: 'New' }, 23)).toMatchObject({ status: 409, body: { error: 'cancelled' } });
    expect(await save(harness(t), { name: 'New' }, 70)).toMatchObject({ status: 404, body: { error: 'not_found' } });
    expect(await save(harness(t), { name: 'New' }, 999)).toMatchObject({ status: 404, body: { error: 'not_found' } });
    expect(t).toEqual(before);
  });

  test('the same key that confirms a receipt\'s money, no other', async () => {
    const t = world();
    const before = copy(t);
    expect((await save(harness(t, { perms: ['scm.payment_voucher.create'] }), { name: 'New' })).status).toBe(403);
    expect(t).toEqual(before);
    expect((await save(harness(t, { perms: ['scm.sales_order.write'] }), { name: 'New' })).status).toBe(200);
  });

  test('without its Trail row nothing is saved', async () => {
    const t = world();
    const app = harness(t, { before: (_tables, table) => { if (table === 'entity_audit_log') throw new Error('the log is away'); } });
    const got = await save(app, { name: 'Tan Ah Seng' });
    expect(got).toMatchObject({ status: 409, body: { error: 'audit_trail_unavailable' } });
    expect(row(t)).toMatchObject({ customer_name: 'Tan Ah Kow' });
  });

  test('somebody else saved the same field in between: this save is refused and says so', async () => {
    const t = world();
    let asked = 0;
    const app = harness(t, { before: (tables, table) => {
      if (table === 'acc_official_receipts' && ++asked === 2) {
        tables.acc_official_receipts = tables.acc_official_receipts!.map((r) => (r.id === ID ? { ...r, customer_phone: '+60155555555' } : r));
      }
    } });
    expect(await save(app, { phone: '0198765432' })).toMatchObject({ status: 409, body: { error: 'changed_meanwhile' } });
    expect(row(t).customer_phone).not.toBe('+60198765432');
    expect(t.entity_audit_log).toEqual([]);
  });

  test('a write the database itself refuses is not blamed on somebody else', async () => {
    const t = world();
    const before = copy(t);
    const refused: Row = { maybeSingle: async () => ({ data: null, error: { message: 'connection lost' } }) };
    for (const step of ['eq', 'neq', 'is', 'select']) refused[step] = () => refused;
    expect(await save(harness(t, { refused }), { name: 'Tan Ah Seng' })).toMatchObject({ status: 500, body: { error: 'command_failed', message: 'The operation was rolled back. Please try again.' } });
    expect(t).toEqual(before);
  });

  test('a receipt from an invoice payment: its name is compared with the invoice\'s', async () => {
    const t = world();
    t.sales_invoices = [{ id: 'si-1', company_id: CO, invoice_number: '2990-SI-2612-009', so_doc_no: '2990-SO-2612-900', debtor_name: 'Tan Trading' }];
    t.acc_official_receipts!.push(receipt({ id: 30, or_number: '2990-HOR-2612-930', payment_source: 'SIPAY', payment_id: 'sp-1', doc_no: 'si-1', customer_name: 'Tan Trading' }));
    const app = harness(t);
    await save(app, { name: 'Tan Trading Sdn Bhd' }, 30);
    const { body } = await send(app, '/receipts/30');
    expect(body.receipt).toMatchObject({ customer_name: 'TAN TRADING SDN BHD', phone: '+60123456789' });
    expect(body.orderCustomer).toMatchObject({ name: 'Tan Trading', phone: '+60123456789' });
  });
});
