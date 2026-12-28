import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';
import type { CompanyScopeCtx } from './companyScope';
import { draftQtyByDoc, lessDraftPostage, linesNotPosted, sosGoneByPost } from './so-gone-by-post';

const ctx = { get: (k: string) => (k === 'allowedCompanyIds' ? [1] : k === 'companyId' ? 1 : undefined) } as unknown as CompanyScopeCtx;
type Do = { id: string; so: string; type: string | null; status?: string; goods: Array<[line: string, qty: number]> };

function world(items: Array<[id: string, doc: string, qty: number, over?: Row]>, dos: Do[], returned: Array<[doLine: string, qty: number, status: string]> = []) {
  return fakeSb({
    mfg_sales_order_items: items.map(([id, doc_no, qty, over]) => ({ id, doc_no, qty, company_id: 1, item_group: 'ACCESSORY', item_code: 'PILLOW', cancelled: false, ...over })),
    delivery_orders: dos.map((d) => ({ id: d.id, so_doc_no: d.so, status: d.status ?? 'LOADED', delivery_type: d.type, company_id: 1 })),
    delivery_order_items: dos.flatMap((d) => d.goods.map(([line, qty]) => ({
      id: `${d.id}:${line}`, delivery_order_id: d.id, so_item_id: line, qty, company_id: 1, parent: { status: d.status ?? 'LOADED', delivery_type: d.type },
    }))),
    delivery_return_items: returned.map(([line, qty, status], i) => ({ id: `r${i}`, do_item_id: line, qty_returned: qty, company_id: 1, parent: { status } })),
  });
}
const gone = async (sb: ReturnType<typeof world>, docs = ['SO-1']) => [...await sosGoneByPost(ctx, sb, docs)];

describe('which orders go wholly by courier', () => {
  test('all goods on a postage DO: yes, whatever is left of the service lines', async () => {
    const service: Row = { item_group: 'service', item_code: 'SVC-DELIVERY' };
    const sb = world([['a', 'SO-1', 2], ['fee', 'SO-1', 1, service]], [{ id: 'P', so: 'SO-1', type: 'POSTAGE', goods: [['a', 2]] }]);
    expect(await gone(sb)).toEqual(['SO-1']);
  });

  test.each(['LORRY', null])('the same goods on a DO of type %s: no', async (type) => {
    expect(await gone(world([['a', 'SO-1', 2]], [{ id: 'L', so: 'SO-1', type, goods: [['a', 2]] }]))).toEqual([]);
  });

  test.each(['LORRY', null])('a parcel beside a DO of type %s: no', async (type) => {
    const sb = world([['a', 'SO-1', 2], ['b', 'SO-1', 1]], [
      { id: 'P', so: 'SO-1', type: 'POSTAGE', goods: [['a', 2]] }, { id: 'L', so: 'SO-1', type, status: 'DRAFT', goods: [['b', 1]] },
    ]);
    expect(await gone(sb)).toEqual([]);
  });

  test('goods still on no DO: no', async () => {
    expect(await gone(world([['a', 'SO-1', 2], ['sofa', 'SO-1', 1]], [{ id: 'P', so: 'SO-1', type: 'POSTAGE', goods: [['a', 2]] }]))).toEqual([]);
    expect(await gone(world([['a', 'SO-1', 3]], [{ id: 'P', so: 'SO-1', type: 'POSTAGE', goods: [['a', 2]] }]))).toEqual([]);
  });

  test('a cancelled parcel or a cancelled lorry DO does not count', async () => {
    expect(await gone(world([['a', 'SO-1', 2]], [{ id: 'P', so: 'SO-1', type: 'POSTAGE', status: 'CANCELLED', goods: [['a', 2]] }]))).toEqual([]);
    const sb = world([['a', 'SO-1', 2]], [
      { id: 'P', so: 'SO-1', type: 'POSTAGE', goods: [['a', 2]] }, { id: 'L', so: 'SO-1', type: 'LORRY', status: 'CANCELLED', goods: [['a', 2]] },
    ]);
    expect(await gone(sb)).toEqual(['SO-1']);
  });

  test('goods that came back are to be brought again, unless the return is cancelled', async () => {
    const parcel: Do = { id: 'P', so: 'SO-1', type: 'POSTAGE', goods: [['a', 2]] };
    expect(await gone(world([['a', 'SO-1', 2]], [parcel], [['P:a', 1, 'RECEIVED']]))).toEqual([]);
    expect(await gone(world([['a', 'SO-1', 2]], [parcel], [['P:a', 1, 'CANCELLED']]))).toEqual(['SO-1']);
  });

  test('one parcel for two orders: each order is judged by its own lines, not by the DO header', async () => {
    const sb = world([['a', 'SO-1', 1], ['b', 'SO-2', 1], ['c', 'SO-3', 1]], [
      { id: 'P', so: 'SO-1', type: 'POSTAGE', goods: [['a', 1], ['b', 1]] }, { id: 'L', so: 'SO-9', type: null, goods: [['c', 1]] },
    ]);
    expect((await gone(sb, ['SO-1', 'SO-2', 'SO-3'])).sort()).toEqual(['SO-1', 'SO-2']);
  });

  test('a failed read throws instead of answering "none"', async () => {
    const sb = fakeSb({ delivery_order_items: [] }, { delivery_order_items: ['id'] });
    await expect(sosGoneByPost(ctx, sb, ['SO-1'])).rejects.toThrow();
  });
});

