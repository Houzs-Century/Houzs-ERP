// Unit tests for computeMrp's variant coverage math and its read paging.
//
// The MRP coverage engine is FLOATING by design: coverage is recomputed at read
// time, pooled globally across SOs, and evaporates on delivery (owner-confirmed
// intentional — NOT under test here).
//
// TWO RULES ARE PINNED HERE.
//
// 1. SUPPLY MATCHES DEMAND ON THE FULL BUCKET KEY. There used to be a fallback
//    that let the same-warehouse EMPTY-variant ('') PO pool cover a
//    specific-variant demand bucket that had no PO of its own. The owner ruled it
//    out twice (2026-08-16) — 「variant 不一样的话 应该不能拿来给那个SO 用不是吗?」
//    — so a PO whose variants differ may not cover that SO line, and the tests
//    that used to assert the fallback now assert its absence. What survives from
//    audit R4 is the other half of that rule: a variant bucket's own PO is its
//    only supply, never doubled by anything.
//
// 2. EVERY MULTI-ROW READ IS PAGED. See the fake's row ceiling below.
//
// Route-level coverage isn't possible in this harness (scm rides Supabase
// Postgres; the harness rebuilds only the D1 side), so these drive computeMrp
// through a minimal fake PostgREST client — same shape as so-converted-po.test.ts,
// extended with the operators this engine chains (eq / in / order / limit / range).
import { describe, expect, test } from 'vitest';
import { computeMrp, mrpStockAssignment, stockAssignmentKey, parseIncludeUndated, InvalidQueryFlag } from './mrp';
import { NO_BUFFERS } from '../lib/lead-time';
import { distributeAssignedToLots, isMakeToOrderCategory } from '../lib/inventory-movements';
import { parsePgrestInList } from '../lib/pgrest-in-list';
import { computeVariantKey, type VariantAttrs } from '../shared';

type Row = Record<string, unknown>;

const PGRST_MAX_ROWS = 1000;

function fakeSb(tables: Record<string, Row[]>) {
  class Q {
    rows: Row[];
    private window: [number, number] | null = null;
    constructor(rows: Row[]) { this.rows = [...rows]; }
    select() { return this; }
    eq(col: string, val: unknown) { this.rows = this.rows.filter((r) => r[col] === val); return this; }
    in(col: string, vals: unknown[]) { this.rows = this.rows.filter((r) => (vals as unknown[]).includes(r[col])); return this; }
    /* The ESCAPED in-list section 2 and the supplier reader now build —
       supabase-js cannot serialise an item code carrying a `"`, which emptied
       38 codes' suppliers in production (docs/bugs/0780). Parsed by the SAME
       function the engine writes with, never a second split(','). */
    filter(col: string, op: string, val: string) {
      if (op !== 'in') throw new Error(`fake: filter(${op}) is not implemented`);
      return this.in(col, parsePgrestInList(val));
    }
    not() { return this; }
    is(col: string, val: unknown) { this.rows = this.rows.filter((r) => (r[col] ?? null) === val); return this; }
    /* A string is the key of a paged read (paginateAfter): the rows after it. */
    gt(col: string, val: number | string) {
      this.rows = typeof val === 'string'
        ? this.rows.filter((r) => String(r[col]) > val)
        : this.rows.filter((r) => Number(r[col] ?? 0) > val);
      return this;
    }
    limit(n: number) { this.rows = this.rows.slice(0, n); return this; }
    /* Sorted as Postgres sorts, so a read that pages by its key gets its pages in key order. */
    order(col?: string) {
      if (col) this.rows = [...this.rows].sort((x, y) => (String(x[col]) < String(y[col]) ? -1 : String(x[col]) > String(y[col]) ? 1 : 0));
      return this;
    }
    range(from: number, to: number) { this.window = [from, to]; return this; }
    private result() {
      const windowed = this.window ? this.rows.slice(this.window[0], this.window[1] + 1) : this.rows;
      return { data: windowed.slice(0, PGRST_MAX_ROWS), error: null as null };
    }
    then<T>(onF: (v: { data: Row[]; error: null }) => T, onR?: (e: unknown) => T) {
      return Promise.resolve(this.result()).then(onF, onR);
    }
  }
  return { from: (table: string) => new Q(tables[table] ?? []) };
}

const BASE_TABLES: Record<string, Row[]> = {
  mfg_sales_order_items: [],
  purchase_order_items: [],
  inventory_balances: [],
  mfg_products: [],
  warehouses: [],
  state_warehouse_mappings: [],
  supplier_material_bindings: [],
  suppliers: [],
  mrp_category_lead_times: [],
  fabric_trackings: [],
  delivery_order_items: [],
  delivery_return_items: [],
  v_inventory_lots_open: [],
};

const opts = { catFilter: null, whFilter: null, includeUndated: true, companyId: null, leadBuffers: NO_BUFFERS };

const demandRed = (qty: number): Row => ({
  id: 'si-red', doc_no: 'SO-1', item_code: 'BF-100', description: 'Baron Bedframe',
  item_group: 'bedframe', variants: { fabricCode: 'RED' }, qty,
  warehouse_id: 'W1', line_delivery_date: '2026-12-01', line_no: 1, created_at: '2026-07-01T00:00:00Z',
  cancelled: false,
  so: { debtor_name: 'Acme', status: 'CONFIRMED', so_date: '2026-07-01', customer_delivery_date: '2026-12-01', processing_date: '2026-07-02', customer_state: null },
});

const poLine = (poNumber: string, qty: number, variant: Row | null, eta: string): Row => ({
  item_code: 'BF-100', item_group: 'bedframe', variants: variant ?? {}, qty, received_qty: 0,
  delivery_date: eta, supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
  warehouse_id: 'W1', so_item_id: null,
  po: {
    po_number: poNumber, status: 'SUBMITTED', expected_at: eta,
    supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
    purchase_location_id: 'W1', supplier_id: null,
  },
});

describe('computeMrp — supply must match demand on the FULL variant key', () => {
  test('a real variant with its own PO does NOT also count the stale "" PO on top', async () => {
    const sb = fakeSb({
      mfg_sales_order_items: [demandRed(8)],
      purchase_order_items: [
        poLine('PO-RED', 5, { fabricCode: 'RED' }, '2026-11-01'),
        poLine('PO-LEGACY', 5, null, '2026-10-01'),
      ],
      inventory_balances: [],
      mfg_products: [],
      warehouses: [],
      supplier_material_bindings: [],
      suppliers: [],
      mrp_category_lead_times: [],
      fabric_trackings: [],
      delivery_order_items: [],
      delivery_return_items: [],
    });

    const res = await computeMrp(asSb(sb), opts);
    expect(res.skus).toHaveLength(1);
    const row = res.skus[0]!;
    expect(row.itemCode).toBe('BF-100');
    expect(row.variantKey).toBe('fabriccode=red');
    expect(row.qtyNeeded).toBe(8);
    expect(row.stock).toBe(0);
    expect(row.poOutstanding).toBe(5);
    expect(row.shortage).toBe(3);
    expect(res.totals.shortageUnits).toBe(3);
  });

  test('a variant demand with NO own PO is NOT covered by an empty-variant PO', async () => {
    // Demand 5 of RED, no RED PO — only an empty-variant '' PO for 5 in the same
    // warehouse for the same SKU. That PO is for a bedframe with no fabric
    // recorded; RED is a bedframe with one. Owner 2026-08-16: different variant,
    // different thing, so it cannot be handed to this SO.
    //
    // This test asserted the OPPOSITE until 2026-08-16 ("fallback preserved").
    // The fallback is gone: shortage 5, and PO Outstanding shows 0 rather than
    // parking 5 units on the row that will never receive them.
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [demandRed(5)],
      purchase_order_items: [poLine('PO-LEGACY', 5, null, '2026-10-01')],
    });

    const res = await computeMrp(asSb(sb), opts);
    expect(res.skus).toHaveLength(1);
    const row = res.skus[0]!;
    expect(row.variantKey).toBe('fabriccode=red');
    expect(row.poOutstanding).toBe(0);
    expect(row.shortage).toBe(5);
    expect(row.lines).toHaveLength(1);
    expect(row.lines[0]!.source).toBe('shortage');
    expect(row.lines[0]!.poNumber).toBeNull();
    expect(res.totals.shortageUnits).toBe(5);
  });

  test('the empty-variant demand bucket still draws the empty-variant PO (its OWN pool)', async () => {
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [{ ...demandRed(5), variants: {} }],
      purchase_order_items: [poLine('PO-LEGACY', 5, null, '2026-10-01')],
    });

    const res = await computeMrp(asSb(sb), opts);
    const row = res.skus[0]!;
    expect(row.variantKey).toBe('');
    expect(row.poOutstanding).toBe(5);
    expect(row.shortage).toBe(0);
    expect(row.lines[0]!.poNumber).toBe('PO-LEGACY');
  });

  test('two different real variants never cover each other', async () => {
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [demandRed(4)],
      purchase_order_items: [poLine('PO-BLUE', 9, { fabricCode: 'BLUE' }, '2026-10-01')],
    });

    const res = await computeMrp(asSb(sb), opts);
    const red = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
    expect(red.poOutstanding).toBe(0);
    expect(red.shortage).toBe(4);
  });

  test('MATTRESS is unaffected: no key attributes, so its key is "" either way', async () => {
    const mattress: Row = {
      ...demandRed(3), id: 'si-mat', doc_no: 'SO-MAT', item_code: 'MAT-100',
      item_group: 'mattress', variants: { fabricCode: 'RED' },
    };
    const matPo: Row = {
      ...poLine('PO-MAT', 3, null, '2026-10-01'), item_code: 'MAT-100', item_group: 'mattress',
    };
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [mattress],
      purchase_order_items: [matPo],
    });

    const res = await computeMrp(asSb(sb), opts);
    expect(res.skus).toHaveLength(1);
    const row = res.skus[0]!;
    expect(row.itemCode).toBe('MAT-100');
    expect(row.variantKey).toBe('');
    expect(row.poOutstanding).toBe(3);
    expect(row.shortage).toBe(0);
  });

  test('a non-sofa line carries its SO line remark (the customised spec) to MRP', async () => {
    const chair: Row = { ...demandRed(2), id: 'si-chair', item_code: 'DINING CHAIR', item_group: 'dining', variants: {}, remark: ' 7011 dc-ls ' };
    const plain: Row = { ...chair, id: 'si-plain', remark: null };
    const res = await computeMrp(asSb(fakeSb({ ...BASE_TABLES, mfg_sales_order_items: [chair, plain] })), opts);
    const lines = res.skus.flatMap((s) => s.lines);
    expect(lines.find((l) => l.soItemId === 'si-chair')?.remark).toBe('7011 dc-ls');
    expect(lines.find((l) => l.soItemId === 'si-plain')?.remark).toBeNull();
  });

  test('a NULL item_group line keys to "" on BOTH sides, so it matches its own kind and nothing else', async () => {
    const nullGroup: Row = {
      ...demandRed(2), id: 'si-null', doc_no: 'SO-NULL',
      item_group: null, variants: { fabricCode: 'RED' },
    };
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [demandRed(2), nullGroup],
      purchase_order_items: [
        poLine('PO-RED', 2, { fabricCode: 'RED' }, '2026-10-01'),
        { ...poLine('PO-NULLGRP', 2, { fabricCode: 'RED' }, '2026-10-02'), item_group: null },
      ],
    });

    const res = await computeMrp(asSb(sb), opts);
    expect(res.skus.map((s) => s.variantKey).sort()).toEqual(['', 'fabriccode=red']);

    const red = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
    expect(red.qtyNeeded).toBe(2);
    expect(red.poOutstanding).toBe(2);
    expect(red.shortage).toBe(0);

    const unclassified = res.skus.find((s) => s.variantKey === '')!;
    expect(unclassified.qtyNeeded).toBe(2);
    expect(unclassified.poOutstanding).toBe(2);
    expect(unclassified.shortage).toBe(0);
    expect(unclassified.lines[0]!.poNumber).toBe('PO-NULLGRP');
  });
});

const stockRed = (qty: number): Row => ({
  item_code: 'BF-100', warehouse_id: 'W1', variant_key: 'fabriccode=red', qty,
});

