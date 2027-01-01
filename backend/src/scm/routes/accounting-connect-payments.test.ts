import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeSb, type Row } from '../lib/fake-postgrest';
import { paymentReason } from '../../acc/connect-payment-todo';
import {
  connectPaymentEnteredHandler, connectPaymentSlipHandler, connectPaymentsDoneToday, connectPaymentUndoHandler,
  countConnectPayments, readConnectPayments, CONNECT_PAYMENT_CLOSE,
} from './accounting-connect-payments';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const push = (n: number, over: Row = {}): Row => ({
  id: uuid(n), connect_payment_id: `c${n}`, company_id: 1, status: 'needs_manual', order_ref: `SO-${n}`, so_doc_no: null,
  customer_name: 'Test Customer', amount_sen: 10_000 * n, paid_at: '2026-12-20', reference: `REF${n}`, approval_code: null,
  slip_key: `slips/${n}.jpg`, error: 'no sales order found', created_at: `2026-12-2${n}T02:00:00Z`,
  entered_at: null, entered_by: null, closed_at: null, closed_by: null, ...over,
});

let tables: Record<string, Row[]>;
let sb: ReturnType<typeof fakeSb>;
const audited = vi.fn();
const env = {
  DB: {
    prepare: (q: string) => ({
      bind: (...v: unknown[]) => ({
        all: async () => ({ results: v.map((id) => ({ id, name: id === 7 ? 'Mei Ling' : null })) }),
        run: async () => { audited(q, v); return {}; },
      }),
    }),
  },
  SLIPS: { get: async (k: string) => (k === 'slips/1.jpg' ? { body: 'picture', httpMetadata: { contentType: 'image/jpeg' } } : null) },
};
const ctx = (over: { id?: string; company?: number; perms?: string[]; allowed?: number[] } = {}) => {
  const vars: Record<string, unknown> = {
    supabase: sb, companyId: over.company ?? 1, allowedCompanyIds: over.allowed ?? [1],
    companies: [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }],
    houzsUser: { id: 7, email: 'a@example.test', permissions: over.perms ?? [CONNECT_PAYMENT_CLOSE] },
  };
  return { env, get: (k: string) => vars[k], req: { param: () => over.id ?? uuid(1), header: () => undefined }, json: (b: unknown, s = 200) => Response.json(b, { status: s }) };
};

beforeEach(() => {
  audited.mockReset();
  tables = {
    connect_payment_pushes: [push(1), push(2), push(3, { company_id: 2 }), push(4, { status: 'failed' }), push(5, { closed_at: '2026-12-26T00:00:00Z' })],
    mfg_sales_orders: [
      { doc_no: 'SO-2', linked_ac_docno: null, company_id: 1 },
      { doc_no: 'SO-1', linked_ac_docno: null, company_id: 2 },
    ],
  };
  sb = fakeSb(tables);
});

describe('customer payments waiting for Finance', () => {
  it('lists this company only, oldest first, and links an order only when it is really in this company', async () => {
    const { rows, elsewhere } = await readConnectPayments(ctx({ allowed: [1, 2] }), 1);
    expect(rows.map((r) => [r.orderRef, r.orderNo])).toEqual([['SO-1', null], ['SO-2', 'SO-2'], ['SO-5', null]]);
    expect(rows[0]).toMatchObject({ amountSen: 10_000, paidOn: '2026-12-20', bankRef: 'REF1', hasSlip: true });
    expect(elsewhere).toEqual([{ company: '2990s', count: 1 }]);
    expect(await countConnectPayments(sb, 1)).toBe(rows.length);
  });

  it('says nothing about a company the person may not open', async () => {
    expect((await readConnectPayments(ctx(), 1)).elsewhere).toEqual([]);
  });

  it('marks one as entered with the name, and Undo brings it back', async () => {
    expect((await connectPaymentEnteredHandler(ctx())).status).toBe(200);
    expect(tables.connect_payment_pushes[0]).toMatchObject({ entered_by: 7, closed_by: 7, status: 'needs_manual' });
    expect(audited).toHaveBeenCalledTimes(1);
    const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const done = await connectPaymentsDoneToday(ctx(), 1, today);
    expect(done).toMatchObject([{ text: 'Customer payment for SO-1 marked as already entered by Mei Ling', connectPaymentId: uuid(1) }]);
    expect((await connectPaymentEnteredHandler(ctx())).status).toBe(409);
    expect((await connectPaymentUndoHandler(ctx())).status).toBe(200);
    expect(tables.connect_payment_pushes[0]).toMatchObject({ entered_at: null, entered_by: null, closed_at: null });
  });

  it('Undo is for the same day only, and Done today is for the people with the right only', async () => {
    const before = '2026-12-01T02:00:00.000Z';
    Object.assign(tables.connect_payment_pushes[0]!, { entered_at: before, entered_by: 7 });
    expect((await connectPaymentUndoHandler(ctx())).status).toBe(409);
    expect(tables.connect_payment_pushes[0]).toMatchObject({ entered_at: before, entered_by: 7 });
    expect(await connectPaymentsDoneToday(ctx(), 1, '2026-12-01')).toHaveLength(1);
    expect(await connectPaymentsDoneToday(ctx({ perms: ['scm.payment_voucher.post'] }), 1, '2026-12-01')).toEqual([]);
  });

  it('refuses another company and anyone without the right, and changes nothing', async () => {
    expect((await connectPaymentEnteredHandler(ctx({ id: uuid(3) }))).status).toBe(409);
    expect((await connectPaymentEnteredHandler(ctx({ perms: ['scm.payment_voucher.post'] }))).status).toBe(403);
    expect(tables.connect_payment_pushes.every((r) => r.entered_at === null)).toBe(true);
  });

  it('shows the slip to the same people only', async () => {
    const ok = await connectPaymentSlipHandler(ctx());
    expect([ok.status, ok.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
    expect((await connectPaymentSlipHandler(ctx({ id: uuid(3) }))).status).toBe(404);
    expect((await connectPaymentSlipHandler(ctx({ perms: [] }))).status).toBe(403);
  });
});

describe('the reason in plain words', () => {
  it.each([
    ['online_type "DuitNow" is not in the live online sub-type list for this company', '"DuitNow" is not in this company\'s list of online payment types.'],
    ['The online payment type is not in this company\'s list.', 'The slip does not say which kind of online payment it was.'],
    ['bank "X Bank" is not in the live merchant list for this company', '"X Bank" is not in this company\'s list of card banks.'],
    ['The bank is not in this company\'s list of card banks.', 'The slip does not say which bank the card machine belongs to.'],
    ['Slip date is more than 14 days old. The earliest you can key in is 2026/12/01.', 'The slip was more than 14 days old when it came.'],
    ['no sales order found for order_ref "SO-9"', 'No sales order in this company has the number the customer gave.'],
    ['SO-9 already has a payment of RM 1.00 dated 2026/12/01 that looks like this one. If this is another payment, key it in by hand.', 'SO-9 already has a payment of RM 1.00 dated 2026/12/01 that looks like this one.'],
  ])('%s', (raw, why) => { expect(paymentReason(raw, false).why).toBe(why); });
  it('an order that came into the ERP later is said so', () => {
    expect(paymentReason('no sales order found for order_ref "SO-9"', true).why).toContain('It is now.');
  });
});