test('only goods on DRAFT postage DOs are taken out of what is left to bring', async () => {
  const sb = world([['a', 'SO-1', 5]], [
    { id: 'P1', so: 'SO-1', type: 'POSTAGE', status: 'DRAFT', goods: [['a', 1]] }, { id: 'P2', so: 'SO-1', type: 'POSTAGE', status: 'LOADED', goods: [['a', 1]] },
    { id: 'L', so: 'SO-1', type: 'LORRY', status: 'DRAFT', goods: [['a', 1]] }, { id: 'N', so: 'SO-1', type: null, status: 'DRAFT', goods: [['a', 1]] },
  ]);
  const { postage, lorry } = await draftQtyByDoc(ctx, sb, ['SO-1']);
  expect([postage, lorry]).toEqual([new Map([['SO-1', 1]]), new Map([['SO-1', 2]])]);
  expect(lessDraftPostage(new Map([['SO-1', 4], ['SO-2', 3]]), postage, lorry)).toEqual(new Map([['SO-1', 3], ['SO-2', 3]]));
});

test('goods on a draft postage DO and on a draft lorry DO too stay left for the lorry', () => {
  const one = new Map([['SO-1', 1]]);
  expect(lessDraftPostage(one, one, one)).toEqual(one);
  expect(lessDraftPostage(one, one, new Map())).toEqual(new Map([['SO-1', 0]]));
});

describe('the goods of a row of the whole order', () => {
  const lines = [{ id: 'sofa', qty: 1 }, { id: 'a', qty: 3 }];
  const items: Parameters<typeof world>[0] = [['sofa', 'SO-1', 1], ['a', 'SO-1', 3]];
  const parcel = (qty: number, over: Partial<Do> = {}): Do => ({ id: 'P', so: 'SO-9', type: 'POSTAGE', goods: [['a', qty]], ...over });
  const lorry = (type: string | null, a: number): Do => ({ id: 'L', so: 'SO-1', type, status: 'DRAFT', goods: [['sofa', 1], ...(a ? [['a', a] as [string, number]] : [])] });

  test.each(['LORRY', null])('leave out what a parcel took, never what a DO of type %s holds', async (type) => {
    expect(await linesNotPosted(ctx, world(items, [lorry(type, 0), parcel(3)]), lines)).toEqual([{ id: 'sofa', qty: 1 }]);
    expect(await linesNotPosted(ctx, world(items, [lorry(type, 0), parcel(2)]), lines)).toEqual([{ id: 'sofa', qty: 1 }, { id: 'a', qty: 1 }]);
    expect(await linesNotPosted(ctx, world(items, [lorry(type, 2), parcel(3, { status: 'DRAFT' })]), lines)).toEqual([{ id: 'sofa', qty: 1 }, { id: 'a', qty: 2 }]);
    expect(await linesNotPosted(ctx, world(items, [lorry(type, 1)]), lines)).toEqual(lines);
  });

  test('a cancelled parcel took nothing, and goods that came back are to be brought again', async () => {
    expect(await linesNotPosted(ctx, world(items, [parcel(3, { status: 'CANCELLED' })]), lines)).toEqual(lines);
    expect(await linesNotPosted(ctx, world(items, [parcel(3)], [['P:a', 1, 'RECEIVED']]), lines)).toEqual([{ id: 'sofa', qty: 1 }, { id: 'a', qty: 1 }]);
  });
});