describe('mrpStockAssignment — assigned-vs-free split (owner 2026-07-25, dead-stock view)', () => {
  test('10 on hand, 3 allocated to an SO → 3 assigned / 7 free', async () => {
    const sb = fakeSb({
      mfg_sales_order_items: [demandRed(3)],
      purchase_order_items: [],
      inventory_balances: [stockRed(10)],
      mfg_products: [{ code: 'BF-100', name: 'Baron Bedframe', category: 'BEDFRAME' }],
      warehouses: [{ id: 'W1', code: 'KL', name: 'KL WAREHOUSE', is_active: true }],
      supplier_material_bindings: [],
      suppliers: [],
      mrp_category_lead_times: [],
      fabric_trackings: [],
      delivery_order_items: [],
      delivery_return_items: [],
    });

    const res = await computeMrp(asSb(sb), opts);
    const row = res.skus[0]!;
    expect(row.stock).toBe(10);
    expect(row.lines[0]!.source).toBe('stock');
    expect(row.lines[0]!.stockQty).toBe(3);

    const asg = mrpStockAssignment(res);
    const key = stockAssignmentKey('W1', 'BF-100', 'fabriccode=red');
    const bucket = asg.get(key)!;
    expect(bucket.assigned).toBe(3);
    expect(bucket.claims).toHaveLength(1);
    expect(bucket.claims[0]).toMatchObject({ soDocNo: 'SO-1', qty: 3 });

    const [lot] = distributeAssignedToLots([10], bucket.assigned, bucket.claims);
    expect(lot!.assignedQty).toBe(3);
    expect(lot!.freeQty).toBe(7);
    expect(lot!.assignedTo).toEqual([{ soDocNo: 'SO-1', deliveryDate: '2026-12-01', qty: 3 }]);
  });

  test('a make-to-order SKU with stock but NO SO demand → all free = dead stock', async () => {
    const sb = fakeSb({
      mfg_sales_order_items: [],
      purchase_order_items: [],
      inventory_balances: [stockRed(6)],
      mfg_products: [{ code: 'BF-100', name: 'Baron Bedframe', category: 'BEDFRAME' }],
      warehouses: [{ id: 'W1', code: 'KL', name: 'KL WAREHOUSE', is_active: true }],
      supplier_material_bindings: [],
      suppliers: [],
      mrp_category_lead_times: [],
      fabric_trackings: [],
      delivery_order_items: [],
      delivery_return_items: [],
    });

    const res = await computeMrp(asSb(sb), opts);
    const asg = mrpStockAssignment(res);
    const key = stockAssignmentKey('W1', 'BF-100', 'fabriccode=red');
    expect(asg.get(key)).toBeUndefined();

    const [lot] = distributeAssignedToLots([6], asg.get(key)?.assigned ?? 0, asg.get(key)?.claims ?? []);
    expect(lot!.assignedQty).toBe(0);
    expect(lot!.freeQty).toBe(6);
    expect(isMakeToOrderCategory('BEDFRAME')).toBe(true);
    expect(isMakeToOrderCategory('MATTRESS')).toBe(false);
  });
});

describe('distributeAssignedToLots — FIFO spread across multiple lots', () => {
  test('assigns oldest lots first, splitting the boundary lot', () => {
    const claims = [
      { soDocNo: 'SO-A', deliveryDate: '2026-10-01', qty: 3 },
      { soDocNo: 'SO-B', deliveryDate: '2026-11-01', qty: 1 },
    ];
    const out = distributeAssignedToLots([2, 3, 5], 4, claims);
    expect(out[0]).toMatchObject({ assignedQty: 2, freeQty: 0 });
    expect(out[1]).toMatchObject({ assignedQty: 2, freeQty: 1 });
    expect(out[2]).toMatchObject({ assignedQty: 0, freeQty: 5 });
    expect(out[0]!.assignedTo).toEqual([{ soDocNo: 'SO-A', deliveryDate: '2026-10-01', qty: 2 }]);
    expect(out[1]!.assignedTo).toEqual([
      { soDocNo: 'SO-A', deliveryDate: '2026-10-01', qty: 1 },
      { soDocNo: 'SO-B', deliveryDate: '2026-11-01', qty: 1 },
    ]);
  });

  test('null-safe: empty lots / over-assignment are capped, never negative', () => {
    expect(distributeAssignedToLots([], 5, [])).toEqual([]);
    const [lot] = distributeAssignedToLots([3], 99, [{ soDocNo: 'SO-X', deliveryDate: null, qty: 99 }]);
    expect(lot).toMatchObject({ assignedQty: 3, freeQty: 0 });
  });
});

const sofaDemand = (id: string, docNo: string, qty: number, delivery: string | null): Row => ({
  id, doc_no: docNo, item_code: 'SF-100', description: 'Lotti Sofa',
  item_group: 'sofa', variants: { fabricCode: 'RED' }, qty,
  warehouse_id: 'W1', line_delivery_date: delivery, line_no: 1, created_at: '2026-07-01T00:00:00Z',
  cancelled: false,
  so: { debtor_name: 'Acme', status: 'CONFIRMED', so_date: '2026-07-01', customer_delivery_date: delivery, processing_date: '2026-07-02', customer_state: null },
});

const sofaPoLine = (poNumber: string, qty: number, variant: Row | null, eta: string): Row => ({
  item_code: 'SF-100', item_group: 'sofa', variants: variant ?? {}, qty, received_qty: 0,
  delivery_date: eta, supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
  warehouse_id: 'W1', so_item_id: null,
  po: {
    po_number: poNumber, status: 'SUBMITTED', expected_at: eta,
    supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
    purchase_location_id: 'W1', supplier_id: null,
  },
});

describe('computeMrp — sofa supply matches on the full variant key too', () => {
  test('a sofa variant with NO own PO is NOT covered by an empty-variant sofa PO', async () => {
    // Demand a 5-set of RED sofa; the ONLY supply is an empty-variant '' PO
    // for 5. Sofa's key is fabricCode + seatHeight + legHeight, so that PO is a
    // sofa with no fabric, no seat and no leg recorded — it cannot stand in for
    // a colour-matched set (owner 2026-08-16).
    //
    // Audit D2 (2026-08-01) added the fallback here to mirror section 7's; this
    // test asserted coverage until the owner's ruling. Both mirrors are now
    // removed together, which is the property that keeps the two paths honest.
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [sofaDemand('si-sofa', 'SO-9', 5, '2026-12-01')],
      purchase_order_items: [sofaPoLine('PO-LEGACY-SOFA', 5, null, '2026-10-01')],
    });

    const res = await computeMrp(asSb(sb), opts);
    expect(res.skus).toHaveLength(0);
    expect(res.sofaSets).toHaveLength(1);
    const set = res.sofaSets[0]!;
    expect(set.variantKey).toBe('fabriccode=red');
    expect(set.orderedQty).toBe(0);
    expect(set.shortageQty).toBe(5);
    expect(set.poNumber).toBeNull();
    expect(res.totals.sofaSetShortageCount).toBe(1);
  });

  test('a sofa variant WITH its own PO draws only that PO, never doubled', async () => {
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [sofaDemand('si-sofa', 'SO-9', 8, '2026-12-01')],
      purchase_order_items: [
        { ...sofaPoLine('PO-RED-SOFA', 5, { fabricCode: 'RED' }, '2026-11-01'), so_item_id: 'si-sofa' },
        { ...sofaPoLine('PO-LEGACY-SOFA', 5, null, '2026-10-01'), so_item_id: 'si-sofa' },
      ],
    });

    const res = await computeMrp(asSb(sb), opts);
    expect(res.sofaSets).toHaveLength(1);
    const set = res.sofaSets[0]!;
    expect(set.orderedQty).toBe(5);
    expect(set.shortageQty).toBe(3);
    expect(set.poNumber).toBe('PO-RED-SOFA');
    expect(res.totals.sofaSetShortageCount).toBe(1);
  });

  test('a sofa line with NO variant key ("" bucket) never self-folds', async () => {
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [{ ...sofaDemand('si-sofa', 'SO-9', 8, '2026-12-01'), variants: {} }],
      purchase_order_items: [{ ...sofaPoLine('PO-LEGACY-SOFA', 5, null, '2026-10-01'), so_item_id: 'si-sofa' }],
    });

    const res = await computeMrp(asSb(sb), opts);
    const set = res.sofaSets[0]!;
    expect(set.variantKey).toBe('');
    expect(set.orderedQty).toBe(5);
    expect(set.shortageQty).toBe(3);
  });
});

describe('computeMrp — one read of each input shared by the two snapshot views (Supabase egress)', () => {
  const tables = () => ({
    ...BASE_TABLES,
    mfg_sales_order_items: [demandRed(5), { ...demandRed(5), id: 'si-undated', doc_no: 'SO-2', line_delivery_date: null }],
    purchase_order_items: [poLine('PO-RED', 6, { fabricCode: 'RED' }, '2026-11-01')],
  });
  const SHARED_TABLES = ['purchase_order_items', 'mfg_sales_order_items', 'inventory_balances', 'mfg_products'] as const;
  const counted = () => {
    const sb = fakeSb(tables());
    const reads = new Map<string, number>();
    return {
      sb: { from: (t: string) => { reads.set(t, (reads.get(t) ?? 0) + 1); return sb.from(t); } },
      readCount: (t: string) => reads.get(t) ?? 0,
    };
  };

  test('the second view reads none of the shared inputs again, with the same results as unshared runs', async () => {
    const page = await computeMrp(fakeSb(tables()) as any, { ...opts, includeUndated: false });
    const list = await computeMrp(fakeSb(tables()) as any, { ...opts, includeUndated: true });

    const { sb, readCount } = counted();
    const shared = new Map();
    const sharedPage = await computeMrp(sb as any, { ...opts, includeUndated: false, sharedReads: shared });
    const afterPage = new Map(SHARED_TABLES.map((t) => [t, readCount(t)]));
    const sharedList = await computeMrp(sb as any, { ...opts, includeUndated: true, sharedReads: shared });

    for (const t of SHARED_TABLES) expect([t, readCount(t)]).toEqual([t, afterPage.get(t)]);
    expect(readCount('purchase_order_items')).toBe(1);
    const noClock = (r: typeof page) => ({ ...r, asOf: null });
    expect(noClock(sharedPage)).toEqual(noClock(page));
    expect(noClock(sharedList)).toEqual(noClock(list));
    expect(list.skus[0]!.lines).toHaveLength(2);
  });

  test('without a shared map each view reads on its own, as before', async () => {
    const { sb, readCount } = counted();
    await computeMrp(sb as any, { ...opts, includeUndated: false });
    const once = new Map(SHARED_TABLES.map((t) => [t, readCount(t)]));
    await computeMrp(sb as any, { ...opts, includeUndated: true });
    for (const t of SHARED_TABLES) expect([t, readCount(t)]).toEqual([t, 2 * once.get(t)!]);
  });
});

describe('computeMrp — includeUndated is visibility, not a demand filter (audit D6)', () => {
  const dated = demandRed(5);
  const undated: Row = {
    ...demandRed(5), id: 'si-undated', doc_no: 'SO-2',
    line_delivery_date: null,
    so: { debtor_name: 'Beta', status: 'CONFIRMED', so_date: '2026-07-01', customer_delivery_date: null, processing_date: '2026-07-02', customer_state: null },
  };
  const tables = () => ({
    ...BASE_TABLES,
    mfg_sales_order_items: [dated, undated],
    purchase_order_items: [poLine('PO-RED', 6, { fabricCode: 'RED' }, '2026-11-01')],
  });

  test('ONE allocation under both flags: the dated line reads identically; false only hides the undated row', async () => {
    const shown = await computeMrp(fakeSb(tables()) as any, { ...opts, includeUndated: true });
    const hidden = await computeMrp(fakeSb(tables()) as any, { ...opts, includeUndated: false });

    expect(shown.skus).toHaveLength(1);
    expect(shown.skus[0]!.lines).toHaveLength(2);
    const shownDated = shown.skus[0]!.lines.find((l) => l.soItemId === 'si-red')!;
    const shownUndated = shown.skus[0]!.lines.find((l) => l.soItemId === 'si-undated')!;
    expect(shownDated).toMatchObject({ source: 'po', poNumber: 'PO-RED', shortageQty: 0, qty: 5 });
    expect(shownUndated).toMatchObject({ poNumber: 'PO-RED', shortageQty: 4 });

    expect(hidden.skus).toHaveLength(1);
    expect(hidden.skus[0]!.lines).toHaveLength(1);
    expect(hidden.skus[0]!.lines[0]).toMatchObject({ soItemId: 'si-red', source: 'po', poNumber: 'PO-RED', shortageQty: 0, qty: 5 });
    expect(hidden.skus[0]!.qtyNeeded).toBe(5);
    expect(hidden.skus[0]!.poOutstanding).toBe(6);
    expect(hidden.totals.shortageUnits).toBe(0);
  });

  test('a bucket whose ONLY demand is undated renders no row when hidden', async () => {
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [undated],
      purchase_order_items: [poLine('PO-RED', 6, { fabricCode: 'RED' }, '2026-11-01')],
    });
    const res = await computeMrp(sb as any, { ...opts, includeUndated: false });
    expect(res.skus).toHaveLength(0);
    expect(res.totals.skuCount).toBe(0);
  });

  test('a dated line wins the scarce bucket over an undated one — under either flag, whatever the row order', async () => {
    const scarce = () => ({
      ...BASE_TABLES,
      mfg_sales_order_items: [undated, dated],
      purchase_order_items: [poLine('PO-RED', 6, { fabricCode: 'RED' }, '2026-11-01')],
    });

    for (const includeUndated of [true, false]) {
      const res = await computeMrp(fakeSb(scarce()) as any, { ...opts, includeUndated });
      const datedLine = res.skus[0]!.lines.find((l) => l.soItemId === 'si-red')!;

      expect([includeUndated, datedLine.source]).toEqual([includeUndated, 'po']);
      expect([includeUndated, datedLine.poNumber]).toEqual([includeUndated, 'PO-RED']);
      expect([includeUndated, datedLine.shortageQty]).toEqual([includeUndated, 0]);
      expect([includeUndated, datedLine.qty]).toEqual([includeUndated, 5]);

      expect([includeUndated, res.undated.lines]).toEqual([includeUndated, 1]);
      expect([includeUndated, res.undated.shortageUnits]).toEqual([includeUndated, 4]);
      expect([includeUndated, res.undated.hidden]).toEqual([includeUndated, !includeUndated]);
    }
  });
});

