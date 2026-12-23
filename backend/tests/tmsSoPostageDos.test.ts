import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../src/types';
import { fakeSb } from '../src/scm/lib/fake-postgrest';

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
const failOn = new Set<string>();
let maxRows: number | null = null;
let rangeIgnored = false;

function fakeFrom(table: string) {
  const builder = fakeSb(tables, {}, [], [], maxRows).from(table);
  const fails = failOn.has(table);
  const ignoresRange = rangeIgnored && table === 'delivery_orders';
  if (!fails && !ignoresRange) return builder;
  const wrapped = new Proxy(builder, {
    get(target, prop, recv) {
      if (prop === 'range' && ignoresRange) return () => wrapped;
      if (fails && (prop === 'then' || prop === 'maybeSingle')) {
        const failed = { data: null, error: { message: 'boom' } };
        return prop === 'then' ? (resolve: (r: unknown) => unknown) => resolve(failed) : () => Promise.resolve(failed);
      }
      const v = Reflect.get(target, prop, recv);
      return typeof v === 'function' && prop !== 'then' ? (...a: unknown[]) => { const r = (v as (...x: unknown[]) => unknown).apply(target, a); return r === target ? wrapped : r; } : v;
    },
  });
  return wrapped;
}
vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => ({ from: fakeFrom }) }));

const { tmsInternal } = await import('../src/scm/routes/tms-internal');

const TOKEN = 't';
const env = { TMS_SERVICE_TOKEN: TOKEN } as unknown as Env;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function call(so: string, company = '1', token = TOKEN) {
  return tmsInternal.request(`/sales-orders/${encodeURIComponent(so)}/postage-delivery-orders`, {
    headers: { authorization: `Bearer ${token}`, 'x-company-id': company, 'x-acting-user': 'u1' },
  }, env);
}

function postageDo(n: number, extra: Row): Row {
  return { id: id(n), company_id: 1, so_doc_no: 'SO-1', delivery_type: 'POSTAGE', do_number: `DO-${n}`, status: 'DRAFT', dispatched_at: null, delivered_at: null, created_at: `2026-12-${String(n).padStart(2, '0')}T00:00:00+00:00`, ...extra };
}

beforeEach(() => {
  failOn.clear();
  maxRows = null;
  rangeIgnored = false;
  tables.mfg_sales_orders = [
    { doc_no: 'SO-1', company_id: 1, debtor_name: 'Tan Mei Ling', debtor_code: 'C-1', phone: '012-secret' },
    { doc_no: 'SO-EMPTY', company_id: 1, debtor_name: 'No Parcels Yet' },
    { doc_no: 'SO-9', company_id: 2, debtor_name: 'Other Company' },
  ];
  tables.delivery_orders = [
    postageDo(1, { status: 'DELIVERED', dispatched_at: '2026-12-02T03:15:00+00:00', delivered_at: '2026-12-04T09:00:00+00:00', unit_price_sen: 999 }),
    postageDo(3, { status: 'IN_TRANSIT', dispatched_at: '2026-12-22T03:15:00+00:00' }),
    postageDo(2, { status: 'CANCELLED' }),
    postageDo(4, { delivery_type: 'LORRY', do_number: 'DO-LORRY' }),
    postageDo(5, { so_doc_no: 'SO-OTHER' }),
    postageDo(6, { company_id: 2, so_doc_no: 'SO-1', do_number: 'DO-OTHER-CO' }),
  ];
});

