import { describe, expect, it } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';
import { packUpdates, readItemMeasures } from './pack-measures';

const parcel = (id: string, day: string, goods: Array<[string, number]>, extra: Row = {}) => ({
  head: { id, do_number: `DO-${id}`, company_id: 1, delivery_type: 'POSTAGE', created_at: `2026-12-${day}T02:00:00Z`, courier_weight_g: 1100, courier_length_mm: 500, courier_width_mm: 300, courier_height_mm: 120, ...extra },
  items: goods.map(([item_code, qty], i) => ({ id: `${id}-${i}`, delivery_order_id: id, company_id: extra.company_id ?? 1, item_code, qty })),
});
const read = async (parcels: Array<ReturnType<typeof parcel>>, products: Row[], ...codes: string[]) => {
  const of = await readItemMeasures(fakeSb({ mfg_products: products, delivery_orders: parcels.map((p) => p.head), delivery_order_items: parcels.flatMap((p) => p.items) }) as never, 1, codes);
  return codes.map((c) => of!(c));
};
const product = (code: string, extra: Row = {}): Row => ({ id: code, code, company_id: 1, pack_weight_g: 1400, pack_length_mm: 600, pack_width_mm: 400, pack_height_mm: 140, ...extra });

describe('readItemMeasures', () => {
  it("gives the company's own product data and the newest parcel that held only that product", async () => {
    const parcels = [parcel('old', '20', [['P', 1]]), parcel('new', '28', [['P', 1], ['P', 2]], { courier_weight_g: 3300, courier_length_mm: null }), parcel('mixed', '29', [['P', 1], ['Q', 1]]), parcel('other', '30', [['P', 1]], { company_id: 2 })];
    expect(await read(parcels, [product('P'), product('Q', { company_id: 2 })], 'P', 'Q')).toEqual([
      { pack: { weightG: 1400, sizeMm: [600, 400, 140] }, last: { doNumber: 'DO-new', at: '2026-12-28T02:00:00Z', qty: 3, weightG: 3300, sizeMm: null } },
      { pack: null, last: null },
    ]);
  });
  it('finds a product whose code holds a double quote, which a plain in-list loses', async () => {
    const sb = fakeSb({ mfg_products: [product('PILLOW 5" (S)')], delivery_orders: [], delivery_order_items: [] });
    const from = sb.from.bind(sb);
    const lossy = Object.assign(sb, { from: (table: string) => {
      const q = from(table);
      const plainIn = q.in.bind(q);
      return Object.assign(q, { in: (col: string, vals: unknown[]) => plainIn(col, vals.some((v) => String(v).includes('"')) ? [] : vals) });
    } });
    const of = await readItemMeasures(lossy as never, 1, ['PILLOW 5" (S)']);
    expect(of!('PILLOW 5" (S)').pack?.weightG).toBe(1400);
  });
  it('leaves out lorry DOs and parcels without a weight', async () => {
    const [p] = await read([parcel('a', '20', [['P', 1]], { delivery_type: 'LORRY' }), parcel('b', '21', [['P', 1]], { courier_weight_g: null })], [product('P', { pack_weight_g: null, pack_length_mm: null, pack_width_mm: null, pack_height_mm: null })], 'P');
    expect(p).toEqual({ pack: { weightG: null, sizeMm: null }, last: null });
  });
});

describe('packUpdates', () => {
  it('changes only what was sent, and takes blanks', () => {
    expect(packUpdates({})).toEqual({ ok: true, updates: {} });
    expect(packUpdates({ packWeightG: 1400, packSizeMm: null })).toEqual({ ok: true, updates: { pack_weight_g: 1400, pack_length_mm: null, pack_width_mm: null, pack_height_mm: null } });
    expect(packUpdates({ packSizeMm: [600, 400, 140] })).toEqual({ ok: true, updates: { pack_length_mm: 600, pack_width_mm: 400, pack_height_mm: 140 } });
  });
  it.each([[{ packWeightG: 0 }], [{ packWeightG: 1.5 }], [{ packWeightG: '5' }], [{ packSizeMm: [1, 2] }], [{ packSizeMm: [1, 2, 0] }], [{ packSizeMm: 'x' }]])('refuses %j', (body) => {
    expect(packUpdates(body).ok).toBe(false);
  });
});