/* ── The hidden half is REPORTED, and hiding still changes nothing (2026-08-16)
      ───────────────────────────────────────────────────────────────────────────
   Owner: "明明这个东西没有 ready,可是我的 MRP 却 show 不出来." On production the
   default view returned 82 of 163 live 2990 SO-item ids and 8 of 68 short sofa
   sets — half the book, removed in silence. `result.undated` is the count that
   ends the silence, and these tests hold it to two properties:

     1. it counts EXACTLY the rows the flag removes, with their REAL allocation
        shortage — so it can never become a second, disagreeing demand walk
        (which is the audit-D6 divergence in miniature);
     2. adding it moved no allocation figure — what is DISPLAYED must not change
        what is PLANNED.

   Property 1 is what bites: count after the `continue`, or only on the hiding
   branch, and the arithmetic below stops adding up. */

const allocOf = (res: Awaited<ReturnType<typeof computeMrp>>) => {
  const out = new Map<string, Record<string, unknown>>();
  for (const s of res.skus) {
    for (const l of s.lines) {
      out.set(l.soItemId, {
        source: l.source, poNumber: l.poNumber, poEta: l.poEta,
        shortageQty: l.shortageQty, stockQty: l.stockQty, qty: l.qty,
      });
    }
  }
  for (const s of res.sofaSets) {
    out.set(s.soItemId, {
      poNumber: s.poNumber, poEta: s.poEta, shortageQty: s.shortageQty,
      stockQty: s.stockQty, orderedQty: s.orderedQty, qty: s.qty,
    });
  }
  return out;
};

describe('computeMrp — undated demand is COUNTED even when it is hidden', () => {
  const d1 = { ...demandRed(5), id: 'si-d1', doc_no: 'SO-D1' };
  const d2 = {
    ...demandRed(1), id: 'si-d2', doc_no: 'SO-D2',
    line_delivery_date: '2026-12-02',
    so: { debtor_name: 'Acme', status: 'CONFIRMED', so_date: '2026-07-01', customer_delivery_date: '2026-12-02', processing_date: '2026-07-02', customer_state: null },
  };
  const undatedSo = (id: string, docNo: string, qty: number): Row => ({
    ...demandRed(qty), id, doc_no: docNo, line_delivery_date: null,
    so: { debtor_name: 'Beta', status: 'CONFIRMED', so_date: '2026-07-01', customer_delivery_date: null, processing_date: '2026-07-02', customer_state: null },
  });
  const tables = () => ({
    ...BASE_TABLES,
    mfg_sales_order_items: [d1, d2, undatedSo('si-u1', 'SO-U1', 3), undatedSo('si-u2', 'SO-U2', 4)],
    purchase_order_items: [poLine('PO-RED', 6, { fabricCode: 'RED' }, '2026-11-01')],
  });

  test('the tally equals exactly the rows the flag removed, and carries their real shortage', async () => {
    const shown = await computeMrp(fakeSb(tables()), { ...opts, includeUndated: true });
    const hidden = await computeMrp(fakeSb(tables()), { ...opts, includeUndated: false });

    const shownIds = [...allocOf(shown).keys()];
    const hiddenIds = new Set(allocOf(hidden).keys());
    const removed = shownIds.filter((id) => !hiddenIds.has(id));
    expect(removed.sort()).toEqual(['si-u1', 'si-u2']);

    expect(hidden.undated.lines).toBe(removed.length);
    expect(shown.undated.lines).toBe(removed.length);

    const shownAlloc = allocOf(shown);
    const realShort = removed.reduce((acc, id) => acc + (shownAlloc.get(id)!.shortageQty as number), 0);
    expect(realShort).toBe(7);
    expect(hidden.undated.shortageUnits).toBe(realShort);
    expect(shown.undated.shortageUnits).toBe(realShort);

    expect(hidden.undated.hidden).toBe(true);
    expect(shown.undated.hidden).toBe(false);

    expect(hidden.totals.shortageUnits).toBe(0);
    expect(shown.totals.shortageUnits).toBe(7);
  });

  test('DISPLAY does not change PLANNING: every dated row allocates identically under both flags', async () => {
    const shown = allocOf(await computeMrp(fakeSb(tables()), { ...opts, includeUndated: true }));
    const hidden = allocOf(await computeMrp(fakeSb(tables()), { ...opts, includeUndated: false }));

    for (const [id, row] of hidden) expect([id, row]).toEqual([id, shown.get(id)]);
    expect([...hidden.keys()].sort()).toEqual(['si-d1', 'si-d2']);
    const bucketOf = (r: Awaited<ReturnType<typeof computeMrp>>) =>
      r.skus.map((s) => ({ stock: s.stock, poOutstanding: s.poOutstanding }));
    expect(bucketOf(await computeMrp(fakeSb(tables()), { ...opts, includeUndated: false })))
      .toEqual(bucketOf(await computeMrp(fakeSb(tables()), { ...opts, includeUndated: true })));
  });

  test('sofa is tallied SEPARATELY — section 8 ignores catFilter, so a blended count would overstate every other tab', async () => {
    const tbl = {
      ...BASE_TABLES,
      mfg_sales_order_items: [
        undatedSo('si-u1', 'SO-U1', 3),
        sofaDemand('si-s1', 'SO-S1', 2, null),
        sofaDemand('si-s2', 'SO-S2', 2, '2026-12-01'),
      ],
      purchase_order_items: [],
    };
    const res = await computeMrp(fakeSb(tbl), { ...opts, includeUndated: false });

    expect(res.undated.lines).toBe(1);
    expect(res.undated.shortageUnits).toBe(3);
    expect(res.undated.sofaSets).toBe(1);
    expect(res.undated.sofaShortageUnits).toBe(2);
    expect(res.sofaSets.map((s) => s.soItemId)).toEqual(['si-s2']);
  });
});

describe('parseIncludeUndated — a truthy-looking value must never be silently false', () => {
  test('?includeUndated=1 is TRUE — the production report that started this', () => {
    expect(parseIncludeUndated('1')).toBe(true);
  });

  test('every accepted spelling, either case, with whitespace', () => {
    for (const v of ['true', '1', 'yes', 'on', 'TRUE', ' True ', 'YES', 'On']) {
      expect([v, parseIncludeUndated(v)]).toEqual([v, true]);
    }
    for (const v of ['false', '0', 'no', 'off', 'FALSE', ' Off ']) {
      expect([v, parseIncludeUndated(v)]).toEqual([v, false]);
    }
  });

  test('omitted is the documented default — FALSE, undated demand is hidden', () => {
    /* Owner, 2026-08-18, ruling on a build that had flipped this to true:
       "这个应该是要把没有日期的藏起来的,不过我点 show no date 它才会出来."

       The measurement that started the work stands — the default view held 82 of
       163 live 2990 SO-item ids and 8 of 68 short sofa sets — but the inference
       drawn from it did not. What the owner could not see was never the ROWS; it
       was that rows were being withheld at all, because the page said nothing.
       Hiding is legitimate here: this is the ordering worklist and an undated
       line is not orderable. Hiding SILENTLY is what was broken. The page-level
       banner was the 2026-08-16 answer; the owner deleted it on 2026-08-20
       (「黄色的也delete掉」), so what ends the silence now is the always-visible
       "Show no-date" checkbox plus the per-row "No date" tag —
       frontend mrpUndated.test.tsx pins both, and pins the banner's absence.

       Requiring a delivery date was considered and rejected for a separate
       reason that still holds: a forced date gets a FAKE one typed into it, and
       a fake date outranks a real one in an allocation sorted BY date.

       This is VISIBILITY only; the allocation-order pin below is what makes that
       claim checkable rather than asserted. */
    expect(parseIncludeUndated(undefined)).toBe(false);
  });

  test('an explicit "false" still hides — the toggle did not become decorative', () => {
    expect(parseIncludeUndated('false')).toBe(false);
    expect(parseIncludeUndated('0')).toBe(false);
  });

  test('anything else THROWS rather than collapsing onto false', () => {
    for (const v of ['maybe', 'y', 't', '2', '', 'true;drop', 'null']) {
      expect(() => parseIncludeUndated(v)).toThrow(InvalidQueryFlag);
    }
    expect(() => parseIncludeUndated('y')).toThrow(/includeUndated.*true.*1.*yes.*on/s);
  });
});

describe('computeMrp — SHIPPED no longer creates demand (audit D4)', () => {
  test('a SHIPPED-status SO line is done, matching so-stock-allocation / reservations', async () => {
    const shipped: Row = {
      ...demandRed(5),
      so: { debtor_name: 'Acme', status: 'SHIPPED', so_date: '2026-07-01', customer_delivery_date: '2026-12-01', processing_date: '2026-07-02', customer_state: null },
    };
    const sb = fakeSb({ ...BASE_TABLES, mfg_sales_order_items: [shipped] });
    const res = await computeMrp(asSb(sb), opts);
    expect(res.skus).toHaveLength(0);
    expect(res.totals.shortageUnits).toBe(0);
  });
});

describe('computeMrp — every multi-row read is paged past PostgREST\'s 1000-row cap', () => {
  test('demand: 2,500 open SO lines all reach the plan, not the first 1,000', async () => {
    const flood: Row[] = Array.from({ length: 2500 }, (_, i) => ({
      ...demandRed(1), id: `si-${String(i).padStart(5, '0')}`, doc_no: `SO-${i}`, item_code: `BF-${i}`,
    }));
    const sb = fakeSb({ ...BASE_TABLES, mfg_sales_order_items: flood });

    const res = await computeMrp(asSb(sb), opts);
    expect(res.skus).toHaveLength(2500);
    expect(res.totals.skuCount).toBe(2500);
    expect(res.totals.shortageUnits).toBe(2500);
  });

  test('demand: the LAST line by id is planned — the owner\'s "new SO is invisible" bug', async () => {
    const flood: Row[] = Array.from({ length: 1500 }, (_, i) => ({
      ...demandRed(1), id: `si-${String(i).padStart(5, '0')}`, doc_no: `SO-${i}`, item_code: `BF-${i}`,
    }));
    const sb = fakeSb({ ...BASE_TABLES, mfg_sales_order_items: flood });

    const res = await computeMrp(asSb(sb), opts);
    const tail = res.skus.find((s) => s.itemCode === 'BF-1499');
    expect(tail).toBeDefined();
    expect(tail!.lines[0]).toMatchObject({ soItemId: 'si-01499', soDocNo: 'SO-1499', source: 'shortage' });
  });

  test('PO supply: 1,500 open PO lines all count as supply', async () => {
    const poFlood: Row[] = Array.from({ length: 1500 }, (_, i) =>
      ({ ...poLine(`PO-${i}`, 1, { fabricCode: 'RED' }, '2026-11-01'), id: `pi-${String(i).padStart(5, '0')}` }));
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [demandRed(1500)],
      purchase_order_items: poFlood,
    });

    const res = await computeMrp(asSb(sb), opts);
    const row = res.skus[0]!;
    expect(row.qtyNeeded).toBe(1500);
    expect(row.poOutstanding).toBe(1500);
    expect(row.shortage).toBe(0);
  });

  test('stock: a balance row past the cap is still stock, not a phantom shortage', async () => {
    const balances: Row[] = Array.from({ length: 1199 }, (_, i) => ({
      item_code: `OTHER-${String(i).padStart(5, '0')}`, warehouse_id: 'W1', variant_key: '', qty: 1,
    }));
    balances.push({ item_code: 'ZZ-LAST', warehouse_id: 'W1', variant_key: 'fabriccode=red', qty: 7 });
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [{ ...demandRed(7), item_code: 'ZZ-LAST' }],
      inventory_balances: balances,
    });

    const res = await computeMrp(asSb(sb), opts);
    const row = res.skus[0]!;
    expect(row.stock).toBe(7);
    expect(row.shortage).toBe(0);
    expect(row.lines[0]!.source).toBe('stock');
  });

  test('supplier bindings: a binding past the cap still names the SKU\'s supplier', async () => {
    const codes = Array.from({ length: 1400 }, (_, i) => `BF-${i}`);
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: codes.map((code, i) => ({
        ...demandRed(1), id: `si-${String(i).padStart(5, '0')}`, doc_no: `SO-${i}`, item_code: code,
      })),
      supplier_material_bindings: codes.map((code, i) => ({
        item_code: code, material_kind: 'mfg_product', is_main_supplier: true,
        supplier_id: `sup-${i}`, supplier: { code: `S${i}`, name: `Supplier ${i}` },
      })),
    });

    const res = await computeMrp(asSb(sb), opts);
    const last = res.skus.find((s) => s.itemCode === 'BF-1399')!;
    expect(last.mainSupplierCode).toBe('S1399');
    expect(last.mainSupplierName).toBe('Supplier 1399');
    expect(res.skus.every((s) => s.mainSupplierCode !== null)).toBe(true);
  });

  test('product master: a category owned only by a row past the cap still lists', async () => {
    const products: Row[] = Array.from({ length: 1300 }, (_, i) => ({
      id: `p-${String(i).padStart(5, '0')}`, code: `P-${String(i).padStart(5, '0')}`, name: `P${i}`, category: 'BEDFRAME',
    }));
    products.push({ id: 'zz-last', code: 'ZZ-LAST', name: 'Last', category: 'ACCESSORY' });
    const sb = fakeSb({ ...BASE_TABLES, mfg_products: products });

    const res = await computeMrp(asSb(sb), opts);
    expect(res.categories).toEqual(['ACCESSORY', 'BEDFRAME']);
  });
});

