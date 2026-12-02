/* Dead stock agrees with the allocator (owner rule 2026-12-02: "dead stock =
   goods no live order can or does use"). Procurement Overview used to net ALL
   stock of an item+variant, in every warehouse, against ALL open demand:
   (a) a company-1 hard-bound line already covered by its own live PO still
       "needed" free stock;
   (b) stock in another warehouse, or in a showroom / display / service one,
       was netted against an order that could never draw it;
   (c) blank-variant (migrated) stock was matched to a variant line, which the
       allocator never does (docs/bugs/0572). */
import { describe, expect, test } from 'vitest';
import { demandLinesOf, loadOpenDemand, type OpenLine } from './open-demand';
import { fillStockAgainstDemand } from './procurement-period';

const line = (o: Partial<OpenLine>): OpenLine => ({
  itemCode: 'JAGER-(Q)', itemGroup: 'bedframe', variantKey: 'colour=GREY', warehouseId: 'KL', selling: true, dated: true,
  remaining: 1, held: 0, incoming: 0, ...o,
});
const stock = (warehouseId: string, variantKey: string, qty: number, itemCode = 'JAGER-(Q)') => ({ warehouseId, itemCode, variantKey, qty });
const deadOf = (rows: ReturnType<typeof stock>[], lines: OpenLine[], companyId: number) =>
  [...fillStockAgainstDemand(rows, demandLinesOf(companyId, lines), () => null).values()].map((f) => f.dead);

describe('(a) company 1 hard binding', () => {
  test('a bound line its own live PO still covers does not need free stock: the free unit is dead', () => {
    expect(deadOf([stock('KL', 'colour=GREY', 1)], [line({ incoming: 1 })], 1)).toEqual([1]);
  });
  test('only the part its PO does not cover needs free stock', () => {
    expect(deadOf([stock('KL', 'colour=GREY', 3)], [line({ remaining: 3, incoming: 1 })], 1)).toEqual([1]);
  });
  test('units the allocator already gave the line are used, whatever its PO', () => {
    expect(deadOf([stock('KL', 'colour=GREY', 1)], [line({ held: 1, incoming: 1 })], 1)).toEqual([0]);
  });
  test('company 2 pools: an own PO does not free stock the line could take', () => {
    expect(deadOf([stock('KL', 'colour=GREY', 1)], [line({ incoming: 1 })], 2)).toEqual([0]);
  });
});

describe('(b) warehouse', () => {
  test('stock in another warehouse is not needed by this line', () => {
    expect(deadOf([stock('PJ', 'colour=GREY', 1), stock('KL', 'colour=GREY', 1)], [line({})], 1)).toEqual([1, 0]);
  });
  test('a line in a non-selling warehouse, or with none, needs nothing', () => {
    expect(demandLinesOf(1, [line({ selling: false }), line({ warehouseId: null })])).toEqual([]);
  });
});

describe('(c) blank variant', () => {
  test('blank-variant stock is never taken by a company-1 bound line still waiting', () => {
    expect(deadOf([stock('KL', '', 2)], [line({ remaining: 2 })], 1)).toEqual([2]);
  });
  test('a bound line with no variant does not take blank stock from the pool either', () => {
    expect(deadOf([stock('KL', '', 1)], [line({ variantKey: '' })], 1)).toEqual([1]);
  });
  test('a pooled company-1 line (mattress, no variant) still takes blank stock, as the allocator does', () => {
    expect(deadOf([stock('KL', '', 1, 'M-1')], [line({ itemCode: 'M-1', itemGroup: 'mattress', variantKey: '' })], 1)).toEqual([0]);
  });
});

type Row = Record<string, unknown>;
function fakeSb(tables: Record<string, Row[]>) {
  class Q {
    rows: Row[];
    constructor(rows: Row[]) { this.rows = [...rows]; }
    select() { return this; }
    eq(col: string, val: unknown) { this.rows = this.rows.filter((r) => r[col] === undefined || r[col] === val); return this; }
    in(col: string, vals: unknown[]) { this.rows = this.rows.filter((r) => vals.includes(r[col])); return this; }
    not() { return this; }
    order() { return this; }
    range(from: number, to: number) { this.rows = this.rows.slice(from, to + 1); return this; }
    then<T>(onF: (v: { data: Row[]; error: null }) => T) { return Promise.resolve({ data: this.rows, error: null }).then(onF); }
  }
  return { from: (t: string) => new Q(tables[t] ?? []) };
}

describe('loadOpenDemand', () => {
  test('resolves the warehouse from the order, nets delivered units, and reads held and incoming', async () => {
    const so = { status: 'CONFIRMED', customer_delivery_date: '2026-12-20', sales_location: 'KL WH', customer_state: null };
    const sb = fakeSb({
      mfg_sales_order_items: [
        { id: 'a', item_code: 'JAGER-(Q)', item_group: 'bedframe', variants: null, qty: 3, warehouse_id: null, stock_status: 'PARTIAL', stock_qty_ready: 1, line_delivery_date: null, cancelled: false, so },
        { id: 'b', item_code: 'M-1', item_group: 'mattress', variants: null, qty: 2, warehouse_id: 'w-dsp', stock_status: 'PENDING', stock_qty_ready: 0, line_delivery_date: null, cancelled: false, so },
      ],
      delivery_order_items: [{ so_item_id: 'a', qty: 1, do: { status: 'DELIVERED' } }],
      warehouses: [{ id: 'w-kl', code: 'KL WH', name: 'KL', type: 'warehouse' }, { id: 'w-dsp', code: 'DSP', name: 'Display', type: 'display' }],
      state_warehouse_mappings: [],
      purchase_order_items: [{ so_item_id: 'a', qty: 1, received_qty: 0, company_id: 1, po: { status: 'SUBMITTED' } }, { so_item_id: 'a', qty: 5, received_qty: 0, company_id: 1, po: { status: 'CANCELLED' } }],
    });
    const r = await loadOpenDemand(sb, 1, (q) => q, () => true);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.demand).toEqual([{ warehouseId: 'w-kl', itemCode: 'JAGER-(Q)', variantKey: '', dated: true, match: 'exact', tier: 'held', qty: 1 }]);
  });
});
