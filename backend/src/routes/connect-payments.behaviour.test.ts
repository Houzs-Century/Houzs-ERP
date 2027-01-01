import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { fakeSb, type Row } from '../scm/lib/fake-postgrest';

const h = vi.hoisted(() => ({ sb: null as unknown, booked: [] as Record<string, unknown>[] }));
vi.mock('../db/supabase', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getSupabaseService: () => h.sb,
  isSupabaseConfigured: () => true,
}));
vi.mock('../middleware/auth', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requirePermission: () => async (_c: unknown, next: () => Promise<void>) => { await next(); },
}));
vi.mock('../scm/lib/slip', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  slipBindings: () => ({ bucket: { put: async () => undefined } }),
}));
vi.mock('../scm/lib/so-payment-row', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  recordSoPaymentRow: async (_sb: unknown, row: Record<string, unknown>) => {
    h.booked.push(row);
    return { payment: { id: 'new-row' }, errorMessage: null };
  },
}));

import route from './connect-payments';
import { todayMyt } from '../scm/lib/my-time';

let tables: Record<string, Row[]>;
const app = new Hono().route('/', route);
const send = async (over: Record<string, unknown> = {}) => {
  const res = await app.request('/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      connect_payment_id: 'c9', erp_company_id: 2, order_ref: 'SO-1', amount: 1682, method: 'Cash',
      approval_code: '112106', paid_at: todayMyt(), slip_base64: 'QUJD', slip_mime: 'image/jpeg', ...over,
    }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const keyed = (over: Row = {}): Row => ({
  id: 'p1', company_id: 2, so_doc_no: 'SO-1', amount_sen: 168200, paid_at: todayMyt(), approval_code: '112106', note: null, ...over,
});
const earlier = (status: string, minutesAgo: number): Row => ({
  connect_payment_id: 'c9', company_id: 2, status, so_doc_no: null, erp_payment_id: null, error: null,
  updated_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
});

beforeEach(() => {
  h.booked = [];
  tables = {
    connect_payment_pushes: [],
    mfg_sales_orders: [{ doc_no: 'SO-1', linked_ac_docno: null, company_id: 2 }],
    mfg_sales_order_payments: [],
  };
  h.sb = fakeSb(tables);
});

describe('a payment confirmed in Houzs Connect', () => {
  it('is booked once, and the same push again books nothing', async () => {
    expect(await send()).toMatchObject({ status: 200, body: { status: 'recorded', erp_payment_ref: 'new-row' } });
    expect(await send()).toMatchObject({ status: 200, body: { status: 'recorded', idempotent: true } });
    expect(h.booked).toHaveLength(1);
  });

  it('that staff already keyed in is recognised, not booked again', async () => {
    tables.mfg_sales_order_payments!.push(keyed());
    const answer = await send();
    expect(answer).toMatchObject({ status: 200, body: { status: 'recorded', erp_payment_ref: 'p1' } });
    expect(String(answer.body.reason)).toContain('already on the order');
    expect(h.booked).toHaveLength(0);
  });

  it('a second one with the same amount and reference waits for a person, and says why', async () => {
    tables.mfg_sales_order_payments!.push(keyed());
    await send({ connect_payment_id: 'c1' });
    const second = await send();
    expect(second).toMatchObject({ status: 202, body: { status: 'needs_manual' } });
    expect(String(second.body.reason)).toContain('SO-1 already has a payment of RM 1,682.00');
    expect(h.booked).toHaveLength(0);
  });

  it('a push that failed is tried again; one still running is left alone', async () => {
    tables.connect_payment_pushes!.push(earlier('failed', 1));
    expect((await send()).status).toBe(200);
    tables.connect_payment_pushes!.splice(0, 1, earlier('processing', 1));
    expect((await send()).status).toBe(409);
    expect(h.booked).toHaveLength(1);
  });

  it('a push cut off half way is taken over after ten minutes', async () => {
    tables.connect_payment_pushes!.push(earlier('processing', 11));
    expect((await send()).status).toBe(200);
    expect(h.booked).toHaveLength(1);
  });

  it('two retries at the same moment: only one of them books', async () => {
    tables.connect_payment_pushes!.push(earlier('failed', 1));
    const answers = await Promise.all([send(), send()]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(h.booked).toHaveLength(1);
  });

  it('that waits for a person keeps the order number when the order was found', async () => {
    tables.mfg_sales_order_payments!.push(keyed());
    await send({ connect_payment_id: 'c1' });
    await send();
    expect(tables.connect_payment_pushes!.find((r) => r.connect_payment_id === 'c9')).toMatchObject({ status: 'needs_manual', so_doc_no: 'SO-1' });
    await send({ connect_payment_id: 'c10', order_ref: 'SO-404' });
    expect(tables.connect_payment_pushes!.find((r) => r.connect_payment_id === 'c10')!.so_doc_no ?? null).toBeNull();
  });
});

describe('Houzs Connect asks which payments Finance marked as entered', () => {
  it('answers for the ids asked that wait for a person, with the name', async () => {
    const at = '2026-12-20T02:00:00Z';
    tables.connect_payment_pushes!.push(
      { connect_payment_id: 'a', status: 'needs_manual', entered_at: at, entered_by: 7 },
      { connect_payment_id: 'b', status: 'needs_manual', entered_at: null, entered_by: null },
      { connect_payment_id: 'c', status: 'recorded', entered_at: null, entered_by: null },
      { connect_payment_id: 'd', status: 'needs_manual', entered_at: at, entered_by: 7 },
    );
    const env = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [{ id: 7, name: 'Mei Ling' }] }) }) }) } };
    const ask = (body: unknown) => app.request('/marks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env);
    expect(await (await ask({ ids: ['a', 'b', 'c'] })).json()).toEqual({
      ok: true, items: [{ id: 'a', entered: true, at, by: 'Mei Ling' }, { id: 'b', entered: false, at: null, by: null }],
    });
    expect((await ask({ ids: [] })).status).toBe(400);
  });
});