/* ── The read wave (2026-08-17) ────────────────────────────────────────────────
   PR #2300 made this engine correct by paging every read and said, in its own
   body, what that cost: "roughly a dozen round trips to on the order of a
   hundred ... They are sequential." The owner then reported the MRP page and the
   SO list (which calls computeMrp once per load) as very laggy — ~5.2s each on
   prod company 1.

   Most of those round trips are independent, so they now run bounded-concurrent.
   Three things have to stay true for that to be a performance change rather than
   a behaviour change, and none of them is visible by reading the diff:

     1. reads actually OVERLAP — otherwise the restructure silently reverted and
        every other test here still passes;
     2. the overlap is BOUNDED — an unbounded fan-out exhausts Hyperdrive's pool
        and trades latency for instability (the owner's standing rule);
     3. the ANSWER does not depend on which read finishes first — the real hazard
        concurrency introduces, and the one a timing-based test would miss.

   The fake below resolves asynchronously (the shipped one resolves on a
   microtask) so that overlap is observable at all. */
type UnhandledHost = {
  on(event: 'unhandledRejection', listener: (e: unknown) => void): void;
  off(event: 'unhandledRejection', listener: (e: unknown) => void): void;
};
const unhandledHost = (globalThis as { process?: UnhandledHost }).process;

type SbArg = Parameters<typeof computeMrp>[0];
const asSb = (fake: unknown): SbArg => fake as SbArg;

function instrumentedSb(tables: Record<string, Row[]>, delayFor: (table: string) => number) {
  const stats = { reads: 0, maxInFlight: 0 };
  let inFlight = 0;
  const inner = fakeSb(tables);
  return {
    stats,
    sb: {
      from(table: string) {
        const q = (inner as unknown as { from: (t: string) => Record<string, unknown> }).from(table);
        const origThen = (q as { then: (...a: unknown[]) => unknown }).then.bind(q);
        (q as Record<string, unknown>).then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
          stats.reads++;
          inFlight++;
          stats.maxInFlight = Math.max(stats.maxInFlight, inFlight);
          return new Promise((resolve) => setTimeout(resolve, delayFor(table)))
            .then(() => { inFlight--; })
            .then(() => origThen(onF, onR));
        };
        return q;
      },
    },
  };
}

describe('computeMrp — the read wave overlaps, stays bounded, and cannot change the answer', () => {
  const manyDocs = (): Row[] => Array.from({ length: 600 }, (_, i) => ({
    ...demandRed(1), id: `si-${String(i).padStart(5, '0')}`, doc_no: `SO-${i}`, item_code: `BF-${i}`,
  }));

  test('independent reads run concurrently — they no longer wait for one another', async () => {
    const { sb, stats } = instrumentedSb({ ...BASE_TABLES, mfg_sales_order_items: manyDocs() }, () => 1);
    await computeMrp(asSb(sb), opts);
    expect(stats.maxInFlight).toBeGreaterThan(1);
  });

  test('concurrency stays within the declared bound (pool safety)', async () => {
    const { sb, stats } = instrumentedSb({ ...BASE_TABLES, mfg_sales_order_items: manyDocs() }, () => 1);
    await computeMrp(asSb(sb), opts);
    expect(stats.maxInFlight).toBeLessThanOrEqual(16);
  });

  test('the plan is identical whichever read finishes first', async () => {
    const tables = {
      ...BASE_TABLES,
      mfg_sales_order_items: [demandRed(10)],
      purchase_order_items: [poLine('PO-1', 4, { fabricCode: 'RED' }, '2026-11-01')],
      inventory_balances: [{ item_code: 'BF-100', warehouse_id: 'W1', variant_key: 'fabriccode=red', qty: 3 }],
      warehouses: [{ id: 'W1', code: 'W1', name: 'Main', is_active: true }],
      mfg_products: [{ id: 'p1', code: 'BF-100', name: 'Baron Bedframe', category: 'BEDFRAME' }],
    };
    const slowSupply = instrumentedSb(tables, (t) =>
      t === 'purchase_order_items' || t === 'inventory_balances' ? 12 : 0);
    const fastSupply = instrumentedSb(tables, (t) =>
      t === 'purchase_order_items' || t === 'inventory_balances' ? 0 : 12);

    const a = await computeMrp(asSb(slowSupply.sb), opts);
    const b = await computeMrp(asSb(fastSupply.sb), opts);
    const { asOf: _a, ...planA } = a;
    const { asOf: _b, ...planB } = b;
    expect(planA).toEqual(planB);
    expect(a.skus[0]).toMatchObject({ qtyNeeded: 10, stock: 3, poOutstanding: 4, shortage: 3 });
  });

  test('a failing read still throws mrp_load_failed, not an unhandled rejection', async () => {
    const seen: unknown[] = [];
    const onUnhandled = (e: unknown) => seen.push(e);
    expect(unhandledHost).toBeDefined();
    unhandledHost!.on('unhandledRejection', onUnhandled);
    try {
      const broken = {
        from: (table: string) => {
          const q = fakeSb({ ...BASE_TABLES, mfg_sales_order_items: [demandRed(1)] }).from(table) as unknown as Record<string, unknown>;
          if (table === 'inventory_balances') {
            q.then = (onF: (v: unknown) => unknown) =>
              Promise.resolve({ data: null, error: { message: 'balances exploded' } }).then(onF);
          }
          return q;
        },
      };
      await expect(computeMrp(asSb(broken), opts)).rejects.toThrow(/mrp_load_failed: balances exploded/);
      await new Promise((r) => setTimeout(r, 20));
    } finally {
      unhandledHost!.off('unhandledRejection', onUnhandled);
    }
    expect(seen).toEqual([]);
  });
});

/* ── MRP ALLOCATES ON THE DATE THE CUSTOMER IS ACTUALLY WAITING FOR ──────────
 *
 * MRP hands pooled supply out greedily, earliest delivery first. It ranked on
 * `line_delivery_date ?? so.customer_delivery_date` — the customer's ORIGINAL
 * promise, plus a per-line MIRROR of it — while the delivery board and PO
 * coverage had always ranked on `amended_delivery_date ?? customer_delivery_
 * date`. A customer who rescheduled therefore moved on the board and did NOT
 * move here, in the queue that decides who gets the scarce stock and what is
 * ordered first. Owner 2026-08-18: there is no production in this business,
 * only the delivery date, and every screen plans on the same one.
 *
 * THE MIRROR IS THE HALF THAT MATTERS, and it is why these fixtures carry a
 * `line_delivery_date` at all. `line_delivery_date_overridden = false` means the
 * line date is a copy of the header date (mig 0172's apply_so_header_followers
 * writes the pair). A reschedule writes the HEADER only, so the mirror keeps
 * serving the pre-amendment date — on production 2026-08-18 all 5 live lines on
 * the 3 rescheduled orders were exactly this shape. A fix that consulted the
 * amended date only AFTER the line date would move none of them, and would pass
 * a test whose fixtures left `line_delivery_date` null.
 */
const demandFor = (docNo: string, dates: Row): Row => ({
  id: `si-${docNo}`, doc_no: docNo, item_code: 'BF-100', description: 'Baron Bedframe',
  item_group: 'bedframe', variants: { fabricCode: 'RED' }, qty: 1,
  warehouse_id: 'W1', line_no: 1, created_at: '2026-07-01T00:00:00Z', cancelled: false,
  line_delivery_date: dates['customer_delivery_date'],
  line_delivery_date_overridden: false,
  so: {
    debtor_name: 'Acme', status: 'CONFIRMED', so_date: '2026-07-01',
    amended_delivery_date: null, processing_date: '2026-07-02', customer_state: null,
    ...dates,
  },
});

const oneUnitWorld = (a: Row, b: Row) => fakeSb({
  ...BASE_TABLES,
  mfg_sales_order_items: [a, b],
  inventory_balances: [{ item_code: 'BF-100', warehouse_id: 'W1', variant_key: 'fabriccode=red', qty: 1 }],
  warehouses: [{ id: 'W1', code: 'W1', name: 'Main', is_active: true }],
  mfg_products: [{ id: 'p1', code: 'BF-100', name: 'Baron Bedframe', category: 'BEDFRAME' }],
});

const sourceByDoc = (res: Awaited<ReturnType<typeof computeMrp>>) =>
  Object.fromEntries(res.skus[0]!.lines.map((l) => [l.soDocNo, l.source]));

describe('computeMrp — allocation ranks on the EFFECTIVE delivery date', () => {
  test('an order rescheduled EARLIER takes the stock from one whose original was earlier', async () => {
    const sb = oneUnitWorld(
      demandFor('SO-1', { customer_delivery_date: '2026-11-01' }),
      demandFor('SO-2', { customer_delivery_date: '2026-12-01', amended_delivery_date: '2026-10-01' }),
    );

    const res = await computeMrp(asSb(sb), opts);

    expect(res.skus).toHaveLength(1);
    expect(res.skus[0]!.stock).toBe(1);
    expect(sourceByDoc(res)).toEqual({ 'SO-2': 'stock', 'SO-1': 'shortage' });
    expect(res.skus[0]!.lines.find((l) => l.soDocNo === 'SO-2')!.deliveryDate).toBe('2026-10-01');
  });

  test('a Delivery Date more than 5 days out replaces the Sales Exemption date in the queue (owner 2026-12-07)', async () => {
    const sb = oneUnitWorld(
      demandFor('SO-1', { customer_delivery_date: '2026-11-01', amended_delivery_date: '2099-01-01' }),
      demandFor('SO-2', { customer_delivery_date: '2026-12-01' }),
    );

    const res = await computeMrp(asSb(sb), opts);

    expect(res.skus[0]!.stock).toBe(1);
    expect(sourceByDoc(res)).toEqual({ 'SO-1': 'shortage', 'SO-2': 'stock' });
  });

  test('CONTROL — with no amendment the earlier original still wins', async () => {
    const sb = oneUnitWorld(
      demandFor('SO-1', { customer_delivery_date: '2026-11-01' }),
      demandFor('SO-2', { customer_delivery_date: '2026-12-01' }),
    );

    const res = await computeMrp(asSb(sb), opts);

    expect(sourceByDoc(res)).toEqual({ 'SO-1': 'stock', 'SO-2': 'shortage' });
  });

  test('the order-by date follows the amendment too — it is derived from the delivery date', async () => {
    const sb = oneUnitWorld(
      demandFor('SO-1', { customer_delivery_date: '2026-12-01', amended_delivery_date: '2026-10-01' }),
      demandFor('SO-2', { customer_delivery_date: '2026-12-05' }),
    );

    const res = await computeMrp(asSb(sb), opts);

    const l1 = res.skus[0]!.lines.find((l) => l.soDocNo === 'SO-1')!;
    expect(l1.deliveryDate).toBe('2026-10-01');
    expect(l1.orderByDate).toBe('2026-10-01');
  });
});

/* Owner 2026-09-15: 「没有 Processing date 的单子就不进来」. BUG-39 (2026-09-29):
   HC-SO-013393 had a delivery date and no Processing Date and still showed on
   MRP as SHORT with a supplier picked. */
describe('computeMrp — an order with no Processing Date is not demand', () => {
  test('an unreleased order with the EARLIER delivery date takes nothing; the released one gets the unit', async () => {
    const sb = oneUnitWorld(
      demandFor('SO-1', { customer_delivery_date: '2026-10-01', processing_date: null }),
      demandFor('SO-2', { customer_delivery_date: '2026-12-01' }),
    );

    const res = await computeMrp(asSb(sb), opts);

    expect(sourceByDoc(res)).toEqual({ 'SO-2': 'stock' });
    expect(res.totals.shortageUnits).toBe(0);
    const bucket = mrpStockAssignment(res).get(stockAssignmentKey('W1', 'BF-100', 'fabriccode=red'))!;
    expect(bucket.claims.map((c) => c.soDocNo)).toEqual(['SO-2']);
  });

  test('a bucket whose only demand is unreleased has no row, even with undated shown', async () => {
    const sb = oneUnitWorld(
      demandFor('SO-1', { customer_delivery_date: '2026-10-01', processing_date: null }),
      demandFor('SO-2', { customer_delivery_date: '2026-11-01', processing_date: null }),
    );

    const res = await computeMrp(asSb(sb), { ...opts, includeUndated: true });

    expect(res.skus).toHaveLength(0);
    expect(res.totals.shortageSkuCount).toBe(0);
  });
});

