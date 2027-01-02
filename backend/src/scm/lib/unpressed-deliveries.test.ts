import { describe, expect, it } from 'vitest';
import { fakeSb } from './fake-postgrest';
import { loadUnpressedDeliveries, overdue, UNPRESSED_DELIVERIES_SQL, type UnpressedRow } from './unpressed-deliveries';

const P = { companyId: 1, from: '2026-12-26', today: '2027-01-02', salespersonIds: null };

const row = (id: string, over: Partial<UnpressedRow> = {}): UnpressedRow => ({
  id, do_number: `DO-${id}`, so_doc_no: `SO-${id}`, debtor_name: 'Buyer', status: 'LOADED', local_total_sen: 120000,
  do_date: '2026-12-27', customer_delivery_date: '2026-12-29', amended_delivery_date: null, so_amended_delivery_date: null,
  customer_state: 'Selangor', customer_country: 'Malaysia', salesperson_id: 'rep-1',
  driver: 'Driver One', plate: 'AAA1', own_lorry: false, transporter: 'Carrier One', ...over,
});
const ids = (rows: UnpressedRow[], salespersonIds: string[] | null = null) => overdue(rows, { ...P, salespersonIds }).map((r) => r.doId);

describe('overdue', () => {
  it('lists a delivery from the day the flow started up to yesterday', () => {
    const on = (day: string) => row(day, { do_date: day, customer_delivery_date: day });
    expect(ids([on('2026-12-25'), on('2026-12-26'), on('2027-01-01'), on('2027-01-02'), on('2027-01-03')])).toEqual(['2026-12-26', '2027-01-01']);
  });

  it('follows the day its order, or the delivery itself, was moved to', () => {
    expect(ids([row('so-moved-on', { so_amended_delivery_date: '2027-01-08' })])).toEqual([]);
    expect(ids([row('old-so-moved-in', { do_date: '2026-11-20', customer_delivery_date: '2026-11-25', so_amended_delivery_date: '2026-12-30' })])).toEqual(['old-so-moved-in']);
    expect(ids([row('do-moved-back', { amended_delivery_date: '2026-12-24', so_amended_delivery_date: '2026-12-30' })])).toEqual([]);
  });

  it('leaves out East Malaysia and Singapore: their dates are ship-out dates', () => {
    expect(ids([row('a', { customer_state: 'Sabah' }), row('b', { customer_state: 'SARAWAK' }), row('c', { customer_country: 'Singapore' }), row('d')])).toEqual(['d']);
  });

  it('a salesperson sees only their own; everyone else sees all, a delivery with no salesperson too', () => {
    const rows = [row('mine'), row('theirs', { salesperson_id: 'rep-2' }), row('nobody', { salesperson_id: null })];
    expect(ids(rows, ['rep-1'])).toEqual(['mine']);
    expect(ids(rows)).toEqual(['mine', 'nobody', 'theirs']);
  });

  it('oldest day first, with what the office needs to chase it', () => {
    const late = row('1', { customer_delivery_date: '2026-12-31', own_lorry: true, transporter: null, local_total_sen: 0 });
    const list = overdue([late, row('3'), row('2')], P);
    expect(list.map((r) => r.doId)).toEqual(['2', '3', '1']);
    expect(list[2]).toEqual({
      doId: '1', doNumber: 'DO-1', soDocNo: 'SO-1', customer: 'Buyer', status: 'LOADED', dueDay: '2026-12-31',
      amountSen: 0, driver: 'Driver One', lorryPlate: 'AAA1', transporter: null, ownLorry: true,
    });
  });
});

describe('loadUnpressedDeliveries', () => {
  const reads: unknown[][] = [];
  const db = (rows: UnpressedRow[] | Error) => ({
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        all: async <T,>() => {
          reads.push([sql, ...args]);
          if (rows instanceof Error) throw rows;
          return { results: rows as unknown as T[] };
        },
      }),
    }),
  });
  const line = (id: string, doId: string, qty: number) => ({ id, delivery_order_id: doId, so_item_id: `so-${id}`, item_code: 'BED', qty, unit_price_sen: 60000, discount_sen: 0 });
  const world = (over: Record<string, Array<Record<string, unknown>>> = {}) => ({
    delivery_orders: ['open', 'part', 'billed'].map((id) => ({ id, do_number: `DO-${id}`, status: 'LOADED' })),
    delivery_order_items: [line('l1', 'open', 1), line('l2', 'part', 2), line('l3', 'billed', 1)],
    sales_invoice_items: [{ do_item_id: 'l2', qty: 1, sales_invoice_id: 'si' }, { do_item_id: 'l3', qty: 1, sales_invoice_id: 'si' }],
    sales_invoices: [{ id: 'si', status: 'SENT' }],
    delivery_return_items: [], delivery_returns: [],
    ...over,
  });
  const rows = [row('open'), row('part'), row('billed')];

  it('drops a delivery whose every line is on an invoice and keeps one partly invoiced', async () => {
    reads.length = 0;
    const r = await loadUnpressedDeliveries(db(rows), fakeSb(world()), P);
    expect(r.ok && r.rows.map((x) => x.doId)).toEqual(['open', 'part']);
    expect(reads).toEqual([[UNPRESSED_DELIVERIES_SQL, '1', '2026-12-26']]);
  });

  it('a cancelled invoice leaves the delivery to invoice', async () => {
    const r = await loadUnpressedDeliveries(db(rows), fakeSb(world({ sales_invoices: [{ id: 'si', status: 'CANCELLED' }] })), P);
    expect(r.ok && r.rows.map((x) => x.doId)).toEqual(['billed', 'open', 'part']);
  });

  it('a flow that starts today or later has no day passed yet, so nothing is read', async () => {
    reads.length = 0;
    expect(await loadUnpressedDeliveries(db(rows), fakeSb(world()), { ...P, from: '2027-01-02' })).toEqual({ ok: true, rows: [] });
    expect(reads).toHaveLength(0);
  });

  it('a read that fails says so, never an empty list', async () => {
    expect(await loadUnpressedDeliveries(db(new Error('timeout')), fakeSb(world()), P)).toEqual({ ok: false, reason: 'timeout' });
  });
});
