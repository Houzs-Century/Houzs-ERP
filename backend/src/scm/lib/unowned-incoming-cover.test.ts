import { describe, expect, test } from 'vitest';
import { coverUnownedFromStockPos, loadLiveStockPoSupply, stockPoCoverRefusal, type StockPoSupply, type UnownedLine } from './unowned-incoming-cover';
import { computeVariantKey } from '../shared';
import { withArrowAliases } from './fake-postgrest';

const line = (id: string, over: Partial<UnownedLine> = {}): UnownedLine => ({
  id, docNo: `SO-${id}`, deliveryDate: '2027-01-10', itemCode: 'CODY-1A', variantKey: 'fabriccode=red', warehouseId: 'KL', need: 1, onHand: 0, setKey: null, ...over,
});
const po = (poNumber: string, qtyLeft: number, over: Partial<StockPoSupply> = {}): StockPoSupply => ({
  poNumber, eta: '2026-12-30', qtyLeft, supplierId: null, warehouseId: 'KL', itemCode: 'CODY-1A', variantKey: 'fabriccode=red', ...over,
});

describe('coverUnownedFromStockPos', () => {
  test('matches on the canonical variant and spends the supply in place', () => {
    const supply = [po('PO-1', 2, { variantKey: 'fabriccode=RED' })];
    const out = coverUnownedFromStockPos([line('a')], supply);
    expect(out.get('a')).toMatchObject({ qty: 1, poNumber: 'PO-1' });
    expect(supply[0]!.qtyLeft).toBe(1);
  });

  test('earliest PO first; a line spanning two POs names the first', () => {
    const out = coverUnownedFromStockPos([line('a', { need: 3 })], [po('PO-LATE', 5, { eta: '2027-01-20' }), po('PO-EARLY', 1, { eta: '2026-12-20' })]);
    expect(out.get('a')).toMatchObject({ qty: 3, poNumber: 'PO-EARLY' });
  });

  test('a sofa set takes one PO for every module or nothing', () => {
    const set = (id: string, code: string) => line(id, { itemCode: code, setKey: 'KL|SO-1|CODY' });
    const split = coverUnownedFromStockPos([set('m1', 'CODY-1A'), set('m2', 'CODY-2S')], [po('PO-A', 1), po('PO-B', 1, { itemCode: 'CODY-2S' })]);
    expect(split.size).toBe(0);
    const whole = coverUnownedFromStockPos([set('m1', 'CODY-1A'), set('m2', 'CODY-2S')], [po('PO-A', 1), po('PO-B', 1, { itemCode: 'CODY-2S' }), po('PO-B', 1)]);
    expect(whole.get('m1')?.poNumber).toBe('PO-B');
    expect(whole.get('m2')?.poNumber).toBe('PO-B');
  });

  test('a set with a module already on stock takes no PO', () => {
    const out = coverUnownedFromStockPos([line('m1', { setKey: 'S', need: 0, onHand: 1 }), line('m2', { setKey: 'S', itemCode: 'CODY-2S' })], [po('PO-B', 1, { itemCode: 'CODY-2S' })]);
    expect(out.size).toBe(0);
  });

  test('a set module already delivered (need 0, nothing on hand) does not block the rest', () => {
    const out = coverUnownedFromStockPos([line('m1', { setKey: 'S', need: 0, variantKey: '' }), line('m2', { setKey: 'S', itemCode: 'CODY-2S' })], [po('PO-B', 1, { itemCode: 'CODY-2S' })]);
    expect(out.get('m2')).toMatchObject({ qty: 1, poNumber: 'PO-B' });
    expect(out.has('m1')).toBe(false);
  });
});

type Row = Record<string, unknown>;
const fakeSb = (tables: Record<string, Row[]>) => ({
  from(table: string) {
    let rows = [...(tables[table] ?? [])];
    let win: [number, number] | null = null;
    let cols = '';
    const q = {
      select: (c?: string) => { cols = c ?? ''; return q; },
      eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
      in: (c: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[c])); return q; },
      not: (c: string) => { rows = rows.filter((r) => r[c] != null); return q; },
      order: () => q,
      range: (f: number, t: number) => { win = [f, t]; return q; },
      then: (ok: (v: { data: Row[]; error: null }) => unknown) => ok({ data: (win ? rows.slice(win[0], win[1] + 1) : rows).map((r) => withArrowAliases(r, cols)), error: null }),
    };
    return q;
  },
});