describe('computeMrp — an order on hold is not demand', () => {
  test('a held order with the EARLIER delivery date takes nothing; the live one gets the unit', async () => {
    const sb = oneUnitWorld(
      demandFor('SO-1', { customer_delivery_date: '2026-10-01', on_hold: true }),
      demandFor('SO-2', { customer_delivery_date: '2026-12-01', on_hold: false }),
    );

    const res = await computeMrp(asSb(sb), opts);

    expect(sourceByDoc(res)).toEqual({ 'SO-2': 'stock' });
    const bucket = mrpStockAssignment(res).get(stockAssignmentKey('W1', 'BF-100', 'fabriccode=red'))!;
    expect(bucket.claims.map((c) => c.soDocNo)).toEqual(['SO-2']);
  });

  test('a legacy ON_HOLD status is held too', async () => {
    const sb = oneUnitWorld(
      demandFor('SO-1', { customer_delivery_date: '2026-10-01', status: 'ON_HOLD' }),
      demandFor('SO-2', { customer_delivery_date: '2026-12-01' }),
    );

    const res = await computeMrp(asSb(sb), opts);

    expect(sourceByDoc(res)).toEqual({ 'SO-2': 'stock' });
  });

  test('a bucket whose only demand is held has no row and no shortage', async () => {
    const sb = oneUnitWorld(
      demandFor('SO-1', { customer_delivery_date: '2026-10-01', on_hold: true }),
      demandFor('SO-2', { customer_delivery_date: '2026-11-01', on_hold: true }),
    );

    const res = await computeMrp(asSb(sb), { ...opts, includeUndated: true });

    expect(res.skus).toHaveLength(0);
    expect(res.totals.shortageSkuCount).toBe(0);
  });
});

/* HARD BINDING, COMPANY 1 (owner 2026-08-31, option 甲: 「甲 可是针对的是 co1 而已
   目前而已」).

   The stored allocator has bound company-1 bedframe / `(SP)` mattress lines to
   their own purchase order since 2026-08-30 (bug 0572). MRP planned the same
   lines against the pool, so the two engines disagreed about the same order —
   and MRP was the one telling the owner to buy goods that were already standing
   in the warehouse under a blank variant key with his own PO's name on them. */
describe('company 1: a bound line is planned from its own purchase order only', () => {
  const co1 = { ...opts, companyId: 1 };
  const boundPo = (poNumber: string, qty: number, receivedQty: number, soItemId: string, variant: Row | null, eta: string): Row => ({
    item_code: 'BF-100', item_group: 'bedframe', variants: variant ?? {}, qty, received_qty: receivedQty,
    delivery_date: eta, supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
    warehouse_id: 'W1', so_item_id: soItemId,
    po: {
      po_number: poNumber, status: 'SUBMITTED', expected_at: eta,
      supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
      purchase_location_id: 'W1', supplier_id: null,
    },
  });
  const stamp = (co: number) => (rows: Row[]): Row[] => rows.map((r) => ({ company_id: co, ...r }));
  const world = (tables: Record<string, Row[]>, co = 1) => {
    const add = stamp(co);
    return fakeSb(Object.fromEntries(Object.entries({
      ...BASE_TABLES,
      warehouses: [{ id: 'W1', code: 'W1', name: 'Main', is_active: true }],
      mfg_products: [{ id: 'p1', code: 'BF-100', name: 'Baron Bedframe', category: 'BEDFRAME' }],
      ...tables,
    }).map(([t, rows]) => [t, add(rows as Row[])])));
  };

  /* Owner 2026-12-01: received is not enough — the units must be ON HAND, in an open
     lot of its own batch under the line's own variant (rules 1 and 7). */
  const ownLot = (vk: string, qty: number): Record<string, Row[]> => ({
    purchase_orders: [{ id: 'po-own', po_number: 'PO-OWN' }],
    inventory_lots: [{ id: 'lot-own', warehouse_id: 'W1', item_code: 'BF-100', variant_key: vk, batch_no: 'PO-OWN', qty_remaining: qty, received_at: '2026-10-01T00:00:00Z' }],
  });
  test('its own PO is RECEIVED and its units are on hand under the line variant: covered', async () => {
    const sb = world({
      mfg_sales_order_items: [demandRed(5)],
      purchase_order_items: [{ ...boundPo('PO-OWN', 5, 5, 'si-red', { fabricCode: 'RED' }, '2026-10-01'), purchase_order_id: 'po-own' }],
      ...ownLot('fabriccode=red', 5),
    });

    const res = await computeMrp(asSb(sb), co1);

    const row = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
    expect(row.qtyNeeded).toBe(5);
    expect(row.shortage).toBe(0);
    expect(res.totals.shortageUnits).toBe(0);
  });

  test('its own PO is RECEIVED but the units landed under a blank variant: short (spec does not match)', async () => {
    const sb = world({
      mfg_sales_order_items: [demandRed(5)],
      purchase_order_items: [{ ...boundPo('PO-OWN', 5, 5, 'si-red', { fabricCode: 'RED' }, '2026-10-01'), purchase_order_id: 'po-own' }],
      ...ownLot('', 5),
    });

    const res = await computeMrp(asSb(sb), co1);

    const row = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
    expect(row.shortage).toBe(5);
  });

  test('its own PO is RECEIVED but only 2 of the 5 units are still on hand: 3 short', async () => {
    const sb = world({
      mfg_sales_order_items: [demandRed(5)],
      purchase_order_items: [{ ...boundPo('PO-OWN', 5, 5, 'si-red', { fabricCode: 'RED' }, '2026-10-01'), purchase_order_id: 'po-own' }],
      ...ownLot('fabriccode=red', 2),
    });

    const res = await computeMrp(asSb(sb), co1);

    const row = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
    expect(row.lines[0]!.stockQty).toBe(2);
    expect(row.shortage).toBe(3);
  });

  /* Rule A (owner 2026-12-01): a cancelled order's received batch is free, and
     the stored allocator binds it to a live line of the same item + variant. MRP
     must agree, or it asks to buy goods already standing in the warehouse. */
  const freedWorld = (demandVariant: Row, lotBatch = 'HC-DS001') => world({
    mfg_sales_order_items: [
      { ...demandRed(1), id: 'si-dead', doc_no: 'SO-DEAD', so: { ...(demandRed(1).so as Row), status: 'CANCELLED' } },
      { ...demandRed(1), id: 'si-live', doc_no: 'SO-LIVE', variants: demandVariant },
    ],
    purchase_order_items: [{ ...boundPo('PO-FREED', 1, 1, 'si-dead', { fabricCode: 'RED' }, '2026-10-01'), purchase_order_id: 'po-freed' }],
    purchase_orders: [{ id: 'po-freed', po_number: 'PO-FREED' }],
    inventory_lots: [{ id: 'lot-freed', warehouse_id: 'W1', item_code: 'BF-100', variant_key: 'fabriccode=red', batch_no: lotBatch, qty_remaining: 1, received_at: '2026-10-01T00:00:00Z' }],
  });
  test('a freed unit (its order cancelled) given a DS number covers a live line of the same item + variant: no PO suggested', async () => {
    const res = await computeMrp(asSb(freedWorld({ fabricCode: 'RED' })), co1);
    const l = res.skus.flatMap((s) => s.lines).find((x) => x.soItemId === 'si-live')!;
    expect(l.stockQty).toBe(1);
    expect(l.shortageQty).toBe(0);
    expect(res.totals.shortageUnits).toBe(0);
  });
  test('the same freed unit still under its PO batch (no DS number) is not offered (owner 2026-12-16)', async () => {
    const res = await computeMrp(asSb(freedWorld({ fabricCode: 'RED' }, 'PO-FREED')), co1);
    const l = res.skus.flatMap((s) => s.lines).find((x) => x.soItemId === 'si-live')!;
    expect(l.stockQty).toBe(0);
    expect(l.shortageQty).toBe(1);
  });
  /* Owner 2026-12-02 (soft binding): goods bought on a stock PO (no sales line)
     cover a live line of the same non-blank variant, so MRP suggests no PO. */
  const stockPoWorld = (lotVk: string, lotBatch = 'HC-DS002') => world({
    mfg_sales_order_items: [{ ...demandRed(1), id: 'si-live', doc_no: 'SO-LIVE' }],
    purchase_order_items: [{ ...boundPo('PO-STK', 1, 1, null as unknown as string, { fabricCode: 'RED' }, '2026-10-01'), purchase_order_id: 'po-stk' }],
    purchase_orders: [{ id: 'po-stk', po_number: 'PO-STK' }],
    inventory_lots: [{ id: 'lot-stk', warehouse_id: 'W1', item_code: 'BF-100', variant_key: lotVk, batch_no: lotBatch, qty_remaining: 1, received_at: '2026-10-01T00:00:00Z' }],
  });
  test('a stock PO unit received under the line variant and given a DS number covers it: no PO suggested', async () => {
    const res = await computeMrp(asSb(stockPoWorld('fabriccode=red')), co1);
    const l = res.skus.flatMap((s) => s.lines).find((x) => x.soItemId === 'si-live')!;
    expect(l.stockQty).toBe(1);
    expect(l.shortageQty).toBe(0);
  });
  test('the same stock PO unit without a DS number is not offered (owner 2026-12-16)', async () => {
    const res = await computeMrp(asSb(stockPoWorld('fabriccode=red', 'PO-STK')), co1);
    const l = res.skus.flatMap((s) => s.lines).find((x) => x.soItemId === 'si-live')!;
    expect(l.stockQty).toBe(0);
    expect(l.shortageQty).toBe(1);
  });
  test('a stock PO received with a blank variant does not cover it', async () => {
    const res = await computeMrp(asSb(stockPoWorld('')), co1);
    const l = res.skus.flatMap((s) => s.lines).find((x) => x.soItemId === 'si-live')!;
    expect(l.stockQty).toBe(0);
    expect(l.shortageQty).toBe(1);
  });
  test('a freed batch of another variant does not cover it', async () => {
    const res = await computeMrp(asSb(freedWorld({ fabricCode: 'BLUE' })), co1);
    const l = res.skus.flatMap((s) => s.lines).find((x) => x.soItemId === 'si-live')!;
    expect(l.stockQty).toBe(0);
    expect(l.shortageQty).toBe(1);
  });

  test('its own PO is still OUTSTANDING: covered on that PO, and the PO is named', async () => {
    const sb = world({
      mfg_sales_order_items: [demandRed(5)],
      purchase_order_items: [boundPo('PO-OWN', 5, 0, 'si-red', { fabricCode: 'RED' }, '2026-10-01')],
    });

    const res = await computeMrp(asSb(sb), co1);

    const row = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
    expect(row.shortage).toBe(0);
    expect(row.lines[0]!.poNumber).toBe('PO-OWN');
    // The SKU row counts the PO raised from its own line (owner 2026-12-03: it read "-").
    expect(row.poOutstanding).toBe(5);
  });

  test('NO purchase order of its own: short, even with matching stock sitting in its bucket', async () => {
    const sb = world({
      mfg_sales_order_items: [demandRed(5)],
      inventory_balances: [{ item_code: 'BF-100', warehouse_id: 'W1', variant_key: 'fabriccode=red', qty: 5 }],
    });

    const res = await computeMrp(asSb(sb), co1);

    const row = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
    expect(row.stock).toBe(5);
    expect(row.shortage).toBe(5);
  });

  test("another line's dedicated PO is not free supply", async () => {
    const sb = world({
      mfg_sales_order_items: [demandRed(5)],
      purchase_order_items: [boundPo('PO-SOMEONE-ELSE', 5, 0, 'si-other', { fabricCode: 'RED' }, '2026-10-01')],
    });

    const res = await computeMrp(asSb(sb), co1);

    const row = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
    expect(row.poOutstanding).toBe(0);
    expect(row.shortage).toBe(5);
  });

  test('an UNLINKED purchase order does not cover a bound line either (owner 2026-09-09)', async () => {
    const sb = world({
      mfg_sales_order_items: [demandRed(5)],
      purchase_order_items: [poLine('PO-NOBODYS', 5, { fabricCode: 'RED' }, '2026-10-01')],
    });

    const res = await computeMrp(asSb(sb), co1);

    const row = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
    expect(row.lines[0]!.poNumber).toBeNull();
    expect(row.shortage).toBe(5);
    expect(row.poOutstanding).toBe(5);
  });

  /* THE TWO CATEGORY-DISAGREEMENT SHAPES (2026-09-15, owner 「我们明明已经开了
     PO，可是它又显示着 shortage」). A link whose PO line and sales line disagree
     on category used to go SHORT with its own purchase order open. Live on prod
     the day this was written: HC-PO-010086 SQUARE PILLOW `fabric_accessory`
     linked to HC-SO-013346 `accessory`. */
  test('a BOUND PO line linked to an UNBOUND sales line covers that line', async () => {
    const pillowDemand: Row = {
      ...demandRed(2), id: 'si-pillow', item_code: 'SQUARE PILLOW', item_group: 'accessory', variants: {},
    };
    const pillowPo: Row = {
      ...boundPo('PO-PILLOW', 2, 0, 'si-pillow', { fabricCode: 'RED' }, '2026-10-01'),
      item_code: 'SQUARE PILLOW', item_group: 'fabric_accessory',
    };
    const sb = world({
      mfg_sales_order_items: [pillowDemand],
      purchase_order_items: [pillowPo],
      mfg_products: [{ id: 'p2', code: 'SQUARE PILLOW', name: 'Square Pillow', category: 'ACCESSORY' }],
    });

    const res = await computeMrp(asSb(sb), co1);

    const line = res.skus.flatMap((s) => s.lines).find((l) => l.soItemId === 'si-pillow')!;
    expect(line.poNumber).toBe('PO-PILLOW');
    expect(line.shortageQty).toBe(0);
  });

  test('an UNBOUND PO line linked to a BOUND sales line covers that line', async () => {
    const othersPo: Row = { ...boundPo('PO-OTHERS', 5, 0, 'si-red', { fabricCode: 'RED' }, '2026-10-01'), item_group: 'others' };
    const sb = world({
      mfg_sales_order_items: [demandRed(5)],
      purchase_order_items: [othersPo],
    });

    const res = await computeMrp(asSb(sb), co1);

    const row = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
    expect(row.lines[0]!.poNumber).toBe('PO-OTHERS');
    expect(row.shortage).toBe(0);
  });

  describe('a PO line linked to a CANCELLED sales order is pooled supply, not counted for nobody', () => {
    const deadLine = (id: string, extra: Row = {}): Row => ({
      ...demandRed(5), id, doc_no: 'SO-DEAD', so: { ...(demandRed(5).so as Row), status: 'CANCELLED' }, ...extra,
    });

    test('the cancelled order\'s open PO shows as outstanding supply on the bucket', async () => {
      const sb = world({
        mfg_sales_order_items: [demandRed(5), deadLine('si-dead')],
        purchase_order_items: [boundPo('PO-FOR-DEAD', 5, 0, 'si-dead', { fabricCode: 'RED' }, '2026-10-01')],
      });

      const res = await computeMrp(asSb(sb), co1);

      const row = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
      expect(row.poOutstanding).toBe(5);
      expect(row.lines.map((l) => l.soItemId)).toEqual(['si-red']);
      expect(row.shortage).toBe(5);
    });

    test('a cancelled LINE outside the demand read is looked up and pooled too', async () => {
      const sb = world({
        mfg_sales_order_items: [demandRed(5), deadLine('si-dead-line', { cancelled: true, so: demandRed(5).so })],
        purchase_order_items: [boundPo('PO-FOR-DEAD', 5, 0, 'si-dead-line', { fabricCode: 'RED' }, '2026-10-01')],
      });

      const res = await computeMrp(asSb(sb), co1);

      expect(res.skus.find((s) => s.variantKey === 'fabriccode=red')!.poOutstanding).toBe(5);
    });

    test('an unbound live line for the same item and variant is covered by it, so no second PO is asked for', async () => {
      const pillow = { item_code: 'SQUARE PILLOW', variants: {} };
      const sb = world({
        mfg_sales_order_items: [
          { ...demandRed(2), ...pillow, id: 'si-pillow-live', item_group: 'accessory' },
          { ...deadLine('si-pillow-dead'), ...pillow, item_group: 'fabric_accessory' },
        ],
        purchase_order_items: [{
          ...boundPo('PO-PILLOW-DEAD', 2, 0, 'si-pillow-dead', null, '2026-10-01'), ...pillow, item_group: 'fabric_accessory',
        }],
        mfg_products: [{ id: 'p2', code: 'SQUARE PILLOW', name: 'Square Pillow', category: 'ACCESSORY' }],
      });

      const res = await computeMrp(asSb(sb), co1);

      const line = res.skus.flatMap((s) => s.lines).find((l) => l.soItemId === 'si-pillow-live')!;
      expect(line.poNumber).toBe('PO-PILLOW-DEAD');
      expect(line.shortageQty).toBe(0);
    });

    test('a link to a live line stays that line\'s own supply', async () => {
      const sb = world({
        mfg_sales_order_items: [demandRed(5), { ...demandRed(5), id: 'si-live-other', doc_no: 'SO-2' }],
        purchase_order_items: [boundPo('PO-OTHER', 5, 0, 'si-live-other', { fabricCode: 'RED' }, '2026-10-01')],
      });

      const res = await computeMrp(asSb(sb), co1);

      const row = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
      expect(row.lines.find((l) => l.soItemId === 'si-live-other')!.poNumber).toBe('PO-OTHER');
      expect(row.lines.find((l) => l.soItemId === 'si-red')!.shortageQty).toBe(5);
    });
  });

  test('company 2 keeps the pooled model — the rule is company-1 only, for now', async () => {
    const sb = world({
      mfg_sales_order_items: [demandRed(5)],
      inventory_balances: [{ item_code: 'BF-100', warehouse_id: 'W1', variant_key: 'fabriccode=red', qty: 5 }],
    }, 2);

    const res = await computeMrp(asSb(sb), { ...opts, companyId: 2 });

    const row = res.skus.find((s) => s.variantKey === 'fabriccode=red')!;
    expect(row.shortage).toBe(0);
  });
});

