import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../src/types';
import { fakeSb } from '../src/scm/lib/fake-postgrest';

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
const failOn = new Set<string>();
let maxRows: number | null = null;
let lineFault: 'none' | 'second_page_fails' | 'range_ignored' = 'none';

function fakeFrom(table: string) {
  const builder = fakeSb(tables, {}, [], [], maxRows).from(table);
  const failsAll = failOn.has(table);
  if (!failsAll && (table !== 'delivery_order_items' || lineFault === 'none')) return builder;
  let page = 0;
  const wrapped = new Proxy(builder, {
    get(target, prop, recv) {
      if (prop === 'range') {
        return (from: number, to: number) => {
          page = from / 1000;
          if (lineFault === 'range_ignored') return wrapped;
          target.range(from, to);
          return wrapped;
        };
      }
      if (prop === 'then' && failsAll) {
        return (resolve: (r: unknown) => unknown) => resolve({ data: null, error: { message: 'boom' } });
      }
      if (prop === 'then' && lineFault === 'second_page_fails' && page >= 1) {
        return (resolve: (r: unknown) => unknown) => resolve({ data: null, error: { message: 'page 2 failed' } });
      }
      const v = Reflect.get(target, prop, recv);
      return typeof v === 'function' && prop !== 'then' ? (...a: unknown[]) => { const r = (v as (...x: unknown[]) => unknown).apply(target, a); return r === target ? wrapped : r; } : v;
    },
  });
  return wrapped;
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
  maxRows = null;
  lineFault = 'none';
  tables.delivery_orders = [
    { id: id(1), company_id: 1, delivery_type: 'POSTAGE', do_number: 'DO-1', so_doc_no: 'SO-1', status: 'DRAFT', warehouse_id: WH },
    { id: id(2), company_id: 1, delivery_type: 'LORRY', do_number: 'DO-2', so_doc_no: 'SO-2', status: 'DRAFT', warehouse_id: WH },
    { id: id(3), company_id: 2, delivery_type: 'POSTAGE', do_number: 'DO-3', so_doc_no: 'SO-3', status: 'DRAFT', warehouse_id: WH },
    { id: id(4), company_id: 1, delivery_type: 'POSTAGE', do_number: 'DO-4', so_doc_no: 'SO-1', status: 'IN_TRANSIT', warehouse_id: WH },
  ];
  tables.mfg_sales_order_items = [];
  tables.inventory_balances = ['ACC-PILLOW', 'ACC-BOLSTER'].map((item_code) => ({ company_id: 1, warehouse_id: WH, item_code, variant_key: '', qty: 5 }));
  tables.delivery_order_items = [
    { id: id(11), line_no: 1, created_at: '2026-12-22T00:00:00Z', company_id: 1, delivery_order_id: id(1), so_item_id: null, item_code: 'ACC-PILLOW', description: 'Pillow', qty: 2, uom: 'UNIT', unit_price_sen: 5900 },
    { id: id(12), line_no: 2, created_at: '2026-12-22T00:00:00Z', company_id: 1, delivery_order_id: id(1), so_item_id: null, item_code: 'ACC-BOLSTER', description: null, qty: 1, uom: 'UNIT', unit_price_sen: 3900 },
    { id: id(31), line_no: 1, created_at: '2026-12-22T00:00:00Z', company_id: 2, delivery_order_id: id(3), so_item_id: null, item_code: 'X', description: null, qty: 1, uom: 'UNIT', unit_price_sen: 1 },
  ];
});