describe('POST /from-sos: a live, joint stock-PO cover check (owner 2026-12-16)', () => {
  const RED = { fabricCode: 'RED' };
  const poRow = (id: string, over: Row = {}): Row => ({
    id, item_code: 'CODY-(Q)', item_group: 'bedframe', variants: RED, qty: 1, received_qty: 0, so_item_id: null, warehouse_id: 'KL', delivery_date: '2026-12-30', company_id: 1,
    po: { po_number: `HC-PO-${id}`, status: 'SUBMITTED', expected_at: '2026-12-30', purchase_location_id: 'KL', supplier_id: null }, ...over,
  });
  const soRow = (id: string, over: Row = {}): Row => ({ id, cancelled: false, qty: 1, item_group: 'bedframe', variants: RED, so: { status: 'CONFIRMED' }, dos: [], company_id: 1, ...over });
  const supplyOf = (t: Record<string, Row[]>) => loadLiveStockPoSupply(fakeSb(t), 1, ['CODY-(Q)']);
  const vk = computeVariantKey('bedframe', RED);
  const line = (id: string, due: string, need = 1): UnownedLine => ({ id, docNo: `HC-SO-${id}`, deliveryDate: due, itemCode: 'CODY-(Q)', variantKey: vk, warehouseId: 'KL', need, onHand: 0, setKey: null });
  const pick = (soItemId: string, qty: number, remaining = 1) => ({ soItemId, docNo: `HC-SO-${soItemId}`, itemCode: 'CODY-(Q)', qty, remaining });

  test('free supply by the one rule: unlinked, a dead link and a qty-cut excess count; a live holder and a live slice do not', async () => {
    const supply = await supplyOf({
      purchase_order_items: [
        poRow('free'),
        poRow('dead', { so_item_id: 'dead' }),
        poRow('held', { so_item_id: 'live' }),
        poRow('cut', { so_item_id: 'cut', qty: 3 }),
        poRow('sliced'),
      ],
      mfg_sales_order_items: [soRow('dead', { cancelled: true }), soRow('live'), soRow('cut', { qty: 1 }), soRow('x')],
      purchase_order_item_allocations: [{ id: 'al', purchase_order_item_id: 'sliced', so_item_id: 'x', company_id: 1 }],
    });
    expect(supply.map((s) => [s.poNumber, s.qtyLeft]).sort()).toEqual([['HC-PO-cut', 2], ['HC-PO-dead', 1], ['HC-PO-free', 1]]);
  });

  test('a PO closed as RECEIVED (short-shipped) or DRAFT/CANCELLED offers nothing, as in MRP', async () => {
    const closed = (id: string, status: string) => poRow(id, { po: { po_number: `HC-PO-${id}`, status, expected_at: '2026-12-30', purchase_location_id: 'KL', supplier_id: null } });
    const supply = await supplyOf({ purchase_order_items: [closed('r', 'RECEIVED'), closed('d', 'DRAFT'), closed('c', 'CANCELLED'), poRow('open')], mfg_sales_order_items: [], purchase_order_item_allocations: [] });
    expect(supply.map((s) => s.poNumber)).toEqual(['HC-PO-open']);
  });

  test('a receipt on a PO raised for a variant the line no longer wants does not count against its new PO', async () => {
    const BLUE = { fabricCode: 'BLUE' };
    const supply = await supplyOf({
      purchase_order_items: [
        poRow('oldred', { so_item_id: 'chg', qty: 2, received_qty: 2, po: { po_number: 'HC-PO-oldred', status: 'RECEIVED', expected_at: null, purchase_location_id: 'KL', supplier_id: null } }),
        poRow('newblue', { so_item_id: 'chg', qty: 2, variants: BLUE }),
      ],
      mfg_sales_order_items: [soRow('chg', { qty: 2, variants: BLUE })],
      purchase_order_item_allocations: [],
    });
    expect(supply).toEqual([]);
  });

  test('two picks are checked together: one stock-PO unit covers the queue-first line only', async () => {
    const supply = await supplyOf({ purchase_order_items: [poRow('free')], mfg_sales_order_items: [], purchase_order_item_allocations: [] });
    const cover = coverUnownedFromStockPos([line('late', '2027-02-01'), line('early', '2027-01-01')], supply);
    expect(cover.get('early')).toMatchObject({ qty: 1, poNumber: 'HC-PO-free' });
    expect(cover.has('late')).toBe(false);
    expect(stockPoCoverRefusal([pick('late', 1), pick('early', 1)], cover)).toMatchObject({ error: 'covered_by_stock_po', soItemId: 'early', poNumber: 'HC-PO-free', remaining: 0 });
    expect(stockPoCoverRefusal([pick('late', 1)], cover)).toBeNull();
  });

  test('ordering only the uncovered rest is allowed', async () => {
    const supply = await supplyOf({ purchase_order_items: [poRow('free')], mfg_sales_order_items: [], purchase_order_item_allocations: [] });
    const cover = coverUnownedFromStockPos([line('a', '2027-01-01', 2)], supply);
    expect(stockPoCoverRefusal([pick('a', 2, 2)], cover)).toMatchObject({ remaining: 1 });
    expect(stockPoCoverRefusal([pick('a', 1, 2)], cover)).toBeNull();
  });
});