/* SOFA IS BOUND TOO — the other half of the same ruling (owner 2026-09-09,
   「修,但只能动 Houzs Century」, extended to sofa on 2026-09-09 after the sofa tab
   was measured against the book).

   `isHardBoundLine` has named SOFA a bound group since 2026-08-10, and
   `so-stock-allocation.ts` honours that: on production, of 1,240 open company-1
   sofa lines, ZERO read READY without their own purchase order and ZERO carry a
   batch claim without one. MRP did not honour it. `isDedicated` excluded sofa,
   so section 8 planned every sofa set on the pooled bucket key
   (fabricCode|seatHeight|legHeight|specials) alone — and a fully received
   purchase order leaves nothing outstanding, so its receipt was only visible if
   the STOCK row happened to carry the identical key.

   It rarely does. Measured on the live page 2026-09-09: the sofa tab asked the
   owner to order 70 units across 28 sales orders; 42 were really missing, 8 of
   those orders (26 units) had their own purchase order FULLY RECEIVED, and 26 of
   those very lines read READY on the sales-order screen at the same moment. The
   STOCK column read 0 on all 136 sofa rows while 246 units of company-1 sofa sat
   in the warehouse.

   Worked example from prod — HC-SO-011008, HC-PO-009881 received in full:
     the order asks   fabriccode=modenza-01|seatheight=32|special=nylon fabric
     the stock says   fabriccode=modenza-06|seatheight=32|special=bottom wrap by nylon fabric,nylon fabric
   The first test below is that document, reduced. */
describe('company 1: a sofa set is planned from its own purchase order only', () => {
  const co1 = { ...opts, companyId: 1 };
  const boundSofaPo = (
    poNumber: string, qty: number, receivedQty: number, soItemId: string, variant: Row | null, eta: string,
  ): Row => ({
    item_code: 'SF-100', item_group: 'sofa', variants: variant ?? {}, qty, received_qty: receivedQty,
    delivery_date: eta, supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
    warehouse_id: 'W1', so_item_id: soItemId,
    po: {
      po_number: poNumber, status: 'SUBMITTED', expected_at: eta,
      supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
      purchase_location_id: 'W1', supplier_id: null,
    },
  });
  const stamp = (co: number) => (rows: Row[]): Row[] => rows.map((r) => ({ company_id: co, ...r }));
  const world = (tables: Record<string, Row[]>, co = 1) => {
    const add = stamp(co);
    return fakeSb(Object.fromEntries(Object.entries({
      ...BASE_TABLES,
      warehouses: [{ id: 'W1', code: 'W1', name: 'Main', is_active: true }],
      ...tables,
    }).map(([t, rows]) => [t, add(rows as Row[])])));
  };
  const set = (res: Awaited<ReturnType<typeof computeMrp>>) => res.sofaSets[0]!;

  /* Owner 2026-12-01 (rule 7): goods of another spec are not this order's
     goods, even on its own PO. Until 2026-12-01 this case read covered. */
  test('HC-SO-011008 reduced: its own PO is RECEIVED but the units landed under a different variant key: short', async () => {
    const sb = world({
      mfg_sales_order_items: [sofaDemand('si-sofa', 'SO-9', 5, '2026-12-01')],
      purchase_order_items: [{ ...boundSofaPo('PO-OWN', 5, 5, 'si-sofa', { fabricCode: 'RED' }, '2026-10-01'), purchase_order_id: 'po-own' }],
      purchase_orders: [{ id: 'po-own', po_number: 'PO-OWN' }],
      inventory_lots: [{ id: 'lot-own', warehouse_id: 'W1', item_code: 'SF-100', variant_key: 'fabriccode=maroon', batch_no: 'PO-OWN', qty_remaining: 5, received_at: '2026-10-01T00:00:00Z' }],
      inventory_balances: [{ item_code: 'SF-100', warehouse_id: 'W1', variant_key: 'fabriccode=maroon', qty: 5 }],
    });

    const res = await computeMrp(asSb(sb), co1);

    expect(res.sofaSets).toHaveLength(1);
    expect(set(res).shortageQty).toBe(5);
    expect(res.totals.sofaSetShortageCount).toBe(1);
  });

  test('its own PO is still OUTSTANDING: covered on that PO, and the PO is named', async () => {
    const sb = world({
      mfg_sales_order_items: [sofaDemand('si-sofa', 'SO-9', 5, '2026-12-01')],
      purchase_order_items: [boundSofaPo('PO-OWN', 5, 0, 'si-sofa', { fabricCode: 'RED' }, '2026-10-01')],
    });

    const res = await computeMrp(asSb(sb), co1);

    expect(set(res).shortageQty).toBe(0);
    expect(set(res).poNumber).toBe('PO-OWN');
  });

  test("another line's dedicated sofa PO is not free supply", async () => {
    const sb = world({
      mfg_sales_order_items: [sofaDemand('si-sofa', 'SO-9', 5, '2026-12-01')],
      purchase_order_items: [boundSofaPo('PO-SOMEONE-ELSE', 5, 0, 'si-other', { fabricCode: 'RED' }, '2026-10-01')],
    });

    const res = await computeMrp(asSb(sb), co1);

    expect(set(res).shortageQty).toBe(5);
    expect(set(res).poNumber).toBeNull();
  });

  test('NO purchase order of its own: short, even with an exactly matching set in its bucket', async () => {
    const sb = world({
      mfg_sales_order_items: [sofaDemand('si-sofa', 'SO-9', 5, '2026-12-01')],
      inventory_balances: [{ item_code: 'SF-100', warehouse_id: 'W1', variant_key: 'fabriccode=red', qty: 5 }],
    });

    const res = await computeMrp(asSb(sb), co1);

    expect(set(res).shortageQty).toBe(5);
    expect(set(res).stockQty).toBe(0);
  });

  test('company 2 keeps the pooled sofa model — the rule is company-1 only', async () => {
    const sb = world({
      mfg_sales_order_items: [sofaDemand('si-sofa', 'SO-9', 5, '2026-12-01')],
      inventory_balances: [{ item_code: 'SF-100', warehouse_id: 'W1', variant_key: 'fabriccode=red', qty: 5 }],
      v_inventory_lots_open: [{ warehouse_id: 'W1', item_code: 'SF-100', variant_key: 'fabriccode=red', batch_no: 'PO-OLD', qty_remaining: 5, received_at: '2026-08-01T00:00:00Z' }],
    }, 2);

    const res = await computeMrp(asSb(sb), { ...opts, companyId: 2 });

    expect(set(res).shortageQty).toBe(0);
  });
});

/* THE ROW MUST CARRY THE CATEGORY THE FILTER USED — they were two different
 * expressions, and the difference made demand vanish from every tab.
 *
 * Owner, 2026-09-10, on the Accessories tab: 「为什么这个 order 是有 long pillow
 * 要去 order，可是我的 S3 那边却没有 long pillow 让我 order 的？」
 *
 * Measured on production that day: EIGHT accessory item codes — 62 dated open
 * lines, 110 units — were absent from the page. The engine was innocent: the
 * stored plan snapshot CONTAINED all of them (LONG PILLOW at qty 43, matching
 * the database exactly). What they carried was `category: null`, and the
 * frontend picks a tab's rows with `s.category === VIEW_CATEGORY[view]`, so a
 * null-category row belongs to NO tab and is invisible on all four.
 *
 * The asymmetry: the demand walk decides whether to KEEP a line with
 *   prod?.category ?? catFromGroup(d.item_group)
 * and the row it then EMITS was built with
 *   prod?.category ?? null
 * A line whose item_code is not in mfg_products therefore PASSES the filter on
 * its item_group and is then emitted uncategorised. `catFromGroup` exists for
 * exactly this case — its own comment says "so the demand still SHOWS under its
 * category tab instead of silently vanishing" (Wei Siang 2026-06-16) — and the
 * emit site never called it.
 *
 * Owner's rule, same day: 「除了 Category Service 不需要进来，其他基本上都需要」.
 * Silent disappearance is the dangerous half — it is only found on delivery day.
 */