describe('GET /internal/tms/sales-orders/{soNumber}/postage-delivery-orders', () => {
  test('the SO\'s postage DOs, newest first, cancelled included, in the contract shape', async () => {
    const res = await call('SO-1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      soNumber: 'SO-1',
      customerName: 'Tan Mei Ling',
      deliveryOrders: [
        { doId: id(3), doNumber: 'DO-3', status: 'IN_TRANSIT', dispatchedAt: '2026-12-22T03:15:00.000Z', deliveredAt: null },
        { doId: id(2), doNumber: 'DO-2', status: 'CANCELLED', dispatchedAt: null, deliveredAt: null },
        { doId: id(1), doNumber: 'DO-1', status: 'DELIVERED', dispatchedAt: '2026-12-02T03:15:00.000Z', deliveredAt: '2026-12-04T09:00:00.000Z' },
      ],
    });
  });

  test('a lorry DO, another SO\'s DO and another company\'s DO are left out', async () => {
    const body = (await (await call('SO-1')).json()) as { deliveryOrders: Array<{ doNumber: string }> };
    expect(body.deliveryOrders.map((d) => d.doNumber)).not.toEqual(expect.arrayContaining(['DO-LORRY']));
    expect(body.deliveryOrders.map((d) => d.doNumber).sort()).toEqual(['DO-1', 'DO-2', 'DO-3']);
  });

  test('an SO with no postage DOs answers 200 with an empty list', async () => {
    const res = await call('SO-EMPTY');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ soNumber: 'SO-EMPTY', customerName: 'No Parcels Yet', deliveryOrders: [] });
  });

  test.each([
    ['an unknown SO', 'SO-NOPE', '1'],
    ['another company\'s SO', 'SO-9', '1'],
    ['this company asking for an SO of company 1', 'SO-1', '2'],
  ])('%s answers 404 not_found_in_company', async (_name, so, company) => {
    const res = await call(so, company);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found_in_company', message: 'No such SO in this company' });
  });

  test('an SO number with spaces or a slash is read as one value', async () => {
    tables.mfg_sales_orders.push({ doc_no: 'SO 1/A', company_id: 1, debtor_name: 'Slash' });
    const res = await call('SO 1/A');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { soNumber: string }).soNumber).toBe('SO 1/A');
  });

  test('a wrong token answers 401', async () => {
    expect((await call('SO-1', '1', 'nope')).status).toBe(401);
  });

  test.each(['mfg_sales_orders', 'delivery_orders'])('a failed read of %s answers 500 load_failed, never a 404 or an empty list', async (table) => {
    failOn.add(table);
    const res = await call('SO-1');
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toBe('load_failed');
  });

  test('more than 1,000 postage DOs all come back (PostgREST returns at most 1,000 rows a read)', async () => {
    tables.delivery_orders = Array.from({ length: 1103 }, (_, i) => postageDo(i + 1, { created_at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString() }));
    maxRows = 1000;
    const body = (await (await call('SO-1')).json()) as { deliveryOrders: Array<{ doId: string }> };
    expect(body.deliveryOrders).toHaveLength(1103);
    expect(new Set(body.deliveryOrders.map((d) => d.doId)).size).toBe(1103);
    expect(body.deliveryOrders[0].doId).toBe(id(1103));
  });

  test('a read that never ends (truncated) answers load_failed, never a partial list', async () => {
    tables.delivery_orders = Array.from({ length: 1000 }, (_, i) => postageDo(i + 1, {}));
    maxRows = 1000;
    rangeIgnored = true;
    const res = await call('SO-1');
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toBe('load_failed');
  });

  test('the body carries exactly the contract\'s fields, and no price', async () => {
    const spec = JSON.parse(readFileSync(new URL('../contracts/tms-internal.openapi.json', import.meta.url), 'utf8'));
    const schema = spec.components.schemas.SoPostageDos;
    const body = (await (await call('SO-1')).json()) as Record<string, unknown> & { deliveryOrders: Array<Record<string, unknown>> };
    expect(Object.keys(body).sort()).toEqual(Object.keys(schema.properties).sort());
    for (const d of body.deliveryOrders) expect(Object.keys(d).sort()).toEqual(Object.keys(schema.properties.deliveryOrders.items.properties).sort());
    expect(JSON.stringify(body)).not.toMatch(/999|secret|C-1/);
  });
});