describe('GET /internal/tms/delivery-orders/lines', () => {
  test('a postage DO of this company comes back with its lines, in the contract shape', async () => {
    const res = await call(id(1));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deliveryOrders: [{
        doId: id(1), doNumber: 'DO-1', soNumbers: ['SO-1'], status: 'DRAFT', warehouseId: WH,
        lines: [
          { lineId: id(11), soNumber: null, itemCode: 'ACC-PILLOW', description: 'Pillow', qty: 2, uom: 'UNIT', unitPriceSen: 5900 },
          { lineId: id(12), soNumber: null, itemCode: 'ACC-BOLSTER', description: null, qty: 1, uom: 'UNIT', unitPriceSen: 3900 },
        ],
        cannotShip: null,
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

  test.each(['delivery_orders', 'delivery_order_items', 'mfg_sales_order_items'])('a failed read of %s answers 500 load_failed, never an empty list', async (table) => {
    tables.mfg_sales_order_items = [{ id: 'soi-1', doc_no: 'SO-1', company_id: 1 }];
    tables.delivery_order_items[0].so_item_id = 'soi-1';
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

describe('every line comes back, however many there are (PostgREST returns at most 1,000 rows a read)', () => {
  function bigCompany() {
    tables.delivery_orders = [];
    tables.delivery_order_items = [];
    for (let d = 1; d <= 100; d++) {
      tables.delivery_orders.push({ id: id(d), company_id: 1, delivery_type: 'POSTAGE', do_number: `DO-${d}`, so_doc_no: `SO-${d}`, status: 'DRAFT', warehouse_id: WH });
      for (let n = 11; n >= 1; n--) {
        tables.delivery_order_items.push({
          id: id(d * 100 + n), company_id: 1, delivery_order_id: id(d), so_item_id: null, line_no: n, created_at: '2026-12-22T00:00:00Z',
          item_code: `ITEM-${d}-${n}`, description: null, qty: 1, uom: 'UNIT', unit_price_sen: 100,
        });
      }
    }
    tables.delivery_order_items.push({
      id: id(999_999), company_id: 2, delivery_order_id: id(1), so_item_id: null, line_no: 1, created_at: '2026-12-22T00:00:00Z',
      item_code: 'OTHER-COMPANY', description: null, qty: 1, uom: 'UNIT', unit_price_sen: 1,
    });
    maxRows = 1000;
    return Array.from({ length: 100 }, (_, i) => id(i + 1)).join(',');
  }

  test('100 DOs of 11 lines each: all 1,100 lines, no repeats, each DO in line order', async () => {
    const res = await call(bigCompany());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { deliveryOrders: Array<{ doId: string; lines: Array<{ lineId: string; itemCode: string }> }> };
    const all = body.deliveryOrders.flatMap((d) => d.lines.map((l) => l.lineId));
    expect(all).toHaveLength(1100);
    expect(new Set(all).size).toBe(1100);
    for (const [i, d] of body.deliveryOrders.entries()) {
      expect(d.doId).toBe(id(i + 1));
      expect(d.lines.map((l) => l.itemCode)).toEqual(Array.from({ length: 11 }, (_, n) => `ITEM-${i + 1}-${n + 1}`));
    }
  });

  test('a page that fails after the first one answers load_failed, never the first page alone', async () => {
    const ids = bigCompany();
    lineFault = 'second_page_fails';
    const res = await call(ids);
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toBe('load_failed');
  });

  test('a read that never ends (truncated) answers load_failed, never a partial list', async () => {
    const ids = bigCompany();
    lineFault = 'range_ignored';
    const res = await call(ids);
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toBe('load_failed');
  });
});

describe('soNumbers: every SO the DO carries goods for (its lines), the header only as a fallback', () => {
  const soItem = (n: number, doc: string, company = 1): Row => ({ id: `soi-${n}`, doc_no: doc, company_id: company });
  const line = (n: number, soItemId: string | null, company = 1, doN = 1): Row => ({
    id: id(500 + n), company_id: company, delivery_order_id: id(doN), so_item_id: soItemId, line_no: n,
    created_at: '2026-12-22T00:00:00Z', item_code: `ITEM-${n}`, description: null, qty: 1, uom: 'UNIT', unit_price_sen: 100,
  });
  const soNumbers = async () => {
    const res = await call(id(1));
    expect(res.status).toBe(200);
    return ((await res.json()) as { deliveryOrders: Array<{ soNumbers: string[] }> }).deliveryOrders[0].soNumbers;
  };

  beforeEach(() => {
    tables.mfg_sales_order_items = [soItem(1, 'SO-1'), soItem(2, 'SO-1'), soItem(3, 'SO-2'), soItem(4, 'SO-10')];
  });

  test('lines of SO-1 and SO-2 on one DO: both, sorted', async () => {
    tables.delivery_order_items = [line(1, 'soi-3'), line(2, 'soi-1')];
    expect(await soNumbers()).toEqual(['SO-1', 'SO-2']);
  });

  test('several lines of one SO: that SO once', async () => {
    tables.delivery_order_items = [line(1, 'soi-1'), line(2, 'soi-2'), line(3, 'soi-1')];
    expect(await soNumbers()).toEqual(['SO-1']);
  });

  test('header SO-1 with only SO-2 lines: only SO-2', async () => {
    tables.delivery_order_items = [line(1, 'soi-3')];
    expect(await soNumbers()).toEqual(['SO-2']);
  });

  test('some lines linked and some not: only the linked SOs', async () => {
    tables.delivery_order_items = [line(1, 'soi-4'), line(2, null), line(3, 'soi-3')];
    expect(await soNumbers()).toEqual(['SO-10', 'SO-2']);
  });

  test.each([
    ['no line names an SO item', () => [line(1, null), line(2, null)]],
    ['the DO has no lines', () => []],
  ])('%s: the header', async (_n, lines) => {
    tables.delivery_order_items = lines();
    expect(await soNumbers()).toEqual(['SO-1']);
  });

  test('an empty header with linked lines answers normally', async () => {
    tables.delivery_orders[0].so_doc_no = null;
    tables.delivery_order_items = [line(1, 'soi-3')];
    expect(await soNumbers()).toEqual(['SO-2']);
  });

  test('no SO at all (empty header, no linked line) answers load_failed naming the DO', async () => {
    tables.delivery_orders[0].so_doc_no = null;
    tables.delivery_order_items = [line(1, null)];
    const res = await call(id(1));
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe('load_failed');
    expect(body.message).toContain('DO-1');
  });

  const lineSos = async () => {
    const res = await call(id(1));
    expect(res.status).toBe(200);
    return ((await res.json()) as { deliveryOrders: Array<{ lines: Array<{ itemCode: string; soNumber: string | null }> }> }).deliveryOrders[0].lines.map((l) => [l.itemCode, l.soNumber]);
  };

  test('each line names its own SO; a line linked to none is null, whatever the header says', async () => {
    tables.delivery_order_items = [line(1, 'soi-3'), line(2, null), line(3, 'soi-1'), line(4, 'soi-2')];
    expect(await lineSos()).toEqual([['ITEM-1', 'SO-2'], ['ITEM-2', null], ['ITEM-3', 'SO-1'], ['ITEM-4', 'SO-1']]);
  });

  test('when only the header names the SO, the lines stay null', async () => {
    tables.delivery_order_items = [line(1, null)];
    expect(await soNumbers()).toEqual(['SO-1']);
    expect(await lineSos()).toEqual([['ITEM-1', null]]);
  });

  test('a line whose SO item belongs to another company does not name that SO', async () => {
    tables.mfg_sales_order_items.push(soItem(9, 'SO-OTHER-CO', 2));
    tables.delivery_order_items = [line(1, 'soi-1'), line(2, 'soi-9')];
    expect(await lineSos()).toEqual([['ITEM-1', 'SO-1'], ['ITEM-2', null]]);
  });

  test('1,100 linked lines behind a 1,000-row cap: every line names its SO', async () => {
    maxRows = 1000;
    tables.mfg_sales_order_items = Array.from({ length: 1100 }, (_, i) => soItem(i, i % 2 ? 'SO-1' : 'SO-2'));
    tables.delivery_order_items = Array.from({ length: 1100 }, (_, i) => line(i, `soi-${i}`));
    const got = await lineSos();
    expect(got).toHaveLength(1100);
    expect(got.every(([item, so]) => so === (Number(item!.slice(5)) % 2 ? 'SO-1' : 'SO-2'))).toBe(true);
  });

  test('another company\'s SO items and lines never come back', async () => {
    tables.mfg_sales_order_items.push(soItem(9, 'SO-OTHER-CO', 2));
    tables.delivery_order_items = [line(1, 'soi-1'), line(2, 'soi-9', 2), line(3, 'soi-9')];
    expect(await soNumbers()).toEqual(['SO-1']);
  });
});

test('goods set aside for another parcel that waits for the courier: cannotShip names that DO', async () => {
  tables.delivery_orders!.push({ id: id(5), company_id: 1, delivery_type: 'POSTAGE', do_number: 'DO-5', so_doc_no: 'SO-5', status: 'DRAFT', warehouse_id: WH, courier_order_ref: 'R-5' });
  tables.delivery_order_items!.push({ id: id(51), company_id: 1, delivery_order_id: id(5), so_item_id: null, item_code: 'ACC-PILLOW', description: 'Pillow', qty: 4 });
  tables.mfg_sales_order_items = ['ACC-PILLOW', 'ACC-BOLSTER'].map((item_code, i) => ({ id: id(700 + i), company_id: 1, doc_no: 'SO-1', item_code, qty: 5, cancelled: false, warehouse_id: WH }));
  tables.mfg_sales_orders = [{ doc_no: 'SO-1', company_id: 1, status: 'CONFIRMED', on_hold: false }];
  const body = await (await call(id(1))).json() as { deliveryOrders: { cannotShip: { error: string; message: string } | null }[] };
  expect(body.deliveryOrders[0]!.cannotShip).toMatchObject({ error: 'held_for_postage', message: expect.stringContaining('DO-5') });
});