describe('an uncatalogued line keeps its category on the row, not just in the filter', () => {
  const unlisted = (qty: number): Row => ({
    id: 'si-unlisted', doc_no: 'SO-U1', item_code: 'LONG PILLOW', description: 'AMN-LONG PILLOW',
    item_group: 'accessory', variants: {}, qty,
    warehouse_id: 'W1', line_delivery_date: '2026-12-01', line_no: 1, created_at: '2026-07-01T00:00:00Z',
    cancelled: false,
    so: { debtor_name: 'Acme', status: 'CONFIRMED', so_date: '2026-07-01', customer_delivery_date: '2026-12-01', processing_date: '2026-07-02', customer_state: null },
  });

  test('mfg_products has no row for it: the SKU still says ACCESSORY', async () => {
    const sb = fakeSb({ ...BASE_TABLES, mfg_sales_order_items: [unlisted(3)] });

    const res = await computeMrp(asSb(sb), opts);

    expect(res.skus).toHaveLength(1);
    expect(res.skus[0]!.qtyNeeded).toBe(3);
    expect(res.skus[0]!.category).toBe('ACCESSORY');
  });

  test('the catalog still wins when it has a row', async () => {
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [unlisted(3)],
      mfg_products: [{ id: 'p9', code: 'LONG PILLOW', name: 'AMN-LONG PILLOW', category: 'ACCESSORY' }],
    });

    const res = await computeMrp(asSb(sb), opts);

    expect(res.skus[0]!.category).toBe('ACCESSORY');
  });

  test('a group that maps to no category still emits null — not a guess', async () => {
    const sb = fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: [{ ...unlisted(3), item_group: 'others', item_code: 'MISC-THING' }],
    });

    const res = await computeMrp(asSb(sb), opts);

    expect(res.skus[0]!.category).toBeNull();
  });
});

/* A CUSTOM PILLOW IS BOUND TO ITS OWN SALES-ORDER LINE (owner 2026-09-14):
   「Square Pillow 跟 Long Pillow … 如果有选颜色 … 因为它是 accessories，你也是 still
   要根据它的规格来分配的」. The colour lives in the Special Order text
   (`variants.extraAddonNote`), which is not part of the bucket key, so every
   custom pillow of one SKU shared ONE pooled bucket and the FIFO walk handed a
   purchase order raised for one customer's colour to whichever order was due
   first.

   Production, 2026-09-14 (probe-custom-pillow-binding.mjs, the real engine):
   HC-SO-013496 (due 10-15, no purchase order at all) was reported covered by
   HC-PO-010084 — HC-SO-013385's ZL-16 pillows — so purchasing could not order
   it; HC-SO-013384 (due 10-28) was reported SHORT while its own HC-PO-010083 was
   open, because 013236 / 013503 had taken it. Over all 222 live company-1
   custom pillow lines, 34 named somebody else's purchase order and 7 read short
   with their own open. The fixture below is that production shape, reduced. */
describe('company 1: a custom pillow is planned from its own purchase order only', () => {
  const co1 = { ...opts, companyId: 1 };
  const pillow = (id: string, docNo: string, code: string, qty: number, colour: string, due: string): Row => ({
    id, doc_no: docNo, item_code: code, description: code, item_group: 'fabric_accessory',
    variants: { extraAddonNote: colour }, qty, company_id: 1,
    warehouse_id: 'W1', line_delivery_date: due, line_no: 1, created_at: '2026-08-01T00:00:00Z', cancelled: false,
    so: { debtor_name: docNo, status: 'IN_PRODUCTION', so_date: '2026-08-01', customer_delivery_date: due, processing_date: '2026-08-15', customer_state: null },
  });
  const pillowPo = (poNumber: string, code: string, qty: number, received: number, soItemId: string | null, eta: string): Row => ({
    item_code: code, item_group: 'fabric_accessory', variants: null, qty, received_qty: received, company_id: 1,
    delivery_date: eta, supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
    warehouse_id: 'W1', so_item_id: soItemId,
    po: {
      po_number: poNumber, status: 'SUBMITTED', expected_at: eta,
      supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
      purchase_location_id: 'W1', supplier_id: null,
    },
  });
  const world = (tables: Record<string, Row[]>, co = 1) => fakeSb({
    ...BASE_TABLES,
    warehouses: [{ id: 'W1', code: 'W1', name: 'KL', is_active: true, company_id: co }],
    ...Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, rows.map((r) => ({ ...r, company_id: co }))])),
  });
  const lineOf = (res: Awaited<ReturnType<typeof computeMrp>>, id: string) =>
    res.skus.flatMap((s) => s.lines).find((l) => l.soItemId === id)!;

  const demand = [
    pillow('l-013496', 'HC-SO-013496', 'LONG PILLOW', 3, 'HR805-31', '2026-10-15'),
    pillow('l-013236', 'HC-SO-013236', 'LONG PILLOW', 1, 'Col:Nicca-03', '2026-10-16'),
    pillow('l-013385', 'HC-SO-013385', 'LONG PILLOW', 4, 'Col : ZL-16 metal', '2026-10-27'),
    pillow('l-013384', 'HC-SO-013384', 'LONG PILLOW', 3, 'Col : ZL-17 GREY', '2026-10-28'),
  ];
  const supply = [
    pillowPo('HC-PO-009945', 'LONG PILLOW', 1, 0, 'l-013236', '2026-10-01'),
    pillowPo('HC-PO-010084', 'LONG PILLOW', 4, 0, 'l-013385', '2026-10-02'),
    pillowPo('HC-PO-010083', 'LONG PILLOW', 3, 0, 'l-013384', '2026-10-03'),
  ];

  test('HC-SO-013496 has no purchase order: it is SHORT, not covered by HC-SO-013385\'s', async () => {
    const res = await computeMrp(asSb(world({ mfg_sales_order_items: demand, purchase_order_items: supply })), co1);
    const l = lineOf(res, 'l-013496');
    expect(l.poNumber).toBeNull();
    expect(l.shortageQty).toBe(3);
  });

  test('each line with its own purchase order is covered by THAT purchase order', async () => {
    const res = await computeMrp(asSb(world({ mfg_sales_order_items: demand, purchase_order_items: supply })), co1);
    expect(lineOf(res, 'l-013236').poNumber).toBe('HC-PO-009945');
    expect(lineOf(res, 'l-013385').poNumber).toBe('HC-PO-010084');
    expect(lineOf(res, 'l-013384').poNumber).toBe('HC-PO-010083');
    expect(lineOf(res, 'l-013384').shortageQty).toBe(0);
  });

  test('its own purchase order RECEIVED covers it; somebody else\'s receipt in the same bucket does not', async () => {
    const res = await computeMrp(asSb(world({
      mfg_sales_order_items: [demand[1]!, demand[3]!],
      purchase_order_items: [{ ...pillowPo('HC-PO-010083', 'LONG PILLOW', 3, 3, 'l-013384', '2026-09-01'), purchase_order_id: 'po-83' }],
      purchase_orders: [{ id: 'po-83', po_number: 'HC-PO-010083' }],
      inventory_lots: [{ id: 'lot-83', warehouse_id: 'W1', item_code: 'LONG PILLOW', variant_key: computeVariantKey('fabric_accessory', { extraAddonNote: 'Col : ZL-17 GREY' } as unknown as VariantAttrs), batch_no: 'HC-PO-010083', qty_remaining: 3, received_at: '2026-09-01T00:00:00Z' }],
      inventory_balances: [{ item_code: 'LONG PILLOW', warehouse_id: 'W1', variant_key: '', qty: 12 }],
    })), co1);
    expect(lineOf(res, 'l-013384').shortageQty).toBe(0);
    expect(lineOf(res, 'l-013236').shortageQty).toBe(1);
  });

  test('a PLAIN accessory still pools — only the named custom SKUs bind', async () => {
    const res = await computeMrp(asSb(world({
      mfg_sales_order_items: [{ ...demand[0]!, id: 'l-plain', item_code: 'AK- ESSENTIAL BOLSTER', item_group: 'accessory', variants: {} }],
      purchase_order_items: [{ ...pillowPo('HC-PO-POOL', 'AK- ESSENTIAL BOLSTER', 3, 0, null, '2026-10-01'), item_group: 'accessory' }],
    })), co1);
    expect(lineOf(res, 'l-plain').poNumber).toBe('HC-PO-POOL');
    expect(lineOf(res, 'l-plain').shortageQty).toBe(0);
  });

  /* THE CATEGORY DECIDES (owner 2026-09-14, the nine Sofa Accessory SKUs). A pillow
     the owner moves back to Accessory is pooled stock again — the two-code list
     that bound it by name regardless of category is gone. */
  test('a pillow line in ACCESSORY pools: the category decides, not the code', async () => {
    const res = await computeMrp(asSb(world({
      mfg_sales_order_items: [{ ...demand[0]!, item_group: 'accessory' }],
      purchase_order_items: [{ ...pillowPo('HC-PO-010084', 'LONG PILLOW', 4, 0, 'l-013385', '2026-10-02'), item_group: 'accessory' }],
    })), co1);
    expect(lineOf(res, 'l-013496').poNumber).toBe('HC-PO-010084');
  });

  test('SB02 / AR01 / BC05-MF in Sofa Accessory are bound like the pillows', async () => {
    for (const code of ['SB02', 'AR01', 'BC05-MF']) {
      const res = await computeMrp(asSb(world({
        mfg_sales_order_items: [
          pillow('l-a', 'HC-SO-A', code, 1, 'COVE-03', '2026-10-01'),
          pillow('l-b', 'HC-SO-B', code, 1, 'NICCA-01', '2026-10-09'),
        ],
        purchase_order_items: [pillowPo('HC-PO-B', code, 1, 0, 'l-b', '2026-09-20')],
      })), co1);
      expect(lineOf(res, 'l-a').poNumber).toBeNull();
      expect(lineOf(res, 'l-a').shortageQty).toBe(1);
      expect(lineOf(res, 'l-b').poNumber).toBe('HC-PO-B');
    }
  });

  test('company 2 keeps the pooled model for pillows too', async () => {
    const res = await computeMrp(asSb(world({ mfg_sales_order_items: demand, purchase_order_items: supply }, 2)), { ...opts, companyId: 2 });
    expect(lineOf(res, 'l-013496').poNumber).not.toBeNull();
  });
});

/* 1 PO = 1 BATCH, AND A SOFA SET IS ONE BATCH OR NOTHING.
 *
 * Owner, 2026-10-05, on 2990-SO-2610-005 (XAMMAR 1A(LHF) + 2A(RHF), EZ-001):
 * 「不能跨批次 1PO = 1batch 不能分开」. The stored allocator already plans the
 * set that way (so-stock-allocation.ts 7b: one received batch covers EVERY
 * module or the set stays PENDING) and the DO gate refuses a two-batch set.
 * This engine planned each MODULE from its own pool: it handed the set the
 * 2A(RHF) unit of batch 2990-PO-2607-018 (a cancelled order's half-set) and
 * asked purchasing for the 1A(LHF) alone — a PO that could never complete
 * the set, because the new lot and the old one are two batches. The page said
 * "stock" where the SO said PENDING, and the suggested order was a half-set
 * nobody could ship.
 */
