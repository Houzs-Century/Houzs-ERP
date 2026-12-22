import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../src/types';

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
const failOn = new Set<string>();

function fakeFrom(table: string) {
  let rows = [...(tables[table] ?? [])];
  const q = {
    select: () => q,
    eq: (col: string, v: unknown) => { rows = rows.filter((r) => r[col] === v); return q; },
    in: (col: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[col])); return q; },
    order: () => q,
    then: (resolve: (r: { data: Row[] | null; error: { message: string } | null }) => unknown) =>
      resolve(failOn.has(table) ? { data: null, error: { message: 'boom' } } : { data: rows, error: null }),
  };
  return q;
}
vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => ({ from: fakeFrom }) }));

const { tmsInternal } = await import('../src/scm/routes/tms-internal');
const { parseDoIds } = await import('../src/scm/lib/tms-postage-do-lines');

const TOKEN = 't';
const env = { TMS_SERVICE_TOKEN: TOKEN } as unknown as Env;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WH = id(900);

function call(ids: string, company = '1') {
  return tmsInternal.request(`/delivery-orders/lines?ids=${ids}`, {
    headers: { authorization: `Bearer ${TOKEN}`, 'x-company-id': company, 'x-acting-user': 'u1' },
  }, env);
}

beforeEach(() => {
  failOn.clear();
  tables.delivery_orders = [
    { id: id(1), company_id: 1, delivery_type: 'POSTAGE', do_number: 'DO-1', so_doc_no: 'SO-1', status: 'DRAFT', warehouse_id: WH },
    { id: id(2), company_id: 1, delivery_type: 'LORRY', do_number: 'DO-2', so_doc_no: 'SO-2', status: 'DRAFT', warehouse_id: WH },
    { id: id(3), company_id: 2, delivery_type: 'POSTAGE', do_number: 'DO-3', so_doc_no: 'SO-3', status: 'DRAFT', warehouse_id: WH },
    { id: id(4), company_id: 1, delivery_type: 'POSTAGE', do_number: 'DO-4', so_doc_no: 'SO-1', status: 'IN_TRANSIT', warehouse_id: WH },
  ];
  tables.delivery_order_items = [
    { id: id(11), company_id: 1, delivery_order_id: id(1), item_code: 'ACC-PILLOW', description: 'Pillow', qty: 2, uom: 'UNIT', unit_price_sen: 5900 },
    { id: id(12), company_id: 1, delivery_order_id: id(1), item_code: 'ACC-BOLSTER', description: null, qty: 1, uom: 'UNIT', unit_price_sen: 3900 },
    { id: id(31), company_id: 2, delivery_order_id: id(3), item_code: 'X', description: null, qty: 1, uom: 'UNIT', unit_price_sen: 1 },
  ];
});

describe('GET /internal/tms/delivery-orders/lines', () => {
  test('a postage DO of this company comes back with its lines, in the contract shape', async () => {
    const res = await call(id(1));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deliveryOrders: [{
        doId: id(1), doNumber: 'DO-1', soNumber: 'SO-1', status: 'DRAFT', warehouseId: WH,
        lines: [
          { lineId: id(11), itemCode: 'ACC-PILLOW', description: 'Pillow', qty: 2, uom: 'UNIT', unitPriceSen: 5900 },
          { lineId: id(12), itemCode: 'ACC-BOLSTER', description: null, qty: 1, uom: 'UNIT', unitPriceSen: 3900 },
        ],
      }],
    });
  });

  test('a lorry DO, another company\'s DO and an unknown id are left out', async () => {
    const res = await call([id(2), id(3), id(99), id(4)].join(','));
    const body = (await res.json()) as { deliveryOrders: Array<{ doId: string; lines: unknown[] }> };
    expect(body.deliveryOrders.map((d) => d.doId)).toEqual([id(4)]);
    expect(body.deliveryOrders[0].lines).toEqual([]);
  });

  test('another company sees only its own postage DO and its own lines', async () => {
    const body = (await (await call([id(1), id(3)].join(','), '2')).json()) as { deliveryOrders: Array<{ doId: string; lines: unknown[] }> };
    expect(body.deliveryOrders.map((d) => [d.doId, d.lines.length])).toEqual([[id(3), 1]]);
  });

  test('DOs come back in the order they were asked for', async () => {
    const body = (await (await call([id(4), id(1)].join(','))).json()) as { deliveryOrders: Array<{ doId: string }> };
    expect(body.deliveryOrders.map((d) => d.doId)).toEqual([id(4), id(1)]);
  });

  test.each([
    ['no ids', ''],
    ['a value that is not an id', 'DO-1'],
    ['101 ids', Array.from({ length: 101 }, (_, i) => id(i + 1)).join(',')],
  ])('%s answers 400 invalid_body', async (_n, ids) => {
    const res = await call(ids);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_body');
  });

  test('100 ids is allowed, and a repeated id counts once', () => {
    expect(parseDoIds(Array.from({ length: 100 }, (_, i) => id(i + 1)).join(',')).ok).toBe(true);
    expect(parseDoIds(`${id(1)},${id(1)}`)).toEqual({ ok: true, ids: [id(1)] });
  });

  test.each(['delivery_orders', 'delivery_order_items'])('a failed read of %s answers 500 load_failed, never an empty list', async (table) => {
    failOn.add(table);
    const res = await call(id(1));
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toBe('load_failed');
  });

  test('a postage DO with no sending warehouse fails the read instead of sending a blank warehouse', async () => {
    tables.delivery_orders[0].warehouse_id = null;
    const res = await call(id(1));
    expect(res.status).toBe(500);
    expect(((await res.json()) as { message: string }).message).toContain('DO-1');
  });

  test('the fields sent are exactly the ones the contract lists', async () => {
    const spec = JSON.parse(readFileSync(new URL('../contracts/tms-internal.openapi.json', import.meta.url), 'utf8'));
    const doProps = Object.keys(spec.components.schemas.PostageDoLines.properties.deliveryOrders.items.properties).sort();
    const lineProps = Object.keys(spec.components.schemas.PostageDoLine.properties).sort();
    const body = (await (await call(id(1))).json()) as { deliveryOrders: Array<Record<string, unknown> & { lines: Array<Record<string, unknown>> }> };
    expect(Object.keys(body.deliveryOrders[0]).sort()).toEqual(doProps);
    expect(Object.keys(body.deliveryOrders[0].lines[0]).sort()).toEqual(lineProps);
  });
});
