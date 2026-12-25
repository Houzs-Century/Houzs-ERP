import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { fakeSb, type Row } from './fake-postgrest';
import { shouldSignalBalancePaid, signalBalancePaidBestEffort } from './connect-balance-paid';

const CONNECT = { CONNECT_WEBHOOK_URL: 'https://chat.example.test', CONNECT_WEBHOOK_KEY: 'k' };

const SO: Row = {
  doc_no: 'HC-SO-B1', company_id: 1, debtor_name: 'ACME', phone: '+60121111111',
  status: 'CONFIRMED', total_revenue_sen: 500_00, local_total_sen: 500_00,
};

const seed = (over: { paidSen?: number; messaged?: boolean; other?: Row | null } = {}) =>
  fakeSb({
    companies: [{ id: 1, code: 'HOUZS' }],
    mfg_sales_orders: [{ ...SO }],
    mfg_sales_order_payments: [{ so_doc_no: 'HC-SO-B1', amount_sen: over.paidSen ?? 500_00 }],
    wa_message_log: over.messaged === false ? [] : [{ id: 'w1', company_id: 1, doc_no: 'HC-SO-B1', success: true }],
    mfg_sales_orders_with_payment_totals: over.other ? [over.other] : [],
  });

const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, triggered: ['Balance Paid'] }), { status: 200 }));

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const run = (sb: unknown, connect: typeof CONNECT | null = CONNECT, amountSen = 200_00) =>
  signalBalancePaidBestEffort(sb, connect, { docNo: 'HC-SO-B1', companyId: 1, amountSen });

describe('Balance Paid signal to Houzs Connect', () => {
  test('a payment that settles a messaged order fires Balance Paid with no message content', async () => {
    await run(seed());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toBe('https://chat.example.test/api/webhooks/erp');
    expect(JSON.parse(init.body)).toEqual({
      phone: '+60121111111', name: 'ACME', automation: 'Balance Paid',
      attributes: { amount: '', company_code: 'HOUZS' },
    });
  });

  test('an order that still owes fires nothing', async () => {
    await run(seed({ paidSen: 300_00 }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('an order the customer was never messaged about fires nothing', async () => {
    await run(seed({ messaged: false }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('another order on the same phone that still owes keeps the balance tag', async () => {
    await run(seed({ other: { doc_no: 'HC-SO-B2', company_id: 1, phone: '+60121111111', status: 'CONFIRMED', balance_sen_live: 100_00 } }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('money leaving the order (a refund or move mirror) fires nothing', async () => {
    await run(seed(), CONNECT, -200_00);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a writer with no Connect settings fires nothing', async () => {
    await run(seed(), null);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a Connect outage does not throw into the payment', async () => {
    fetchMock.mockRejectedValueOnce(new Error('down'));
    await expect(run(seed())).resolves.toBeUndefined();
  });

  test('the gate needs all four facts', () => {
    const yes = { amountSen: 1, outstandingSen: 0, messaged: true, otherOrderOwing: false };
    expect(shouldSignalBalancePaid(yes)).toBe(true);
    expect(shouldSignalBalancePaid({ ...yes, outstandingSen: null })).toBe(false);
    expect(shouldSignalBalancePaid({ ...yes, outstandingSen: 1 })).toBe(false);
    expect(shouldSignalBalancePaid({ ...yes, messaged: false })).toBe(false);
    expect(shouldSignalBalancePaid({ ...yes, otherOrderOwing: true })).toBe(false);
  });
});