describe('company 2: a sofa set is planned whole — one batch (= one PO) or nothing', () => {
  const EZ = { fabricCode: 'EZ-001' };
  const VKEY = 'fabriccode=ez-001';
  const line = (id: string, docNo: string, code: string, delivery = '2026-12-01', extra: Row = {}): Row => ({
    ...sofaDemand(id, docNo, 1, delivery), item_code: code, variants: EZ, ...extra,
  });
  const lot = (code: string, batch: string, qty = 1, receivedAt = '2026-08-12T00:00:00Z'): Row => ({
    warehouse_id: 'W1', item_code: code, variant_key: VKEY, batch_no: batch, qty_remaining: qty, received_at: receivedAt,
  });
  const po = (poNumber: string, code: string, qty: number, eta: string, soItemId: string | null = null): Row => ({
    ...sofaPoLine(poNumber, qty, EZ, eta), item_code: code, so_item_id: soItemId,
  });
  const run = async (tables: Record<string, Row[]>) => {
    const res = await computeMrp(asSb(fakeSb({ ...BASE_TABLES, ...tables })), opts);
    return new Map(res.sofaSets.map((s) => [s.soItemId, s]));
  };
  const LHF = 'XAMMAR-1A(LHF)';
  const RHF = 'XAMMAR-2A(RHF)';
  const SET = (docNo = 'SO-005', delivery = '2026-12-01') => [
    line(`${docNo}-lhf`, docNo, LHF, delivery),
    line(`${docNo}-rhf`, docNo, RHF, delivery),
  ];

  test('the production case: one module in a received batch, the other nowhere — the WHOLE set is short', async () => {
    const sets = await run({
      mfg_sales_order_items: SET(),
      inventory_balances: [{ item_code: RHF, warehouse_id: 'W1', variant_key: VKEY, qty: 1 }],
      v_inventory_lots_open: [lot(RHF, '2990-PO-2607-018')],
    });
    for (const id of ['SO-005-lhf', 'SO-005-rhf']) {
      const s = sets.get(id)!;
      expect(s.shortageQty).toBe(1);
      expect(s.stockQty).toBe(0);
      expect(s.poNumber).toBeNull();
      expect(s.batchNo).toBeNull();
    }
  });

  test('a received batch holding EVERY module covers the set from stock, and names the dye lot', async () => {
    const sets = await run({
      mfg_sales_order_items: SET(),
      v_inventory_lots_open: [lot(LHF, 'PO-X'), lot(RHF, 'PO-X')],
    });
    for (const id of ['SO-005-lhf', 'SO-005-rhf']) {
      const s = sets.get(id)!;
      expect(s.shortageQty).toBe(0);
      expect(s.stockQty).toBe(1);
      expect(s.poNumber).toBeNull();
      expect(s.batchNo).toBe('PO-X');
    }
  });

  test('both modules in stock but in two different batches is NOT coverage — never mix dye lots', async () => {
    const sets = await run({
      mfg_sales_order_items: SET(),
      v_inventory_lots_open: [lot(LHF, 'PO-X'), lot(RHF, 'PO-Y')],
    });
    expect(sets.get('SO-005-lhf')!.shortageQty).toBe(1);
    expect(sets.get('SO-005-rhf')!.shortageQty).toBe(1);
    expect(sets.get('SO-005-lhf')!.batchNo).toBeNull();
  });

  test('one open PO carrying every module covers the set; the set lands when its LAST module does', async () => {
    const sets = await run({
      mfg_sales_order_items: SET(),
      purchase_order_items: [po('PO-Y', LHF, 1, '2026-10-20'), po('PO-Y', RHF, 1, '2026-10-25')],
    });
    for (const id of ['SO-005-lhf', 'SO-005-rhf']) {
      const s = sets.get(id)!;
      expect(s.shortageQty).toBe(0);
      expect(s.poNumber).toBe('PO-Y');
      expect(s.poEta).toBe('2026-10-25');
      expect(s.batchNo).toBe('PO-Y');
    }
  });

  test('a partly received PO is still ONE batch: the landed module reads as that PO too, with its stock slice', async () => {
    const sets = await run({
      mfg_sales_order_items: SET(),
      v_inventory_lots_open: [lot(LHF, 'PO-Y')],
      purchase_order_items: [po('PO-Y', RHF, 1, '2026-10-25')],
    });
    const lhf = sets.get('SO-005-lhf')!;
    const rhf = sets.get('SO-005-rhf')!;
    expect(lhf.shortageQty).toBe(0);
    expect(lhf.stockQty).toBe(1);
    expect(lhf.poNumber).toBe('PO-Y');
    expect(rhf.shortageQty).toBe(0);
    expect(rhf.stockQty).toBe(0);
    expect(rhf.poNumber).toBe('PO-Y');
  });

  test('modules on two different open POs: the set names ONE of them and the other module is short — complete that PO, do not raise a third', async () => {
    const sets = await run({
      mfg_sales_order_items: SET(),
      purchase_order_items: [po('PO-A', LHF, 1, '2026-10-20', 'SO-005-lhf'), po('PO-B', RHF, 1, '2026-10-22', 'SO-005-rhf')],
    });
    const lhf = sets.get('SO-005-lhf')!;
    const rhf = sets.get('SO-005-rhf')!;
    expect(lhf.poNumber).toBe('PO-A');
    expect(lhf.shortageQty).toBe(0);
    expect(rhf.poNumber).toBe('PO-A');
    expect(rhf.shortageQty).toBe(1);
    expect(rhf.batchNo).toBe('PO-A');
  });

  test("BUG-65: another order's open PO covering only part of the set is not named — the whole set is short, ready for one new PO", async () => {
    const sets = await run({
      mfg_sales_order_items: SET('2990-SO-2610-005'),
      purchase_order_items: [
        po('2990-PO-2607-018', 'XAMMAR-L(LHF)', 1, '2026-08-19', 'so-2607-024-l'),
        po('2990-PO-2607-018', RHF, 1, '2026-08-19', 'so-2607-024-rhf'),
      ],
    });
    for (const id of ['2990-SO-2610-005-lhf', '2990-SO-2610-005-rhf']) {
      const s = sets.get(id)!;
      expect(s.shortageQty).toBe(1);
      expect(s.poNumber).toBeNull();
      expect(s.batchNo).toBeNull();
    }
  });

  test('BUG-65: a partial PO with no SO provenance (hand-raised) is not named either', async () => {
    const sets = await run({
      mfg_sales_order_items: SET(),
      purchase_order_items: [po('PO-M', RHF, 1, '2026-10-20')],
    });
    expect(sets.get('SO-005-lhf')!.poNumber).toBeNull();
    expect(sets.get('SO-005-rhf')!.shortageQty).toBe(1);
  });

  test("BUG-65: another order's open PO still covers a set it holds WHOLE", async () => {
    const sets = await run({
      mfg_sales_order_items: SET(),
      purchase_order_items: [po('PO-Z', LHF, 1, '2026-10-20', 'other-lhf'), po('PO-Z', RHF, 1, '2026-10-20', 'other-rhf')],
    });
    expect(sets.get('SO-005-lhf')!.poNumber).toBe('PO-Z');
    expect(sets.get('SO-005-rhf')!.shortageQty).toBe(0);
  });

  test('two sets, one received batch: the earlier delivery takes it whole, the later one is wholly short', async () => {
    const sets = await run({
      mfg_sales_order_items: [...SET('SO-A', '2026-11-01'), ...SET('SO-B', '2026-12-01')],
      v_inventory_lots_open: [lot(LHF, 'PO-X'), lot(RHF, 'PO-X')],
    });
    expect(sets.get('SO-A-lhf')!.batchNo).toBe('PO-X');
    expect(sets.get('SO-A-rhf')!.shortageQty).toBe(0);
    expect(sets.get('SO-B-lhf')!.shortageQty).toBe(1);
    expect(sets.get('SO-B-rhf')!.shortageQty).toBe(1);
  });

  test('owner 2026-12-04: by delivery date - an earlier set takes the open PO even when it was raised for a later set', async () => {
    const sets = await run({
      mfg_sales_order_items: [...SET('SO-A', '2026-12-07'), ...SET('SO-B', '2027-01-01')],
      purchase_order_items: [po('PO-B', LHF, 1, '2026-12-25', 'SO-B-lhf'), po('PO-B', RHF, 1, '2026-12-25', 'SO-B-rhf')],
    });
    expect(sets.get('SO-A-lhf')!.poNumber).toBe('PO-B');
    expect(sets.get('SO-A-rhf')!.shortageQty).toBe(0);
    expect(sets.get('SO-B-lhf')!.poNumber).toBeNull();
    expect(sets.get('SO-B-rhf')!.shortageQty).toBe(1);
  });

  test('a set the allocator already LOCKED keeps its batch, even against an earlier delivery', async () => {
    const sets = await run({
      mfg_sales_order_items: [
        ...SET('SO-A', '2026-11-01'),
        ...SET('SO-B', '2026-12-01').map((r) => ({ ...r, allocated_batch_no: 'PO-X' })),
      ],
      v_inventory_lots_open: [lot(LHF, 'PO-X'), lot(RHF, 'PO-X')],
    });
    expect(sets.get('SO-B-lhf')!.batchNo).toBe('PO-X');
    expect(sets.get('SO-B-rhf')!.stockQty).toBe(1);
    expect(sets.get('SO-A-lhf')!.shortageQty).toBe(1);
    expect(sets.get('SO-A-rhf')!.shortageQty).toBe(1);
  });

  test('a received batch cannot be topped up: a 2-of-one-module set with 1 in the batch is short by the whole set', async () => {
    const sets = await run({
      mfg_sales_order_items: [{ ...line('SO-005-lhf', 'SO-005', LHF), qty: 2 }],
      v_inventory_lots_open: [lot(LHF, 'PO-X', 1)],
    });
    const s = sets.get('SO-005-lhf')!;
    expect(s.shortageQty).toBe(2);
    expect(s.stockQty).toBe(0);
    expect(s.batchNo).toBeNull();
  });

  test('the stock side agrees: a batch that covers no whole set is assigned to nobody (free stock)', async () => {
    const res = await computeMrp(asSb(fakeSb({
      ...BASE_TABLES,
      mfg_sales_order_items: SET(),
      inventory_balances: [{ item_code: RHF, warehouse_id: 'W1', variant_key: VKEY, qty: 1 }],
      v_inventory_lots_open: [lot(RHF, '2990-PO-2607-018')],
    })), opts);
    expect(mrpStockAssignment(res).get(stockAssignmentKey('W1', RHF, VKEY))).toBeUndefined();
  });
});

describe('computeMrp — HC-0128 Hydraulic / NB fabric lines pre-select NB FURNITURE', () => {
  const bind = (supplierId: string, code: string, isMain: boolean): Row => ({
    item_code: 'BF-100', material_kind: 'mfg_product', is_main_supplier: isMain,
    supplier_id: supplierId, supplier: { code, name: code },
  });
  const line = (id: string, variants: Row): Row => ({ ...demandRed(1), id, doc_no: `SO-${id}`, variants });
  const tables = (bindings: Row[]): Record<string, Row[]> => ({
    ...BASE_TABLES,
    mfg_sales_order_items: [
      line('si-hyd', { fabricCode: 'RED', specials: ['Hydraulic'] }),
      line('si-note', { fabricCode: 'RED', extraAddonNote: '12”divan no leg with hydraulic.' }),
      line('si-nb', { fabricCode: 'NB-04' }),
      line('si-plain', { fabricCode: 'RED' }),
    ],
    supplier_material_bindings: bindings,
    fabric_trackings: [{ fabric_code: 'NB-04', series: 'NB' }, { fabric_code: 'RED', series: 'R' }],
  });
  const ruleOf = (res: Awaited<ReturnType<typeof computeMrp>>): Record<string, string | null> =>
    Object.fromEntries(res.skus.flatMap((s) => s.lines).map((l) => [l.soItemId, l.ruleSupplierId]));

  test('routes hydraulic (special or note) and NB-series fabric to the bound NB supplier', async () => {
    const res = await computeMrp(asSb(fakeSb(tables([bind('hk', '400-H004', true), bind('nb', '400-N002', false)]))), opts);
    expect(ruleOf(res)).toEqual({ 'si-hyd': 'nb', 'si-note': 'nb', 'si-nb': 'nb', 'si-plain': null });
  });

  test('one NB bedframe pulls the other bedframes of the SAME SO to NB, nothing else', async () => {
    const sb = fakeSb({
      ...tables([bind('hk', '400-H004', true), bind('nb', '400-N002', false)]),
      mfg_sales_order_items: [
        { ...line('si-hyd', { fabricCode: 'RED', specials: ['Hydraulic'] }), doc_no: 'SO-A' },
        { ...line('si-sib', { fabricCode: 'RED' }), doc_no: 'SO-A' },
        { ...line('si-matt', {}), doc_no: 'SO-A', item_group: 'mattress' },
        { ...line('si-other', { fabricCode: 'RED' }), doc_no: 'SO-B' },
      ],
    });
    const res = await computeMrp(asSb(sb), opts);
    expect(ruleOf(res)).toEqual({ 'si-hyd': 'nb', 'si-sib': 'nb', 'si-matt': null, 'si-other': null });
  });

  test('no rule when NB FURNITURE is not bound to the SKU (the PO would fall back to main)', async () => {
    const res = await computeMrp(asSb(fakeSb(tables([bind('hk', '400-H004', true)]))), opts);
    expect(Object.values(ruleOf(res)).every((v) => v === null)).toBe(true);
  });
});

describe('company 1: Dining is planned from its own purchase order only (HC-0150)', () => {
  const line = (id: string, docNo: string, group: string, model: string, due: string): Row => ({
    id, doc_no: docNo, item_code: 'AN-DINING LEG', description: 'ANNEX DINING LEG',
    item_group: group, variants: { extraAddonNote: model }, qty: 1,
    warehouse_id: 'W1', line_delivery_date: due, line_no: 1, created_at: '2026-10-01T00:00:00Z', cancelled: false,
    so: { debtor_name: docNo, status: 'CONFIRMED', so_date: '2026-10-01', customer_delivery_date: due, processing_date: '2026-10-02', customer_state: null },
  });
  const world = (group: string) => fakeSb(Object.fromEntries(Object.entries({
    ...BASE_TABLES,
    warehouses: [{ id: 'W1', code: 'W1', name: 'Main', is_active: true }],
    mfg_products: [{ id: 'p1', code: 'AN-DINING LEG', name: 'ANNEX DINING LEG', category: 'DINING' }],
    mfg_sales_order_items: [
      line('si-a', 'SO-A', group, 'MDL-5094R', '2026-11-01'),
      line('si-b', 'SO-B', group, 'MDL- A201', '2026-11-15'),
    ],
    inventory_balances: [{ item_code: 'AN-DINING LEG', warehouse_id: 'W1', variant_key: '', qty: 1 }],
  }).map(([t, rows]) => [t, (rows as Row[]).map((r) => ({ company_id: 1, ...r }))])));

  test('a dining line is short without its own PO, even with a unit of the same code in stock', async () => {
    const res = await computeMrp(asSb(world('dining')), { ...opts, companyId: 1 });
    const row = res.skus.find((s) => s.itemCode === 'AN-DINING LEG')!;
    expect(row.stock).toBe(1);
    expect(row.qtyNeeded).toBe(2);
    expect(row.shortage).toBe(2);
  });

  test('a line migrated as others still pools, so one of the two reads covered', async () => {
    const res = await computeMrp(asSb(world('others')), { ...opts, companyId: 1 });
    const row = res.skus.find((s) => s.itemCode === 'AN-DINING LEG')!;
    expect(row.shortage).toBe(1);
  });
});
